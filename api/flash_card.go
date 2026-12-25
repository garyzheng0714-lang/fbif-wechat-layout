package main

// 快讯审核卡。修改只切换临时视图，提交和取消仍走原回调。
import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	flashCardActionPrefix       = "flash_" // 快讯卡的按钮都以它开头（feishu_card_event.go 按它分给快讯）
	flashCardActionApprove      = "flash_approve"
	flashCardActionForceApprove = "flash_force_approve"
	flashCardActionReject       = "flash_reject"
	flashCardRetry              = "flash_retry"
	flashRejectOpen             = "flash_reject_open"
	flashRejectCancel           = "flash_reject_cancel"
	flashCardActionUnpublish    = "flash_unpublish"
	flashCardActionEdit         = "flash_edit"   // 换成编辑框
	flashCardActionSave         = "flash_save"   // 编辑框提交：改好并发布
	flashCardActionCancel       = "flash_cancel" // 不改了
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
	name = strings.TrimSpace(name)
	var layout opsLayout
	if (state == opsAwaiting || state == opsRejectForm || state == opsEditing) && job.Draft != nil && !job.retiredOps() {
		layout = flashProofLines(job)
	}
	var title string
	if job.Draft != nil {
		title = job.Draft.Title
	} else if job.Source != nil {
		title = job.Source.Article.Title
	}
	return fitOpsCard("快讯", title, state, layout, func(layout opsLayout) []any {
		return flashCardElements(job, state, now, site, name, title, layout)
	})
}

func flashCardElements(job flashJob, state opsCardState, now time.Time, site, name, title string, layout opsLayout) []any {
	var meta, source, published string
	var text []any
	if d := job.Draft; d != nil {
		source = d.Source.URL
		meta = flashCardSource(d.Source.Name, d.Source.PublishedAt)
		muted := state == opsRejected || state == opsOffline || state == opsClosed
		body := d.Body
		if layout.compact {
			body = []string{strings.Join(body, "\n\n")}
		}
		for _, p := range body {
			text = append(text, opsPlain(p, "normal", muted, 0))
		}
	} else if job.Source != nil {
		src := job.Source.Article
		source = src.URL
		meta = flashCardSource(src.SourceName, src.PublishedAt)
	}
	if source == "" {
		source = job.SourceURL
	}
	// CreateFlash 要求立即公开。读回前还没保存 FlashURL，可以按已落库的官网编号生成。
	if state == opsCardPublished || job.mayBePublicAfterFailure() {
		published = job.FlashURL
		if published == "" && job.FlashID > 0 {
			published = job.flashURL(job.FlashID)
		}
	}
	if state == opsEditing && job.Draft != nil && !job.retiredOps() {
		return []any{flashEditForm(job, site, source, layout)}
	}
	elements := job.appendIntake(opsHero(title, published, meta, "", "8px", text))
	if job.retiredOps() {
		return append(elements, opsNote(retiredOpsMessage))
	}
	version := flashFeedbackVersion(job)
	if job.Group != nil && job.Stage == flashStageSkipped {
		elements = opsLinks(elements, feishucard.SafeURL(job.DuplicateOf), "查看已有稿件", source, "12px")
	}
	if job.Stage == flashStageAwaitingReview || job.Stage == flashStagePublished || job.Stage == flashStageFailed || published != "" {
		var buttons []map[string]any
		if job.Stage == flashStageAwaitingReview && job.Draft != nil {
			edit := flashCardButton("修改", "primary_text", flashCardActionEdit, job)
			edit["size"] = "tiny"
			edit["icon"] = map[string]any{"tag": "standard_icon", "token": "edit_outlined"}
			buttons = append(buttons, edit)
		}
		if version != "" {
			buttons = append(buttons, siteFeedbackBasisButton(opsFlash, job.ID, version))
		}
		elements = opsLinks(elements, published, "打开官网快讯", source, "12px", buttons...)
	}
	switch state {
	case opsAwaiting, opsRejectForm:
		elements = flashCardChecks(elements, job, layout)
		if job.Draft != nil {
			reject := flashCardButton("不发", "default", flashCardActionReject, job)
			reject["size"] = "medium"
			publish := flashReviewPublishButton(job, site)
			switch {
			case job.AutoIntake || state == opsRejectForm:
				if publish != nil {
					elements = append(elements, publish)
				}
				elements = append(elements, opsReasonForm(job.ID, reject, false))
				if state == opsRejectForm {
					elements = append(elements, flashCardButton("返回", "default", flashRejectCancel, job))
				}
			case publish != nil:
				elements = append(elements, opsPair(publish, reject))
			default:
				elements = append(elements, opsWide(reject))
			}
		}
	case opsFailed, opsUncertain, opsUnpublishFailed, opsCheckFailed, opsWriteFailed, opsReadFailed:
		elements = appendFlashFailure(elements, job, state, name)
	default:
		available := job.Draft != nil && job.flashUnpublishAvailable(now)
		if len(elements) > 0 {
			elements = append(elements, map[string]any{"tag": "hr"})
		}
		elements = append(elements, opsNote(flashCardStatus(job, name, available)))
		if available {
			b := flashCardButton("下线", "danger", flashCardActionUnpublish, job)
			b["confirm"] = map[string]any{"title": feishucard.PlainText("下线这条快讯？"), "text": feishucard.PlainText("下线后快讯将从网站隐藏。")}
			elements = append(elements, opsReasonForm(job.ID, b, true))
		}
	}
	if state == opsAwaiting || state == opsCardPublished {
		elements = appendOpsFeedback(elements, opsFlash, job.ID, version, layout.compact)
	}
	if job.Stage != flashStageAwaitingReview {
		elements = appendOpsPause(elements, flashOpsLine, job.ID, job.PausedAt)
	}
	return elements
}

func flashReviewPublishButton(job flashJob, site string) map[string]any {
	var label string
	switch flashApproveBlocked(job, job.Version) {
	case "":
		return opsWide(flashCardPublishButton("发布", flashCardActionApprove, job, site))
	case flashCheckPending:
		label = "检查未完成"
	case flashRiskBlocked:
		b := flashCardButton("强制发布", "danger", flashCardActionForceApprove, job)
		b["confirm"] = map[string]any{
			"title": feishucard.PlainText("无视高风险提示，强制发布快讯？"),
			"text":  feishucard.PlainText("该快讯风险检查判定为高风险。确认强制发布后将直接公开到 " + site + "，相关后果由你自行承担，系统将记录你的实名。"),
		}
		return opsWide(b)
	default:
		return nil
	}
	button := feishucard.Button(label, "default", "medium", nil)
	button["disabled"] = true
	return opsWide(button)
}

func appendFlashFailure(elements []any, job flashJob, state opsCardState, name string) []any {
	retryable := job.cardRetryable()
	msg, trail, label := "", "", "重试"
	switch state {
	case opsUnpublishFailed:
		label, msg = "重试下线", opsUnpublishFailureText(retryable)
		trail = opsRequestText(name, job.UnpublishIntentAt, "下线")
	case opsReadFailed:
		msg = "原稿暂时读不到，请联系管理员处理。"
	case opsWriteFailed:
		msg = flashCardError(job.Error)
		if job.Draft == nil || msg == "" {
			msg = "写稿没成功，请联系管理员处理。"
		}
	case opsCheckFailed:
		label = "重新检查"
		msg = "检查没成功，请联系管理员处理。"
		if retryable {
			msg = "检查没成功，可以点下面重新检查。"
		}
	case opsFailed, opsUncertain:
		if job.ReviewedAt != "" && job.ReviewedBy != publishAutoPublishActor {
			trail = opsRequestText(name, job.ReviewedAt, "发布")
		}
		switch {
		case job.FlashID > 0:
			retryable = retryable && job.FailedStage == flashStagePublishing
			label, msg = "重新核对", flashConfirmationText(job, retryable)
		case state == opsUncertain:
			msg = "官网还没确认发布结果，请先去官网核对是否已经发上去，不要重复发布。"
		default:
			if job.FailedStage == flashStagePublishing {
				label = "重试发布"
			}
			msg = flashCardError(job.Error)
			if msg == "" {
				msg = "没发成，请核对稿件和官网状态。"
			}
		}
	}
	elements = append(elements, opsFailure(state, msg, trail))
	if !retryable {
		return elements
	}
	retry := flashCardButton(label, "primary_filled", flashCardRetry, job)
	if job.failedAfterCreation() || state == opsUnpublishFailed {
		return append(elements, opsWide(retry))
	}
	return append(elements, opsPair(retry, flashCardButton("不发", "default", flashCardActionReject, job)))
}

func flashCardSource(name, publishedAt string) string {
	day := flashDay(publishedAt)
	if name == "" || day == "" {
		return name + day
	}
	return name + "　" + day
}

// 校对记录由 flashWriter.verify 和 flashAvoidHits 将引用和说明写在同一串里。没有说明时只呈现原话。
func flashProofNote(label, item string) string {
	quote, why := item, ""
	if inner, ok := strings.CutPrefix(item, "「"); ok {
		if before, after, ok := strings.Cut(inner, "」："); ok {
			quote, why = before, after
		} else if before, after, ok := strings.Cut(inner, "」（规范的改法："); ok {
			quote, why = before, strings.TrimSuffix(after, "）")
		} else if only, ok := strings.CutSuffix(inner, "」"); ok {
			quote = only
		}
	}
	note := "**" + label + "**　<font color='red'>" + opsText(quote) + "</font>"
	if why != "" {
		note += "<br><font color='grey'>" + opsText(why) + "</font>"
	}
	return note
}

func flashProofLines(job flashJob) opsLayout {
	hints := job.Draft.Hints
	var unsupported, avoid []string
	if c := job.Checks; c != nil && c.Version == job.Version {
		unsupported, avoid = c.Unsupported, c.Avoid
	}
	return opsProofLines(len(hints)+len(unsupported)+len(avoid), func(i int) string {
		if i < len(hints) {
			return "**要核实**　" + opsText(hints[i])
		}
		i -= len(hints)
		if i < len(unsupported) {
			return flashProofNote("对原文没对上", unsupported[i])
		}
		return flashProofNote("不推荐说法", avoid[i-len(unsupported)])
	})
}

func flashCardChecks(elements []any, job flashJob, layout opsLayout) []any {
	if c := job.Checks; job.Draft != nil && c != nil && c.Version == job.Version && c.Risk.Level != riskcheck.LevelPass {
		shown, folded := feishucard.RiskSplit(c.Risk.Items)
		elements = append(elements, map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": flashCardRisk(c.Risk, shown)}})
		if fold := feishucard.RiskFoldWith(folded, opsRiskLine); fold != nil {
			elements = append(elements, fold)
		}
	}
	if job.SpecNote != "" {
		elements = append(elements, opsNote(job.SpecNote))
	}
	if (job.AutoIntake || job.Group != nil) && job.MachineReview == reviewHold {
		elements = append(elements, opsHoldNote(job.MachineReviewReason))
	}
	return layout.proofread(elements, true)
}

// flashCardRisk 风险一行结论，加上首屏那几条已证实的；其余折叠在下面（feishucard.RiskFold，红线 35）。
func flashCardRisk(r riskcheck.Assessment, shown []riskcheck.Item) string {
	head := "**风险检查** " + riskcheck.LevelLabel(r.Level)
	if r.Headline != "" {
		head += "：" + opsText(opsRiskHeadline(r.Headline))
	}
	for _, item := range shown {
		head += "\n- " + opsRiskLine(item)
	}
	return head
}

const flashRecheckStatus = "正在重新核对官网状态"

func flashCardStatus(job flashJob, name string, available bool) string {
	switch job.Stage {
	case flashStageWriting, flashStageQueued:
		return "写稿中"
	case flashStageChecking:
		if feishu.OpenIDSafe(job.PublishAfterCheck) {
			if name == "" {
				return "修改已提交，检查完就发"
			}
			return name + "改好了，检查完就发"
		}
		return "改过了，正在重新检查"
	case flashStagePublishing:
		if job.recheckingPublication() {
			return flashRecheckStatus
		}
		if job.ReviewedBy == publishAutoPublishActor {
			return "正在自动发布到 FoodTalks"
		}
		return opsPublishingText(name, "发布")
	case flashStagePublished:
		if job.AutoPublished {
			return opsPublishedText("", job.PublishedAt, "已自动发布", available, 0)
		}
		action := "发布"
		if job.FlashForced {
			action = "强制发布"
		}
		return opsPublishedText(name, job.PublishedAt, action, available, defaultPublishUnpublishWindowHours)
	case flashStageUnpublishing:
		return name + "正在下线"
	case flashStageOffline:
		text := opsActionText(name, job.UnpublishedAt, "已下线")
		if reason := reasonLabel(job.UnpublishReason); reason != "" {
			text += "，原因是" + reason
		}
		return text
	case flashStageRejected:
		if job.ReviewedBy == publishStaleCleanupActor {
			return staleReviewReason
		}
		if name == "" {
			return opsActionText("", job.ReviewedAt, "已不发")
		}
		return opsActionText(name, job.ReviewedAt, "选了不发")
	case flashStageSkipped:
		return "不写：" + opsDecisionReason(job.SkipReason)
	default:
		return "正在处理快讯"
	}
}

func flashCardButton(label, kind, action string, job flashJob) map[string]any {
	return feishucard.Button(label, kind, "small", map[string]any{"action": action, "flash_id": job.ID, "version": job.Version})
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
func flashEditForm(job flashJob, site, source string, layout opsLayout) map[string]any {
	title := map[string]any{
		"tag": "input", "name": "flash_title", "width": "fill", "required": true,
		"label": feishucard.PlainText("标题"), "label_position": "top",
		"default_value": job.Draft.Title, "max_length": 100,
	}
	body := map[string]any{
		"tag": "input", "name": "flash_body", "width": "fill", "required": true, "input_type": "multiline_text",
		"label": feishucard.PlainText("正文，一行一段"), "label_position": "top",
		"default_value": strings.Join(job.Draft.Body, "\n"), "max_length": 1000,
		"rows": 6, "auto_resize": true, "max_rows": 16,
	}
	save := flashCardPublishButton("改好并发布", flashCardActionSave, job, site)
	save["name"] = fmt.Sprintf("flash_save_%d", job.ID)
	save["form_action_type"] = "submit"
	cancel := flashCardButton("不改了", "default", flashCardActionCancel, job)
	cancel["name"] = fmt.Sprintf("flash_cancel_%d", job.ID)
	fields := opsLinks([]any{title, body}, "", "", source, "")
	fields = flashCardChecks(fields, job, layout)
	buttons := opsColumns("8px", opsColumn("", true, opsWide(save)), opsColumn("", true, opsWide(cancel)))
	return map[string]any{"tag": "form", "name": fmt.Sprintf("flash_form_%d", job.ID), "vertical_spacing": "12px", "elements": append(fields, buttons)}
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
	if readErr != nil || !saved.reviewCardMatches(ev, saved.CardMessageID) || !may(ev, cardTarget{line: opsFlash, site: saved.siteKey(), sentTo: saved.CardChatID, origin: saved.Group}) {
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
			return j.Version == value.Version && j.cardRetryable()
		}, p.restart)
		if err != nil || !changed {
			return reviewCardOutcome{toastType: "error", toastContent: "这条快讯当前不能重试"}, true
		}
		p.Kick(id)
		ok = "正在重试"
		if job.recheckingPublication() {
			ok = flashRecheckStatus
		}
	case flashCardActionUnpublish:
		job, err = p.requestFlashUnpublish(id, value.Version, operatorOpenID, reason)
		ok = "正在下线"
	case flashCardActionApprove:
		job, err = p.approve(id, value.Version, operatorOpenID)
		ok = "正在发到 " + job.siteName()
	case flashCardActionForceApprove:
		job, err = p.forceApprove(id, value.Version, operatorOpenID)
		ok = "正在强制发到 " + job.siteName()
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
