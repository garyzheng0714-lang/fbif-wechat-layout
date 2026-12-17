package main

// flash_card.go — 快讯审核卡（飞书卡片 JSON 2.0，和文章审核卡同一套规矩：不用 emoji、通过按钮要二次确认、
// update_multi 让群里所有人看到同一张）。只发网站自动运营群（foodTalksAutoOpsChatID）。
//
// 卡上照规范的交付格式摆：标题、正文、来源、要核实的；再往下是机器查出的问题（对原文、不推荐说法），
// 风险检查只在没通过时显示（用户 2026-11-30 嫌卡片太复杂，选了「两个按钮，改完直接发」）。
// 待审核时按钮：发布、不发，旁边一个修改。点修改整张卡换成编辑框（同一张卡原位换），点改好并发布后版本加一、
// 重新查，查完能发就直接发，不用再点一次；查出不能发的回到待审核。
// 按钮里带 flash_id 和 version，卡片不是最新一版就不认。

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	flashCardActionPrefix    = "flash_" // 快讯卡的按钮都以它开头（feishu_card_event.go 按它分给快讯）
	flashCardActionApprove   = "flash_approve"
	flashCardActionReject    = "flash_reject"
	flashCardRetry           = "flash_retry"
	flashRejectOpen          = "flash_reject_open"
	flashRejectCancel        = "flash_reject_cancel"
	flashCardActionUnpublish = "flash_unpublish"
	flashCardActionEdit      = "flash_edit"   // 换成编辑框
	flashCardActionSave      = "flash_save"   // 编辑框提交：改好并发布
	flashCardActionCancel    = "flash_cancel" // 不改了
)

type flashCardActionValue struct {
	Action  string `json:"action"`
	FlashID any    `json:"flash_id"`
	Version int    `json:"version"`
}

func buildFlashCard(job flashJob, now time.Time, site string) map[string]any {
	return renderFlashCard(job, job.flashCardState(), now, site, "")
}
func buildFlashEditCard(job flashJob, site string) map[string]any {
	return renderFlashCard(job, opsEditing, time.Time{}, site, "")
}

func renderFlashCard(job flashJob, state opsCardState, now time.Time, site, name string) map[string]any {
	card := composeFlashCard(job, state, now, site, name, false)
	if feishucard.ElementCount(card) > feishucard.ElementLimit {
		card = composeFlashCard(job, state, now, site, name, true)
	}
	return card
}

func composeFlashCard(job flashJob, state opsCardState, now time.Time, site, name string, compact bool) map[string]any {
	editing := state == opsEditing
	var elements []any
	md := func(content string) {
		elements = append(elements, map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": content}})
	}
	plain := func(content string) {
		elements = append(elements, map[string]any{"tag": "div", "text": map[string]any{"tag": "plain_text", "content": content}})
	}
	grey := func(content string) { md("<font color='grey'>" + content + "</font>") }

	draft := job.Draft
	switch {
	case draft == nil:
		title := "#" + strconv.FormatInt(job.ID, 10)
		if job.Source != nil {
			title += " " + feishucard.SafeText(job.Source.Article.Title, 80)
		}
		md("**" + title + "**")
	case editing:
		elements = append(elements, flashEditForm(job, site))
	default:
		title := feishucard.SafeText(draft.Title, 100)
		link := draft.Source.URL
		if job.Stage == flashStagePublished {
			link = job.FlashURL
		}
		if url := feishucard.SafeURL(link); url != "" {
			title = "[" + title + "](" + url + ")"
		}
		md("**" + title + "**")
		if compact {
			plain(strings.Join(draft.Body, "\n\n"))
		} else {
			for _, p := range draft.Body {
				plain(p)
			}
		}
		src := draft.Source
		line := "来源：" + feishucard.SafeOrDash(src.Name, 40)
		if src.Title != "" {
			label := "《" + feishucard.SafeText(src.Title, 80) + "》"
			if link := feishucard.SafeURL(src.URL); link != "" {
				label = "[" + label + "](" + link + ")"
			}
			line += " " + label
		}
		if src.PublishedAt != "" {
			line += " " + feishucard.SafeText(src.PublishedAt, 20)
		}
		grey(line)
	}

	if draft != nil && !editing {
		if len(draft.Hints) > 0 {
			md("**要核实**\n" + flashCardList(draft.Hints))
		}
		if c := job.Checks; c != nil && c.Version == job.Version {
			if len(c.Unsupported) > 0 {
				md("**对原文没对上**\n" + flashCardList(c.Unsupported))
			}
			if len(c.Avoid) > 0 {
				md("**规范里不推荐的说法**\n" + flashCardList(c.Avoid))
			}
			if c.Risk.Level != riskcheck.LevelPass {
				shown, folded := feishucard.RiskSplit(c.Risk.Items)
				md(flashCardRisk(c.Risk, shown))
				if fold := feishucard.RiskFold(folded); fold != nil {
					elements = append(elements, fold)
				}
			}
		}
	}
	if job.SpecNote != "" {
		grey(feishucard.SafeText(job.SpecNote, 160))
	}
	if job.AutoIntake && job.Stage == flashStageAwaitingReview && job.MachineReview == reviewHold {
		plain("等人看：" + job.MachineReviewReason)
	}
	if status := flashCardStatus(job, site, name); status != "" {
		md(status)
	}
	if !editing {
		if row := flashCardButtons(job, site, now, state); row != nil {
			elements = append(elements, row)
		}
	}
	if !editing && (job.AutoIntake || state == opsRejectForm) && job.Stage == flashStageAwaitingReview {
		elements = append(elements, opsReasonForm(job.ID, flashCardButton("不发", "default", flashCardActionReject, job), false))
	}
	if !editing {
		if version := flashFeedbackVersion(job); version != "" {
			elements = append(elements, siteFeedbackCardElements(opsFlash, job.ID, version, compact)...)
		}
	}
	if state == opsRejectForm {
		elements = append(elements, feishucard.InlineButtons(flashCardButton("返回", "default", flashRejectCancel, job)))
	}
	if job.Stage != flashStageAwaitingReview {
		elements = appendOpsPause(elements, flashOpsLine, job.ID, job.PausedAt)
	}
	subtitle := flashStageLabel(job.Stage) + " #" + strconv.FormatInt(job.ID, 10)
	if job.Version > 1 {
		subtitle += " 第 " + strconv.Itoa(job.Version) + " 版"
	}
	return feishucard.Card(feishucard.Header("wathet", site+" 快讯", subtitle), map[string]any{"elements": elements})
}

func flashCardList(items []string) string {
	lines := make([]string, 0, len(items))
	for _, item := range items {
		lines = append(lines, "- "+feishucard.SafeText(item, 200))
	}
	return strings.Join(lines, "\n")
}

// flashCardRisk 风险一行结论，加上首屏那几条已证实的；其余折叠在下面（feishucard.RiskFold，红线 35）。
func flashCardRisk(r riskcheck.Assessment, shown []riskcheck.Item) string {
	head := "**风险检查** " + riskcheck.LevelLabel(r.Level)
	if r.Headline != "" {
		head += "：" + feishucard.SafeText(r.Headline, 100)
	}
	for _, item := range shown {
		head += "\n- " + feishucard.RiskItemLine(item)
	}
	return head
}

func flashCardStatus(job flashJob, site, name string) string {
	who := feishucard.SafeText(name, 60)
	if who != "" {
		who += " "
	}
	switch job.Stage {
	case flashStageWriting, flashStageQueued:
		return "<font color='grey'>写稿中</font>"
	case flashStageChecking:
		if feishu.OpenIDSafe(job.PublishAfterCheck) {
			return "<font color='grey'>" + who + "改好了，检查完就发</font>"
		}
		return "<font color='grey'>改过了，正在重新检查</font>"
	case flashStagePublishing:
		return feishucard.PublishingStatus(who, site)
	case flashStagePublished:
		lead := who + "发布了"
		if job.AutoPublished {
			lead = "已自动发布"
		}
		return feishucard.PublishedStatus(lead, site, job.FlashURL)
	case flashStageUnpublishing:
		return "正在下线"
	case flashStageOffline:
		return "已下线，原因是" + reasonLabel(job.UnpublishReason)
	case flashStageRejected:
		if job.ReviewedBy == publishStaleCleanupActor {
			return "<font color='grey'>不发 · 系统清理</font>"
		}
		return "<font color='grey'>" + who + "选了不发</font>"
	case flashStageSkipped:
		return "<font color='grey'>不写：" + feishucard.SafeText(job.SkipReason, 120) + "</font>"
	case flashStageFailed:
		if job.flashCardState() == opsUncertain {
			return "官网还没确认发布结果，请先核对，不要重复发布。"
		}
		return "<font color='red'>没发成：" + feishucard.SafeText(job.Error, 160) + "</font>"
	}
	return ""
}

func flashCardButton(label, kind, action string, job flashJob) map[string]any {
	return feishucard.Button(label, kind, "small", map[string]any{"action": action, "flash_id": job.ID, "version": job.Version})
}

func flashCardButtons(job flashJob, site string, now time.Time, state opsCardState) map[string]any {
	if job.Draft == nil {
		return nil
	}
	switch job.Stage {
	case flashStageAwaitingReview:
		var buttons []map[string]any
		if flashApproveBlocked(job, job.Version) == "" {
			buttons = append(buttons, flashCardPublishButton("发布", flashCardActionApprove, job, site))
		}
		if !job.AutoIntake && state != opsRejectForm {
			buttons = append(buttons, flashCardButton("不发", "default", flashCardActionReject, job))
		}
		buttons = append(buttons, flashCardButton("修改", "text", flashCardActionEdit, job))
		return feishucard.InlineButtons(buttons...)
	case flashStagePublished:
		if job.flashUnpublishAvailable(now) {
			b := flashCardButton("下线", "danger", flashCardActionUnpublish, job)
			b["confirm"] = map[string]any{"title": feishucard.PlainText("下线这条快讯？"), "text": feishucard.PlainText("下线后快讯将从网站隐藏。")}
			return opsReasonForm(job.ID, b, true)
		}
	case flashStageFailed:
		if job.AutoPublished || job.flashCardState() == opsUncertain {
			return nil
		}
		return feishucard.InlineButtons(flashCardButton("重试", "primary", flashCardRetry, job), flashCardButton("不发", "default", flashCardActionReject, job))
	}
	return nil
}

// flashCardPublishButton 会立刻公开的按钮（发布、改好并发布）都要再确认一次。
func flashCardPublishButton(label, action string, job flashJob, site string) map[string]any {
	b := flashCardButton(label, "primary_filled", action, job)
	b["confirm"] = map[string]any{
		"title": feishucard.PlainText("发布这条快讯？"),
		"text":  feishucard.PlainText("会公开在 " + site + " 上。"),
	}
	return b
}

// flashEditForm 编辑框：标题一行、正文一段一行，点改好并发布后版本加一、重新查，查完能发就直接发。
func flashEditForm(job flashJob, site string) map[string]any {
	title := map[string]any{
		"tag": "input", "name": "flash_title", "width": "fill", "required": true,
		"label": feishucard.PlainText("标题"), "label_position": "top",
		"default_value": job.Draft.Title, "max_length": 100,
	}
	body := map[string]any{
		"tag": "input", "name": "flash_body", "width": "fill", "required": true, "input_type": "multiline_text",
		"label": feishucard.PlainText("正文，一行一段"), "label_position": "top",
		"default_value": strings.Join(job.Draft.Body, "\n"), "max_length": 1000,
		"rows": 8, "auto_resize": true, "max_rows": 16,
	}
	save := flashCardPublishButton("改好并发布", flashCardActionSave, job, site)
	save["name"] = fmt.Sprintf("flash_save_%d", job.ID)
	save["form_action_type"] = "submit"
	cancel := flashCardButton("不改了", "default", flashCardActionCancel, job)
	cancel["name"] = fmt.Sprintf("flash_cancel_%d", job.ID)
	return map[string]any{
		"tag": "form", "name": fmt.Sprintf("flash_form_%d", job.ID),
		"elements": []any{title, body, feishucard.InlineButtons(save, cancel)},
	}
}

// cardAction 快讯卡上的按钮（may 谁能点）；这条线没开、按钮数据读不懂回 handled=false，交给文章审核卡。
func (p *flashPipeline) cardAction(ev cardEvent, may cardPermission) (reviewCardOutcome, bool) {
	var value flashCardActionValue
	if p == nil || len(ev.value) == 0 || json.Unmarshal(ev.value, &value) != nil {
		return reviewCardOutcome{}, false
	}
	operatorOpenID, formValue := ev.actor, ev.form
	id := coerceFeishuJobID(value.FlashID)
	if id <= 0 {
		return reviewCardOutcome{toastType: "error", toastContent: "按钮数据不完整，找不到是哪条快讯"}, true
	}
	saved, readErr := p.store.ByID(id)
	if readErr == nil && saved.retiredOps() {
		return retiredOpsOutcome(), true
	}
	if readErr != nil || !may(ev, cardTarget{line: opsFlash, site: saved.siteKey(), sentTo: saved.CardChatID}) {
		return reviewCardOutcome{toastType: "error", toastContent: "你没有快讯审核权限：请在快讯审核群里操作，或联系管理员把你加进审核人名单"}, true
	}
	var (
		job flashJob
		err error
		ok  string
	)
	reason, _ := feishuFormText(formValue, opsReasonField(id))
	switch value.Action {
	case flashRejectOpen, flashRejectCancel:
		if saved.Stage != flashStageAwaitingReview || saved.Version != value.Version {
			return reviewCardOutcome{toastType: "error", toastContent: "请在最新待审卡上操作"}, true
		}
		state, msg := opsAwaiting, "已返回待审"
		if value.Action == flashRejectOpen {
			state, msg = opsRejectForm, "请填写不发原因"
		}
		return reviewCardOutcome{toastType: "info", toastContent: msg, card: renderFlashCard(saved, state, p.now(), saved.siteName(), "")}, true
	case flashCardRetry:
		if publishWorkersPaused() {
			return reviewCardOutcome{toastType: "error", toastContent: "正在更新，请稍后重试"}, true
		}
		var changed bool
		job, changed, err = p.store.UpdateIf(id, func(j flashJob) bool {
			return j.Version == value.Version && j.flashCardState() == opsFailed && !j.AutoPublished && j.Draft != nil
		}, p.restart)
		if err != nil || !changed {
			return reviewCardOutcome{toastType: "error", toastContent: "这条快讯当前不能重试"}, true
		}
		p.Kick(id)
		ok = "正在重试"
	case flashCardActionUnpublish:
		job, err = p.requestFlashUnpublish(id, value.Version, operatorOpenID, reason)
		ok = "正在下线"
	case flashCardActionApprove:
		job, err = p.approve(id, value.Version, operatorOpenID)
		ok = "正在发到 " + job.siteName()
	case flashCardActionReject:
		job, err = p.reject(id, value.Version, operatorOpenID, reason)
		ok = "不发了"
	case flashCardActionEdit:
		job, err = p.store.ByID(id)
		if err == nil && (job.Stage != flashStageAwaitingReview || job.Version != value.Version || job.Draft == nil) {
			return reviewCardOutcome{toastType: "info", toastContent: "卡片不是最新的", card: p.card(job)}, true
		}
		if err == nil {
			return reviewCardOutcome{toastType: "info", toastContent: "改好后点改好并发布", card: buildFlashEditCard(job, job.siteName())}, true
		}
	case flashCardActionCancel:
		job, err = p.store.ByID(id)
		ok = "没改"
	case flashCardActionSave:
		title, _ := formValue["flash_title"].(string)
		body, _ := formValue["flash_body"].(string)
		job, err = p.edit(id, value.Version, title, body, operatorOpenID)
		ok = "改好了，检查完就发"
	default:
		return reviewCardOutcome{toastType: "error", toastContent: "不认识的按钮"}, true
	}
	if err != nil {
		out := reviewCardOutcome{toastType: "error", toastContent: err.Error()}
		if job.ID != 0 {
			out.card = p.card(job)
		}
		return out, true
	}
	return reviewCardOutcome{toastType: "success", toastContent: ok, card: p.card(job)}, true
}
