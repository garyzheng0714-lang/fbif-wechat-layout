package main

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const selectionBasisMaxRunes = 140

// sanitizeSelectionBasis 清洗选稿理由中的控制字符并折叠空白、限长 140 字。
func sanitizeSelectionBasis(raw string) string {
	cleaned := strings.Join(strings.FieldsFunc(raw, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}), " ")
	if cleaned == "" {
		return ""
	}
	if utf8.RuneCountInString(cleaned) > selectionBasisMaxRunes {
		return string([]rune(cleaned)[:selectionBasisMaxRunes])
	}
	return cleaned
}

// hydrateReprintSelectionBasis 若自动转载待审单尚未携带 selection_basis 且配置了资讯订阅地址，
// 首次发卡前静默尝试一次短超时 ops_basis 兜底拉取，失败不阻断发卡。
func (p *publishPipeline) hydrateReprintSelectionBasis(ctx context.Context, job publishJob) publishJob {
	if p == nil || p.store == nil || job.Stage != publishStageAwaitingReview || job.retiredOps() || reviewCardMessageID(job, job.cardTarget().sentTo) != "" {
		return job
	}
	if sanitizeSelectionBasis(job.SelectionBasis) != "" {
		return job
	}
	if strings.TrimSpace(foodTalksFeedBaseURL()) == "" || strings.TrimSpace(publishSyncServiceToken()) == "" {
		return job
	}
	version := reprintFeedbackVersion(job)
	if version == "" {
		return job
	}
	basisCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
	defer cancel()
	out := sendSiteFeedback(basisCtx, siteFeedbackRequest{
		Action:     siteFeedbackActionBasis,
		Site:       siteForDisplay(job.FoodTalksSite).name,
		Line:       opsReprint,
		JobID:      job.ID,
		Version:    version,
		Actor:      "system:card",
		OccurredAt: time.Now().UTC().Format(time.RFC3339Nano),
	}, fmt.Sprintf("card-basis-reprint-%d-%s", job.ID, version))
	if out.toastType != "info" {
		return job
	}
	basis := sanitizeSelectionBasis(strings.TrimPrefix(out.toastContent, "入选依据："))
	if basis == "" || basis == "暂无说明" {
		return job
	}
	updated, err := p.store.Update(job.ID, func(cur *publishJob) {
		if sanitizeSelectionBasis(cur.SelectionBasis) == "" {
			cur.SelectionBasis = basis
		}
	})
	if err != nil {
		job.SelectionBasis = basis
		return job
	}
	return updated
}

// 转载独立出卡。操作依据与普通文章共用，卡面不走多篇聚合和分发区。
func buildReprintCard(j publishJob, state opsCardState) map[string]any {
	return renderReprintCardWithIcons(j, state, time.Now(), "", nil)
}

func buildReprintCardWithIcons(j publishJob, state opsCardState, icons reviewCardIcons) map[string]any {
	return renderReprintCardWithIcons(j, state, time.Now(), "", icons)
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
	return p.reprintCardWithIcons(j, state, p.cachedReviewCardIconsForJob(j))
}

func (p *publishPipeline) reprintCardWithIcons(j publishJob, state opsCardState, icons reviewCardIcons) map[string]any {
	name := p.opsMembers.name(j.cardTarget().sentTo, j.reprintCardActor())
	return renderReprintCardWithIcons(j, state, pipelineNow(p), name, icons)
}

func renderReprintCard(j publishJob, state opsCardState, now time.Time, name string) map[string]any {
	return renderReprintCardWithIcons(j, state, now, name, nil)
}

func renderReprintCardWithIcons(j publishJob, state opsCardState, now time.Time, name string, icons reviewCardIcons) map[string]any {
	if j.Group != nil && !j.retiredOps() {
		switch state {
		case opsPreparing, opsProgress:
			return renderReprintGroupProgressCard(j, now, icons)
		case opsCardPublished:
			return renderReprintGroupPublishedCard(j, now, name, icons, true)
		}
	}
	if state == opsAwaiting || state == opsRejectForm {
		return renderReprintAwaitingCard(j, state, icons)
	}
	name = strings.TrimSpace(name)
	if name == "" && j.ReviewedBy != "" && j.reprintCardActor() == j.ReviewedBy && j.ReviewedBy != publishAutoPublishActor {
		name = strings.TrimSpace(j.ReviewedByName)
	}
	return fitOpsCard("转载", j.Title, state, opsLayout{}, func(layout opsLayout) []any {
		return reprintCardElements(j, state, now, name, layout)
	})
}

func renderReprintGroupProgressCard(j publishJob, now time.Time, icons reviewCardIcons) map[string]any {
	cover := strings.TrimSpace(j.ReviewThumbImgKey)
	if cover == "" {
		cover = strings.TrimSpace(j.ReviewCoverImgKey)
	}
	return groupintake.ReprintProgressCard(groupintake.ReprintProgressState{
		Stage:            j.Stage,
		Title:            j.Title,
		Summary:          j.Summary,
		SourceName:       j.SourceName,
		CoverImgKey:      cover,
		SourceURL:        j.SourceURL,
		CreatedAt:        j.CreatedAt,
		EarlyPolicyState: j.EarlyPolicyState,
		EarlyPolicyNote:  j.EarlyPolicyNote,
		TagCount:         len(j.Tags),
		RiskLevel:        j.RiskLevel,
		Forced:           j.ReviewForced,
	}, now, icons)
}

func renderReprintGroupPublishedCard(j publishJob, now time.Time, name string, icons reviewCardIcons, includeOpsMeta bool) map[string]any {
	article := j.ArticleURL
	if article == "" && j.FoodTalksNewsID > 0 {
		article = fmt.Sprintf("%s/news/%d", publishJobFrontURL(j), j.FoodTalksNewsID)
	}
	var buttons []map[string]any
	if target := feishucard.SafeURL(article); target != "" {
		buttons = append(buttons, reprintAwaitingOpenURLButton("打开官网文章", "primary_filled", target, imcpIconExternal))
	}
	if target := feishucard.SafeURL(j.SourceURL); target != "" {
		buttons = append(buttons, reprintAwaitingOpenURLButton("查看原文", "default", target, imcpIconExternal))
	}
	hero := reprintHeroBox(j, article, buttons)
	elements := []any{}
	if hero != nil {
		elements = append(elements, hero)
	}
	if includeOpsMeta {
		elements = j.appendIntake(elements)
		if status := reviewCardUpdateLatestStatus(j); status != nil {
			elements = append(elements, status)
		}
		name = strings.TrimSpace(name)
		if name == "" && j.ReviewedBy != "" && j.reprintCardActor() == j.ReviewedBy && j.ReviewedBy != publishAutoPublishActor {
			name = strings.TrimSpace(j.ReviewedByName)
		}
		elements = appendReprintStatus(elements, j, opsCardPublished, now, name)
		elements = appendOpsPause(elements, reprintOpsLine, j.ID, j.PausedAt)
	}
	subtitle := "FoodTalks 正式站"
	if j.ReviewForced {
		subtitle = "强制发布 · FoodTalks 正式站"
	}
	header := feishucard.Header("green", "转载已发布", subtitle)
	header["padding"] = "12px 16px 12px 16px"
	withReviewIcon(header, imcpIconStepDone)
	card := feishucard.Card(header, map[string]any{
		"direction": "vertical", "padding": "12px 16px 16px 16px", "vertical_spacing": "12px",
		"horizontal_align": "left", "vertical_align": "top", "elements": elements,
	})
	cfg := card["config"].(map[string]any)
	cfg["width_mode"] = "default"
	cfg["style"] = map[string]any{
		"text_size": map[string]any{
			"reprint_title": map[string]any{"default": "heading-4", "pc": "heading-4", "mobile": "heading-4"},
		},
	}
	summary := "转载已发布"
	if strings.TrimSpace(j.Title) != "" {
		summary += "：" + j.Title
	}
	cfg["summary"] = map[string]any{"content": summary}
	applyReviewCardIcons(card, icons)
	return card
}

func reprintHeroBox(j publishJob, containerURL string, readButtons []map[string]any) map[string]any {
	var textItems []any
	if title := reprintAwaitingTitle(j.Title); title != nil {
		textItems = append(textItems, title)
	}
	if j.Summary != "" {
		textItems = append(textItems, opsPlain(j.Summary, "normal", true, 2))
	}
	sourceName := strings.TrimSpace(j.SourceName)
	var sourceNode map[string]any
	if sourceName != "" {
		sourceNode = withReviewIcon(opsPlain(sourceName, "notation", true, 1), imcpIconSource)
	}
	singleButtonWithSource := len(readButtons) == 1 && sourceNode != nil
	if !singleButtonWithSource && sourceNode != nil {
		textItems = append(textItems, sourceNode)
	}
	cover := strings.TrimSpace(j.ReviewThumbImgKey)
	if cover == "" {
		cover = strings.TrimSpace(j.ReviewCoverImgKey)
	}
	var topCols []any
	if cover != "" {
		image := map[string]any{
			"tag": "img", "img_key": cover, "alt": feishucard.PlainText("文章封面"), "preview": true,
			"scale_type": "crop_center", "size": "72px 72px", "corner_radius": "6px",
		}
		topCols = append(topCols, opsColumn("top", false, image))
	}
	if len(textItems) > 0 {
		right := opsColumn("top", true, textItems...)
		right["direction"], right["vertical_spacing"] = "vertical", "4px"
		topCols = append(topCols, right)
	}
	var blockElements []any
	if len(topCols) > 0 {
		gap := ""
		if len(topCols) > 1 {
			gap = "12px"
		}
		blockElements = append(blockElements, opsColumns(gap, topCols...))
	}
	if len(readButtons) > 0 {
		if len(blockElements) > 0 {
			blockElements = append(blockElements, map[string]any{"tag": "hr"})
		}
		switch {
		case singleButtonWithSource:
			blockElements = append(blockElements, opsColumns("8px", opsColumn("center", true, sourceNode), opsColumn("center", false, readButtons[0])))
		case len(readButtons) == 2:
			for _, b := range readButtons {
				b["width"] = "fill"
			}
			blockElements = append(blockElements, opsColumns("8px", opsColumn("center", true, readButtons[0]), opsColumn("center", true, readButtons[1])))
		default:
			blockElements = append(blockElements, feishucard.InlineButtons(readButtons...))
		}
	}
	if len(blockElements) == 0 {
		return nil
	}
	if target := feishucard.SafeURL(containerURL); target != "" {
		return map[string]any{
			"tag": "interactive_container", "width": "fill",
			"background_style": "default", "has_border": true, "border_color": "grey-200",
			"corner_radius": "10px", "padding": "12px 12px 12px 12px", "vertical_spacing": "10px",
			"behaviors": []any{map[string]any{
				"type": "open_url", "default_url": target, "pc_url": "", "ios_url": "", "android_url": "",
			}},
			"elements": blockElements,
		}
	}
	col := opsColumn("top", true, blockElements...)
	col["direction"], col["vertical_spacing"] = "vertical", "10px"
	return opsColumns("", col)
}

func renderReprintAwaitingCard(j publishJob, state opsCardState, icons reviewCardIcons) map[string]any {
	var layout opsLayout
	if !j.retiredOps() {
		findings := j.ProofreadReminder.Findings
		layout = opsProofLines(len(findings), func(i int) string {
			f := findings[i]
			return fmt.Sprintf("<font color='red'>%s</font> → **%s**<br><font color='grey'>原文：%s</font>", opsText(f.Wrong), opsText(f.Correct), opsText(f.Evidence))
		})
	}
	buildWith := func(l opsLayout, activeIcons reviewCardIcons) map[string]any {
		return reprintAwaitingCardShell(j, state, reprintAwaitingElements(j, state, l), activeIcons)
	}
	if len(icons) > 0 && feishucard.ElementCount(buildWith(layout, icons)) > feishucard.ElementLimit {
		icons = nil
	}
	return fitOpsCardShell(layout, func(l opsLayout) map[string]any {
		return buildWith(l, icons)
	}, func(l opsLayout) map[string]any {
		l.lines = nil
		notice := reprintAwaitingProofread([]any{opsNote("内容太长，卡片无法完整显示，请联系管理员核对完整稿件。")}, l)
		if len(j.Title) <= opsCardMaxBytes {
			var head []any
			if titleNode := reprintAwaitingTitle(j.Title); titleNode != nil {
				head = []any{titleNode}
			}
			warning := reprintAwaitingCardShell(j, state, append(head, notice...), nil)
			if opsCardBytes(warning) <= opsCardMaxBytes {
				return warning
			}
		}
		empty := j
		empty.Title = ""
		return reprintAwaitingCardShell(empty, state, notice, nil)
	})
}

func reprintAwaitingCardShell(j publishJob, _ opsCardState, elements []any, icons reviewCardIcons) map[string]any {
	template, iconName, title, subtitle := "wathet", imcpIconHeader, "待审转载", ""
	blocked := !j.retiredOps() && (j.RiskLevel == riskcheck.LevelBlock || strings.TrimSpace(j.ReprintPolicyBlock) != "")
	if blocked {
		template, iconName = "red", imcpIconRisk
	}
	if j.Group != nil && !j.retiredOps() {
		switch {
		case strings.TrimSpace(j.ReprintPolicyBlock) != "" && j.RiskLevel == riskcheck.LevelBlock:
			title, subtitle = "转载已拦截", "命中转载限制且存在高风险 · 未自动发布"
		case strings.TrimSpace(j.ReprintPolicyBlock) != "":
			title, subtitle = "转载已拦截", "命中转载限制 · 未自动发布"
		case j.RiskLevel == riskcheck.LevelBlock:
			title, subtitle = "转载已拦截", "风险检查判定高风险 · 未自动发布"
		default:
			template, iconName = "orange", imcpIconStepWarn
			title, subtitle = "待人工核对", "需要核实后发布 · 未自动发布"
		}
	}
	header := feishucard.Header(template, title, subtitle)
	header["padding"] = "12px 16px 12px 16px"
	withReviewIcon(header, iconName)
	card := feishucard.Card(header, map[string]any{
		"direction": "vertical", "padding": "12px 16px 16px 16px", "vertical_spacing": "12px",
		"horizontal_align": "left", "vertical_align": "top", "elements": elements,
	})
	config := card["config"].(map[string]any)
	config["width_mode"] = "default"
	config["style"] = map[string]any{
		"text_size": map[string]any{
			"reprint_title": map[string]any{
				"default": "heading-4",
				"pc":      "heading-4",
				"mobile":  "heading-4",
			},
		},
	}
	summary := title
	if strings.TrimSpace(j.Title) != "" {
		summary += "：" + j.Title
	}
	config["summary"] = map[string]any{"content": summary}
	applyReviewCardIcons(card, icons)
	return card
}

func reprintAwaitingTitle(title string) map[string]any {
	if strings.TrimSpace(title) == "" {
		return nil
	}
	return map[string]any{
		"tag": "div",
		"text": map[string]any{
			"tag":       "lark_md",
			"content":   "**" + opsText(title) + "**",
			"text_size": "reprint_title",
		},
	}
}

func reprintAwaitingOpenURLButton(label, btnType, target, icon string) map[string]any {
	b := feishucard.Button(label, btnType, "small", nil)
	b["behaviors"] = []any{map[string]any{
		"type": "open_url", "default_url": target, "pc_url": "", "ios_url": "", "android_url": "",
	}}
	return withReviewIcon(b, icon)
}

// reprintEditorURL 自动转载在 FoodTalks 网站编辑器里的审改入口（需统一登录，不再维护独立静态预览页）。
func reprintEditorURL(jobID int64) string {
	return fmt.Sprintf("%s/ft/ft-default?publish_job=%d", strings.TrimRight(siteURL(), "/"), jobID)
}

func reprintAwaitingHero(j publishJob) []any {
	var readButtons []map[string]any
	var containerURL string
	if !j.retiredOps() {
		if publishStageTable[j.Stage].previewable || j.ReprintNews != nil {
			if target := feishucard.SafeURL(reprintEditorURL(j.ID)); target != "" {
				btnType := "primary_filled"
				if j.Group != nil {
					btnType = "default"
				}
				readButtons = append(readButtons, reprintAwaitingOpenURLButton("去排版工具查看", btnType, target, imcpIconPreview))
				containerURL = target
			}
		}
		if target := feishucard.SafeURL(j.SourceURL); target != "" {
			readButtons = append(readButtons, reprintAwaitingOpenURLButton("查看原文", "default", target, imcpIconExternal))
			if containerURL == "" {
				containerURL = target
			}
		}
		if containerURL == "" {
			containerURL = feishucard.SafeURL(publishJobFrontURL(j))
		}
	}
	if j.retiredOps() {
		containerURL = ""
	}
	if box := reprintHeroBox(j, containerURL, readButtons); box != nil {
		return []any{box}
	}
	return nil
}

// reprintCardHoldReason 只保留编辑真正需要核对的具体原因；过滤“风险检查没有通过”及
// 自动发布内部门禁说明，避免待审卡出现重复或无意义的“等人看”提示。
func reprintCardHoldReason(j publishJob) string {
	if !(j.AutoIntake || j.ReviewEnteredAt != "") || j.MachineReview != reviewHold {
		return ""
	}
	reason := strings.TrimSpace(j.MachineReviewReason)
	if reason == "" {
		return ""
	}
	if j.CrossDuplicate != nil && reason == j.CrossDuplicate.reason() {
		return ""
	}
	switch reason {
	case "风险检查没有通过，请核对卡片上的提示",
		"自动发布已关闭，请人工确认",
		"自动发布已关闭，需要人确认",
		"这篇稿以前进过审核，请人工确认",
		"这篇稿补跑或重试过，请人工确认",
		"稿件重试过或已超过 24 小时，请人工确认",
		"建单时间不在最近 24 小时内",
		"稿件已超过 24 小时",
		"首次送卡没确认成功，请人工核对",
		"审核卡还没送达，留给人确认",
		"系统审核或送卡记录不完整，请人工核实",
		"读不到自动发布记录，请人工核实":
		return ""
	}
	return reason
}

func reprintAwaitingRiskHeadline(j publishJob) string {
	headline := riskcheck.HeadlineOrFallback(j.risk())
	if j.RiskHeadline != "" {
		headline = j.RiskHeadline
	}
	return opsText(opsRiskHeadline(headline))
}

// reprintAwaitingExplicitHeadline 只保留真实具体的风险结论，过滤空值和
// 「判定为阻断级，N 条提示需人工处理后再决定。」这类空话兜底。
func reprintAwaitingExplicitHeadline(j publishJob) string {
	h := strings.TrimSpace(j.RiskHeadline)
	if h == "" {
		return ""
	}
	if strings.HasPrefix(h, "判定为阻断级，") && strings.HasSuffix(h, "需人工处理后再决定。") {
		return ""
	}
	return opsText(h)
}

func reprintAwaitingRiskItemNodes(items []riskcheck.Item) []any {
	nodes := make([]any, 0, len(items))
	for _, item := range items {
		label := feishucard.SafeText(riskcheck.CategoryLabel(item.Category), 40)
		var content string
		if item.Category == riskcheck.CategorySystem {
			content = fmt.Sprintf(
				"**%s**：风险模型未返回可验证的结构化结果。<br><font color='grey'>请人工核对事实常识、功效表达、转载授权、竞品评价和数据来源后再决定。</font>",
				label)
		} else {
			reason := opsText(plaintext.FirstNonEmpty(item.Reason, item.Evidence))
			content = fmt.Sprintf("**%s**：%s", label, reason)
			if ev := strings.TrimSpace(item.Evidence); ev != "" && strings.TrimSpace(item.Reason) != "" {
				content += fmt.Sprintf("<br><font color='grey'>原句：“%s”</font>", opsText(ev))
			}
		}
		nodes = append(nodes, opsMarkdown(content))
	}
	return nodes
}

func reprintAwaitingPendingNodes(items []riskcheck.Item, withIcon bool) []any {
	nodes := make([]any, 0, len(items))
	for _, item := range items {
		label := feishucard.SafeText(riskcheck.CategoryLabel(item.Category), 40)
		reason := opsText(plaintext.FirstNonEmpty(item.Reason, item.Evidence))
		node := opsMarkdown(fmt.Sprintf("**%s**：%s", label, reason))
		if withIcon {
			withReviewIcon(node, imcpIconInfo)
		}
		nodes = append(nodes, node)
	}
	return nodes
}

// reprintAwaitingBlock 静态分块（无折叠箭头）：利用飞书原生 column_set 底色与内边距分隔区域。
func reprintAwaitingBlock(bg, spacing string, elements ...any) map[string]any {
	col := opsColumn("top", true, elements...)
	col["direction"] = "vertical"
	col["background_style"] = bg
	col["padding"] = "10px 12px 12px 12px"
	col["vertical_spacing"] = spacing
	return opsColumns("", col)
}

func reprintAwaitingBlockHeading(title, icon string) map[string]any {
	return withReviewIcon(map[string]any{"tag": "markdown", "content": title}, icon)
}

// reprintAwaitingInlineFold 轻量次级折叠（仅用于红线 35 非阻断待核与 11+ 溢出校对），不画厚重外框。
func reprintAwaitingInlineFold(title string, elements ...any) map[string]any {
	header := map[string]any{
		"title":               map[string]any{"tag": "markdown", "content": title},
		"width":               "auto_when_fold",
		"vertical_align":      "center",
		"padding":             "2px 0px 2px 0px",
		"icon_position":       "follow_text",
		"icon_expanded_angle": -180,
	}
	withReviewIcon(header, imcpIconChevron)
	return map[string]any{
		"tag":              "collapsible_panel",
		"expanded":         false,
		"header":           header,
		"padding":          "6px 0px 0px 0px",
		"vertical_spacing": "0px",
		"elements":         elements,
	}
}

func reprintAwaitingChecks(elements []any, j publishJob) []any {
	shown, folded := feishucard.RiskSplit(j.RiskItems)
	var advisories, alerts []any
	alertCount, advisoryCount := 0, 0
	if reason := reprintCardHoldReason(j); reason != "" {
		if match, ok := opsStoredMatch(reason); ok {
			advisories = append(advisories, opsDuplicateNote(match))
		} else {
			advisories = append(advisories, opsPlain(reason, "notation", false, 0))
		}
		advisoryCount++
	}
	if j.CrossDuplicate != nil {
		advisories = append(advisories, opsDuplicateNote(*j.CrossDuplicate))
		advisoryCount++
	}
	if reprintProofIncomplete(j) {
		advisories = append(advisories, opsPlain("校对复核未完成，请人工核对全文。", "notation", false, 0))
		advisoryCount++
	}
	if len(shown) == 0 && j.RiskLevel != riskcheck.LevelBlock && riskcheck.HasSystemFailure(j.RiskItems) {
		advisories = append(advisories, opsMarkdown("<text_tag color='orange'>检查未完成</text_tag> "+reprintAwaitingRiskHeadline(j)))
		advisoryCount++
	}
	if j.SiteDuplicateNewsID > 0 {
		target := feishucard.SafeURL(fmt.Sprintf("%s/news/%d", publishJobFrontURL(j), j.SiteDuplicateNewsID))
		alerts = append(alerts, opsMarkdown("<font color='red'>**站上已有同名已发布文章**</font>　[查看原稿]("+target+")"))
		alertCount++
	}
	if policyBlock := strings.TrimSpace(j.ReprintPolicyBlock); policyBlock != "" {
		alerts = append(alerts, opsMarkdown("**转载限制**："+opsText(policyBlock)))
		alertCount++
	}
	hasPriorItems := advisoryCount > 0 || j.SiteDuplicateNewsID > 0 || strings.TrimSpace(j.ReprintPolicyBlock) != ""
	if j.RiskLevel == riskcheck.LevelBlock {
		var blockItems, confirmedWarnings, pendingItems []riskcheck.Item
		for _, item := range shown {
			if item.Level == riskcheck.LevelBlock {
				blockItems = append(blockItems, item)
			} else {
				confirmedWarnings = append(confirmedWarnings, item)
			}
		}
		for _, item := range folded {
			if item.Level == riskcheck.LevelBlock {
				blockItems = append(blockItems, item)
			} else {
				pendingItems = append(pendingItems, item)
			}
		}
		if len(blockItems) == 0 {
			for _, item := range j.RiskItems {
				if item.Level == riskcheck.LevelBlock {
					blockItems = append(blockItems, item)
				}
			}
		}
		if headline := reprintAwaitingExplicitHeadline(j); headline != "" {
			alerts = append(alerts, map[string]any{"tag": "markdown", "content": "**" + headline + "**"})
		} else if len(blockItems) == 0 {
			alerts = append(alerts, map[string]any{"tag": "markdown", "content": "未返回具体阻断原因"})
		}
		if len(blockItems) > 0 {
			alerts = append(alerts, reprintAwaitingRiskItemNodes(blockItems)...)
			alertCount += len(blockItems)
			hasPriorItems = true
		}
		if len(confirmedWarnings) > 0 {
			if len(alerts) > 0 {
				alerts = append(alerts, map[string]any{"tag": "hr"})
			}
			alerts = append(alerts, reprintAwaitingRiskItemNodes(confirmedWarnings)...)
			alertCount += len(confirmedWarnings)
			hasPriorItems = true
		}
		folded = pendingItems
	} else if len(shown) > 0 {
		if len(shown) > 1 {
			if headline := reprintAwaitingExplicitHeadline(j); headline != "" {
				alerts = append(alerts, map[string]any{"tag": "markdown", "content": "**" + headline + "**"})
			}
		}
		alerts = append(alerts, reprintAwaitingRiskItemNodes(shown)...)
		alertCount += len(shown)
		hasPriorItems = true
	}

	if len(alerts) > 0 || len(advisories) > 0 {
		total := alertCount + advisoryCount
		var heading, bg, icon string
		switch {
		case j.RiskLevel == riskcheck.LevelBlock && strings.TrimSpace(j.ReprintPolicyBlock) != "":
			heading, bg, icon = fmt.Sprintf("**转载限制与风险阻断**　<font color='grey'>共 %d 项</font>", total), "red-50", imcpIconRisk
		case strings.TrimSpace(j.ReprintPolicyBlock) != "":
			heading, bg, icon = "**转载限制拦截**", "red-50", imcpIconRisk
			if total > 1 {
				heading = fmt.Sprintf("**转载限制拦截**　<font color='grey'>共 %d 项</font>", total)
			}
		case j.RiskLevel == riskcheck.LevelBlock:
			heading, bg, icon = "**风险阻断**", "red-50", imcpIconRisk
			if total > 0 {
				heading = fmt.Sprintf("**风险阻断**　<font color='grey'>共 %d 项</font>", total)
			}
		case len(alerts) > 0:
			heading, bg, icon = fmt.Sprintf("**需要确认**　<font color='grey'>共 %d 项</font>", total), "red-50", imcpIconRisk
		default:
			heading, bg, icon = "**核查提醒**", "orange-50", imcpIconAlert
			if advisoryCount > 1 {
				heading = fmt.Sprintf("**核查提醒**　<font color='grey'>共 %d 项</font>", advisoryCount)
			}
		}
		blockItems := []any{reprintAwaitingBlockHeading(heading, icon)}
		blockItems = append(blockItems, alerts...)
		if len(alerts) > 0 && len(advisories) > 0 {
			blockItems = append(blockItems, map[string]any{"tag": "hr"})
			for _, adv := range advisories {
				if m, ok := adv.(map[string]any); ok {
					withReviewIcon(m, imcpIconAlert)
				}
			}
		}
		blockItems = append(blockItems, advisories...)
		elements = append(elements, reprintAwaitingBlock(bg, "6px", blockItems...))
	}

	if len(folded) > 0 {
		if j.RiskLevel == riskcheck.LevelBlock {
			title := fmt.Sprintf("**待核事项**　<font color='grey'>%d 条</font>", len(folded))
			if hasPriorItems {
				title = fmt.Sprintf("**另有待核**　<font color='grey'>%d 条</font>", len(folded))
			}
			pendingRows := append([]any{reprintAwaitingBlockHeading(title, imcpIconInfo)}, reprintAwaitingPendingNodes(folded, false)...)
			elements = append(elements, reprintAwaitingBlock("grey-50", "6px", pendingRows...))
		} else {
			foldTitle := fmt.Sprintf("<font color='grey'>待核事项 · %d 条</font>", len(folded))
			if hasPriorItems {
				foldTitle = fmt.Sprintf("<font color='grey'>另有待核 · %d 条</font>", len(folded))
			}
			elements = append(elements, reprintAwaitingInlineFold(
				foldTitle,
				reprintAwaitingBlock("grey-50", "6px", reprintAwaitingPendingNodes(folded, true)...),
			))
		}
	}
	return elements
}

func reprintAwaitingProofread(elements []any, layout opsLayout) []any {
	if layout.total == 0 {
		return elements
	}
	heading := reprintAwaitingBlockHeading(fmt.Sprintf("**校对提示**　<font color='grey'>共 %d 处</font>", layout.total), imcpIconProof)
	n := min(opsProofVisible, len(layout.lines))
	rows := []any{heading}
	for _, line := range layout.lines[:n] {
		rows = append(rows, map[string]any{"tag": "markdown", "content": line})
	}
	missing := layout.total - len(layout.lines)
	notice := fmt.Sprintf("其余 %d 处卡片里放不下，没有列出。", missing)
	if n == 0 {
		rows = append(rows, opsNote(notice))
	}
	elements = append(elements, reprintAwaitingBlock("orange-50", "6px", rows...))
	if rest := layout.lines[n:]; len(rest) > 0 {
		elements = append(elements, reprintAwaitingInlineFold(
			fmt.Sprintf("<font color='grey'>其余 %d 处校对</font>", len(rest)),
			reprintAwaitingBlock("grey-50", "6px", opsMarkdown(strings.Join(rest, "\n"))),
		))
	}
	if n > 0 && missing > 0 {
		elements = append(elements, opsNote(notice))
	}
	return elements
}

// reprintAwaitingSelectionBasis 待审自动转载通知卡直出选稿理由（无折叠、扫一眼即见）。
func reprintAwaitingSelectionBasis(elements []any, j publishJob) []any {
	basis := sanitizeSelectionBasis(j.SelectionBasis)
	if basis == "" {
		return elements
	}
	return append(elements, reprintAwaitingBlock(
		"grey-50",
		"4px",
		reprintAwaitingBlockHeading("**选稿理由**", imcpIconInfo),
		opsPlain(basis, "normal", false, 0),
	))
}

// reprintAwaitingElements 纯状态通知卡：封面/标题/摘要/来源 + 跳转入口（「去排版工具查看」「查看原文」）+ 选稿理由 + 风险与校对提示；
// 常规自动转载收口到 FBIF-排版工具；群聊或私聊人工交来的拦截/待核稿，额外提供带确认弹窗的「强制发布 / 确认发布」与「不发」出口。
func reprintAwaitingElements(j publishJob, _ opsCardState, layout opsLayout) []any {
	return reprintAwaitingElementsWithIntake(j, layout, true)
}

func reprintAwaitingElementsWithIntake(j publishJob, layout opsLayout, includeIntake bool) []any {
	elements := reprintAwaitingHero(j)
	if includeIntake {
		elements = j.appendIntake(elements)
	}
	if j.retiredOps() {
		return append(elements, opsNote(retiredOpsMessage))
	}
	elements = reprintAwaitingSelectionBasis(elements, j)
	elements = reprintAwaitingProofread(reprintAwaitingChecks(elements, j), layout)
	if j.Group != nil {
		if row := reprintGroupDecisionButtons(j); row != nil {
			elements = append(elements, row)
		}
	}
	return elements
}

func reprintGroupDecisionButtons(j publishJob) map[string]any {
	version := publishReviewCardVersion(j)
	if version == "" {
		return nil
	}
	isBlocked := strings.TrimSpace(j.ReprintPolicyBlock) != "" || j.RiskLevel == riskcheck.LevelBlock || j.MachineReview == reviewBlock
	action := feishuCardActionApprove
	label, btnType := "确认发布", "primary_filled"
	confirmTitle := "确认发布到 FoodTalks？"
	confirmText := "确认后将直接公开到 FoodTalks，操作以你的实名留痕。"
	if isBlocked {
		action = feishuCardActionForceApprove
		label, btnType = "强制发布", "danger"
		confirmTitle = "无视拦截，强制发布到 FoodTalks？"
		var reasons []string
		if p := strings.TrimSpace(j.ReprintPolicyBlock); p != "" {
			reasons = append(reasons, p)
		}
		if j.RiskLevel == riskcheck.LevelBlock {
			reasons = append(reasons, "风险检查判定为高风险")
		}
		detail := strings.Join(reasons, "；")
		if detail == "" {
			detail = "该稿件已被系统拦截"
		}
		confirmText = fmt.Sprintf("拦截原因：%s。确认强制发布后将直接公开到 FoodTalks，相关版权与合规后果由你自行承担，系统将记录你的实名。", detail)
	}
	publishBtn := withReviewIcon(feishucard.Button(label, btnType, "medium", map[string]any{
		"action": action, "job_id": j.ID, "review_version": version,
	}), imcpIconSend)
	publishBtn["confirm"] = map[string]any{
		"title": feishucard.PlainText(confirmTitle),
		"text":  feishucard.PlainText(confirmText),
	}
	rejectBtn := withReviewIcon(feishucard.Button("不发", "default", "medium", map[string]any{
		"action": feishuCardActionReject, "job_id": j.ID, "review_version": version,
	}), imcpIconReject)
	rejectBtn["confirm"] = map[string]any{
		"title": feishucard.PlainText("确认不发这篇稿件？"),
		"text":  feishucard.PlainText("标记不发后任务关闭，不会发布到 FoodTalks。"),
	}
	return opsPair(publishBtn, rejectBtn)
}

func renderReprintDirectAwaitingCard(j publishJob, icons reviewCardIcons) map[string]any {
	var layout opsLayout
	if !j.retiredOps() {
		findings := j.ProofreadReminder.Findings
		layout = opsProofLines(len(findings), func(i int) string {
			f := findings[i]
			return fmt.Sprintf("<font color='red'>%s</font> → **%s**<br><font color='grey'>原文：%s</font>", opsText(f.Wrong), opsText(f.Correct), opsText(f.Evidence))
		})
	}
	return fitOpsCardShell(layout, func(l opsLayout) map[string]any {
		return reprintAwaitingCardShell(j, opsAwaiting, reprintAwaitingElementsWithIntake(j, l, false), icons)
	}, func(l opsLayout) map[string]any {
		l.lines = nil
		return reprintAwaitingCardShell(j, opsAwaiting, reprintAwaitingElementsWithIntake(j, l, false), nil)
	})
}

func reprintCardElements(j publishJob, state opsCardState, now time.Time, name string, _ opsLayout) []any {
	var text []any
	if j.Summary != "" {
		text = append(text, opsPlain(j.Summary, "normal", true, 2))
	}
	cover := strings.TrimSpace(j.ReviewThumbImgKey)
	if cover == "" {
		cover = strings.TrimSpace(j.ReviewCoverImgKey)
	}
	article := ""
	// 已经公开后才会走到下线。下线失败或待核对时，给审核人官网地址核实。
	linkArticle := state == opsCardPublished || state == opsUnpublishFailed || j.Stage == publishStageUnpublishReconciliationRequired
	if linkArticle {
		article = j.ArticleURL
		if article == "" && j.FoodTalksNewsID > 0 {
			article = fmt.Sprintf("%s/news/%d", publishJobFrontURL(j), j.FoodTalksNewsID)
		}
	}
	elements := j.appendIntake(opsHero(j.Title, article, j.SourceName, cover, "4px", text))
	if j.retiredOps() {
		return append(elements, opsNote(retiredOpsMessage))
	}
	var destination, label string
	switch {
	case linkArticle && article != "":
		destination, label = article, "打开官网文章"
	case j.Group != nil && j.duplicateLink() != "":
		destination, label = j.duplicateLink(), "查看已有稿件"
	case publishStageTable[j.Stage].previewable || j.ReprintNews != nil || state == opsOffline:
		destination, label = reprintEditorURL(j.ID), "去排版工具查看"
	}
	if state != opsPreparing {
		elements = opsLinks(elements, destination, label, j.SourceURL, "8px")
	}
	if status := reviewCardUpdateLatestStatus(j); status != nil {
		elements = append(elements, status)
	}
	switch state {
	case opsFailed, opsUncertain, opsUnpublishFailed, opsRepublishFailed, opsPrepareFailed:
		// 纯状态通知卡不再挂重试按钮，文案也须与卡面一致，避免提示“点下面重试”。
		elements = append(elements, opsFailure(state, reprintFailureText(j, state, false), reprintFailureTrail(j, name)))
	default:
		if len(elements) > 0 {
			elements = append(elements, map[string]any{"tag": "hr"})
		}
		elements = appendReprintStatus(elements, j, state, now, name)
	}
	if j.Stage != publishStageAwaitingReview {
		elements = appendOpsPause(elements, reprintOpsLine, j.ID, j.PausedAt)
	}
	return elements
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

func appendReprintStatus(elements []any, j publishJob, state opsCardState, _ time.Time, name string) []any {
	switch state {
	case opsCardPublished, opsOffline:
		if state == opsOffline {
			action := "下线"
			if name == "" {
				action = "已下线"
			}
			line := opsActionText(name, j.UnpublishedAt, action)
			if reason := reasonLabel(j.UnpublishReason); reason != "" {
				line += "，原因是" + reason
			}
			return append(elements, opsNote(line))
		}
		action := "发布"
		if j.PublicationAction == publishPublicationActionRepublish {
			action = "重新发布"
		} else if j.PublicationAction == publishPublicationActionManualCMS {
			name, action = "", "在后台手动发布"
		} else if j.AutoPublished {
			name, action = "", "已自动发布"
		} else if j.ReviewForced {
			action = "强制发布"
		} else if len(j.EditFields) > 0 || strings.TrimSpace(j.EditedBy) != "" {
			action = "修改后发布"
		}
		return append(elements, opsNote(opsPublishedText(name, j.PublishedAt, action, false, 0)))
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
		if note == "" && strings.TrimSpace(j.ReprintPolicyBlock) != "" {
			note = strings.TrimSpace(j.ReprintPolicyBlock)
		}
		if note == "" && j.MachineReview == reviewBlock {
			note = opsDecisionReason(j.MachineReviewReason)
		}
		if note == "" && j.RiskLevel == riskcheck.LevelBlock && strings.TrimSpace(j.RiskHeadline) != "" {
			note = strings.TrimSpace(j.RiskHeadline)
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
	case opsPreparing:
		return append(elements, opsNote("正在处理转载稿"))
	default:
		line := opsPublishingText(name, "发布")
		if j.ReviewedBy == publishAutoPublishActor {
			line = "正在自动发布到 FoodTalks"
		}
		if j.Stage == publishStageRepublishing || j.Stage == publishStageRepublishingUpdating {
			line = opsPublishingText(name, "重新发布")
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
