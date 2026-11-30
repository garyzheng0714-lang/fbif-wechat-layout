package main

// contrib_card.go — 客户投稿审核卡（飞书卡片 JSON 2.0，规矩同快讯卡：不用 emoji、通过要二次确认、update_multi）。
// 一篇投稿一张卡，发网站自动运营群（foodTalksAutoOpsChatID），不进文章那张聚合卡。
// 待审核时四个按钮：预览、通过发布、退回修改、不采用；退回、不采用先换成写原因的框（退回必须写，客户会看到）。
// 按钮带 contrib_id、version、batch：版本或批次不是最新的一律不认（换版、重发卡都会让旧卡失效）。

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
)

const (
	contribCardActionApprove    = "contrib_approve"
	contribCardActionReturnForm = "contrib_return_form" // 换成写退回原因的框
	contribCardActionRejectForm = "contrib_reject_form"
	contribCardActionReturn     = "contrib_return" // 框里提交
	contribCardActionReject     = "contrib_reject"
	contribCardActionCancel     = "contrib_cancel"
	contribReasonField          = "contrib_reason"
)

type contribCardActionValue struct {
	Action    string `json:"action"`
	ContribID any    `json:"contrib_id"`
	Version   int    `json:"version"`
	Batch     int    `json:"batch"`
}

func buildContribCard(j contribJob, site, previewURL string) map[string]any {
	return composeContribCard(j, site, previewURL, "")
}

// composeContribCard form 是 contribCardActionReturn / contribCardActionReject 时下面换成写原因的框。
func composeContribCard(j contribJob, site, previewURL, form string) map[string]any {
	var elements []any
	md := func(content string) {
		elements = append(elements, map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": content}})
	}
	plain := func(content string) {
		elements = append(elements, map[string]any{"tag": "div", "text": map[string]any{"tag": "plain_text", "content": content}})
	}
	md("**" + reviewCardSafeText(j.Content.Title, 100) + "**")
	line := "来源：" + reviewCardSafeOrDash(contribSourceName(j), 40)
	if a := strings.TrimSpace(j.Content.Author); a != "" {
		line += "，作者：" + reviewCardSafeText(a, 40)
	}
	line += "，投稿人：" + reviewCardSafeOrDash(j.Member.Name, 40)
	md("<font color='grey'>" + line + "</font>")
	if s := strings.TrimSpace(j.Content.Summary); s != "" {
		plain(reviewCardSafeText(s, 300))
	}
	if j.Risk != nil && j.Risk.Level != "" {
		md(flashCardRisk(*j.Risk))
	}
	if status := contribCardStatus(j, site); status != "" {
		md(status)
	}
	switch {
	case form != "" && j.Stage == contribStageAwaitingReview:
		elements = append(elements, contribReasonForm(j, form))
	default:
		if row := contribCardButtons(j, site, previewURL); row != nil {
			elements = append(elements, row)
		}
	}
	subtitle := contribStageLabel(j.Stage) + " #" + strconv.FormatInt(j.ID, 10)
	if j.Version > 1 {
		subtitle += " 第 " + strconv.Itoa(j.Version) + " 版"
	}
	return contribCardShell(site, subtitle, elements)
}

func contribCardShell(site, subtitle string, elements []any) map[string]any {
	return map[string]any{
		"schema": "2.0",
		"config": map[string]any{"update_multi": true},
		"header": map[string]any{
			"template": "wathet",
			"title":    feishuPlainText(site + " 客户投稿"),
			"subtitle": feishuPlainText(subtitle),
		},
		"body": map[string]any{"elements": elements},
	}
}

// buildContribVoidCard 换了版本或重发了卡，旧卡改成这样（改不动也不要紧：旧卡按钮过不了批次核对）。
func buildContribVoidCard(j contribJob, site string) map[string]any {
	return contribCardShell(site, "已作废 #"+strconv.FormatInt(j.ID, 10), []any{
		map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": "**" + reviewCardSafeText(j.Content.Title, 100) + "**"}},
		map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": "<font color='grey'>这张卡已作废，请用最新那张</font>"}},
	})
}

func contribCardStatus(j contribJob, site string) string {
	who := ""
	if feishuOpenIDSafe(j.ReviewedBy) {
		who = "<at id=" + j.ReviewedBy + "></at> "
	}
	reason := ""
	if r := strings.TrimSpace(j.Reason); r != "" {
		reason = "：" + reviewCardSafeText(r, 200)
	}
	switch j.Stage {
	case contribStageReceived, contribStageStaging:
		return "<font color='grey'>排版、查风险中</font>"
	case contribStagePublishing:
		return "<font color='grey'>" + who + "通过了，正在发到 " + site + "</font>"
	case contribStagePublished:
		line := who + "通过，已发布"
		if link := reviewCardSafeURL(j.ArticleURL); link != "" {
			line += " [在 " + site + " 查看](" + link + ")"
		}
		return line
	case contribStageReturned:
		return "<font color='grey'>" + who + "退回修改" + reason + "</font>"
	case contribStageRejected:
		return "<font color='grey'>" + who + "不采用" + reason + "</font>"
	case contribStageFailed:
		return "<font color='red'>没成：" + reviewCardSafeText(j.Error, 200) + "</font>"
	}
	return ""
}

func contribCardButton(label, kind, action string, j contribJob) map[string]any {
	return map[string]any{
		"tag": "button", "text": feishuPlainText(label), "type": kind, "size": "small", "width": "default",
		"behaviors": []any{map[string]any{"type": "callback", "value": map[string]any{
			"action": action, "contrib_id": j.ID, "version": j.Version, "batch": j.CardBatch,
		}}},
	}
}

func contribCardButtons(j contribJob, site, previewURL string) map[string]any {
	if j.Stage != contribStageAwaitingReview {
		return nil
	}
	var buttons []map[string]any
	if previewURL != "" {
		buttons = append(buttons, map[string]any{
			"tag": "button", "text": feishuPlainText("预览"), "type": "default", "size": "small", "width": "default",
			"behaviors": []any{map[string]any{"type": "open_url", "default_url": previewURL}},
		})
	}
	if j.Risk != nil && j.Risk.Level != publishRiskBlock {
		approve := contribCardButton("通过发布", "primary_filled", contribCardActionApprove, j)
		approve["confirm"] = map[string]any{
			"title": feishuPlainText("发布这篇投稿？"),
			"text":  feishuPlainText("会立刻公开在 " + site + " 上。"),
		}
		buttons = append(buttons, approve)
	}
	buttons = append(buttons,
		contribCardButton("退回修改", "default", contribCardActionReturnForm, j),
		contribCardButton("不采用", "danger", contribCardActionRejectForm, j))
	return reviewBatchInlineButtons(buttons...)
}

// contribReasonForm 写原因的框：退回必须写（客户看得到），不采用可以不写。
func contribReasonForm(j contribJob, action string) map[string]any {
	label, submit := "退回原因（客户会看到）", "确定退回"
	if action == contribCardActionReject {
		label, submit = "不采用的原因（客户会看到，可以不写）", "确定不采用"
	}
	input := map[string]any{
		"tag": "input", "name": contribReasonField, "width": "fill", "required": action == contribCardActionReturn,
		"input_type": "multiline_text", "label": feishuPlainText(label), "label_position": "top",
		"max_length": 500, "rows": 3, "auto_resize": true, "max_rows": 8,
	}
	ok := contribCardButton(submit, "primary_filled", action, j)
	ok["name"] = fmt.Sprintf("contrib_ok_%d", j.ID)
	ok["form_action_type"] = "submit"
	cancel := contribCardButton("取消", "default", contribCardActionCancel, j)
	cancel["name"] = fmt.Sprintf("contrib_cancel_%d", j.ID)
	return map[string]any{
		"tag": "form", "name": fmt.Sprintf("contrib_form_%d", j.ID),
		"elements": []any{input, reviewBatchInlineButtons(ok, cancel)},
	}
}

// cardAction 投稿卡上的按钮；不是投稿的回 handled=false。
func (p *contribPipeline) cardAction(operatorOpenID, chatID string, rawValue json.RawMessage, formValue map[string]any) (reviewCardOutcome, bool) {
	var value contribCardActionValue
	if len(rawValue) == 0 || json.Unmarshal(rawValue, &value) != nil || !strings.HasPrefix(value.Action, "contrib_") {
		return reviewCardOutcome{}, false
	}
	id := coerceFeishuJobID(value.ContribID)
	if id <= 0 {
		return reviewCardOutcome{toastType: "error", toastContent: "按钮数据不完整，找不到是哪篇投稿"}, true
	}
	job, err := p.store.byID(id)
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}, true
	}
	if !p.actionAllowed(operatorOpenID, chatID, job) {
		return reviewCardOutcome{toastType: "error", toastContent: "你没有投稿审核权限：请在发这张卡的群里操作，或联系管理员把你加进审核人名单"}, true
	}
	stale := contribDecisionBlocked(job, value.Version, value.Batch)
	var ok string
	switch value.Action {
	case contribCardActionReturnForm, contribCardActionRejectForm:
		if stale != "" {
			return reviewCardOutcome{toastType: "info", toastContent: stale, card: p.card(job)}, true
		}
		form := contribCardActionReturn
		if value.Action == contribCardActionRejectForm {
			form = contribCardActionReject
		}
		return reviewCardOutcome{toastType: "info", toastContent: "写好原因点确定",
			card: composeContribCard(job, p.siteName, contribPreviewURL(job.ID, job.Version), form)}, true
	case contribCardActionCancel:
		return reviewCardOutcome{toastType: "info", toastContent: "没动", card: p.card(job)}, true
	case contribCardActionApprove:
		job, err = p.approve(id, value.Version, value.Batch, operatorOpenID)
		ok = "通过了，正在发到 " + p.siteName
	case contribCardActionReturn:
		reason, _ := formValue[contribReasonField].(string)
		job, err = p.decide(id, value.Version, value.Batch, contribStageReturned, reason, operatorOpenID)
		ok = "退回了，客户会看到原因"
	case contribCardActionReject:
		reason, _ := formValue[contribReasonField].(string)
		job, err = p.decide(id, value.Version, value.Batch, contribStageRejected, reason, operatorOpenID)
		ok = "不采用"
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

// actionAllowed 审核人名单里的人，或开了群成员模式时发这张卡的那个群里的人。
func (p *contribPipeline) actionAllowed(operatorOpenID, chatID string, j contribJob) bool {
	if feishuReviewerAllowed(operatorOpenID) {
		return true
	}
	if !feishuReviewerChatModeEnabled() || !feishuOpenIDSafe(strings.TrimSpace(operatorOpenID)) {
		return false
	}
	return chatID != "" && chatID == j.CardChatID
}

// contribPreviewSig 预览签名绑投稿编号和版本：换了版本，旧卡上的预览地址就打不开（框架方案 6.3）。
func contribPreviewSig(id int64, version int) string {
	secret := strings.TrimSpace(os.Getenv("AUTH_SESSION_SECRET"))
	if secret == "" {
		return ""
	}
	derived := sha256.Sum256(append([]byte("fbif-contrib-preview\x00"), []byte(secret)...))
	mac := hmac.New(sha256.New, derived[:])
	mac.Write([]byte("contrib-preview:" + strconv.FormatInt(id, 10) + ":" + strconv.Itoa(version)))
	return hex.EncodeToString(mac.Sum(nil))
}

func contribPreviewURL(id int64, version int) string {
	sig := contribPreviewSig(id, version)
	if sig == "" {
		return ""
	}
	return publishPreviewBaseURL() + "/preview/contrib/" + strconv.FormatInt(id, 10) + "?v=" + strconv.Itoa(version) + "&t=" + sig
}
