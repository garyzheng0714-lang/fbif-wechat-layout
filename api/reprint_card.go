package main

import (
	"fmt"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 转载独立出卡。操作依据与普通文章共用，卡面不走多篇聚合和分发区。
func buildReprintCard(j publishJob, state opsCardState) map[string]any {
	return renderReprintCard(j, state, time.Now(), "")
}

func (j publishJob) reprintCardActor() string {
	switch j.PublicationAction {
	case publishPublicationActionUnpublish:
		if j.PublicationActor == "" {
			return j.UnpublishedBy
		}
		return j.PublicationActor
	case publishPublicationActionRepublish:
		return j.PublicationActor
	}
	return j.ReviewedBy
}

func (p *publishPipeline) reprintCard(j publishJob, state opsCardState) map[string]any {
	name := p.opsMembers.name(j.cardTarget().sentTo, j.reprintCardActor())
	return renderReprintCard(j, state, pipelineNow(p), name)
}

func renderReprintCard(j publishJob, state opsCardState, now time.Time, name string) map[string]any {
	name = strings.TrimSpace(name)
	if name == "" && j.ReviewedBy != "" && j.reprintCardActor() == j.ReviewedBy && j.ReviewedBy != publishAutoPublishActor {
		name = strings.TrimSpace(j.ReviewedByName)
	}
	card := composeReprintCard(j, state, now, name, false)
	if feishucard.ElementCount(card) > feishucard.ElementLimit {
		card = composeReprintCard(j, state, now, name, true)
	}
	return card
}

func composeReprintCard(j publishJob, state opsCardState, now time.Time, name string, compact bool) map[string]any {
	title := j.Title
	if title == "" {
		title = "转载稿"
	}
	var text []any
	if j.Summary != "" {
		text = append(text, opsPlain(j.Summary, "normal", true, 2))
	}
	cover := strings.TrimSpace(j.ReviewThumbImgKey)
	if cover == "" {
		cover = strings.TrimSpace(j.ReviewCoverImgKey)
	}
	article := ""
	if state == opsCardPublished {
		article = j.ArticleURL
	}
	elements := []any{opsHero(title, article, j.SourceName, cover, "4px", text)}
	if j.retiredOps() {
		return opsCard("转载", title, state, append(elements, opsNote(retiredOpsMessage)))
	}
	version := reprintFeedbackVersion(j)
	switch state {
	case opsAwaiting, opsRejectForm, opsCardPublished, opsFailed, opsUncertain:
		var buttons []map[string]any
		if update := reviewCardUpdateLatestButton(j); update != nil {
			delete(update, reviewCardIconField)
			update["type"], update["size"] = "primary_text", "tiny"
			buttons = append(buttons, update)
		}
		if version != "" {
			buttons = append(buttons, siteFeedbackBasisButton(opsReprint, j.ID, version))
		}
		destination, label := publishPreviewURL(j.ID), "预览成稿"
		if article != "" {
			destination, label = article, "打开官网文章"
		}
		elements = opsLinks(elements, destination, label, j.SourceURL, "8px", buttons...)
	}
	if status := reviewCardUpdateLatestStatus(j); status != nil {
		elements = append(elements, status)
	}
	switch state {
	case opsAwaiting, opsRejectForm:
		elements = reprintChecks(elements, j, state, compact)
		if state == opsRejectForm {
			elements = append(elements, reprintReasonForm(j))
		} else {
			publish, _ := reviewBatchAwaitingActionButton(j)
			delete(publish, reviewCardIconField)
			elements = append(elements, opsPair(publish, reprintCardButton(j, "不发", opsRejectOpen)))
		}
	case opsFailed, opsUncertain:
		elements = append(elements, opsFailure(state, reprintFailureText(j), reprintFailureTrail(j, name)))
		if reprintCardRetryable(j) {
			retry := reprintCardButton(j, "重试发布", opsRetry)
			retry["type"] = "primary_filled"
			elements = append(elements, opsWide(retry))
		}
	default:
		elements = append(elements, map[string]any{"tag": "hr"})
		elements = appendReprintStatus(elements, j, state, now, name)
	}
	if state == opsAwaiting || state == opsCardPublished {
		elements = appendOpsFeedback(elements, opsReprint, j.ID, version, compact)
	}
	if j.Stage != publishStageAwaitingReview {
		elements = appendOpsPause(elements, reprintOpsLine, j.ID, j.PausedAt)
	}
	return opsCard("转载", title, state, elements)
}

func reprintChecks(elements []any, j publishJob, state opsCardState, compact bool) []any {
	if (j.AutoIntake || j.ReviewEnteredAt != "") && j.MachineReview == reviewHold &&
		(j.CrossDuplicate == nil || j.MachineReviewReason != j.CrossDuplicate.reason()) {
		elements = append(elements, opsHoldNote(j.MachineReviewReason))
	}
	if j.CrossDuplicate != nil {
		elements = append(elements, opsDuplicateNote(*j.CrossDuplicate))
	}
	if j.SiteDuplicateNewsID > 0 {
		url := feishucard.SafeURL(fmt.Sprintf("%s/news/%d", publishJobFrontURL(j), j.SiteDuplicateNewsID))
		elements = append(elements, opsMarkdown("<font color='red'>站上已有同名已发布文章</font>　[查看原稿]("+url+")"))
	}
	shown, folded := feishucard.RiskSplit(j.RiskItems)
	if len(shown) > 0 || j.RiskLevel == riskcheck.LevelBlock || riskcheck.HasSystemFailure(j.RiskItems) {
		if headline := reviewCardRiskHeadlineBlock(j); headline != nil {
			elements = append(elements, headline)
		}
	}
	if fold := feishucard.RiskFoldWith(folded, opsRiskLine); fold != nil {
		elements = append(elements, fold)
	}
	var notes []string
	for _, f := range j.ProofreadReminder.Findings {
		notes = append(notes, fmt.Sprintf("<font color='red'>%s</font> → **%s**<br><font color='grey'>原文：%s</font>", opsText(f.Wrong), opsText(f.Correct), opsText(f.Evidence)))
	}
	return opsProofread(elements, notes, state == opsAwaiting, compact)
}

func reprintReasonForm(j publishJob) map[string]any {
	category := opsReasonSelect(j.ID, "原因分类（可不选）", false)
	note := map[string]any{
		"tag": "input", "name": reprintNoteField(j.ID), "width": "fill", "required": true, "max_length": siteFeedbackNoteMaxRunes,
		"placeholder": feishucard.PlainText("具体原因（必填），例如只介绍促销折扣，没有行业信息"),
	}
	submit := reprintCardButton(j, "确认不发", feishuCardActionReject)
	submit["type"], submit["name"], submit["form_action_type"] = "danger_filled", fmt.Sprintf("ops_submit_%d", j.ID), "submit"
	cancel := reprintCardButton(j, "返回", opsRejectCancel)
	cancel["name"] = fmt.Sprintf("ops_cancel_%d", j.ID)
	return map[string]any{"tag": "form", "name": fmt.Sprintf("ops_form_%d", j.ID), "vertical_spacing": "8px", "elements": []any{category, note, opsPair(submit, cancel)}}
}

func reprintFailureTrail(j publishJob, name string) string {
	switch j.PublicationAction {
	case publishPublicationActionUnpublish:
		return opsRequestText(name, j.PublicationActionAt, "下线")
	case publishPublicationActionRepublish:
		return opsRequestText(name, j.PublicationActionAt, "重新发布")
	}
	if j.ReviewedBy == publishAutoPublishActor || j.ReviewedAt == "" {
		return ""
	}
	return opsRequestText(name, j.ReviewedAt, "发布")
}

func appendReprintStatus(elements []any, j publishJob, state opsCardState, now time.Time, name string) []any {
	switch state {
	case opsCardPublished, opsOffline:
		button, _ := reviewBatchActionButtonAt(j, now)
		if button != nil {
			delete(button, reviewCardIconField)
			button["size"] = "small"
		}
		if state == opsOffline {
			action := "下线"
			if name == "" {
				action = "已下线"
			}
			line := opsActionText(name, j.UnpublishedAt, action)
			if reason := reasonLabel(j.UnpublishReason); reason != "" {
				line += "，原因是" + reason
			}
			if button == nil {
				return append(elements, opsNote(line))
			}
			button["type"] = "default"
			return append(elements, opsRow("12px", opsNote(line), button))
		}
		hours := j.UnpublishWindowHours
		if !j.UnpublishPolicySet {
			hours = defaultPublishUnpublishWindowHours
		}
		action := "发布"
		if j.PublicationAction == publishPublicationActionRepublish {
			action = "重新发布"
		} else if j.AutoPublished {
			name, action = "", "已自动发布"
		}
		line := opsNote(opsPublishedText(name, j.PublishedAt, action, button != nil, hours))
		if button == nil {
			return append(elements, line)
		}
		if j.AutoPublished {
			return append(elements, line, opsReasonForm(j.ID, button, true))
		}
		return append(elements, opsRow("12px", line, button))
	case opsRejected:
		parts := []string{opsText(name) + "选了不发"}
		if name == "" {
			parts[0] = opsActionText("", j.ReviewedAt, "已不发")
		}
		if reason := reasonLabel(j.RejectReason); reason != "" {
			parts = append(parts, reason)
		}
		if name != "" && j.ReviewedAt != "" {
			parts = append(parts, feishucard.FormatTime(j.ReviewedAt))
		}
		rows := []any{opsMarkdown("<font color='grey'>" + strings.Join(parts, "　") + "</font>")}
		note := j.RejectNote
		if note == "" && j.MachineReview == reviewBlock {
			note = opsDecisionReason(j.MachineReviewReason)
		}
		if note != "" {
			rows = append(rows, opsPlain(note, "normal", true, 0))
		}
		col := opsColumn("", true, rows...)
		col["direction"], col["vertical_spacing"] = "vertical", "4px"
		return append(elements, opsColumns("", col))
	case opsClosed:
		return append(elements, opsNote(reprintClosedText(j)))
	case opsUnpublishing:
		return append(elements, opsNote(name+"正在下线"))
	default:
		line := opsPublishingText(name, "发布")
		if j.ReviewedBy == publishAutoPublishActor {
			line = "正在自动发布到 FoodTalks"
		}
		if j.Stage == publishStageRepublishing || j.Stage == publishStageRepublishingUpdating {
			line = opsPublishingText(name, "重新发布")
		}
		if j.ReviewedBy == "" && j.PublicationActor == "" {
			line = "正在处理转载稿"
		}
		return append(elements, opsNote(line))
	}
}

func reprintClosedText(j publishJob) string {
	switch j.Stage {
	case publishStageSupersededDuplicate:
		return "已有重复稿件，系统已关闭"
	case publishStageAbandoned:
		return "任务已终止，系统已关闭"
	}
	if n := len(j.History); n > 0 {
		last := j.History[n-1]
		if last.By == publishStaleCleanupActor && last.Action == publishReviewReject && last.Reason != "" {
			return strings.Replace(last.Reason, "无人处理，系统已关闭", "无人处理，系统已自动关闭", 1)
		}
	}
	return staleReviewReason
}
