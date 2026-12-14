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
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

const (
	flashCardActionApprove   = "flash_approve"
	flashCardActionReject    = "flash_reject"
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

// site 是发到哪（FoodTalks 测试站 / FoodTalks），卡上的标题、确认框、状态都照它说。
// reviewCardFingerprint 卡片的指纹：同一篇、同一个样子算出来一样，改了卡片样子就不一样。快讯、客户投稿重启时
// 拿它比群里那张卡（任务上的 CardHash），不一样就原位换新。
func reviewCardFingerprint(card map[string]any) string {
	raw, err := json.Marshal(card)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

func buildFlashCard(job flashJob, now time.Time, site string) map[string]any {
	card := composeFlashCard(job, false, site, false)
	if feishuCardElementCount(card) > feishuCardElementLimit {
		card = composeFlashCard(job, false, site, true)
	}
	return card
}

func buildFlashEditCard(job flashJob, site string) map[string]any {
	return composeFlashCard(job, true, site, false)
}

func composeFlashCard(job flashJob, editing bool, site string, compact bool) map[string]any {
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
			title += " " + reviewCardSafeText(job.Source.Article.Title, 80)
		}
		md("**" + title + "**")
	case editing:
		elements = append(elements, flashEditForm(job, site))
	default:
		md("**" + reviewCardSafeText(draft.Title, 100) + "**")
		for _, p := range draft.Body {
			plain(p)
		}
		src := draft.Source
		line := "来源：" + reviewCardSafeOrDash(src.Name, 40)
		if src.Title != "" {
			label := "《" + reviewCardSafeText(src.Title, 80) + "》"
			if link := reviewCardSafeURL(src.URL); link != "" {
				label = "[" + label + "](" + link + ")"
			}
			line += " " + label
		}
		if src.PublishedAt != "" {
			line += " " + reviewCardSafeText(src.PublishedAt, 20)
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
			if c.Risk.Level != publishRiskPass {
				md(flashCardRisk(c.Risk))
			}
		}
	}
	if job.SpecNote != "" {
		grey(reviewCardSafeText(job.SpecNote, 160))
	}
	if job.AutoIntake && job.Stage == flashStageAwaitingReview && job.MachineReview == reviewHold {
		plain("等人看：" + job.MachineReviewReason)
	}
	if status := flashCardStatus(job, site); status != "" {
		md(status)
	}
	if !editing {
		if row := flashCardButtons(job, site); row != nil {
			elements = append(elements, row)
		}
	}
	if !editing && job.AutoIntake && job.Stage == flashStageAwaitingReview {
		elements = append(elements, opsReasonForm(job.ID, flashCardButton("不发", "default", flashCardActionReject, job), false))
	}
	if !editing {
		if version := flashFeedbackVersion(job); version != "" {
			elements = append(elements, siteFeedbackCardElements(opsFlash, job.ID, version, compact)...)
		}
	}
	elements = appendOpsPause(elements, opsFlash, job.ID, job.PausedAt)
	subtitle := flashStageLabel(job.Stage) + " #" + strconv.FormatInt(job.ID, 10)
	if job.Version > 1 {
		subtitle += " 第 " + strconv.Itoa(job.Version) + " 版"
	}
	return map[string]any{
		"schema": "2.0",
		"config": map[string]any{"update_multi": true},
		"header": map[string]any{
			"template": "wathet",
			"title":    feishuPlainText(site + " 快讯"),
			"subtitle": feishuPlainText(subtitle),
		},
		"body": map[string]any{"elements": elements},
	}
}

func flashCardList(items []string) string {
	lines := make([]string, 0, len(items))
	for _, item := range items {
		lines = append(lines, "- "+reviewCardSafeText(item, 200))
	}
	return strings.Join(lines, "\n")
}

// flashCardRisk 风险一行结论，加上证实了的几条（口径只用 splitPublishRiskItems，红线 35）。
func flashCardRisk(r publishRiskAssessment) string {
	head := "**风险检查** " + publishRiskLevelLabel(r.Level)
	if r.Headline != "" {
		head += "：" + reviewCardSafeText(r.Headline, 100)
	}
	confirmed, deferred := splitPublishRiskItems(r.Items)
	var lines []string
	for i, item := range confirmed {
		if i == 3 {
			break
		}
		lines = append(lines, "- "+publishRiskCategoryLabel(item.Category)+"："+reviewCardSafeText(firstNonEmpty(item.Reason, item.Evidence), 160))
	}
	if len(deferred) > 0 {
		lines = append(lines, fmt.Sprintf("- 另有 %d 条待核，见风险检查记录", len(deferred)))
	}
	if len(lines) == 0 {
		return head
	}
	return head + "\n" + strings.Join(lines, "\n")
}

func flashCardStatus(job flashJob, site string) string {
	who := ""
	if feishuOpenIDSafe(job.ReviewedBy) {
		who = "<at id=" + job.ReviewedBy + "></at> "
	}
	switch job.Stage {
	case flashStageWriting, flashStageQueued:
		return "<font color='grey'>写稿中</font>"
	case flashStageChecking:
		if feishuOpenIDSafe(job.PublishAfterCheck) {
			return "<font color='grey'><at id=" + job.PublishAfterCheck + "></at> 改好了，检查完就发</font>"
		}
		return "<font color='grey'>改过了，正在重新检查</font>"
	case flashStagePublishing:
		return "<font color='grey'>" + who + "发布了，正在发到 " + site + "</font>"
	case flashStagePublished:
		line := who + "发布了"
		if job.AutoPublished {
			line = "已自动发布"
		}
		if link := reviewCardSafeURL(job.FlashURL); link != "" {
			line += " [在 " + site + " 查看](" + link + ")"
		}
		return line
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
		return "<font color='grey'>不写：" + reviewCardSafeText(job.SkipReason, 120) + "</font>"
	case flashStageFailed:
		return "<font color='red'>没发成：" + reviewCardSafeText(job.Error, 160) + "</font>"
	}
	return ""
}

func flashCardButton(label, kind, action string, job flashJob) map[string]any {
	return map[string]any{
		"tag": "button", "text": feishuPlainText(label), "type": kind, "size": "small", "width": "default",
		"behaviors": []any{map[string]any{"type": "callback", "value": map[string]any{
			"action": action, "flash_id": job.ID, "version": job.Version,
		}}},
	}
}

func flashCardButtons(job flashJob, site string) map[string]any {
	if job.Draft == nil {
		return nil
	}
	switch job.Stage {
	case flashStageAwaitingReview:
		var buttons []map[string]any
		if flashApproveBlocked(job, job.Version) == "" {
			buttons = append(buttons, flashCardPublishButton("发布", flashCardActionApprove, job, site))
		}
		if !job.AutoIntake {
			buttons = append(buttons, flashCardButton("不发", "default", flashCardActionReject, job))
		}
		buttons = append(buttons, flashCardButton("修改", "text", flashCardActionEdit, job))
		return reviewBatchInlineButtons(buttons...)
	case flashStagePublished:
		if job.AutoPublished {
			b := flashCardButton("下线", "danger", flashCardActionUnpublish, job)
			b["confirm"] = map[string]any{"title": feishuPlainText("下线这条快讯？"), "text": feishuPlainText("下线后快讯将从网站隐藏。")}
			return opsReasonForm(job.ID, b, true)
		}
	case flashStageFailed:
		if job.AutoPublished {
			return nil
		}
		return reviewBatchInlineButtons(flashCardButton("不发", "default", flashCardActionReject, job))
	}
	return nil
}

// flashCardPublishButton 会立刻公开的按钮（发布、改好并发布）都要再确认一次。
func flashCardPublishButton(label, action string, job flashJob, site string) map[string]any {
	b := flashCardButton(label, "primary_filled", action, job)
	b["confirm"] = map[string]any{
		"title": feishuPlainText("发布这条快讯？"),
		"text":  feishuPlainText("会公开在 " + site + " 上。"),
	}
	return b
}

// flashEditForm 编辑框：标题一行、正文一段一行，点改好并发布后版本加一、重新查，查完能发就直接发。
func flashEditForm(job flashJob, site string) map[string]any {
	title := map[string]any{
		"tag": "input", "name": "flash_title", "width": "fill", "required": true,
		"label": feishuPlainText("标题"), "label_position": "top",
		"default_value": job.Draft.Title, "max_length": 100,
	}
	body := map[string]any{
		"tag": "input", "name": "flash_body", "width": "fill", "required": true, "input_type": "multiline_text",
		"label": feishuPlainText("正文，一行一段"), "label_position": "top",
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
		"elements": []any{title, body, reviewBatchInlineButtons(save, cancel)},
	}
}

// flashCardSender 用审核卡那个飞书应用往快讯审核群发卡。
type flashCardSender struct {
	chat     string
	notifier func() (*feishuNotifier, error)
}

func (s flashCardSender) chatID() string { return s.chat }

func (s flashCardSender) send(ctx context.Context, card map[string]any) (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.sendCardWithID(ctx, card)
}

func (s flashCardSender) update(ctx context.Context, messageID string, card map[string]any) error {
	n, err := s.notifier()
	if err != nil {
		return err
	}
	return n.updateCard(ctx, messageID, card)
}

// appID 现在往这个群发卡的飞书应用（img_key 跟着应用走）。
func (s flashCardSender) appID() (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.appID, nil
}

// uploadImage 把一张图传到发卡的飞书应用，回卡片 img 用的 img_key。
func (s flashCardSender) uploadImage(ctx context.Context, data []byte) (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.uploadImageBytes(ctx, "cover.jpg", data)
}

// cardAction 快讯卡上的按钮；不是快讯的按钮回 handled=false，交给文章审核卡。
func (p *flashPipeline) cardAction(operatorOpenID, chatID string, rawValue json.RawMessage, formValue map[string]any) (reviewCardOutcome, bool) {
	var value flashCardActionValue
	if len(rawValue) == 0 || json.Unmarshal(rawValue, &value) != nil || !strings.HasPrefix(value.Action, "flash_") {
		return reviewCardOutcome{}, false
	}
	id := coerceFeishuJobID(value.FlashID)
	if id <= 0 {
		return reviewCardOutcome{toastType: "error", toastContent: "按钮数据不完整，找不到是哪条快讯"}, true
	}
	saved, readErr := p.store.byID(id)
	if readErr != nil || !opsReviewAllowed(saved.siteKey(), operatorOpenID, chatID, saved.CardChatID) {
		return reviewCardOutcome{toastType: "error", toastContent: "你没有快讯审核权限：请在快讯审核群里操作，或联系管理员把你加进审核人名单"}, true
	}
	var (
		job flashJob
		err error
		ok  string
	)
	reason, _ := feishuFormText(formValue, opsReasonField(id))
	switch value.Action {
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
		job, err = p.store.byID(id)
		if err == nil && (job.Stage != flashStageAwaitingReview || job.Version != value.Version || job.Draft == nil) {
			return reviewCardOutcome{toastType: "info", toastContent: "卡片不是最新的", card: p.card(job)}, true
		}
		if err == nil {
			return reviewCardOutcome{toastType: "info", toastContent: "改好后点改好并发布", card: buildFlashEditCard(job, job.siteName())}, true
		}
	case flashCardActionCancel:
		job, err = p.store.byID(id)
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
