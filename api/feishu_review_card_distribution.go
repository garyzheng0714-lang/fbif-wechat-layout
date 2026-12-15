package main

// feishu_review_card_distribution.go — 审核卡底部的「分发到其他平台」区。
//
// 2026-10-12 用户裁定：「分发区域可以做成一个专门的区域，不用事先隐藏起来……相当于加一个分割线，
// 底部去排版分发的内容」（2026-10-13 又说「这根线可以不要」：分割线去掉，只留区标题和间距）；同日补充：「整个卡片应该分两个区域」「上半部分这三个是不变的」「一般只有
// 一篇是原创……得用一个单独的区域呈现出来；当然也可以用容器循环组件」「同一篇文章可能会同时发到
// 百家号、头条号、大鱼号、知乎等五六家平台……做一个循环容器组件」。
//
// 版式（照 Square「Channels」、Shopify「Sales channels」的渠道列表）：每篇原创一个与上半部分文章块
// 同款的细外框块（同色、同圆角、同内边距）；块里先是这篇的小封面与「#编号 标题」（卡里只有这一篇时
// 不重复），下面每个平台一行：图标、名字、文章链接（平台标题与本文不同就写平台标题）、靠右的纯色
// 状态字或「同步至X」按钮；失败原因在下一行灰字。平台多了只是行多，不换版式。
//
// 待修改的平台（publish_external_drafts.go）在它那一行下面直接展开表单：哪一项超了多少、现在是什么，
// 输入框里预填建议，封面从正文大图里点选；保存后服务端重查，通过即推。卡片里做不了的上传：话题发图
// 开通后让人把图发到这张卡的话题里（publish_review_thread.go），没开通时给侧边栏链接。
//
// 飞书限制：form 只能放在卡片根上，所以有表单的文章块整个包在根级 form 里；字段名带文章编号与
// 账号编号（多维表格「平台账号」的 record_id）。回调带的账号编号只用来在服务端这篇能发的号里挑一个，
// 不在里面的一律拒（2026-10-24 分发框架）。

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	feishuCardActionDistributeFix = "distribute_fix"

	// 平台行之间、表头与平台行之间的间距；文章块外框沿用上半部分文章块的样式。
	reviewCardPlatformSpacing = "12px"
	reviewCardGroupCoverSize  = 36
	// 区标题与上方文章块/风险区之间：卡片根间距 8px 再加 8px，作为两个区的分隔。
	reviewCardDistributionHeadingMargin = "8px 0px 0px 0px"
)

// reviewCardDistributionElements 根级元素：区标题，再是每篇原创一块。区标题上方不画分割线，
// 只多留一段间距（2026-10-13 用户：「这根线可以不要」）。compact：卡片放不下时每个平台收成一行字
// （见 buildReviewBatchCardWithIcons）。
func reviewCardDistributionElements(jobs []publishJob, allowStart, aggregate bool, icons reviewCardIcons, compact bool) []any {
	cfg, _ := loadExternalTargets()
	heading := aggregate && len(jobs) > 1
	var body []any
	for _, job := range jobs {
		body = append(body, reviewCardDistributionGroup(job, cfg.forJob(job), cfg.manualForJob(job), allowStart, aggregate, heading, icons, compact)...)
	}
	if len(body) == 0 {
		return nil
	}
	return append([]any{
		map[string]any{"tag": "markdown", "content": "**分发到其他平台**", "margin": reviewCardDistributionHeadingMargin},
	}, body...)
}

// reviewCardExternalDistributionElements 单篇卡（降级路径）的分发区，与聚合卡同一写法。
func reviewCardExternalDistributionElements(job publishJob, allowStart bool) []any {
	return reviewCardDistributionElements([]publishJob{job}, allowStart, false, nil, false)
}

// manual 是「人工发」的号（publish_external_manual.go）：只显示，不给按钮；等人发、发了查得到的，或已经发布了的才列。
func reviewCardDistributionGroup(job publishJob, targets, manual []externalAccount, allowStart, aggregate, heading bool, icons reviewCardIcons, compact bool) []any {
	started := externalDistributionStarted(job)
	switch {
	case job.Stage == publishStagePublished:
	case job.Stage == publishStageOffline && started:
		// 外部平台与 FoodTalks 生命周期彼此独立：下线前发起的分发仍保留结果，但不再提供新入口。
		allowStart = false
	default:
		return nil
	}
	original, _, evidence := publishArticleProvenance(job)
	excluded := externalDistributionExcluded(job)
	open := original && excluded == "" // 能从卡上发起：转载、创新周报都不行
	if !started && !open {
		// 聚合卡里不外发的稿没有这一区；单篇卡说一句为什么不外发。
		if !allowStart || aggregate {
			return nil
		}
		message := "转载文章仅发布至 FoodTalks，不同步外部平台（" + evidence + "）。"
		if original {
			message = excluded + "。"
		}
		return []any{map[string]any{
			"tag": "markdown", "text_size": "notation",
			"content": "<font color='grey'>" + feishucard.SafeText(message, 180) + "</font>",
		}}
	}
	if !started && (!allowStart || len(targets)+len(manual) == 0) {
		// 没开始分发、又不能从这张卡发起（进度卡、缺配置）：不渲染一个必失败的入口。
		return nil
	}
	canStart := allowStart && open
	row := reviewCardPlatformRow
	if compact {
		row = reviewCardPlatformLine
	}
	var rows []any
	fixing := false
	seen := map[string]bool{}
	for _, target := range targets {
		seen[strings.TrimSpace(target.ID)] = true
		if _, ok := externalLaneFor(job, target.ID); !ok && !open {
			continue // 不外发的稿只列已经发过的号
		}
		line, lineFixing := row(job, target, true, canStart, icons)
		rows = append(rows, line)
		fixing = fixing || lineFixing
	}
	for _, target := range manual {
		seen[strings.TrimSpace(target.ID)] = true
		if externalManualShown(job, target, externalCardNow()) {
			line, _ := row(job, target, false, false, icons)
			rows = append(rows, line)
		}
	}
	for _, lane := range job.ExternalDistributionLanes {
		if seen[strings.TrimSpace(lane.AccountID)] {
			continue
		}
		// 表里已停用（或不再发这个公众号）的号：只展示结果，不给操作。
		line, _ := row(job, externalAccount{ID: lane.AccountID, Name: lane.Name, Label: lane.Name}, false, false, icons)
		rows = append(rows, line)
	}
	if len(rows) == 0 {
		return nil
	}
	if heading {
		rows = append([]any{reviewCardDistributionHeader(job)}, rows...)
	}
	link := plaintext.FirstNonEmpty(externalDistributionSidebarLink(job.ID), externalEditSiteURL(job), feishucard.SafeURL(siteFrontURL()))
	box := map[string]any{
		// 与上半部分文章块同一外框。飞书只有交互容器能画外框，它必须带点击行为：点块里空白处打开
		// 侧边栏里这篇的分发页；块内链接、输入框与按钮优先响应自己的交互。
		"tag": "interactive_container", "width": "fill",
		"has_border": true, "border_color": reviewBatchBorderColor,
		"corner_radius":    fmt.Sprintf("%dpx", reviewBatchBlockRadius),
		"padding":          fmt.Sprintf("%[1]dpx %[1]dpx %[1]dpx %[1]dpx", reviewBatchBlockPadding),
		"vertical_spacing": reviewCardPlatformSpacing,
		"behaviors":        []any{map[string]any{"type": "open_url", "default_url": link, "pc_url": "", "ios_url": "", "android_url": ""}},
		"elements":         rows,
	}
	if !fixing {
		return []any{box}
	}
	return []any{map[string]any{
		"tag": "form", "name": fmt.Sprintf("fix_%d", job.ID),
		"elements": []any{box},
	}}
}

// reviewCardDistributionHeader 文章块表头：小封面 + 「#编号 标题」，与上半部分同一张封面。
func reviewCardDistributionHeader(job publishJob) map[string]any {
	title := map[string]any{"tag": "div", "text": map[string]any{
		"tag": "lark_md", "lines": 2,
		"content": fmt.Sprintf("**#%d %s**", job.ID, feishucard.SafeOrDash(job.Title, 120)),
	}}
	columns := []any{}
	if key := strings.TrimSpace(job.ReviewCoverImgKey); key != "" {
		columns = append(columns, map[string]any{
			"tag": "column", "width": "auto", "vertical_align": "center",
			"elements": []any{map[string]any{
				"tag": "img", "img_key": key, "alt": feishucard.PlainText("封面"), "preview": false,
				"scale_type": "crop_center", "size": fmt.Sprintf("%[1]dpx %[1]dpx", reviewCardGroupCoverSize),
				"corner_radius": fmt.Sprintf("%dpx", reviewBatchCoverRadius),
			}},
		})
	}
	columns = append(columns, map[string]any{
		"tag": "column", "width": "weighted", "weight": 1, "vertical_align": "center", "elements": []any{title},
	})
	return map[string]any{"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "10px", "columns": columns}
}

// reviewCardPlatformRow 一个平台一行（一个竖排分栏，行内间距比平台之间小）。待修改且能从这张卡
// 改的，下面接着放表单字段，返回 fixing=true，由文章块包进根级 form。
func reviewCardPlatformRow(job publishJob, target externalAccount, configured, canStart bool, icons reviewCardIcons) (map[string]any, bool) {
	profile := platformForAccount(target)
	name := feishucard.SafeText(target.label(), 20)
	if name == "" {
		name = "未命名平台"
	}
	state := externalPlatformStatus(job, target)
	actionable := canStart && configured
	fixing := actionable && state.NeedsFix
	editLink := externalDistributionSidebarLink(job.ID)

	var right map[string]any
	if actionable && state.Syncable && !state.NeedsFix {
		right = reviewCardPlatformSyncButton(job, target.ID, name, state, profile)
	}
	buttoned := right != nil
	if right == nil {
		right = map[string]any{
			"tag": "markdown", "text_align": "right",
			"content": "<font color='" + state.Tone + "'>" + state.Status + "</font>",
		}
	}
	label := "**" + name + "**"
	if link := reviewCardPlatformArticleLink(job, state, name); link != "" {
		label += "　" + link
	}
	var columns []any
	if key := icons[profile.Icon()]; key != "" {
		columns = append(columns, map[string]any{
			"tag": "column", "width": "auto", "vertical_align": "center",
			"elements": []any{map[string]any{
				"tag": "img", "img_key": key, "alt": feishucard.PlainText(name),
				"scale_type": "crop_center", "size": "16px 16px", "corner_radius": "3px",
				"transparent": true, "preview": false,
			}},
		})
	}
	columns = append(columns,
		map[string]any{
			"tag": "column", "width": "weighted", "weight": 1, "vertical_align": "center",
			"elements": []any{map[string]any{"tag": "markdown", "content": label}},
		},
		map[string]any{"tag": "column", "width": "auto", "vertical_align": "center", "elements": []any{right}},
	)
	elements := []any{map[string]any{
		"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "8px", "columns": columns,
	}}
	if line := reviewCardPlatformReason(state, fixing, buttoned, editLink); line != "" {
		elements = append(elements, map[string]any{"tag": "markdown", "text_size": "notation", "content": line})
	}
	if fixing {
		draft, _ := externalDraftFor(job, target.ID)
		elements = append(elements, reviewCardFixFields(job, draft, profile, name, target.ID, editLink)...)
	}
	if len(elements) == 1 {
		// 只有名字这一行就不再包竖排分栏：外层只为行内间距比平台之间小，一行用不上，
		// 还白占飞书一张卡 200 个组件里的 2 个（见 feishucard.ElementLimit）。
		return elements[0].(map[string]any), fixing
	}
	return map[string]any{
		"tag": "column_set", "flex_mode": "none",
		"columns": []any{map[string]any{
			"tag": "column", "width": "weighted", "weight": 1, "direction": "vertical",
			"vertical_spacing": "6px", "elements": elements,
		}},
	}, fixing
}

// reviewCardPlatformLine 卡片放不下时（buildReviewBatchCardWithIcons 第 3 级）一个平台只占一行字、
// 1 个组件：名字、文章链接、状态，原因接在后面。能同步的「同步至X」、待修改的「去修改」都链到侧边栏
// 改稿页，在那里点「保存并同步至X」（与卡片表单同一个入口）。侧边栏改不了的（失败了、草稿已存进平台，
// 只能按原样重推）照旧给一行带按钮的，这种很少。
func reviewCardPlatformLine(job publishJob, target externalAccount, configured, canStart bool, icons reviewCardIcons) (map[string]any, bool) {
	state := externalPlatformStatus(job, target)
	editLink := externalDistributionSidebarLink(job.ID)
	actionable := canStart && configured && state.Syncable && !state.NeedsFix
	if actionable && (!state.Editable || editLink == "") {
		return reviewCardPlatformRow(job, target, configured, canStart, nil)
	}
	profile := platformForAccount(target)
	name := feishucard.SafeText(target.label(), 20)
	if name == "" {
		name = "未命名平台"
	}
	parts := []string{"**" + name + "**"}
	if link := reviewCardPlatformArticleLink(job, state, name); link != "" {
		parts = append(parts, link)
	}
	if actionable {
		text := profile.syncAction(name)
		if state.Failed {
			text = "重新" + text
		}
		parts = append(parts, "["+text+"]("+editLink+")")
	} else {
		parts = append(parts, "<font color='"+state.Tone+"'>"+state.Status+"</font>")
	}
	if line := reviewCardPlatformReason(state, false, actionable, editLink); line != "" {
		parts = append(parts, line)
	}
	return map[string]any{"tag": "markdown", "content": strings.Join(parts, "　")}, false
}

// reviewCardPlatformArticleLink 名字后面的文章链接：平台改过标题就写平台上的标题，否则「查看文章」。
// 停在草稿的给草稿编辑页；没有文章链接、要人去平台后台看的给平台后台。
func reviewCardPlatformArticleLink(job publishJob, state externalPlatformState, name string) string {
	if state.URL == "" {
		if state.DraftURL != "" {
			return "[去" + name + "草稿箱查看](" + state.DraftURL + ")"
		}
		if state.ManageURL != "" {
			return "[去" + name + "后台查看](" + state.ManageURL + ")"
		}
		return ""
	}
	label := "查看文章"
	if state.Title != "" && normalizeSiteTitle(state.Title) != normalizeSiteTitle(job.Title) {
		label = feishucard.SafeText(state.Title, 40)
	}
	return "[" + label + "](" + state.URL + ")"
}

// reviewCardPlatformReason 名字下面一行：失败/待核对写原因，待修改但卡片里改不了的指去侧边栏；
// 已发布的写平台上正文与推出去的对不上的地方（外发保真核对）。
// 右侧是重新同步按钮时状态字不显示，失败就写在这一行开头，免得只看到一句灰字原因。
func reviewCardPlatformReason(state externalPlatformState, fixing, buttoned bool, editLink string) string {
	if fidelity := feishucard.SafeText(state.Fidelity, 80); fidelity != "" {
		return "<font color='grey'>" + fidelity + "</font>"
	}
	if state.URL != "" || fixing {
		return "" // 有文章链接就不再写原因；表单里逐项写清楚
	}
	reason := feishucard.SafeText(state.Reason, 80)
	if buttoned && state.Failed {
		failed := "<font color='red'>上次同步失败</font>"
		if reason == "" {
			return failed
		}
		return failed + "　<font color='grey'>" + reason + "</font>"
	}
	if reason == "" {
		return ""
	}
	if state.NeedsFix && editLink != "" {
		return "<font color='grey'>" + reason + "</font>　[去修改](" + editLink + ")"
	}
	return "<font color='grey'>" + reason + "</font>"
}

// reviewCardPlatformSyncButton 没推过、或失败可以重推的平台：按钮只推这一个平台。点了就存草稿并公开发布
// （2026-10-30 用户：原创文章发出来就自动同步），确认框照实说。
func reviewCardPlatformSyncButton(job publishJob, accountID, name string, state externalPlatformState, profile distributionPlatform) map[string]any {
	text := profile.syncAction(name)
	confirm := "将由分发工具把本文公开发布到" + name + "。请确认本文为原创文章。"
	if state.Failed {
		text = "重新" + text
		confirm = "上次没有发到" + name + "，这次由分发工具重新同步、公开发布到" + name + "，不会重复存稿。请同时确认本文为原创文章。"
	}
	return map[string]any{
		"tag": "button", "text": feishucard.PlainText(text), "type": "default",
		"size": "tiny", "width": "default",
		"confirm": map[string]any{"title": feishucard.PlainText(text + "？"), "text": feishucard.PlainText(confirm)},
		"behaviors": []any{map[string]any{"type": "callback", "value": map[string]any{
			"action":               feishuCardActionDistributeExternal,
			"job_id":               job.ID,
			"account":              accountID,
			"distribution_version": publishExternalDistributionCardVersion(job),
		}}},
	}
}

// reviewCardFixFields 待修改平台的表单：逐项写「哪里超了：要求，现状」，再给改的地方。
func reviewCardFixFields(job publishJob, draft publishExternalDraft, profile distributionPlatform, name, accountID, editLink string) []any {
	var out []any
	note := func(content string) {
		out = append(out, map[string]any{"tag": "markdown", "text_size": "notation", "content": content})
	}
	fields := externalIssueFields(draft.Issues)
	if issue, ok := fields[publishExternalIssueTitle]; ok {
		problem, limit := fmt.Sprintf("标题超出 %d 字", issue.Length-issue.Max), fmt.Sprintf("最多 %d 字", issue.Max)
		if issue.tooShort() {
			problem, limit = "标题太短", fmt.Sprintf("至少 %d 字", issue.Min)
		}
		note(fmt.Sprintf("<font color='orange'>%s</font>：%s%s%s，现在 %d 字",
			problem, name, limit, profile.titleCountParen(), issue.Length))
		note("<font color='grey'>现在：" + feishucard.SafeText(issue.Current, 120) + "</font>")
		out = append(out, reviewCardFixInput(reviewCardFixFieldName("t", job.ID, accountID), "改成",
			plaintext.FirstNonEmpty(draft.SuggestedTitle, issue.Current), issue.Max, max(issue.Max, profile.titleInputMax()), false))
	}
	if issue, ok := fields[publishExternalIssueSummary]; ok {
		note(fmt.Sprintf("<font color='orange'>摘要超出 %d 字</font>：%s最多 %d 字，现在 %d 字",
			issue.Length-issue.Max, name, issue.Max, issue.Length))
		note("<font color='grey'>现在：" + feishucard.SafeText(issue.Current, 200) + "</font>")
		out = append(out, reviewCardFixInput(reviewCardFixFieldName("s", job.ID, accountID), "改成",
			plaintext.FirstNonEmpty(draft.SuggestedSummary, issue.Current), issue.Max, issue.Max, true))
	}
	if issue, ok := fields[publishExternalIssueCover]; ok {
		if issue.Missing {
			note(fmt.Sprintf("<font color='orange'>没有可用的封面</font>：%s封面至少 %d×%d", name, issue.MinWidth, issue.MinHeight))
		} else {
			note(fmt.Sprintf("<font color='orange'>封面太小</font>：%s封面至少 %d×%d，现在 %d×%d",
				name, issue.MinWidth, issue.MinHeight, issue.Width, issue.Height))
		}
		var options []any
		for _, candidate := range draft.Candidates {
			if candidate.ImgKey == "" || (job.ReviewDeliveryAppID != "" && candidate.ImgApp != job.ReviewDeliveryAppID) {
				continue
			}
			options = append(options, map[string]any{"img_key": candidate.ImgKey, "value": reviewCardCoverValue(candidate.URL)})
		}
		// 卡片里没有上传控件：给侧边栏改稿页的链接，在那里点选、拖入或粘贴图片上传。
		upload := ""
		if editLink != "" {
			upload = "[上传一张](" + editLink + ")"
		}
		switch {
		case len(options) > 0:
			text := "<font color='grey'>从正文里选一张作封面</font>"
			if upload != "" {
				text += "<font color='grey'>，或</font>" + upload
			}
			note(text)
			out = append(out, map[string]any{
				"tag": "select_img", "name": reviewCardFixFieldName("c", job.ID, accountID),
				"multi_select": false, "layout": "trisect", "aspect_ratio": "16:9",
				"style": "laser", "can_preview": false, "required": false, "options": options,
			})
		case upload != "":
			note("<font color='grey'>正文里没有够大的图，请</font>" + upload)
		}
	}
	buttons := []map[string]any{{
		"tag": "button", "text": feishucard.PlainText("保存并" + profile.syncAction(name)), "type": "primary_filled",
		"size": "small", "width": "default",
		"name": reviewCardFixFieldName("submit", job.ID, accountID), "form_action_type": "submit",
		"behaviors": []any{map[string]any{"type": "callback", "value": map[string]any{
			"action":               feishuCardActionDistributeFix,
			"job_id":               job.ID,
			"account":              accountID,
			"distribution_version": publishExternalDistributionCardVersion(job),
		}}},
	}}
	row := feishucard.InlineButtons(buttons...)
	if editLink != "" {
		row["columns"] = append(row["columns"].([]any), map[string]any{
			"tag": "column", "width": "auto", "vertical_align": "center",
			"elements": []any{map[string]any{"tag": "markdown", "text_size": "notation", "content": "[在侧边栏修改](" + editLink + ")"}},
		})
	}
	row["margin"] = "4px 0px 0px 0px"
	return append(out, row)
}

func reviewCardFixInput(name, label, value string, max, inputMax int, multiline bool) map[string]any {
	input := map[string]any{
		"tag": "input", "name": name, "width": "fill", "required": false,
		"label":          feishucard.PlainText(label),
		"label_position": "left",
		"default_value":  value,
		"placeholder":    feishucard.PlainText(fmt.Sprintf("%d 字以内", max)),
		"max_length":     inputMax,
	}
	if multiline {
		input["input_type"] = "multiline_text"
		input["rows"] = 2
		input["auto_resize"] = true
		input["max_rows"] = 5
	}
	return input
}

// reviewCardFixFieldName 表单字段名在整张卡里唯一（聚合卡里可能有几篇、几个平台同时待修改）。
func reviewCardFixFieldName(kind string, jobID int64, accountID string) string {
	return fmt.Sprintf("%s_%d_%s", kind, jobID, accountID)
}

// reviewCardCoverValue 封面选项的值：图片地址的短摘要（回调里再按候选列表换回地址）。
func reviewCardCoverValue(url string) string {
	digest := sha256.Sum256([]byte(url))
	return fmt.Sprintf("%x", digest[:6])
}

// handleExternalDistributionCardAction 卡片上「同步至X」「重新同步至X」按钮。
func (p *publishPipeline) handleExternalDistributionCardAction(job publishJob, actor string, value reviewCardActionValue) reviewCardOutcome {
	// 新卡每个平台一枚按钮，带账号编号，只推这一个号；更早的卡按钮什么都不带，推这篇所有能推的号。
	version := value.DistributionVersion
	var only map[string]bool
	var target externalAccount
	if value.Slot != nil && strings.TrimSpace(value.Account) == "" {
		return reviewCardOutcome{toastType: "error", toastContent: "分发平台配置已变化，请使用最新卡片"}
	}
	if account := strings.TrimSpace(value.Account); account != "" {
		cfg, err := loadExternalTargets()
		if err != nil {
			return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
		}
		picked, ok := cfg.jobTarget(job, account)
		if !ok {
			return reviewCardOutcome{toastType: "error", toastContent: "分发平台配置已变化，请使用最新卡片"}
		}
		target = picked
		only = map[string]bool{target.ID: true}
	}
	stateOutcome := func(current publishJob) (reviewCardOutcome, bool) {
		if only == nil {
			return externalDistributionCardStateOutcome(current)
		}
		if lane, ok := externalLaneFor(current, target.ID); ok && !externalLaneCanSafeRetry(lane) {
			state := externalPlatformStatus(current, target)
			return reviewCardOutcome{toastType: "info", toastContent: target.label() + state.Status + "，不会重复同步"}, true
		}
		return reviewCardOutcome{}, false
	}
	if outcome, handled := stateOutcome(job); handled {
		return outcome
	}
	if !externalDistributionVersionMatches(version, job) {
		return reviewCardOutcome{toastType: "error", toastContent: "分发卡片已过期，请使用最新卡片"}
	}
	if _, err := p.queueExternalDistribution(job.ID, actor, version, externalQueueCard, only); err != nil {
		if errors.Is(err, errExternalLanesNeedFix) {
			return reviewCardOutcome{toastType: "info", toastContent: "要先改好再同步，卡片里已列出要改的地方"}
		}
		if latest, loadErr := p.store.ByID(job.ID); loadErr == nil {
			if outcome, handled := stateOutcome(latest); handled {
				return outcome
			}
		}
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	if only != nil {
		return reviewCardOutcome{toastType: "success", toastContent: "已受理，正在" + platformForAccount(target).syncAction(target.label())}
	}
	return reviewCardOutcome{toastType: "success", toastContent: "已受理，正在同步分发"}
}

// handleExternalDistributionFixAction 卡片里「保存并同步至X」：读这一篇、这个平台的表单字段，
// 交给与侧边栏同一个修改入口（submitExternalDraftEdit）。卡片只回 toast，新卡由 outbox 原位更新。
func (p *publishPipeline) handleExternalDistributionFixAction(job publishJob, actor string, value reviewCardActionValue, formValue map[string]any) reviewCardOutcome {
	if !externalDistributionVersionMatches(value.DistributionVersion, job) {
		return reviewCardOutcome{toastType: "error", toastContent: "卡片内容已更新，请在最新卡片上修改"}
	}
	account := strings.TrimSpace(value.Account)
	if account == "" {
		return reviewCardOutcome{toastType: "error", toastContent: "分发平台配置已变化，请在最新卡片上修改"}
	}
	cfg, err := loadExternalTargets()
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	target, ok := cfg.jobTarget(job, account)
	if !ok {
		return reviewCardOutcome{toastType: "error", toastContent: "分发平台配置已变化，请使用最新卡片"}
	}
	draft, _ := externalDraftFor(job, target.ID)
	fields := externalIssueFields(draft.Issues)
	var edit externalDraftEdit
	if _, ok := fields[publishExternalIssueTitle]; ok {
		if text, present := feishuFormText(formValue, reviewCardFixFieldName("t", job.ID, target.ID)); present {
			edit.Title = &text
		}
	}
	if _, ok := fields[publishExternalIssueSummary]; ok {
		if text, present := feishuFormText(formValue, reviewCardFixFieldName("s", job.ID, target.ID)); present {
			edit.Summary = &text
		}
	}
	if _, ok := fields[publishExternalIssueCover]; ok {
		if picked, present := feishuFormText(formValue, reviewCardFixFieldName("c", job.ID, target.ID)); present && picked != "" {
			for _, candidate := range draft.Candidates {
				if reviewCardCoverValue(candidate.URL) == picked {
					url := candidate.URL
					edit.CoverURL = &url
					break
				}
			}
			if edit.CoverURL == nil {
				return reviewCardOutcome{toastType: "error", toastContent: "这张图已不在可选范围，请在最新卡片上重新选"}
			}
		}
	}
	if edit.Title == nil && edit.Summary == nil && edit.CoverURL == nil {
		return reviewCardOutcome{toastType: "error", toastContent: "没有收到修改内容"}
	}
	updated, err := p.submitExternalDraftEdit(job.ID, target.ID, edit, actor)
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	profile := platformForAccount(target)
	if draft, _ := externalDraftFor(updated, target.ID); len(draft.Issues) > 0 {
		return reviewCardOutcome{toastType: "info", toastContent: "已保存，" + target.label() + "还要改：" + externalIssueSummaryText(draft.Issues)}
	}
	return reviewCardOutcome{toastType: "success", toastContent: "已保存，正在" + profile.syncAction(target.label())}
}

// externalDistributionCardStateOutcome 卡片按钮点下去时：还有能推的平台就受理，
// 否则按各平台现状给提示，不重复推。
func externalDistributionCardStateOutcome(job publishJob) (reviewCardOutcome, bool) {
	if !externalDistributionStarted(job) {
		return reviewCardOutcome{}, false
	}
	if externalDistributionAnyProcessing(job) {
		return reviewCardOutcome{
			toastType: "info", toastContent: "文章正在同步分发，请勿重复操作",
		}, true
	}
	if cfg, err := loadExternalTargets(); err == nil && len(externalDistributionTargetsFor(job, cfg, externalQueueCard, nil)) > 0 {
		return reviewCardOutcome{}, false
	}
	switch externalDistributionSummaryState(job) {
	case publishExternalDistributionPolling:
		return reviewCardOutcome{toastType: "info", toastContent: "平台正在审核，结果出来会更新卡片"}, true
	case publishExternalDistributionSucceeded:
		text := "文章已同步至其他平台，无需重复操作"
		if externalDistributionAnyHeld(job) {
			text = "有平台停在草稿、没有发布，请看卡片"
		}
		return reviewCardOutcome{toastType: "info", toastContent: text}, true
	case publishExternalDistributionReconciliationRequired:
		return reviewCardOutcome{
			toastType: "error", toastContent: "外部分发结果待核对，系统不会重复同步",
		}, true
	case publishExternalDistributionFailed, publishExternalDistributionPartialFailed:
		return reviewCardOutcome{toastType: "error", toastContent: "外部分发有平台未完成，请查看卡片"}, true
	default:
		return reviewCardOutcome{
			toastType: "error", toastContent: "外部分发状态异常，请到管理后台核对",
		}, true
	}
}

// externalDistributionAnyHeld 有平台停在草稿、没发（读回与原文对不上，或 2026-10-30 之前只存草稿）。
func externalDistributionAnyHeld(job publishJob) bool {
	for _, lane := range job.ExternalDistributionLanes {
		if lane.State == publishExternalDistributionDraftSaved {
			return true
		}
	}
	return false
}
