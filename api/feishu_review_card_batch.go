package main

import (
	"fmt"
	"log"
	"net/url"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func buildReviewBatchCard(jobs []publishJob) map[string]any {
	return buildReviewBatchCardWithIcons(jobs, nil)
}

// buildReviewBatchCardWithIcons icons 为当前审核应用的按钮图标 img_key；缺图标的按钮
// 照常无图标（见 feishu_review_card_icons.go）。卡片不能超飞书的组件上限，按这个顺序一级级收：
//  1. 照常带图标；
//  2. 超了整张不带图标（2026-11-10 #326–#328 一天两篇原创、四个平台，带图标 209 个，更新被拒、
//     卡片停在接腾讯号之前的样子）；
//  3. 还超，分发区每个平台收成一行字（reviewCardPlatformLine，先带图标再不带）：结果、链接、原因都在，
//     「同步至X」和改稿表单换成侧边栏改稿页的链接（2026-11-14：#328 那张不带图标还有 193 个，再多一个
//     平台或一篇原创就超）。一个平台一行字只占 1 个组件，平常最多 4 篇一张卡（7–11 月 127 天的最多值），
//     4 篇原创各 6 个平台也只有 160 来个；
//  4. 还超只记日志，交给人看要不要再精简版式。
func buildReviewBatchCardWithIcons(jobs []publishJob, icons reviewCardIcons) map[string]any {
	if len(jobs) == 1 && reprintOpsLine.owns(jobs[0]) {
		return buildReprintCardWithIcons(jobs[0], jobs[0].reprintCardState(), icons)
	}
	var card map[string]any
	for _, compact := range []bool{false, true} {
		for _, withIcons := range []reviewCardIcons{icons, nil} {
			card = composeReviewBatchCard(jobs, withIcons, compact)
			if feishucard.ElementCount(card) <= feishucard.ElementLimit {
				return card
			}
			if len(icons) == 0 {
				break
			}
		}
	}
	ids := make([]string, 0, len(jobs))
	for _, job := range jobs {
		ids = append(ids, "#"+strconv.FormatInt(job.ID, 10))
	}
	log.Printf("publish: WARN 审核卡 %s 收成一行字还有 %d 个组件，超过飞书上限 %d，发卡或更新会被拒",
		strings.Join(ids, " "), feishucard.ElementCount(card), feishucard.ElementLimit)
	return card
}

// reviewBatchCardCompact 这一批的卡分发区收成了一行字（卡上没有同步按钮和改稿表单，见上面第 3 级）。
func reviewBatchCardCompact(jobs []publishJob) bool {
	return feishucard.ElementCount(composeReviewBatchCard(jobs, nil, false)) > feishucard.ElementLimit
}

func composeReviewBatchCard(jobs []publishJob, icons reviewCardIcons, compact bool) map[string]any {
	elements := make([]any, 0, len(jobs)+1)
	pending, published := 0, 0
	for _, job := range jobs {
		switch job.Stage {
		case publishStageAwaitingReview:
			pending++
		case publishStagePublished:
			published++
		}
		elements = append(elements, reviewBatchArticleBlock(job))
	}
	if risk := reviewBatchRiskSection(jobs); risk != nil {
		elements = append(elements, risk)
	}
	// 分发区在最底下、常显，区标题上方不画分割线（2026-10-12/13 用户裁定，见 feishu_review_card_distribution.go）。
	elements = append(elements, reviewCardDistributionElements(jobs, true, true, icons, compact)...)
	// 浅蓝头部（用户 2026-10-10 先试绿色呼应微信，后在 6 种颜色的真机对比里选了浅蓝 wathet）。
	// 标题说清这张卡是什么：FBIF 公众号文章自动同步到网站、头条号等多个平台（用户 2026-10-10
	// 先嫌「FoodTalks 内容审核」「要突出自动化」，又嫌「FoodTalks 自动发布」不够准确，自定此名）。
	card := feishucard.Card(
		feishucard.Header("wathet", reviewBatchCardTitleFor(jobs), reviewBatchSubtitle(jobs, pending, published)),
		map[string]any{
			"direction": "vertical", "padding": "12px 12px 16px 12px",
			"vertical_spacing": "8px", "elements": elements,
		})
	// 头部图标：Lucide network（一分多，对应「多平台自动同步」），浅蓝与头部标题同色。图标没上传
	// 成功时不带图标，卡片照常发。
	if key := icons[reviewIconHeader+"-wathet"]; key != "" {
		card["header"].(map[string]any)["icon"] = map[string]any{"tag": "custom_icon", "img_key": key}
	}
	applyReviewCardIcons(card, icons)
	return card
}

// reviewBatchSubtitle 全批同一状态时只说一次（「3篇文章 · 已发布3篇」是同一个数说两遍）。
func reviewBatchSubtitle(jobs []publishJob, pending, published int) string {
	date := reviewBatchDateLabel(jobs)
	switch len(jobs) {
	case pending:
		return fmt.Sprintf("%s · 待审核%d篇", date, pending)
	case published:
		return fmt.Sprintf("%s · 已发布%d篇", date, published)
	}
	subtitle := fmt.Sprintf("%s · %d篇文章", date, len(jobs))
	if pending > 0 {
		subtitle += fmt.Sprintf(" · 待审核%d篇", pending)
	}
	if published > 0 {
		subtitle += fmt.Sprintf(" · 已发布%d篇", published)
	}
	return subtitle
}

func reviewBatchDateLabel(jobs []publishJob) string {
	if len(jobs) == 0 {
		return "今日"
	}
	created, err := time.Parse(time.RFC3339, jobs[0].CreatedAt)
	if err != nil {
		return "今日"
	}
	return created.In(beijing.Zone).Format("1月2日")
}

// reviewBatchArticleBlock 一篇文章（2026-10-10 用户定下「S2」：「这个感觉对了」，并定「优先
// 保证电脑端的体验」「每个应该是独立的块，这样才好微调」）。结构照用户 cardkit 技能里从
// 生产卡片提炼的「资讯列表」样板，每篇一个浅灰块，左封面右文字。
//
// 右栏每一块都是固定的一行，超长以「…」截断，所以右栏高度固定；封面是电脑上同样高度的方图，
// 两栏都贴顶，于是标题顶边对齐封面顶边、按钮行底边对齐封面底边（用户：「这一排的按钮，
// 看看能否强制性跟图片底部对齐」）。各块之间的距离都是下面的具名常量，按真机微调：
//
//	标题行    ［状态］ + 链到网站的粗体标题（1 行）
//	摘要行    灰色摘要（1 行）
//	信息行    转载 · #任务号 + 蓝色标签（1 行，标签最多 3 个）
//	按钮行    发布 · 原文 · 更新到最新 · 下线（1 行）
//
// 更新到最新的结果在两栏下面单独一块，横跨整个文章块（2026-10-13 用户：「单独一行，覆盖整个卡片
// 宽度的一行，不是图片下的一行、也不是按钮下的一行」）。无封面的旧稿只有右栏。
func reviewBatchArticleBlock(job publishJob) map[string]any {
	status, color := reviewBatchStatus(job)
	title := "**" + feishucard.SafeOrDash(job.Title, 200) + "**"
	_, siteURL := reviewBatchSiteLink(job)
	if siteURL != "" {
		// 标题链到网站（已发布开正式页，其余开审核预览；用户 2026-10-10）。
		title = fmt.Sprintf("**[%s](%s)**", feishucard.SafeOrDash(job.Title, 200), siteURL)
	}
	titleRow := map[string]any{
		"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "6px",
		"columns": []any{
			map[string]any{"tag": "column", "width": "auto", "vertical_align": "center", "elements": []any{
				map[string]any{"tag": "markdown", "content": fmt.Sprintf("<text_tag color='%s'>%s</text_tag>", color, status)},
			}},
			map[string]any{"tag": "column", "width": "weighted", "weight": 1, "vertical_align": "center", "elements": []any{
				map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": title, "lines": 1}},
			}},
		},
	}
	summaryRow := map[string]any{"tag": "div", "margin": reviewBatchSummaryMargin, "text": map[string]any{
		"tag": "plain_text", "content": feishucard.SafeOrDash(job.Summary, 180), "text_size": "notation", "text_color": "grey", "lines": 1,
	}}
	// 信息行用 markdown 才能渲染蓝色标签；标签最多 3 个，电脑上一行放得下。
	metaRow := map[string]any{"tag": "markdown", "margin": reviewBatchMetaMargin, "text_size": "notation",
		"content": reviewBatchMeta(job)}
	text := []any{titleRow, summaryRow, metaRow}
	if job.AutoIntake && job.Stage == publishStageAwaitingReview && job.MachineReview == reviewHold {
		text = append(text, map[string]any{"tag": "markdown", "content": "等人看：" + feishucard.SafeText(job.MachineReviewReason, 160)})
	}
	if job.CrossDuplicate != nil && job.Stage == publishStageAwaitingReview {
		text = append(text, map[string]any{"tag": "markdown", "content": job.CrossDuplicate.cardText() + "。请核实后再决定。"})
	}
	if buttons := reviewBatchButtonRow(job); buttons != nil {
		buttons["margin"] = reviewBatchButtonMargin
		text = append(text, buttons)
	}
	textColumn := map[string]any{
		"tag": "column", "width": "weighted", "weight": reviewBatchTextWeight,
		"direction": "vertical", "vertical_align": "top", "vertical_spacing": "0px", "elements": text,
	}
	columns := []any{textColumn}
	if cover := reviewBatchCover(job); cover != nil {
		columns = []any{map[string]any{
			"tag": "column", "width": "weighted", "weight": reviewBatchCoverWeight, "vertical_align": "top", "elements": []any{cover},
		}, textColumn}
	}
	elements := []any{map[string]any{
		// 不堆叠，图文按 1:4 分宽：电脑上封面约 110px、与右栏四行等高；手机上封面随之缩到约
		// 55px 跟文字并排，文字不再被固定宽的封面挤成窄条。图片组件没有窄屏规则，只能让它跟着
		// 栏宽走（2026-10-10 用户在「堆叠 + 108 小图 / 堆叠 + 铺满裁扁 / 不堆叠按比例缩」三种
		// 真机对比里选了按比例缩）。
		"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "12px", "columns": columns,
	}}
	if status := reviewCardUpdateLatestStatus(job); status != nil {
		status["margin"] = reviewBatchUpdateStatusMargin
		elements = append(elements, status)
	}
	return map[string]any{
		// 每篇一个白底细外框块（2026-10-10 用户：「把这个灰色的背景，换成类似于这种的外框线」
		// 「线还可以再淡一点」先选 grey-50，后定 grey-100）。飞书只有交互容器能画外框，它必须带点击行为：点块里
		// 空白处打开网站文章，与标题链接同一处；块内按钮优先响应自己的交互。
		"tag": "interactive_container", "width": "fill",
		"has_border": true, "border_color": reviewBatchBorderColor,
		"corner_radius": fmt.Sprintf("%dpx", reviewBatchBlockRadius),
		"padding":       fmt.Sprintf("%[1]dpx %[1]dpx %[1]dpx %[1]dpx", reviewBatchBlockPadding),
		"behaviors":     []any{map[string]any{"type": "open_url", "default_url": reviewBatchBlockURL(job, siteURL), "pc_url": "", "ios_url": "", "android_url": ""}},
		"elements":      elements,
	}
}

// reviewBatchBlockURL 点块里空白处打开的地址：网站文章 / 审核预览，取不到时退回来源原文，再退回
// FoodTalks 首页（交互容器必须带一个有效跳转）。
func reviewBatchBlockURL(job publishJob, siteURL string) string {
	if siteURL != "" {
		return siteURL
	}
	if _, source := reviewBatchSourceLink(job); source != "" {
		return source
	}
	return feishucard.SafeURL(publishJobFrontURL(job))
}

const reviewBatchCardTitle = "FBIF文章多平台自动同步"

// reviewBatchCardTitleFor 测试站的稿另起一张卡、发网站自动运营群（同一批的稿投递一样，站点也一样）。
func reviewBatchCardTitleFor(jobs []publishJob) string {
	if len(jobs) > 0 && jobs[0].FoodTalksSite == foodTalksSiteTest {
		return "FoodTalks 测试站自动转载"
	}
	return reviewBatchCardTitle
}

func reviewDestination(job publishJob) string {
	if reprintOpsLine.owns(job) {
		return siteForDisplay(job.FoodTalksSite).fullLabel
	}
	return "FoodTalks"
}

// 微调用的尺寸（2026-10-10 真机实测后定）。电脑上右栏四行高度之和 ≈ 封面边长（约 110px）。
// 同心圆角：封面圆角 = 外框圆角 − 内边距，两条弧线共用圆心，间距处处均匀（用户 2026-10-10）。
const (
	reviewBatchBorderColor   = "grey-100"
	reviewBatchBlockRadius   = 16
	reviewBatchBlockPadding  = 10
	reviewBatchCoverRadius   = reviewBatchBlockRadius - reviewBatchBlockPadding
	reviewBatchCoverWeight   = 1
	reviewBatchTextWeight    = 4
	reviewBatchSummaryMargin = "4px 0px 0px 0px"
	reviewBatchMetaMargin    = "6px 0px 0px 0px"
	reviewBatchButtonMargin  = "10px 0px 0px 0px"
	// 更新到最新的结果：两栏下面单独一块，与封面/按钮底边隔开。
	reviewBatchUpdateStatusMargin = "8px 0px 0px 0px"
)

// reviewBatchCover 方形封面，fit_horizontal 铺满封面栏宽度（电脑约 110px、手机约 55px）。优先用
// 审核卡专门上传的方图（ReviewThumbImgKey：公众号编辑选的 1:1 封面，没有时由横版封面居中裁出），
// 不裁切；还没有方图的旧稿退回 ReviewCoverImgKey——那张是补成正方形的横版封面（上下浅灰补边）。
func reviewBatchCover(job publishJob) map[string]any {
	key := strings.TrimSpace(job.ReviewThumbImgKey)
	if key == "" {
		key = strings.TrimSpace(job.ReviewCoverImgKey)
	}
	if key == "" {
		return nil
	}
	return map[string]any{
		"tag": "img", "img_key": key, "alt": feishucard.PlainText("文章封面图"), "preview": true,
		"scale_type": "fit_horizontal", "corner_radius": fmt.Sprintf("%dpx", reviewBatchCoverRadius),
	}
}

// reviewBatchMeta 「转载 · #任务号」灰字，后接蓝色文章标签（用户：「标签就用标签的样式」
// 「标签不用黑色，用蓝色」）。
func reviewBatchMeta(job publishJob) string {
	meta := "<font color='grey'>转载</font>"
	if original, _, _ := publishArticleProvenance(job); original {
		meta = "<font color='grey'>原创</font>"
	}
	meta += fmt.Sprintf("<font color='grey'> · #%d</font>", job.ID)
	if tags := reviewBatchTagPills(job.Tags); tags != "" {
		meta += " " + tags
	}
	return meta
}

// reviewBatchSourceButton 打开来源原文。公众号链接叫「原文」（2026-10-13 用户：「公众号原文」在按钮里
// 被截成「公众号…」，改成「原文」），图标用微信公众平台的网站图标；其他网页叫「原网页」；缺来源链接不出。
func reviewBatchSourceButton(job publishJob) map[string]any {
	label, target := reviewBatchSourceLink(job)
	if target == "" {
		return nil
	}
	icon := reviewIconSource
	if label == "原文" {
		icon = reviewIconWechat
	}
	button := reviewBatchButton(label, "default", icon)
	button["behaviors"] = []any{map[string]any{"type": "open_url", "default_url": target, "pc_url": "", "ios_url": "", "android_url": ""}}
	return button
}

// reviewBatchSourceLink 来源原文：公众号链接叫「原文」，其他网页叫「原网页」；缺来源链接不出。
func reviewBatchSourceLink(job publishJob) (string, string) {
	sourceURL := feishucard.SafeURL(job.SourceURL)
	if sourceURL == "" {
		return "", ""
	}
	if parsed, err := url.Parse(sourceURL); err == nil && strings.EqualFold(parsed.Hostname(), "mp.weixin.qq.com") {
		return "原文", sourceURL
	}
	return "原网页", sourceURL
}

// reviewBatchSiteLink 标题链接：已发布开网站正式页，其余开审核预览。
func reviewBatchSiteLink(job publishJob) (string, string) {
	if job.Stage == publishStagePublished {
		if articleURL := feishucard.SafeURL(job.ArticleURL); articleURL != "" {
			return "网站", articleURL
		}
	}
	return "预览", feishucard.SafeURL(publishPreviewURL(job.ID))
}

// reviewBatchTagPills 文章标签用飞书原生蓝色标签（用户：「标签就用标签的样式」「标签不用
// 黑色，用蓝色」），单独一行，手机上不与状态挤在一起折行。
func reviewBatchTagPills(tags []string) string {
	items := make([]string, 0, len(tags))
	for _, tag := range tags {
		if safe := feishucard.SafeText(tag, 40); safe != "" {
			items = append(items, "<text_tag color='blue'>"+safe+"</text_tag>")
		}
	}
	return strings.Join(items, " ")
}

// reviewBatchStatus 状态文字与标签颜色：各阶段的写法在阶段表（publish_stages.go），这里只管跟着任务变的几种。
func reviewBatchStatus(job publishJob) (string, string) {
	switch {
	case job.Stage == publishStageAwaitingReview:
		return reviewPendingStatusText(job), "orange"
	case job.Stage == publishStagePublished && job.AutoPublished:
		return "已自动发布", "green"
	}
	if info := publishStageTable[job.Stage]; info.label != "" {
		return info.label, info.color
	}
	return "处理失败", "red"
}

func reviewBatchRiskSection(jobs []publishJob) map[string]any {
	elements := []any{}
	for _, job := range jobs {
		blocks := []any{map[string]any{
			"tag": "markdown", "content": fmt.Sprintf("**#%d %s**", job.ID, feishucard.SafeOrDash(job.Title, 80)),
		}}
		if duplicate := reviewCardDuplicateBlock(job); duplicate != nil {
			blocks = append(blocks, duplicate)
		}
		confirmed, _ := riskcheck.SplitItems(job.RiskItems)
		if len(confirmed) > 0 || job.RiskLevel == riskcheck.LevelBlock {
			if headline := reviewCardRiskHeadlineBlock(job); headline != nil {
				blocks = append(blocks, headline)
			}
		}
		if len(blocks) == 1 {
			continue
		}
		elements = append(elements, map[string]any{
			"tag": "column_set", "flex_mode": "none",
			"columns": []any{map[string]any{
				"tag": "column", "width": "weighted", "weight": 1,
				"direction": "vertical", "vertical_spacing": "6px", "elements": blocks,
			}},
		})
	}
	if len(elements) == 0 {
		return nil
	}
	return map[string]any{
		"tag": "collapsible_panel", "expanded": false,
		"header": map[string]any{
			"title":               feishucard.PlainText(fmt.Sprintf("风险核查（%d篇有提示）", len(elements))),
			"width":               "auto_when_fold",
			"icon":                map[string]any{"tag": "standard_icon", "token": "down-small-ccm_outlined", "color": "grey"},
			"icon_position":       "follow_text",
			"icon_expanded_angle": -180,
		},
		"vertical_spacing": "8px",
		"elements":         elements,
	}
}

// reviewBatchButtonRow 一行最小号按钮（2026-10-10 用户定）：推进类主操作（发布 / 重新发布）
// → 原文 → 更新到最新 → 下线（最右，2026-10-13 用户：「把下线放在三个按钮的最右边」）。
// 网站文章由标题链接打开，不另设按钮。
// 更新到最新的结果不在这一行，在文章块底部单独一块（见 reviewBatchArticleBlock）。
// 只表示状态、点不了的按钮（不可下线、发布中、已驳回等）不出，状态标签已经说明。
func reviewBatchButtonRow(job publishJob) map[string]any {
	action, leading := reviewBatchActionButton(job)
	buttons := make([]map[string]any, 0, 5)
	if action != nil && leading {
		buttons = append(buttons, action)
	}
	if source := reviewBatchSourceButton(job); source != nil {
		buttons = append(buttons, source)
	}
	if update := reviewCardUpdateLatestButton(job); update != nil {
		buttons = append(buttons, update)
	}
	if action != nil && !leading && !(job.AutoPublished && job.Stage == publishStagePublished) {
		buttons = append(buttons, action)
	}
	columns := make([]any, 0, len(buttons))
	for _, button := range buttons {
		columns = append(columns, map[string]any{
			"tag": "column", "width": "auto", "vertical_align": "center", "elements": []any{button},
		})
	}
	if len(columns) == 0 {
		return nil
	}
	return map[string]any{"tag": "column_set", "flex_mode": "flow", "horizontal_spacing": "8px", "columns": columns}
}

func reviewBatchButton(label, buttonType, icon string) map[string]any {
	return withReviewIcon(feishucard.Button(label, buttonType, "tiny", nil), icon)
}

// reviewBatchActionButton 当前状态唯一的可点操作；没有就返回 nil。leading=true 表示它
// 推进流程，排在按钮行最前。
func reviewBatchActionButton(job publishJob) (map[string]any, bool) {
	return reviewBatchActionButtonAt(job, time.Now().UTC())
}

func reviewBatchActionButtonAt(job publishJob, now time.Time) (map[string]any, bool) {
	switch job.Stage {
	case publishStageAwaitingReview:
		return reviewBatchAwaitingActionButton(job)
	case publishStagePublished:
		if !publishUnpublishAvailable(job, now) {
			return nil, false
		}
		button := reviewBatchButton("下线", "danger", reviewIconUnpublish)
		destination := reviewDestination(job)
		if !reprintOpsLine.owns(job) {
			destination += " "
		}
		confirm := "文章会从 " + destination + "前台下线，在规则窗口内可重新发布。"
		if job.flow().unpublishUnlimited(job) {
			confirm = "文章会从 " + destination + "前台下线，所选原因会记在任务里。"
		} else if reprintOpsLine.owns(job) {
			confirm = "文章会从 " + destination + "前台下线。"
		}
		button["confirm"] = map[string]any{
			"title": feishucard.PlainText("下线这篇文章？"),
			"text":  feishucard.PlainText(confirm),
		}
		button["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{
			"action": feishuCardActionUnpublish, "job_id": job.ID, "lifecycle_version": publishLifecycleCardVersion(job),
		}}}
		return button, false
	case publishStageOffline:
		button := reviewBatchButton("重新发布", "primary_filled", reviewIconPublish)
		prompt := "重新发布这篇文章？"
		if reprintOpsLine.owns(job) {
			prompt = "重新发布到 " + reviewDestination(job) + "？"
		}
		button["confirm"] = map[string]any{
			"title": feishucard.PlainText(prompt),
			"text":  feishucard.PlainText("将使用原审核通过的版本恢复为公开状态。"),
		}
		button["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{
			"action": feishuCardActionRepublish, "job_id": job.ID, "lifecycle_version": publishLifecycleCardVersion(job),
		}}}
		return button, true
	default:
		return nil, false
	}
}

// reviewBatchAwaitingActionButton 待审核稿的发布按钮。风险检查没跑完时不能发布，保留一枚
// 置灰的「检查未完成」——这是卡上唯一说明「为什么没有发布按钮」的地方。
func reviewBatchAwaitingActionButton(job publishJob) (map[string]any, bool) {
	if !riskcheck.AllowsManualApprove(job.RiskLevel) && job.RiskLevel != riskcheck.LevelBlock {
		button := reviewBatchButton("检查未完成", "default", reviewIconAttention)
		button["disabled"] = true
		return button, true
	}
	action := feishuCardActionApprove
	label, buttonType := "发布", "primary_filled"
	confirmTitle := "通过并发布？"
	confirmText := "文章将在 FoodTalks 公开可见。"
	if job.RiskLevel == riskcheck.LevelBlock {
		action, label, buttonType = feishuCardActionForceApprove, "强制发布", "danger"
		confirmTitle = "无视风险阻断，强制发布？"
		confirmText = "风险检查已阻断本文，操作将以你的身份留痕。"
	}
	if reprintOpsLine.owns(job) {
		confirmText = "文章只会发布到 " + reviewDestination(job) + "，不会同步到其他平台。"
		if action == feishuCardActionForceApprove {
			confirmText += "你将跳过风险阻断，操作会以你的身份记录。"
		}
	}
	button := reviewBatchButton(label, buttonType, reviewIconPublish)
	button["confirm"] = map[string]any{"title": feishucard.PlainText(confirmTitle), "text": feishucard.PlainText(confirmText)}
	button["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{
		"action": action, "job_id": job.ID, "review_version": publishReviewCardVersion(job),
	}}}
	return button, true
}

// reviewCardUpdateLatestButton 「更新到最新」（2026-11-30 用户：「这个有办法做到卡片里吗， 我点按钮了之后，所有分发平台更新最新的」）：
// 按公众号最新正文覆盖 FoodTalks 那篇，再把已发出去的第三方平台在原文上改（publish_external_update.go）。已发布的流水线稿才有
// （含已外部分发的，2026-10-10 用户裁定）；后台人工发布稿、缺资讯 ID 或原文链接的不出；FoodTalks 或平台还在更新、FoodTalks
// 待核对时也不出，下面的结果块已说明。
func reviewCardUpdateLatestButton(job publishJob) map[string]any {
	if job.Stage != publishStagePublished || job.PublicationAction == publishPublicationActionManualCMS ||
		job.FoodTalksNewsID <= 0 || strings.TrimSpace(job.SourceURL) == "" ||
		publishedEditConflict(job) != nil || externalUpdatesInFlight(job) {
		return nil
	}
	button := reviewBatchButton("更新到最新", "default", reviewIconUpdate)
	prompt := "抓取公众号最新正文，更新 FoodTalks 和已发布的第三方平台上的这篇，链接不变，不新建文章。"
	if reprintOpsLine.owns(job) {
		prompt = "用公众号最新正文更新 " + reviewDestination(job) + "上的这篇文章，链接不变，不新建文章。"
	}
	button["confirm"] = map[string]any{
		"title": feishucard.PlainText("更新到最新？"),
		"text":  feishucard.PlainText(prompt),
	}
	button["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{
		"action": feishuCardActionUpdateLatest, "job_id": job.ID,
		"update_latest_version": publishUpdateLatestCardVersion(job),
	}}}
	return button
}

// reviewCardUpdateLatestStatus 「更新到最新」的结果：FoodTalks 一行，再是这次更新的每个第三方平台一行（externalUpdateLines），
// 合成一个元素（飞书一张卡最多 200 个元素）。
func reviewCardUpdateLatestStatus(job publishJob) map[string]any {
	var lines []string
	switch job.SourceResyncState {
	case publishSourceResyncQueued, publishSourceResyncPreparing, publishSourceResyncUpdating:
		lines = append(lines, "<font color='grey'>FoodTalks 更新中</font>")
	case publishSourceResyncSucceeded:
		lines = append(lines, "<font color='green'>FoodTalks 已更新 "+feishucard.SafeText(feishucard.FormatTime(job.SourceResyncCompletedAt), 60)+"</font>")
	case publishSourceResyncFailed:
		reason := feishucard.SafeText(job.SourceResyncError, 180)
		if reprintOpsLine.owns(job) {
			reason = opsText(opsReadError(job.SourceResyncError))
		}
		lines = append(lines, "<font color='red'>FoodTalks 没更新上："+reason+"</font>")
	case publishSourceResyncReconciliationRequired:
		lines = append(lines, "<font color='orange'>FoodTalks 更新结果待核对，系统不会自动重试</font>")
	}
	lines = append(lines, externalUpdateLines(job)...)
	if len(lines) == 0 {
		return nil
	}
	return map[string]any{"tag": "markdown", "text_size": "notation", "content": strings.Join(lines, "\n")}
}

// reviewCardTagsWithForced 在 header 标签末尾追加「强制发布」红标（仅 ReviewForced
// 任务）：群里长期留存的卡必须一眼看出这篇是无视阻断结论发出去的。
