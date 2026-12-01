package main

// contrib_card.go — 客户投稿审核卡（飞书卡片 JSON 2.0：不用 emoji、审核通过要二次确认、update_multi）。
// 一篇投稿一张卡，发网站自动运营群（foodTalksAutoOpsChatID），不进文章那张聚合卡。
// 2026-12-01 用户嫌不好看，照审核人要干的事重排（看出谁投的什么、能不能发，点开看全文，再通过或拒绝）：
//
//	头部      站点 客户投稿，后面是状态标签、第二次起标第几次提交，副标题是投稿公司和投稿人
//	稿件      左边封面（按列表的比例裁），右边标题（点开看预览）、摘要、类型
//	之前拒绝  第二次起才有：之前每次拒绝的原因
//	风险      带底色的一块：通过（绿）、要人核对（橙）、不能发（红），下面几条短句，其余待核折叠
//	按钮      审核通过（主按钮）、拒绝
//
// 拒绝先换成写原因的框，必须写：原因推回投稿站，投稿人照着改完再交，新版发一张新卡（用户 2026-12-01）。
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
	contribCardActionReturnForm = "contrib_return_form" // 拒绝：换成写原因的框
	contribCardActionReturn     = "contrib_return"      // 框里提交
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
	return composeContribCard(j, site, previewURL, false)
}

// composeContribCard reasonForm 时按钮换成写拒绝原因的框。
func composeContribCard(j contribJob, site, previewURL string, reasonForm bool) map[string]any {
	elements := []any{contribCardHero(j, previewURL)}
	if j.Stage == contribStageAwaitingReview {
		if earlier := contribCardEarlierReturns(j); earlier != nil {
			elements = append(elements, earlier)
		}
		elements = append(elements, contribCardRisk(j))
		if reasonForm {
			elements = append(elements, contribReasonForm(j))
		} else {
			elements = append(elements, contribCardButtons(j, site))
		}
	} else if status := contribCardStatus(j, site); status != "" {
		elements = append(elements, map[string]any{"tag": "markdown", "content": status})
	}
	tag, color := contribCardStageTag(j.Stage)
	return contribCardShell(site, j, "wathet", tag, color, elements)
}

func contribCardShell(site string, j contribJob, template, tag, color string, elements []any) map[string]any {
	header := map[string]any{
		"template": template,
		"title":    feishuPlainText(site + " 客户投稿"),
	}
	who := strings.TrimSpace(reviewCardSafeText(j.Member.Company, 40) + " " + reviewCardSafeText(j.Member.Name, 20))
	if who != "" {
		header["subtitle"] = feishuPlainText(who)
	}
	tags := []any{contribCardTag(tag, color)}
	if j.Version > 1 {
		tags = append(tags, contribCardTag("第 "+strconv.Itoa(j.Version)+" 次提交", "blue"))
	}
	header["text_tag_list"] = tags
	return map[string]any{
		"schema": "2.0",
		"config": map[string]any{"update_multi": true},
		"header": header,
		"body": map[string]any{
			"direction": "vertical", "padding": "12px 12px 16px 12px", "vertical_spacing": "12px", "elements": elements,
		},
	}
}

func contribCardTag(text, color string) map[string]any {
	return map[string]any{"tag": "text_tag", "text": feishuPlainText(text), "color": color}
}

func contribCardStageTag(stage string) (string, string) {
	switch stage {
	case contribStageAwaitingReview:
		return "待审核", "yellow"
	case contribStagePublishing:
		return "发布中", "blue"
	case contribStagePublished:
		return "已发布", "green"
	case contribStageReturned:
		return "已拒绝", "neutral"
	case contribStageFailed:
		return "没成", "red"
	}
	return "处理中", "neutral"
}

// buildContribVoidCard 换了版本或重发了卡，旧卡改成这样（改不动也不要紧：旧卡按钮过不了批次核对）。
func buildContribVoidCard(j contribJob, site string) map[string]any {
	return contribCardShell(site, j, "grey", "已作废", "neutral", []any{
		map[string]any{"tag": "markdown", "content": "**" + reviewCardSafeText(j.Content.Title, 100) + "**"},
		map[string]any{"tag": "markdown", "content": "<font color='grey'>这张卡已作废，请用最新那张</font>"},
	})
}

// contribSubtypeLabels 投稿类型（投稿系统 internal/blocks.Subtypes）在卡上的短叫法。
var contribSubtypeLabels = map[string]string{
	"industry_trend": "行业趋势",
	"exclusive":      "独家报道",
	"hot_take":       "热点解读",
	"deep_dive":      "深度观察",
	"other":          "其他",
}

// contribCardHero 稿件：左边封面，右边标题、摘要、类型；署名、来源和投稿人、投稿公司不一样时才写出来。
func contribCardHero(j contribJob, previewURL string) map[string]any {
	title := "**" + reviewCardSafeOrDash(j.Content.Title, 100) + "**"
	if link := contribCardTitleURL(j, previewURL); link != "" {
		title = "**[" + reviewCardSafeOrDash(j.Content.Title, 100) + "](" + link + ")**"
	}
	text := []any{map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": title, "lines": 2}}}
	if s := strings.TrimSpace(contribSummary(j)); s != "" {
		text = append(text, map[string]any{"tag": "div", "text": map[string]any{
			"tag": "plain_text", "content": reviewCardSafeText(s, 200), "text_color": "grey", "lines": 2,
		}})
	}
	var meta []string
	if label := contribSubtypeLabels[j.Content.Subtype]; label != "" {
		meta = append(meta, "<text_tag color='blue'>"+label+"</text_tag>")
	}
	if src := strings.TrimSpace(j.Content.SourceName); src != "" && src != strings.TrimSpace(j.Member.Company) {
		meta = append(meta, "<font color='grey'>来源 "+reviewCardSafeText(src, 40)+"</font>")
	}
	if a := strings.TrimSpace(j.Content.Author); a != "" && a != strings.TrimSpace(j.Member.Name) {
		meta = append(meta, "<font color='grey'>署名 "+reviewCardSafeText(a, 40)+"</font>")
	}
	if len(meta) > 0 {
		text = append(text, map[string]any{"tag": "markdown", "content": strings.Join(meta, "　")})
	}
	textColumn := map[string]any{
		"tag": "column", "width": "weighted", "weight": 4, "direction": "vertical", "vertical_align": "top",
		"vertical_spacing": "6px", "elements": text,
	}
	columns := []any{textColumn}
	if key := strings.TrimSpace(j.CardCover.Key); key != "" {
		columns = []any{map[string]any{
			"tag": "column", "width": "weighted", "weight": 1, "vertical_align": "top", "elements": []any{map[string]any{
				"tag": "img", "img_key": key, "alt": feishuPlainText("封面"), "scale_type": "fit_horizontal",
				"corner_radius": "6px", "preview": true,
			}},
		}, textColumn}
	}
	return map[string]any{"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "12px", "columns": columns}
}

// contribCardTitleURL 待审核、发布中点标题看预览，发布了看 FoodTalks 上的文章。
func contribCardTitleURL(j contribJob, previewURL string) string {
	switch j.Stage {
	case contribStageAwaitingReview, contribStagePublishing:
		return reviewCardSafeURL(previewURL)
	case contribStagePublished:
		return reviewCardSafeURL(j.ArticleURL)
	}
	return ""
}

// contribCardEarlierReturns 第二次起提交的卡：之前每次拒绝的原因，审核人对着看改了没有。
func contribCardEarlierReturns(j contribJob) map[string]any {
	var lines []string
	for _, r := range j.Returns {
		if r.Version < j.Version {
			lines = append(lines, fmt.Sprintf("第 %d 次：", r.Version)+reviewCardSafeText(r.Reason, 300))
		}
	}
	if len(lines) == 0 {
		return nil
	}
	return contribCardBlock("grey", []any{
		map[string]any{"tag": "markdown", "content": "**之前拒绝的原因**"},
		map[string]any{"tag": "markdown", "content": strings.Join(lines, "\n")},
	})
}

// contribCardBlock 一块带底色的区域（拒绝原因、风险结论）。
func contribCardBlock(color string, elements []any) map[string]any {
	return map[string]any{
		"tag": "column_set", "flex_mode": "none",
		"columns": []any{map[string]any{
			"tag": "column", "width": "weighted", "weight": 1, "background_style": color + "-50",
			"padding": "10px 12px 10px 12px", "vertical_spacing": "4px", "elements": elements,
		}},
	}
}

// contribCardRisk 风险结论一块底色：通过、要人核对、不能发三档。下面最多 3 条已证实的问题，
// 没有就放检查的一句话结论；其余（待核、第 4 条起）折叠在这一块里（红线 35）。
func contribCardRisk(j contribJob) map[string]any {
	var r publishRiskAssessment
	if j.Risk != nil {
		r = *j.Risk
	}
	label, color := "风险检查没做完", "red"
	switch {
	case j.Risk == nil:
	case publishRiskHasSystemFailure(r.Items):
		color = "orange"
	case r.Level == publishRiskPass:
		label, color = "风险检查通过", "green"
	case r.Level == publishRiskWarning:
		label, color = "要人核对", "orange"
	case r.Level == publishRiskBlock:
		label, color = "不能发", "red"
	}
	elements := []any{map[string]any{"tag": "markdown", "content": "**<font color='" + color + "'>" + label + "</font>**"}}
	confirmed, deferred := splitPublishRiskItems(r.Items)
	shown := confirmed[:min(len(confirmed), 3)]
	var lines []string
	for _, item := range shown {
		lines = append(lines, "- "+reviewCardSafeText(firstNonEmpty(item.Reason, item.Evidence), 100))
	}
	if len(lines) == 0 && r.Level != publishRiskPass && strings.TrimSpace(r.Headline) != "" {
		lines = append(lines, reviewCardSafeText(r.Headline, 100))
	}
	if len(lines) > 0 {
		elements = append(elements, map[string]any{"tag": "markdown", "content": strings.Join(lines, "\n")})
	}
	rest := append(append([]publishRiskItem{}, confirmed[len(shown):min(len(confirmed), 10)]...), deferred[:min(len(deferred), 6)]...)
	if len(rest) > 0 {
		items := make([]string, 0, len(rest))
		for _, item := range rest {
			items = append(items, "- "+publishRiskCategoryLabel(item.Category)+"："+reviewCardSafeText(firstNonEmpty(item.Reason, item.Evidence), 160))
		}
		elements = append(elements, map[string]any{
			"tag": "collapsible_panel", "expanded": false,
			"header": map[string]any{
				"title":               map[string]any{"tag": "markdown", "content": fmt.Sprintf("<font color='grey'>另有 %d 条待核</font>", len(rest))},
				"width":               "auto_when_fold",
				"icon":                map[string]any{"tag": "standard_icon", "token": "down-small-ccm_outlined", "color": "grey"},
				"icon_position":       "follow_text",
				"icon_expanded_angle": -180,
			},
			"elements": []any{map[string]any{"tag": "markdown", "content": strings.Join(items, "\n")}},
		})
	}
	return contribCardBlock(color, elements)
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
		return "<font color='grey'>" + who + "发布了，正在发到 " + site + "</font>"
	case contribStagePublished:
		line := who + "发布了"
		if link := reviewCardSafeURL(j.ArticleURL); link != "" {
			line += " [在 " + site + " 查看](" + link + ")"
		}
		return line
	case contribStageReturned:
		return "<font color='grey'>" + who + "拒绝了" + reason + "</font>"
	case contribStageFailed:
		return "<font color='red'>没成：" + reviewCardSafeText(j.Error, 200) + "</font>"
	}
	return ""
}

func contribCardButton(label, kind, action string, j contribJob) map[string]any {
	return map[string]any{
		"tag": "button", "text": feishuPlainText(label), "type": kind, "size": "medium", "width": "default",
		"behaviors": []any{map[string]any{"type": "callback", "value": map[string]any{
			"action": action, "contrib_id": j.ID, "version": j.Version, "batch": j.CardBatch,
		}}},
	}
}

// contribCardButtons 审核通过是主按钮（风险判了不能发就没有），拒绝是次要的。
func contribCardButtons(j contribJob, site string) map[string]any {
	var buttons []map[string]any
	if j.Risk != nil && j.Risk.Level != publishRiskBlock {
		approve := contribCardButton("审核通过", "primary_filled", contribCardActionApprove, j)
		approve["confirm"] = map[string]any{
			"title": feishuPlainText("审核通过这篇投稿？"),
			"text":  feishuPlainText("通过后会公开在 " + site + " 上。"),
		}
		buttons = append(buttons, approve)
	}
	buttons = append(buttons, contribCardButton("拒绝", "default", contribCardActionReturnForm, j))
	return reviewBatchInlineButtons(buttons...)
}

// contribReasonForm 写拒绝原因的框，必须写：投稿人在投稿站看到，照着改完再交。
func contribReasonForm(j contribJob) map[string]any {
	input := map[string]any{
		"tag": "input", "name": contribReasonField, "width": "fill", "required": true,
		"input_type": "multiline_text", "label": feishuPlainText("拒绝原因（投稿人会看到）"), "label_position": "top",
		"max_length": 500, "rows": 3, "auto_resize": true, "max_rows": 8,
	}
	ok := contribCardButton("确定拒绝", "primary_filled", contribCardActionReturn, j)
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
	// 点的不是这一篇现在那张卡（上一版、换群前那张）：只回提示，不把现在的卡画到那条旧消息上。
	if value.Version != job.Version || value.Batch != job.CardBatch {
		return reviewCardOutcome{toastType: "error", toastContent: "卡片不是最新的，请用最新那张"}, true
	}
	stale := contribDecisionBlocked(job, value.Version, value.Batch)
	var ok string
	switch value.Action {
	case contribCardActionReturnForm:
		if stale != "" {
			return reviewCardOutcome{toastType: "info", toastContent: stale, card: p.card(job)}, true
		}
		return reviewCardOutcome{toastType: "info", toastContent: "写好拒绝原因点确定",
			card: composeContribCard(job, p.siteName, contribPreviewURL(job.ID, job.Version), true)}, true
	case contribCardActionCancel:
		return reviewCardOutcome{toastType: "info", toastContent: "没动", card: p.card(job)}, true
	case contribCardActionApprove:
		job, err = p.approve(id, value.Version, value.Batch, operatorOpenID)
		ok = "正在发到 " + p.siteName
	case contribCardActionReturn:
		reason, _ := formValue[contribReasonField].(string)
		job, err = p.returnForRevision(id, value.Version, value.Batch, reason, operatorOpenID)
		ok = "拒绝了，投稿人会看到原因"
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
