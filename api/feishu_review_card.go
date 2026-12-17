package main

// feishu_review_card.go — 飞书审核卡片 JSON 构建（施工图 M4，卡片规范以
// feishu-cardkit skill references 为权威，不凭记忆写字段）。
//
// 卡片红线（cardkit skill）：
//   - 一律禁 emoji；
//   - schema 2.0 严格模式：不用 note / action 容器（会报 200861 unsupported tag），
//     横排按钮用 column_set、小灰字用 markdown text_size=notation；
//   - 「通过并发布」必须带 confirm 二次确认（发布是唯一不可逆动作）；
//   - 按钮层级照规范 §9：primary_filled 主操作（带 done_outlined）/ danger 危险
//     （权威示例「驳回」不带 icon）/ default 工具（带 preview_outlined）；
//   - config.update_multi=true：回调响应带新卡时群内所有人同步看到终态。
//
// 状态色联动（规范 §4）：蓝=待审核（tag 黄）、绿=已发布（succeed_filled + tag 绿）、
// 红=已驳回/失败、橙=公开结果待核对。

import (
	"fmt"
	"log"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// feishuCardActionApprove / Reject 回调 value 的 action 取值（发送与回调两侧共用，
// 字面量漂移会让按钮点了没反应）。
const (
	feishuCardActionApprove            = "approve"
	feishuCardActionReject             = "reject"
	feishuCardActionUnpublish          = "unpublish"
	feishuCardActionRepublish          = "republish"
	feishuCardActionDistributeExternal = "distribute_external"
	feishuCardActionUpdateLatest       = "update_latest"
	// 阻断级风险卡上的强制发布（2026-08-07 用户裁定：阻断只当警示不当锁）。
	feishuCardActionForceApprove = "force_approve"
)

const reviewCardHeaderTitle = "网站发布审核"

// publishJobReviewCardCover 审核卡上的封面图（publishJob 内嵌，JSON 平铺；在任务里排在进审核时刻之后，所以和
// publishJobReviewCard 分开两段）。
type publishJobReviewCardCover struct {
	// ReviewCoverImgKey 待审核卡上传封面时拿到的飞书 img_key。终态卡复用它，
	// 才能在审核通过后仍然展示封面——卡片回调必须同步返回新卡，不能在那里
	// 现走一次图片上传。旧任务没有这个值时终态卡自动退化为无封面单列。
	ReviewCoverImgKey string `json:"review_cover_img_key,omitempty"`
	// ReviewThumbImgKey 审核聚合卡的方形封面（公众号编辑选的 1:1 封面，没有时由横版封面
	// 居中裁出，thumbFeishuCoverJPEG）。由建聚合卡前的 prepareReviewThumbs 按需补传，
	// 失败时聚合卡退回 ReviewCoverImgKey（补成正方形的横版封面）。
	ReviewThumbImgKey string `json:"review_thumb_img_key,omitempty"`
}

// buildReviewBatchCard 把同一投递批次的文章收进一张卡：每篇一个浅灰块（版式见
// reviewBatchArticleBlock），篇与篇之间靠 8px 间距分开，最后是折叠的风险核查。
// 头部不放图标，标题与正文共用左边线（用户：「极其极其讨厌对不齐」）。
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
		return buildReprintCard(jobs[0], jobs[0].reprintCardState())
	}
	return renderReviewBatch(jobs, icons, "")
}

func buildReprintCard(job publishJob, state opsCardState) map[string]any {
	return renderReviewBatch([]publishJob{job}, nil, state)
}

func renderReviewBatch(jobs []publishJob, icons reviewCardIcons, state opsCardState) map[string]any {
	var card map[string]any
	for _, compact := range []bool{false, true} {
		for _, withIcons := range []reviewCardIcons{icons, nil} {
			card = composeReviewBatchState(jobs, withIcons, compact, state)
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
	return composeReviewBatchState(jobs, icons, compact, "")
}

func composeReviewBatchState(jobs []publishJob, icons reviewCardIcons, compact bool, state opsCardState) map[string]any {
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
		if info := reprintCardLocation(job); info != "" {
			elements = append(elements, map[string]any{"tag": "markdown", "text_size": "notation", "content": info})
		}
		// 原卡的原因表单放在交互容器外，选择原因不会打开文章。
		if reprintOpsLine.owns(job) && job.Stage == publishStageAwaitingReview {
			elements = append(elements, reprintReasonForm(job))
			if state == opsRejectForm {
				elements = append(elements, feishucard.InlineButtons(reprintCardButton(job, "返回", opsRejectCancel)))
			}
		}
		if job.AutoPublished && job.Stage == publishStagePublished {
			if action, _ := reviewBatchActionButton(job); action != nil {
				elements = append(elements, opsReasonForm(job.ID, action, true))
			}
		}
		if version := reprintFeedbackVersion(job); version != "" {
			elements = append(elements, siteFeedbackCardElements(opsReprint, job.ID, version, compact)...)
		}
		if info := reprintRejectionText(job); info != "" {
			elements = append(elements, map[string]any{"tag": "markdown", "content": info})
		}
		if job.AutoPublished && job.Stage == publishStageOffline {
			elements = append(elements, map[string]any{"tag": "markdown", "content": "下线原因：" + reasonLabel(job.UnpublishReason)})
		}
		if job.Stage != publishStageAwaitingReview {
			elements = appendOpsPause(elements, reprintOpsLine, job.ID, job.PausedAt)
		}
		if reprintOpsLine.owns(job) {
			if msg := reprintFailureText(job); msg != "" {
				elements = append(elements, map[string]any{"tag": "markdown", "content": msg})
			}
		}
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
	if len(jobs) == 1 && published == 1 && reprintOpsLine.owns(jobs[0]) {
		label, _ := reviewBatchStatus(jobs[0])
		return date + " · " + label + " · " + publishUnpublishWindowLabel(jobs[0], time.Now().UTC())
	}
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
	if (job.AutoIntake || reprintOpsLine.owns(job) && job.ReviewEnteredAt != "") && job.Stage == publishStageAwaitingReview && job.MachineReview == reviewHold {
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
	if len(jobs) > 0 && reprintOpsLine.owns(jobs[0]) {
		return siteForDisplay(jobs[0].FoodTalksSite).fullLabel + "自动转载"
	}
	if len(jobs) > 0 && jobs[0].FoodTalksSite == foodTalksSiteTest {
		return "FoodTalks 测试站自动转载"
	}
	return reviewBatchCardTitle
}

// 系统关卡只展示操作记录里的说明，不能把它写成编辑的不发理由。
func reprintRejectionText(job publishJob) string {
	if job.Stage != publishStageRejected || !reprintOpsLine.owns(job) {
		return ""
	}
	if job.ReviewedBy == publishStaleCleanupActor {
		if n := len(job.History); n > 0 {
			last := job.History[n-1]
			if last.By == publishStaleCleanupActor && last.Action == publishReviewReject {
				return feishucard.SafeText(last.Reason, 160)
			}
		}
		return ""
	}
	reason := reasonLabel(job.RejectReason)
	if job.RejectNote != "" {
		if reason != "" {
			reason += "，"
		}
		reason += feishucard.SafeText(job.RejectNote, siteFeedbackNoteMaxRunes)
	}
	if job.MachineReview == reviewBlock && reason == "" {
		reason = feishucard.SafeText(job.MachineReviewReason, 160)
	}
	if reason != "" {
		return "不发原因：" + reason
	}
	return ""
}

// 后台入口独立于整块预览热区。任务号和资讯编号属于不同系统。
func reprintCardLocation(job publishJob) string {
	site, ok := foodTalksSiteByKey(job.FoodTalksSite)
	if !ok || !reprintOpsLine.owns(job) || job.FoodTalksNewsID <= 0 {
		return ""
	}
	prefix := ""
	switch job.Stage {
	case publishStageAwaitingReview:
		prefix = "点标题预览，确认后再发布。"
	case publishStagePublished:
		prefix = "点标题查看已发布文章。"
	}
	return fmt.Sprintf("%s[%s后台](%s)  资讯编号 %d", prefix, site.fullLabel, site.adminHome, job.FoodTalksNewsID)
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
	case job.Stage == publishStageRejected && job.flow().rejectedStatus(job) != "":
		return job.flow().rejectedStatus(job), "neutral"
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
		if reprintOpsLine.owns(job) {
			var notes []string
			_, pending := riskcheck.SplitItems(job.RiskItems)
			if len(pending) > 0 {
				notes = append(notes, reviewCardRiskItemList(pending, 160, 160))
			}
			for _, f := range job.ProofreadReminder.Findings {
				notes = append(notes, fmt.Sprintf("原句：%s\n错处：%s\n改为：%s", feishucard.SafeText(f.Evidence, 300), feishucard.SafeText(f.Wrong, 100), feishucard.SafeText(f.Correct, 100)))
			}
			if len(notes) > 0 {
				blocks = append(blocks, map[string]any{"tag": "markdown", "content": strings.Join(notes, "\n\n")})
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
	if row := job.flow().awaitingButtonRow(job); row != nil {
		return row
	}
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
	if reprintCardRetryable(job) {
		return reprintCardButton(job, "重试", opsRetry), true
	}
	switch job.Stage {
	case publishStageAwaitingReview:
		return reviewBatchAwaitingActionButton(job)
	case publishStagePublished:
		if !publishUnpublishAvailable(job, time.Now().UTC()) {
			return nil, false
		}
		button := reviewBatchButton("下线", "danger", reviewIconUnpublish)
		confirm := "文章会从 " + reviewDestination(job) + " 前台下线，在规则窗口内可重新发布。"
		if job.flow().unpublishUnlimited(job) {
			confirm = "文章会从 " + reviewDestination(job) + " 前台下线，所选原因会记在任务里。"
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
		prompt = "用公众号最新正文更新 " + reviewDestination(job) + " 上的这篇文章，链接不变，不新建文章。"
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
		lines = append(lines, "<font color='red'>FoodTalks 没更新上："+feishucard.SafeText(job.SourceResyncError, 180)+"</font>")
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
func reviewCardTagsWithForced(job publishJob, tags ...any) []any {
	if !job.ReviewForced {
		return tags
	}
	return append(tags, map[string]any{
		"tag": "text_tag", "text": feishucard.PlainText("强制发布"), "color": "red",
	})
}

// buildReviewPendingCard 待审核卡：蓝 header + 「待审核」黄 tag + grey-100 信息色块
// （封面/标题/标签/摘要/预览）+ 基础信息 + AI 优化说明段 + 审核按钮行。
// 预览键使用稳定的本站签名入口，每次点击现铸 FoodTalks 短期 token 后跳到官方预览页；
// 原文链接降为基础信息一行。
// coverImgKey 是封面图经飞书图片素材接口转存后的 img_key（卡片 img 元素只认
// img_key）；上传失败或无封面时传空串 → 卡片不带图，其余不变（卡片永不阻塞流水线）。
func buildReviewPendingCard(job publishJob, coverImgKey string) map[string]any {
	if reprintOpsLine.owns(job) {
		if coverImgKey != "" {
			job.ReviewCoverImgKey = coverImgKey
		}
		return buildReviewBatchCard([]publishJob{job})
	}
	approveValue := map[string]any{"action": feishuCardActionApprove, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}
	rejectValue := map[string]any{"action": feishuCardActionReject, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}
	approveButton := map[string]any{
		"tag":   "button",
		"text":  feishucard.PlainText("通过并发布"),
		"type":  "primary_filled",
		"size":  "medium",
		"width": "fill",
		"icon":  map[string]any{"tag": "standard_icon", "token": "done_outlined"},
		"confirm": map[string]any{
			"title": feishucard.PlainText("通过并发布？"),
			"text":  feishucard.PlainText("发布公开动作不可逆；如需纠正内容，可在配置的窗口内下线，之后也能重新发布。"),
		},
		"behaviors": []any{map[string]any{"type": "callback", "value": approveValue}},
	}
	rejectButton := map[string]any{
		"tag":   "button",
		"text":  feishucard.PlainText("驳回"),
		"type":  "danger",
		"size":  "medium",
		"width": "fill",
		"confirm": map[string]any{
			"title": feishucard.PlainText("驳回该文章？"),
			"text":  feishucard.PlainText("驳回后任务终止，文章保留在 FoodTalks 草稿态，不对外可见。"),
		},
		"behaviors": []any{map[string]any{"type": "callback", "value": rejectValue}},
	}
	buttons := feishucard.ButtonRow(approveButton, rejectButton)
	if !riskcheck.AllowsManualApprove(job.RiskLevel) {
		// 缺失/未知级别（检查没跑完）仍只呈现驳回；阻断级给「强制发布」显式出口
		//（2026-08-07 用户裁定），确认文案明说是在无视阻断结论。
		buttons = feishucard.ButtonRow(rejectButton)
		if job.RiskLevel == riskcheck.LevelBlock {
			forceValue := map[string]any{"action": feishuCardActionForceApprove, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}
			forceButton := map[string]any{
				"tag":   "button",
				"text":  feishucard.PlainText("强制发布"),
				"type":  "danger",
				"size":  "medium",
				"width": "fill",
				"confirm": map[string]any{
					"title": feishucard.PlainText("无视风险阻断，强制发布？"),
					"text":  feishucard.PlainText("风险检查判定为阻断级。强制发布将忽略该结论，文章公开可见且不可逆，操作以你的名义留痕。"),
				},
				"behaviors": []any{map[string]any{"type": "callback", "value": forceValue}},
			}
			buttons = feishucard.ButtonRow(forceButton, rejectButton)
		}
	}
	elements := []any{reviewCardHeroBlock(job, coverImgKey), reviewCardInfoBlock(job, true)}
	if dup := reviewCardDuplicateBlock(job); dup != nil {
		elements = append(elements, dup)
	}
	if headline := reviewCardRiskHeadlineBlock(job); headline != nil {
		elements = append(elements, headline)
	}
	if details := reviewCardDetailsPanel(job); details != nil {
		elements = append(elements, details)
	}
	elements = append(elements, buttons)
	headerTemplate := "blue"
	headerTagColor := "yellow"
	headerTagText := reviewPendingStatusText(job)
	if job.RiskLevel == riskcheck.LevelBlock {
		headerTemplate = "red"
		headerTagColor = "red"
		headerTagText = "风险阻断"
	} else if !riskcheck.LevelKnown(job.RiskLevel) {
		headerTemplate = "orange"
		headerTagColor = "orange"
		headerTagText = "风险未完成"
	}
	return map[string]any{
		"schema": "2.0",
		"config": map[string]any{"update_multi": true, "width_mode": "default"},
		"header": map[string]any{
			"template": headerTemplate,
			"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
			"title":    feishucard.PlainText(reviewCardHeaderTitle),
			"subtitle": feishucard.PlainText(fmt.Sprintf("%s · 任务 #%d", reviewCardEnvironmentLabel(job), job.ID)),
			"text_tag_list": []any{map[string]any{
				"tag": "text_tag", "text": feishucard.PlainText(headerTagText), "color": headerTagColor,
			}},
		},
		"body": map[string]any{
			"direction":        "vertical",
			"padding":          "12px 12px 16px 12px",
			"vertical_spacing": "12px",
			"horizontal_align": "left",
			"vertical_align":   "top",
			"elements":         elements,
		},
	}
}

// buildReviewPublishingCard approve 已被 CAS 接受后立即返回的无按钮进度卡。FoodTalks
// PUT 在后台执行，回调不等待外部网络；失败/成功都可由任务详情与终态通知追踪。
func buildReviewPublishingCard(job publishJob) map[string]any {
	if reprintOpsLine.owns(job) {
		return buildReprintCard(job, job.reprintCardState())
	}
	elements := []any{reviewCardInfoBlock(job, false), map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   reviewCardAuditTrail(job, "已通过本文，后台正在发布"),
	}}
	return feishucard.Card(map[string]any{
		"template": "blue",
		"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
		"title":    feishucard.PlainText(reviewCardHeaderTitle),
		"subtitle": feishucard.PlainText("请求已受理，最终结果以随后终态卡为准"),
		"text_tag_list": reviewCardTagsWithForced(job, map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("发布中"), "color": "blue",
		}),
	}, map[string]any{
		"direction": "vertical", "padding": "12px 12px 12px 12px",
		"vertical_spacing": "8px", "elements": elements,
	})
}

// buildReviewLifecycleProgressCard 保留发布、下线、重新发布的“已受理”中间态，
// 但始终由同一张卡片更新到最终状态。
func buildReviewLifecycleProgressCard(job publishJob, action string) map[string]any {
	label := "处理中"
	content := "后台正在处理这篇文章，最终结果会更新到同一张卡片。"
	switch action {
	case feishuCardActionUnpublish:
		label = "下线中"
		content = "已受理下线请求，正在等待 FoodTalks 返回最终结果。"
	case feishuCardActionRepublish:
		label = "重新发布中"
		content = "已受理重新发布请求，正在等待 FoodTalks 返回最终结果。"
	}
	elements := []any{reviewCardInfoBlock(job, false), map[string]any{
		"tag": "markdown", "text_size": "notation",
		"content": content + "\n\n" + reviewCardAuditTrail(job, content),
	}}
	elements = append(elements, reviewCardExternalDistributionElements(job, false)...)
	return feishucard.Card(map[string]any{
		"template": "blue",
		"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
		"title":    feishucard.PlainText(reviewCardHeaderTitle),
		"subtitle": feishucard.PlainText("请求已受理，最终结果以随后终态卡为准"),
		"text_tag_list": []any{map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText(label), "color": "blue",
		}},
	}, map[string]any{
		"direction": "vertical", "padding": "12px 12px 12px 12px",
		"vertical_spacing": "8px", "elements": elements,
	})
}

// buildReviewDoneCard 终态卡：按 job 当前终态渲染。approve → 绿「已发布」+ 查看文章；
// reject → 红「已驳回」。底部一行操作留痕（person capsule + 动作 + 时间，规范 §6.4）。
//
// 终态卡与待审核卡共用 reviewCardHeroBlock：审核前能看到的封面、标题、标签、摘要、
// 预览与原文链接，审核后必须一个不少。这张卡在群里会长期留存，是事后回看「发了什么」
// 的唯一入口；只留来源/作者/时间和任务号，等于把一篇文章压成一个查不动的编号。
// 封面用待审核时存下的 img_key（卡片回调要同步返回新卡，不能在这里现传图片）。
func buildReviewDoneCard(job publishJob) map[string]any {
	if reprintOpsLine.owns(job) || job.Stage == publishStageRejected && job.ReviewedBy == publishStaleCleanupActor {
		return buildReviewBatchCard([]publishJob{job})
	}
	published := job.Stage == publishStagePublished
	offline := job.Stage == publishStageOffline
	header := map[string]any{
		"title": feishucard.PlainText(reviewCardHeaderTitle),
	}
	var actionLabel string
	elements := []any{
		reviewCardHeroBlock(job, strings.TrimSpace(job.ReviewCoverImgKey)),
		reviewCardInfoBlock(job, false),
	}
	if published {
		header["template"] = "green"
		header["icon"] = map[string]any{"tag": "standard_icon", "token": "succeed_filled"}
		header["subtitle"] = feishucard.PlainText("文章已在 FoodTalks 公开可见 · " + publishUnpublishWindowLabel(job, time.Now().UTC()))
		header["text_tag_list"] = reviewCardTagsWithForced(job, map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("已发布"), "color": "green",
		})
		actionLabel = "通过并发布了本文"
		if job.ReviewedBy == publishAutoPublishActor {
			actionLabel = "自动发布了本文"
		}
		if job.ReviewForced {
			actionLabel = "强制发布了本文（当时风险结论为阻断级）"
		}
		if job.PublicationAction == publishPublicationActionRepublish {
			actionLabel = "重新发布了本文"
		}
		if job.PublicationAction == publishPublicationActionManualCMS {
			actionLabel = "确认本文已由人工在后台发布"
			elements = append(elements, map[string]any{
				"tag":       "markdown",
				"text_size": "notation",
				"content":   "**备注：** 这篇文章是人工手动后台发布",
				"margin":    "4px 0px 0px 0px",
			})
		}
		if job.ArticleURL != "" {
			elements = append(elements, feishucard.ButtonRow(map[string]any{
				"tag":   "button",
				"text":  feishucard.PlainText("查看文章"),
				"type":  "default",
				"size":  "medium",
				"width": "fill",
				"icon":  map[string]any{"tag": "standard_icon", "token": "preview_outlined"},
				"behaviors": []any{map[string]any{
					"type": "open_url", "default_url": job.ArticleURL,
					"pc_url": "", "ios_url": "", "android_url": "",
				}},
			}))
		}
		elements = append(elements, reviewCardExternalDistributionElements(job, true)...)
		if publishUnpublishAvailable(job, time.Now().UTC()) {
			unpublishValue := map[string]any{
				"action": feishuCardActionUnpublish, "job_id": job.ID,
				"lifecycle_version": publishLifecycleCardVersion(job),
			}
			elements = append(elements, feishucard.ButtonRow(map[string]any{
				"tag": "button", "text": feishucard.PlainText("下线文章"), "type": "danger",
				"size": "medium", "width": "fill",
				"confirm": map[string]any{
					"title": feishucard.PlainText("下线这篇文章？"),
					"text":  feishucard.PlainText("文章会暂时从 FoodTalks 前台下线，仍可在窗口内重新发布。"),
				},
				"behaviors": []any{map[string]any{"type": "callback", "value": unpublishValue}},
			}))
		}
	} else if offline {
		header["template"] = "orange"
		header["icon"] = map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"}
		header["subtitle"] = feishucard.PlainText("文章已下线，可重新发布")
		header["text_tag_list"] = []any{map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("已下线"), "color": "orange",
		}}
		actionLabel = "下线了本文"
		republishValue := map[string]any{
			"action": feishuCardActionRepublish, "job_id": job.ID,
			"lifecycle_version": publishLifecycleCardVersion(job),
		}
		elements = append(elements, feishucard.ButtonRow(map[string]any{
			"tag": "button", "text": feishucard.PlainText("重新发布"), "type": "primary_filled",
			"size": "medium", "width": "fill",
			"confirm": map[string]any{
				"title": feishucard.PlainText("重新发布这篇文章？"),
				"text":  feishucard.PlainText("将使用原审核通过的版本恢复为公开状态。"),
			},
			"behaviors": []any{map[string]any{"type": "callback", "value": republishValue}},
		}))
		// 外部平台与 FoodTalks 生命周期彼此独立。若下线前已经发起分发，仍需在
		// 同一张卡上保留其最终结果；但不再提供新的分发入口。
		elements = append(elements, reviewCardExternalDistributionElements(job, false)...)
	} else {
		header["template"] = "red"
		header["subtitle"] = feishucard.PlainText("任务终止，文章保留在 FoodTalks 草稿态")
		header["text_tag_list"] = []any{map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("已驳回"), "color": "red",
		}}
		actionLabel = "驳回了本文"
	}
	elements = append(elements, map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   reviewCardAuditTrail(job, actionLabel),
		"margin":    "4px 0px 0px 0px",
	})
	return feishucard.Card(header, map[string]any{
		"direction":        "vertical",
		"padding":          "12px 12px 12px 12px",
		"vertical_spacing": "8px",
		"horizontal_align": "left",
		"vertical_align":   "top",
		"elements":         elements,
	})
}

var (
	externalReasonSizeRe = regexp.MustCompile(`(\d+)\s*[x×*]\s*(\d+)`)
)

// externalLaneFailureReason 失败原因的人话。经分发服务的落盘时就写成了人话（publish_external_robot.go），
// 原样用。云梭（2026-10-24 下线）旧 lane 的回执说的是旧通道为什么没发出去（登录失效、超时），重新存草稿
// 走的是分发服务，这些话只会误导，不写；只留重存时照样要改的封面尺寸。
func externalLaneFailureReason(lane publishExternalLane) string {
	raw := strings.TrimSpace(plaintext.FirstNonEmpty(lane.Remark, lane.Error))
	if lane.Driver == externalDriverRobot {
		return raw
	}
	if strings.Contains(raw, "封面图尺寸过小") {
		sizes := externalReasonSizeRe.FindAllStringSubmatch(raw, -1)
		reason := "封面图太小"
		if len(sizes) >= 2 {
			reason += fmt.Sprintf("（%s×%s，要求至少 %s×%s）", sizes[0][1], sizes[0][2], sizes[1][1], sizes[1][2])
		} else if len(sizes) == 1 {
			reason += fmt.Sprintf("（%s×%s）", sizes[0][1], sizes[0][2])
		}
		return reason
	}
	return ""
}

// buildReviewIssueCard 是发布窗口的异常终态：仍更新原审核卡，不另起一张通知卡。
// uncertain=true 表示外部 PUT 的结果无法确认，不能误报为失败，也不能自动重试。
func buildReviewIssueCard(job publishJob, uncertain bool) map[string]any {
	header := map[string]any{
		"title":    feishucard.PlainText(reviewCardHeaderTitle),
		"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
		"template": "red",
	}
	status := "发布失败"
	subtitle := "公开请求未完成，文章仍保留在 FoodTalks 草稿态"
	actionLabel := "发布失败"
	color := "red"
	if job.PublicationAction == publishPublicationActionUnpublish {
		status = "下线失败"
		subtitle = "下线请求未完成，文章仍保持公开状态"
		actionLabel = "下线失败"
	} else if job.PublicationAction == publishPublicationActionRepublish {
		status = "重新发布失败"
		subtitle = "重新发布请求未完成，文章仍保持下线状态"
		actionLabel = "重新发布失败"
	}
	if uncertain {
		header["template"] = "orange"
		status = "待人工核对"
		subtitle = "操作结果暂时无法确认，请先核对网站状态"
		actionLabel = "操作结果待核对"
		color = "orange"
	}
	header["subtitle"] = feishucard.PlainText(subtitle)
	header["text_tag_list"] = []any{map[string]any{
		"tag": "text_tag", "text": feishucard.PlainText(status), "color": color,
	}}
	// 异常卡同样长期留在群里，且往往需要有人接手排查——不能只留一个任务号，
	// 让人无从判断是哪篇文章出的问题（与终态卡同口径）。
	elements := []any{
		reviewCardHeroBlock(job, strings.TrimSpace(job.ReviewCoverImgKey)),
		reviewCardInfoBlock(job, false),
		map[string]any{
			"tag":       "markdown",
			"text_size": "notation",
			"content":   "<font color='grey'>处理说明</font>\n" + feishucard.SafeOrDash(job.Error, 600),
		}}
	elements = append(elements, reviewCardExternalDistributionElements(job, false)...)
	elements = append(elements, map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   reviewCardAuditTrail(job, actionLabel),
		"margin":    "4px 0px 0px 0px",
	})
	return feishucard.Card(header, map[string]any{
		"direction":        "vertical",
		"padding":          "12px 12px 12px 12px",
		"vertical_spacing": "8px",
		"horizontal_align": "left",
		"vertical_align":   "top",
		"elements":         elements,
	})
}

// reviewCardHeroBlock 把封面、标题、标签、摘要和预览键收进同一个横向媒体容器：
// 封面素材已在上传前生成方形画布，在紧凑左栏内等比显示；文案列占据剩余宽度，
// 原图不被裁切且竖图不再主导整卡高度。无封面时自动退化为单列，不留空白占位。
func reviewCardHeroBlock(job publishJob, coverImgKey string) map[string]any {
	columns := []any{}
	if coverImgKey != "" {
		columns = append(columns, map[string]any{
			"tag":            "column",
			"width":          "104px",
			"direction":      "vertical",
			"vertical_align": "top",
			"elements": []any{map[string]any{
				"tag":           "img",
				"img_key":       coverImgKey,
				"alt":           feishucard.PlainText("文章封面图"),
				"scale_type":    "fit_horizontal",
				"corner_radius": "8px",
			}},
		})
	}
	copyElements := []any{map[string]any{
		"tag": "markdown", "content": fmt.Sprintf("**%s**", feishucard.SafeText(job.Title, 200)),
	}}
	if tags := reviewCardTagMarkup(job.Tags); tags != "" {
		copyElements = append(copyElements, map[string]any{"tag": "markdown", "content": tags})
	}
	copyElements = append(copyElements, map[string]any{
		"tag": "div",
		"text": map[string]any{
			"tag": "plain_text", "content": feishucard.SafeOrDash(job.Summary, 500), "lines": 3,
		},
	})
	copyElements = append(copyElements, map[string]any{
		"tag": "markdown", "content": reviewCardArticleLinks(job), "text_size": "notation",
	})
	columns = append(columns, map[string]any{
		"tag":              "column",
		"width":            "weighted",
		"weight":           1,
		"direction":        "vertical",
		"vertical_align":   "top",
		"vertical_spacing": "6px",
		"elements":         copyElements,
	})
	return map[string]any{
		"tag":                "column_set",
		"flex_mode":          "none",
		"horizontal_spacing": "12px",
		"columns":            columns,
	}
}

func reviewCardArticleLinks(job publishJob) string {
	links := []string{fmt.Sprintf("[预览效果](%s)", feishucard.SafeURL(publishPreviewURL(job.ID)))}
	if sourceURL := feishucard.SafeURL(job.SourceURL); sourceURL != "" {
		links = append(links, fmt.Sprintf("[原文](%s)", sourceURL))
	}
	return strings.Join(links, "　·　")
}

// reviewCardTagMarkup 把 AI/规则生成的文章标签渲染成飞书原生 text_tag，而不是逗号文本。
func reviewCardTagMarkup(tags []string) string {
	items := make([]string, 0, len(tags))
	for _, tag := range tags {
		if safe := feishucard.SafeText(tag, 40); safe != "" {
			items = append(items, fmt.Sprintf("<text_tag color='blue'>%s</text_tag>", safe))
		}
	}
	return strings.Join(items, " ")
}

// reviewCardInfoBlock 把来源、作者、进站时间、目标环境和风险结论压成两行轻量上下文，
// 不再用第二层灰色卡片与主内容争夺视觉焦点。
//
// compact=true 用于待审核卡：那里 header 副标题已经写了「环境 · 任务 #N」，首屏也
// 已有独立的检查结论块，再重复一遍环境、任务号和风险标签就是同义信息刷三遍
// （真机截图实证：副标题与信息行第二行一字不差）。其余卡片的 header 副标题是状态
// 文案、不带任务号，仍需这一行兜住身份与当时的风险结论。
func reviewCardInfoBlock(job publishJob, compact bool) map[string]any {
	sourceName := job.SourceName
	if sourceName == "" {
		sourceName = "未知"
	}
	content := fmt.Sprintf(
		"<font color='grey'>来源</font> %s　·　<font color='grey'>作者</font> %s　·　<font color='grey'>进站</font> %s",
		feishucard.SafeText(sourceName, 100),
		feishucard.SafeOrDash(job.Author, 100),
		feishucard.FormatTime(job.UpdatedAt))
	if !compact {
		content += fmt.Sprintf("\n<font color='grey'>%s　·　任务 #%d</font>　%s",
			reviewCardEnvironmentLabel(job), job.ID, reviewCardRiskTag(job.RiskLevel))
	}
	return map[string]any{
		"tag": "markdown", "content": content, "text_size": "notation",
	}
}

func reviewCardEnvironmentLabel(job publishJob) string {
	if job.FoodTalksSite == foodTalksSiteTest {
		return foodTalksSiteLabel(job.FoodTalksSite)
	}
	u, err := url.Parse(siteFrontURL())
	if err != nil {
		return "FoodTalks"
	}
	host := strings.ToLower(u.Hostname())
	if host == "foodtalks.cn" || host == "www.foodtalks.cn" {
		return "FoodTalks 正式环境"
	}
	if host == "localhost" || host == "127.0.0.1" || strings.Contains(host, "test") {
		return "FoodTalks 测试环境"
	}
	return "FoodTalks"
}

func reviewCardRiskTag(level string) string {
	switch level {
	case riskcheck.LevelPass:
		return "<text_tag color='neutral'>检查通过</text_tag>"
	case riskcheck.LevelWarning:
		return "<text_tag color='yellow'>风险提醒</text_tag>"
	case riskcheck.LevelBlock:
		return "<text_tag color='red'>风险阻断</text_tag>"
	default:
		return "<text_tag color='orange'>检查未完成</text_tag>"
	}
}

// reviewPendingStatusText 待审核状态字：站上已有同名已发布稿时写明「重复发布」
// （2026-10-26 用户裁定），审核人在标题行就能看到，不用翻到风险核查。
func reviewPendingStatusText(job publishJob) string {
	if job.SiteDuplicateNewsID > 0 {
		return "待审核·重复发布"
	}
	return "待审核"
}

// reviewCardDuplicateBlock 同题防重提醒（2026-08-14 用户裁定：手工发布优先）。
// 站上已有同名已发布稿时标红——审核人此时点「通过」，发布阶段也会被硬闸拦下，
// 这里提前把原因摆在眼前，别让人白点一次。
func reviewCardDuplicateBlock(job publishJob) map[string]any {
	if job.SiteDuplicateNewsID <= 0 {
		return nil
	}
	link := feishucard.SafeURL(publishJobFrontURL(job) + "/news/" + strconv.FormatInt(job.SiteDuplicateNewsID, 10))
	return map[string]any{
		"tag": "markdown",
		"content": fmt.Sprintf(
			"<text_tag color='red'>同题防重</text_tag> <font color='red'>**站上已有同名已发布文章**</font>：[news/%d](%s)。手工发布优先——请驳回本稿；确需以本稿为准时，先下线该文章再通过。",
			job.SiteDuplicateNewsID, link),
	}
}

// reviewCardRiskHeadlineBlock 审核卡首屏唯一的检查结论（2026-08-08 用户裁定）。
//
// 首屏只放**已证实的实质性问题**：一句话结论（≤100 字）+ 至多 3 条逐条指认。
// 转载授权、证明不了的存疑项、排版说明这些每篇都长一个样的内容全部沉到折叠的
// 完整检查报告里——审核人扫一眼就要下判断，重复内容占满首屏等于什么都没说。
// 没有已证实问题时这里只剩一行小字，明确区分「干净」与「有几条待核」，
// 绝不因为模型没标 certainty 就谎称检查通过。
func reviewCardRiskHeadlineBlock(job publishJob) map[string]any {
	if strings.TrimSpace(job.RiskLevel) == "" && strings.TrimSpace(job.RiskHeadline) == "" {
		return nil
	}
	confirmed, _ := riskcheck.SplitItems(job.RiskItems)
	headline := feishucard.SafeText(riskcheck.HeadlineOrFallback(job.risk()), riskcheck.HeadlineMaxRunes)
	if len(confirmed) > 0 {
		return reviewCardConfirmedRiskBlock(confirmed, headline)
	}
	// 无已证实问题：一行小字，不与标题摘要争视觉焦点。
	//
	// 正常态**不挂状态标签**：标签写「无实质性错误」、后面紧跟「未发现可证实的
	// 实质性错误」，是同一句话说两遍（2026-08-08 真机截图）；而且它和标题下方的
	// 蓝色文章标签形状一模一样、语义完全不同，扫一眼容易混。标签只留给阻断和
	// 检查未完成这两种真正的异常——那时它才携带信息。
	var content strings.Builder
	switch {
	case !riskcheck.LevelKnown(job.RiskLevel) || riskcheck.HasSystemFailure(job.RiskItems):
		// 检查跑失败的任务会被 fallback 降级成 warning（级别看着正常），但它没查过
		// 任何东西。这种必须挂橙标，不能混进「正常态」那条安静的灰字里。
		content.WriteString("<text_tag color='orange'>检查未完成</text_tag> ")
	case job.RiskLevel == riskcheck.LevelBlock:
		// 阻断级即使没有已证实条目也绝不能显示成绿色「无实质性错误」——
		// header 是红的，首屏说没事，等于教审核人无视阻断结论。
		content.WriteString("<text_tag color='red'>风险阻断</text_tag> ")
	default:
		content.WriteString("<font color='grey'>检查结论　</font>")
	}
	content.WriteString("<font color='grey'>")
	content.WriteString(headline)
	content.WriteString("</font>")
	return map[string]any{
		"tag": "markdown", "content": content.String(), "text_size": "notation",
		// 与上方来源行贴成一组「这篇文章的背景信息」，同折叠条、按钮拉开距离：
		// 四行等距平铺会让卡片下半身散掉。
		"margin": "-6px 0px 0px 0px",
	}
}

// reviewCardConfirmedRiskBlock 已证实问题的红色块——审核人唯一必须停下来看的东西。
//
// 四条排版纪律（2026-08-08 真机截图 + 用户反馈后定的）：
//   - **层级靠元素间距，不靠换行符**：飞书 markdown 吃掉单个 \n，同一段里的
//     「原句」会直接粘在上一句尾巴上（`…是平昌冬奥会原句 2018年的…`）。每一行
//     都必须是独立元素，由 column 的 vertical_spacing 分隔。
//   - **状态标签不进正文首**：块顶只放一个灰色小标题，与折叠区的「检查结论」
//     「排版说明」同一套语法；状态色由 header 的 template 与 text_tag 承担，
//     红底本身已经在喊「这里有问题」，正文再插一个红标签就是第三遍编码同一件事
//     （cardkit alert-form 脚手架同样是第一行直接给结论，不内联标签）。
//   - **不重复说同一件事**：只有一条问题时省掉 headline——它和该条 reason 本来
//     就是同一句话的两种写法，并排放着像复读。多条时 headline 才有概括价值，
//     此时条目改用无序列表，让「概括 + 几条明细」的从属关系一眼可见。
//   - **不重复折叠条已经说的话**：「另有 N 条待核提示」由折叠条标题承担，这里不再说。
func reviewCardConfirmedRiskBlock(confirmed []riskcheck.Item, headline string) map[string]any {
	limit := min(len(confirmed), feishucard.RiskFirstScreen)
	// 首行把「需要确认」和一句话总括合成一句（用户 2026-08-08 手写的格式）：
	// 单条时下面那条本身就是结论，重复一遍等于复读，只留标签词。
	lead := "**需要确认**"
	if limit > 1 {
		lead += "：" + headline
	}
	elements := []any{map[string]any{"tag": "markdown", "content": lead}}
	elements = append(elements, map[string]any{
		"tag":     "markdown",
		"content": reviewCardRiskItemList(confirmed[:limit], 120, 100),
	})
	if len(confirmed) > limit {
		elements = append(elements, map[string]any{
			"tag":       "markdown",
			"text_size": "notation",
			"content": fmt.Sprintf("<font color='grey'>另有 %d 条已证实问题，见下方完整检查报告。</font>",
				len(confirmed)-limit),
		})
	}
	// 背景色块把这一组从卡片里"抬"出来（规范 §3）：平铺成文字会和摘要、来源行混成一片。
	return map[string]any{
		"tag":       "column_set",
		"flex_mode": "none",
		"columns": []any{map[string]any{
			"tag":              "column",
			"width":            "weighted",
			"weight":           1,
			"direction":        "vertical",
			"background_style": "red-100",
			"padding":          "12px 12px 12px 12px",
			"vertical_spacing": "8px",
			"elements":         elements,
		}},
	}
}

// reviewCardRiskItemList 风险条目 → 飞书官方无序列表（首屏红块与折叠报告共用一份，
// 语法只维护一处）。
//
// 两条来自官方文档的硬约束（open.feishu.cn 卡片 markdown 语法，2026-08-08 查证）：
//   - 列表项之间用 `\n` 分隔；
//   - **列表项内换行必须用 `<br>`**——单个 `\n` 是软换行，官方明说「渲染时可能被
//     忽略」，实测就是被忽略的（原句会粘到上一句尾巴上）。用 `<br>` 原句才留在
//     列表项内部，自动跟着圆点缩进对齐，不需要手画点号或用空格凑缩进。
//
// `<br>` 由本函数拼接，外部文本仍先经 feishucard.SafeText 收敛（其中 `<` 会被换成
// 全角，注入不进标签）。
func reviewCardRiskItemList(items []riskcheck.Item, reasonLimit, evidenceLimit int) string {
	lines := make([]string, 0, len(items))
	for _, item := range items {
		label := feishucard.SafeText(riskcheck.CategoryLabel(item.Category), 40)
		if item.Category == riskcheck.CategorySystem {
			lines = append(lines, fmt.Sprintf(
				"- **%s**：风险模型未返回可验证的结构化结果。<br><font color='grey'>请人工核对事实常识、功效表达、转载授权、竞品评价和数据来源后再决定。</font>",
				label))
			continue
		}
		lines = append(lines, fmt.Sprintf("- **%s**：%s<br><font color='grey'>原句：“%s”</font>",
			label,
			feishucard.SafeText(item.Reason, reasonLimit),
			feishucard.SafeText(item.Evidence, evidenceLimit)))
	}
	return strings.Join(lines, "\n")
}

func reviewCardDetailsPanel(job publishJob) map[string]any {
	elements := []any{}
	// 顺序即重要性：待核提示（人还得看）→ 排版说明（知道 AI 干了什么就行）。
	if risk := reviewCardRiskDetailBlock(job); risk != nil {
		elements = append(elements, risk)
	}
	if notes := reviewCardAINotesBlock(job); notes != nil {
		elements = append(elements, notes)
	}
	if len(elements) == 0 {
		return nil
	}
	return map[string]any{
		"tag": "collapsible_panel",
		// 首屏只留一句话结论；转载说明、存疑项与排版说明由审核人主动展开。
		"expanded": false,
		"header": map[string]any{
			"title":         feishucard.PlainText(reviewCardDetailsPanelTitle(job)),
			"width":         "auto_when_fold",
			"icon":          map[string]any{"tag": "standard_icon", "token": "info_outlined", "color": "grey"},
			"icon_position": "left",
		},
		"vertical_spacing": "4px",
		"elements":         elements,
	}
}

// reviewCardDetailsPanelTitle 折叠条自己说清里面有多少东西，否则审核人无从判断值不值得展开。
func reviewCardDetailsPanelTitle(job publishJob) string {
	confirmed, deferred := riskcheck.SplitItems(job.RiskItems)
	var parts []string
	if rest := len(confirmed) - feishucard.RiskFirstScreen; rest > 0 {
		parts = append(parts, fmt.Sprintf("另有 %d 条已证实问题", rest))
	}
	if len(deferred) > 0 {
		parts = append(parts, fmt.Sprintf("%d 条待核提示", len(deferred)))
	}
	if len(parts) > 0 {
		return "点此查看完整检查报告（" + strings.Join(parts, "、") + "）"
	}
	return "点此查看完整检查报告"
}

// reviewCardAINotesBlock AI 优化说明段（M5）。notes 为空时不渲染。
func reviewCardAINotesBlock(job publishJob) map[string]any {
	notes := strings.TrimSpace(job.AINotes)
	if notes == "" {
		return nil
	}
	status, items := reviewCardAINoteParts(notes)
	var content strings.Builder
	content.WriteString("<font color='grey'>排版说明</font>")
	if status != "" {
		content.WriteString("\n")
		content.WriteString(status)
	}
	for i, item := range items {
		label, detail := reviewCardAINoteLabel(item)
		content.WriteString(fmt.Sprintf("\n\n%d. ", i+1))
		if label != "" {
			content.WriteString("**")
			content.WriteString(label)
			content.WriteString("**：")
		}
		content.WriteString(feishucard.SafeText(detail, 180))
	}
	return map[string]any{
		"tag": "markdown", "text_size": "notation",
		"content": content.String(),
	}
}

// reviewCardAINoteParts 保留模型说明里的真实语义分组：模型状态单列，其余说明按
// 显式换行和中文句末拆成最多 6 个检查项。拆分发生在安全转义之前，每一项最终仍由
// feishucard.SafeText 收敛，旧任务无需迁移即可获得编号排版。
func reviewCardAINoteParts(notes string) (string, []string) {
	var status string
	items := make([]string, 0, 6)
	for _, line := range strings.Split(strings.ReplaceAll(notes, "\r\n", "\n"), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "【双模型】") || strings.HasPrefix(line, "【双模型判决】") {
			if rendered, ok := reviewCardModelStatus(line); ok {
				status = rendered
				continue
			}
		}
		for _, sentence := range reviewCardSplitSentences(line) {
			if len(items) == 6 {
				break
			}
			items = append(items, sentence)
		}
	}
	return status, items
}

func reviewCardSplitSentences(value string) []string {
	var out []string
	var sentence strings.Builder
	flush := func() {
		if item := strings.TrimSpace(sentence.String()); item != "" {
			out = append(out, item)
		}
		sentence.Reset()
	}
	for _, r := range value {
		sentence.WriteRune(r)
		if r == '。' || r == '！' || r == '？' {
			flush()
		}
	}
	flush()
	return out
}

// reviewCardModelStatus 模型状态行 → 审核人看得懂的一句话，绝不透出内部错误串。
// 「【双模型…】」是 2026-10-07 前旧任务的留痕，card-refresh 重渲染旧卡时仍要认得。
func reviewCardModelStatus(raw string) (string, bool) {
	switch {
	case strings.Contains(raw, "对比模型失败"):
		if strings.Contains(raw, "image_url") {
			return "<text_tag color='orange'>双模型降级</text_tag> 对比模型不支持图片输入，已采用主模型结果。", true
		}
		return "<text_tag color='orange'>双模型降级</text_tag> 对比模型本次未完成，已采用主模型结果。", true
	case strings.Contains(raw, "主模型失败"):
		return "<text_tag color='orange'>双模型降级</text_tag> 主模型本次未完成，已采用对比模型结果。", true
	case strings.Contains(raw, "判决节点失败"):
		return "<text_tag color='orange'>双模型降级</text_tag> 双模型判决本次未完成，已采用主模型结果。", true
	case strings.HasPrefix(raw, "【双模型判决】"):
		detail := strings.TrimSpace(strings.TrimPrefix(raw, "【双模型判决】"))
		return "**双模型判决**：" + feishucard.SafeText(detail, 180), true
	default:
		return "", false
	}
}

func reviewCardAINoteLabel(item string) (string, string) {
	labels := []struct {
		prefix string
		label  string
	}{
		{"封面", "封面"},
		{"摘要", "摘要"},
		{"标签", "标签"},
		{"作者", "作者"},
		{"来源", "来源"},
		{"原文", "原文核对"},
		{"正文", "正文"},
		{"排版", "排版"},
	}
	item = strings.TrimSpace(item)
	for _, candidate := range labels {
		if !strings.HasPrefix(item, candidate.prefix) {
			continue
		}
		detail := strings.TrimSpace(strings.TrimLeft(strings.TrimPrefix(item, candidate.prefix), "：:，, "))
		if detail != "" {
			return candidate.label, detail
		}
	}
	return "", item
}

// reviewCardRiskDetailBlock 折叠区里的完整检查报告。已证实的实质性问题前 3 条已在首屏
// 逐条指认过，其余的列在这里（2026-10-30：已证实问题最多 10 条，原先第 4 条起卡上看不到），
// 再接「证明不了、但请你留意」的那一层：存疑项、转载授权说明、检查异常。模型输出按纯文本
// 收敛后再拼 markdown，避免正文片段注入标签/链接；待核提示最多展示 6 条，完整结果仍在任务详情。
func reviewCardRiskDetailBlock(job publishJob) map[string]any {
	if strings.TrimSpace(job.RiskLevel) == "" {
		return nil
	}
	confirmed, deferred := riskcheck.SplitItems(job.RiskItems)
	var content strings.Builder
	content.WriteString("<font color='grey'>检查结论</font>\n**")
	content.WriteString(feishucard.SafeText(riskcheck.LevelLabel(job.RiskLevel), 40))
	content.WriteString("**")
	if job.RiskLevel == riskcheck.LevelBlock {
		content.WriteString(" · 禁止一键发布")
	}
	rest := confirmed[min(len(confirmed), feishucard.RiskFirstScreen):]
	switch {
	case len(rest) > 0:
		content.WriteString(fmt.Sprintf(" · <font color='grey'>前 %d 条已证实问题见上方</font>", feishucard.RiskFirstScreen))
	case len(confirmed) > 0:
		content.WriteString(fmt.Sprintf(" · <font color='grey'>%d 条已证实问题见上方</font>", len(confirmed)))
	}
	if len(rest) > 0 {
		content.WriteString("\n\n<font color='grey'>其余已证实问题：</font>\n\n")
		content.WriteString(reviewCardRiskItemList(rest, 120, 100))
	}
	if len(deferred) == 0 {
		content.WriteString("\n\n<font color='grey'>没有其他待核提示。</font>")
		return map[string]any{
			"tag": "markdown", "content": content.String(), "text_size": "notation",
		}
	}
	content.WriteString("\n\n<font color='grey'>以下是证明不了、但请你留意的提示：</font>")
	limit := min(len(deferred), feishucard.RiskDeferredMax)
	// 与首屏红块同一套无序列表语法（条数由折叠条标题承担，这里不再编号）。
	content.WriteString("\n\n")
	content.WriteString(reviewCardRiskItemList(deferred[:limit], 140, 140))
	if len(deferred) > limit {
		content.WriteString(fmt.Sprintf("\n\n另有 %d 条，请在任务详情中查看。", len(deferred)-limit))
	}
	if strings.TrimSpace(job.RiskNotes) != "" && !riskcheck.HasSystemFailure(job.RiskItems) {
		content.WriteString("\n\n**补充说明**：")
		content.WriteString(feishucard.SafeText(job.RiskNotes, 180))
	}
	return map[string]any{
		"tag": "markdown", "content": content.String(), "text_size": "notation",
	}
}

// reviewCardAuditTrail 底部操作留痕：卡片回调有 operator.open_id 时用 person capsule
// 嵌人；HTTP 审核（无 open_id）退化为「经管理后台」纯文本，谁都不冒充。
func reviewCardAuditTrail(job publishJob, actionLabel string) string {
	actor := strings.TrimSpace(job.PublicationActor)
	whenRaw := strings.TrimSpace(job.PublicationActionAt)
	if actor == "" {
		actor = strings.TrimSpace(job.ReviewedBy)
	}
	if whenRaw == "" {
		whenRaw = job.ReviewedAt
	}
	when := feishucard.FormatTime(whenRaw)
	if feishu.OpenIDSafe(actor) {
		return fmt.Sprintf(
			"<person id=\"%s\" show_avatar=\"true\" show_name=\"true\" style=\"capsule\"></person> %s <font color='grey'>%s</font>",
			actor, actionLabel, when)
	}
	if strings.HasPrefix(actor, "system:") {
		return fmt.Sprintf("系统%s <font color='grey'>%s</font>", actionLabel, when)
	}
	return fmt.Sprintf("经管理后台%s <font color='grey'>%s</font>", actionLabel, when)
}
