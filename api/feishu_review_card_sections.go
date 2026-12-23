package main

import (
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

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
	headline := riskcheck.HeadlineOrFallback(job.risk())
	format := feishucard.SafeText
	if reprintOpsLine.owns(job) {
		if job.RiskHeadline != "" {
			headline = job.RiskHeadline
		}
		headline = opsRiskHeadline(headline)
		format = func(s string, _ int) string { return opsText(s) }
	}
	headline = format(headline, riskcheck.HeadlineMaxRunes)
	if len(confirmed) > 0 {
		return reviewCardConfirmedRiskBlock(confirmed, headline, format)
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
func reviewCardConfirmedRiskBlock(confirmed []riskcheck.Item, headline string, format func(string, int) string) map[string]any {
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
		"content": reviewCardRiskItemListWith(confirmed[:limit], 120, 100, format),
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
	return reviewCardRiskItemListWith(items, reasonLimit, evidenceLimit, feishucard.SafeText)
}

func reviewCardRiskItemListWith(items []riskcheck.Item, reasonLimit, evidenceLimit int, format func(string, int) string) string {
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
			format(item.Reason, reasonLimit),
			format(item.Evidence, evidenceLimit)))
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
