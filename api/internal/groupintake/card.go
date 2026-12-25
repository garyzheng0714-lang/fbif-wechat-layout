package groupintake

import (
	"crypto/sha256"
	"fmt"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
)

const (
	IconHeader      = "imcp-newspaper-blue"
	IconBolt        = "imcp-bolt-blue"
	IconWechat      = "wechat-favicon"
	IconSource      = "imcp-book-open-muted"
	IconExternal    = "imcp-external-link-default"
	IconStepDone    = "imcp-circle-check-green"
	IconStepRunning = "imcp-step-running-blue"
	IconStepPending = "imcp-step-pending-grey"
	IconStepBlocked = "imcp-x-circle-red"
	IconStepWarn    = "imcp-alert-circle-orange"
	IconAlertRed    = "imcp-alert-circle-red"

	StepDone    = "done"
	StepRunning = "running"
	StepPending = "pending"
	StepBlocked = "blocked"
	StepWarn    = "warn"
)

// 同一条指令涉及的新卡只发一次，重试沿用飞书的 uuid。后续结果只更新该卡。
func (o Origin) UUID() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte("group-intake:"+o.MessageID)))[:32]
}

// 运营群通知和发起处回执是两条消息，不能共用飞书去重键。
func (o Origin) ReviewUUID() string {
	if !o.CrossChat() {
		return o.UUID()
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte("group-review:"+o.MessageID)))[:32]
}

type Step struct {
	State string
	Label string
	Note  string
}

type ProgressInput struct {
	KindLabel   string
	Title       string
	Summary     string
	SourceName  string
	CoverImgKey string
	SourceURL   string
	StepIndex   int
	ActiveDesc  string
	ElapsedText string
	Steps       []Step
}

func firstIcons(list []map[string]string) map[string]string {
	if len(list) == 0 {
		return nil
	}
	return list[0]
}

func customIcon(icons map[string]string, name string) map[string]any {
	if len(icons) == 0 || name == "" {
		return nil
	}
	key := strings.TrimSpace(icons[name])
	if key == "" {
		return nil
	}
	return map[string]any{"tag": "custom_icon", "img_key": key}
}

func cardShell(template, title, subtitle, headerIcon, summary string, elements []any, icons map[string]string) map[string]any {
	header := feishucard.Header(template, title, subtitle)
	header["padding"] = "12px 16px 12px 16px"
	if icon := customIcon(icons, headerIcon); icon != nil {
		header["icon"] = icon
	}
	card := feishucard.Card(header, map[string]any{
		"direction":        "vertical",
		"padding":          "12px 16px 16px 16px",
		"vertical_spacing": "12px",
		"horizontal_align": "left",
		"vertical_align":   "top",
		"elements":         elements,
	})
	cfg := card["config"].(map[string]any)
	cfg["width_mode"] = "default"
	cfg["style"] = map[string]any{
		"text_size": map[string]any{
			"reprint_title": map[string]any{"default": "heading-4", "pc": "heading-4", "mobile": "heading-4"},
		},
	}
	if strings.TrimSpace(summary) != "" {
		cfg["summary"] = map[string]any{"content": summary}
	}
	return card
}

func plainDiv(content, size string, grey bool, lines int, icon map[string]any) map[string]any {
	txt := feishucard.PlainText(content)
	if size != "" {
		txt["text_size"] = size
	}
	if grey {
		txt["text_color"] = "grey"
	}
	if lines > 0 {
		txt["lines"] = lines
	}
	el := map[string]any{"tag": "div", "text": txt}
	if icon != nil {
		el["icon"] = icon
	}
	return el
}

func mdDiv(content, size string, lines int, icon map[string]any) map[string]any {
	txt := map[string]any{"tag": "lark_md", "content": content}
	if size != "" {
		txt["text_size"] = size
	}
	if lines > 0 {
		txt["lines"] = lines
	}
	el := map[string]any{"tag": "div", "text": txt}
	if icon != nil {
		el["icon"] = icon
	}
	return el
}

func openURLButton(label, kind, size, rawURL, iconName string, fill bool, icons map[string]string) map[string]any {
	b := feishucard.Button(label, kind, size, nil)
	if fill {
		b["width"] = "fill"
	}
	if icon := customIcon(icons, iconName); icon != nil {
		b["icon"] = icon
	}
	if target := feishucard.SafeURL(rawURL); target != "" {
		b["behaviors"] = []any{map[string]any{
			"type": "open_url", "default_url": target, "pc_url": "", "ios_url": "", "android_url": "",
		}}
	}
	return b
}

func rowCols(gap string, cols ...any) map[string]any {
	row := map[string]any{"tag": "column_set", "flex_mode": "none", "columns": cols}
	if gap != "" {
		row["horizontal_spacing"] = gap
	}
	return row
}

func col(align string, weighted bool, elements ...any) map[string]any {
	c := map[string]any{"tag": "column", "width": "auto", "elements": elements}
	if weighted {
		c["width"], c["weight"] = "weighted", 1
	}
	if align != "" {
		c["vertical_align"] = align
	}
	return c
}

func borderedContainer(url string, elements []any) map[string]any {
	if target := feishucard.SafeURL(url); target != "" {
		return map[string]any{
			"tag": "interactive_container", "width": "fill",
			"background_style": "default", "has_border": true, "border_color": "grey-200",
			"corner_radius": "10px", "padding": "12px 12px 12px 12px", "vertical_spacing": "10px",
			"behaviors": []any{map[string]any{
				"type": "open_url", "default_url": target, "pc_url": "", "ios_url": "", "android_url": "",
			}},
			"elements": elements,
		}
	}
	c := col("top", true, elements...)
	c["direction"], c["vertical_spacing"] = "vertical", "10px"
	return rowCols("", c)
}

func tintedBlock(bg, spacing string, elements ...any) map[string]any {
	c := col("top", true, elements...)
	c["direction"], c["background_style"], c["padding"], c["vertical_spacing"] = "vertical", bg, "10px 12px 12px 12px", spacing
	return rowCols("", c)
}

func Choice(r Request, iconSets ...map[string]string) map[string]any {
	icons := firstIcons(iconSets)
	safeURL := feishucard.SafeURL(r.URL)
	button := func(kind, label, iconName string) map[string]any {
		b := feishucard.Button(label, "primary", "medium", map[string]any{
			"action": ChooseAction, "message": r.MessageID, "kind": kind,
		})
		b["width"] = "fill"
		if icon := customIcon(icons, iconName); icon != nil {
			b["icon"] = icon
		}
		return b
	}
	topCols := []any{
		col("center", true, plainDiv("微信公众号文章链接", "normal", false, 1, customIcon(icons, IconWechat))),
	}
	if safeURL != "" {
		topCols = append(topCols, col("center", false, openURLButton("查看原文", "default", "small", safeURL, IconExternal, false, icons)))
	}
	elements := []any{
		rowCols("8px", topCols...),
		map[string]any{"tag": "hr"},
		feishucard.ButtonRow(button(Flash, "发快讯", IconBolt), button(Reprint, "转载文章", IconHeader)),
	}
	return cardShell(
		"wathet",
		"发到 FoodTalks",
		"选好类型，通过检查后直接发布",
		IconHeader,
		"发到 FoodTalks：请选择发快讯或转载文章",
		[]any{borderedContainer(safeURL, elements)},
		icons,
	)
}

func ProgressCard(in ProgressInput, iconSets ...map[string]string) map[string]any {
	icons := firstIcons(iconSets)
	kindLabel := strings.TrimSpace(in.KindLabel)
	if kindLabel == "" {
		kindLabel = "文章"
	}
	safeURL := feishucard.SafeURL(in.SourceURL)
	var heroElements []any
	if title := strings.TrimSpace(in.Title); title != "" {
		textItems := []any{mdDiv("**"+feishucard.SafeText(title, 180)+"**", "reprint_title", 2, nil)}
		if summary := strings.TrimSpace(in.Summary); summary != "" {
			textItems = append(textItems, plainDiv(summary, "normal", true, 2, nil))
		}
		var topCols []any
		if cover := strings.TrimSpace(in.CoverImgKey); cover != "" {
			topCols = append(topCols, col("top", false, map[string]any{
				"tag": "img", "img_key": cover, "alt": feishucard.PlainText("文章封面"), "preview": true,
				"scale_type": "crop_center", "size": "72px 72px", "corner_radius": "6px",
			}))
		}
		right := col("top", true, textItems...)
		right["direction"], right["vertical_spacing"] = "vertical", "4px"
		topCols = append(topCols, right)
		gap := ""
		if len(topCols) > 1 {
			gap = "12px"
		}
		heroElements = append(heroElements, rowCols(gap, topCols...))

		var bottomCols []any
		if src := strings.TrimSpace(in.SourceName); src != "" {
			bottomCols = append(bottomCols, col("center", true, plainDiv(src, "notation", true, 1, customIcon(icons, IconSource))))
		} else {
			bottomCols = append(bottomCols, col("center", true, plainDiv("微信公众号文章", "notation", true, 1, customIcon(icons, IconWechat))))
		}
		if safeURL != "" {
			bottomCols = append(bottomCols, col("center", false, openURLButton("查看原文", "default", "small", safeURL, IconExternal, false, icons)))
		}
		heroElements = append(heroElements, map[string]any{"tag": "hr"}, rowCols("8px", bottomCols...))
	} else {
		row := []any{
			col("center", true, plainDiv("正在读取公众号原文与封面...", "normal", true, 1, customIcon(icons, IconWechat))),
		}
		if safeURL != "" {
			row = append(row, col("center", false, openURLButton("查看原文", "default", "small", safeURL, IconExternal, false, icons)))
		}
		heroElements = append(heroElements, rowCols("8px", row...))
	}

	heading := "**处理进度**"
	if elapsed := strings.TrimSpace(in.ElapsedText); elapsed != "" {
		heading += "　<font color='grey'>" + feishucard.SafeText(elapsed, 40) + "</font>"
	}
	stepNodes := []any{map[string]any{"tag": "markdown", "content": heading}}
	for _, s := range in.Steps {
		stepNodes = append(stepNodes, renderStep(s, icons))
	}

	subtitle := strings.TrimSpace(in.ActiveDesc)
	if in.StepIndex > 0 && len(in.Steps) > 0 {
		prefix := fmt.Sprintf("第 %d / %d 步", in.StepIndex, len(in.Steps))
		if subtitle != "" {
			subtitle = prefix + " · " + subtitle
		} else {
			subtitle = prefix
		}
	}
	summaryText := kindLabel + "处理中"
	if title := strings.TrimSpace(in.Title); title != "" {
		summaryText += "：" + title
	}
	return cardShell(
		"wathet",
		kindLabel+"处理中",
		subtitle,
		IconStepRunning,
		summaryText,
		[]any{borderedContainer(safeURL, heroElements), tintedBlock("grey-50", "8px", stepNodes...)},
		icons,
	)
}

func renderStep(s Step, icons map[string]string) map[string]any {
	label := feishucard.SafeText(s.Label, 80)
	note := feishucard.SafeText(s.Note, 80)
	switch s.State {
	case StepDone:
		text := label
		if note != "" {
			text += "　<font color='grey'>" + note + "</font>"
		}
		return mdDiv(text, "normal", 0, customIcon(icons, IconStepDone))
	case StepRunning:
		text := "<font color='blue'>**" + label + "**</font>"
		if note != "" {
			text += "　<font color='blue'>" + note + "</font>"
		}
		return mdDiv(text, "normal", 0, customIcon(icons, IconStepRunning))
	case StepBlocked:
		text := "<font color='red'>**" + label + "**</font>"
		if note != "" {
			text += "　<font color='red'>" + note + "</font>"
		}
		return mdDiv(text, "normal", 0, customIcon(icons, IconStepBlocked))
	case StepWarn:
		text := "<font color='orange'>**" + label + "**</font>"
		if note != "" {
			text += "　<font color='orange'>" + note + "</font>"
		}
		return mdDiv(text, "normal", 0, customIcon(icons, IconStepWarn))
	default:
		return mdDiv("<font color='grey'>"+label+"</font>", "normal", 0, customIcon(icons, IconStepPending))
	}
}

func InitialProgress(kind, sourceURL string, iconSets ...map[string]string) map[string]any {
	if kind == Flash {
		return ProgressCard(ProgressInput{
			KindLabel:   "快讯",
			SourceURL:   sourceURL,
			StepIndex:   1,
			ActiveDesc:  "正在收录公众号原文",
			ElapsedText: "刚刚开始",
			Steps: []Step{
				{State: StepRunning, Label: "收录原文事实", Note: "读取中"},
				{State: StepPending, Label: "AI 改写快讯"},
				{State: StepPending, Label: "原文核对与风险检查"},
				{State: StepPending, Label: "查重并发布 FoodTalks"},
			},
		}, iconSets...)
	}
	return ProgressCard(ProgressInput{
		KindLabel:   "转载",
		SourceURL:   sourceURL,
		StepIndex:   1,
		ActiveDesc:  "正在抓取原文与排版",
		ElapsedText: "刚刚开始",
		Steps: []Step{
			{State: StepRunning, Label: "抓取原文与排版", Note: "抓取中"},
			{State: StepPending, Label: "核对转载权限"},
			{State: StepPending, Label: "AI 预填摘要与标签"},
			{State: StepPending, Label: "风险与错字校对"},
			{State: StepPending, Label: "查重并发布 FoodTalks"},
		},
	}, iconSets...)
}

// Notice 只用于收稿失败或认回已有稿，正常稿全程复用运营卡。
func Notice(title, detail, link string, iconSets ...map[string]string) map[string]any {
	icons := firstIcons(iconSets)
	safe := feishucard.SafeURL(link)
	template := "grey"
	headerIcon := IconAlertRed
	if strings.Contains(title, "已发布") {
		template = "green"
		headerIcon = IconStepDone
	} else if strings.Contains(title, "已有") || strings.Contains(title, "审核中") || strings.Contains(title, "已受理") {
		template = "wathet"
		headerIcon = IconHeader
	}
	els := []any{plainDiv(detail, "normal", false, 0, nil)}
	if safe != "" {
		els = append(els, map[string]any{"tag": "hr"}, openURLButton("查看原稿", "default", "small", safe, IconExternal, true, icons))
	}
	return cardShell(template, title, "", headerIcon, title, []any{borderedContainer(safe, els)}, icons)
}
