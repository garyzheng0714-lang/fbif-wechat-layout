package main

// 两条运营线共用卡头、图文、链接行、校对和表单布局。动作和可用性仍由各条线决定。
import (
	"fmt"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func opsCard(line, title string, state opsCardState, elements []any) map[string]any {
	caption, color, icon := "待审"+line, "default", "approval_colorful"
	switch state {
	case opsCardPublished:
		caption, color, icon = line+"已发布", "green", "succeed_filled"
	case opsOffline:
		caption, color, icon = line+"已下线", "grey", "close_outlined"
	case opsRejected:
		caption, color, icon = line+"已不发", "grey", "close_outlined"
	case opsClosed:
		caption, color, icon = line+"已关闭", "grey", "time_outlined"
	case opsFailed:
		caption, color, icon = line+"没发成", "red", "warning_outlined"
	case opsUncertain:
		caption, color, icon = line+"待核对", "orange", "warning_outlined"
	case opsProgress:
		caption, color, icon = line+"发布中", "blue", "time_outlined"
	case opsUnpublishing:
		caption, color, icon = line+"下线中", "blue", "time_outlined"
	}
	summary := caption
	switch state {
	case opsEditing:
		summary = "修改快讯"
	case opsRejectForm:
		summary = "填写不发原因"
	}
	header := feishucard.Header(color, caption, "")
	symbol := map[string]any{"tag": "standard_icon", "token": icon}
	if color != "default" {
		symbol["color"] = color
	}
	header["icon"] = symbol
	card := feishucard.Card(header, map[string]any{
		"direction": "vertical", "padding": "12px 16px 16px 16px", "vertical_spacing": "12px",
		"horizontal_align": "left", "vertical_align": "top", "elements": elements,
	})
	config := card["config"].(map[string]any)
	config["width_mode"] = "default"
	config["summary"] = map[string]any{"content": summary + "：" + title}
	return card
}

// 只转义插入 markdown 和 lark_md 的外部文字。一次替换，原稿里的 &lt; 也能按字面显示。
// 换行也用数字实体，避免在行首触发标题、列表或引用，或在 font 内插入 br。
var opsMarkdownEscapes = strings.NewReplacer(
	"\\", "&#92;", "&", "&#38;", "<", "&#60;", ">", "&#62;",
	"*", "&#42;", "_", "&#95;", "~", "&#126;", "`", "&#96;",
	"[", "&#91;", "]", "&#93;", ":", "&#58;",
	"\r", "&#13;", "\n", "&#10;", "\u2028", "&#8232;", "\u2029", "&#8233;",
)

func opsText(s string) string { return opsMarkdownEscapes.Replace(s) }

func opsRiskLine(item riskcheck.Item) string {
	return riskcheck.CategoryLabel(item.Category) + "：" + opsText(plaintext.FirstNonEmpty(item.Reason, item.Evidence))
}

func opsPlain(content, size string, grey bool, lines int) map[string]any {
	text := feishucard.PlainText(content)
	text["text_size"] = size
	if grey {
		text["text_color"] = "grey"
	}
	if lines > 0 {
		text["lines"] = lines
	}
	return map[string]any{"tag": "div", "text": text}
}

func opsNote(content string) map[string]any { return opsPlain(content, "notation", true, 0) }

func opsMarkdown(content string) map[string]any {
	return map[string]any{"tag": "markdown", "text_size": "notation", "content": content}
}

func opsColumns(gap string, columns ...any) map[string]any {
	row := map[string]any{"tag": "column_set", "flex_mode": "none", "columns": columns}
	if gap != "" {
		row["horizontal_spacing"] = gap
	}
	return row
}

func opsColumn(align string, weighted bool, elements ...any) map[string]any {
	col := map[string]any{"tag": "column", "width": "auto", "elements": elements}
	if weighted {
		col["width"], col["weight"] = "weighted", 1
	}
	if align != "" {
		col["vertical_align"] = align
	}
	return col
}

func opsRow(gap string, left any, buttons ...map[string]any) map[string]any {
	cols := []any{opsColumn("center", true, left)}
	for _, b := range buttons {
		cols = append(cols, opsColumn("center", false, b))
	}
	return opsColumns(gap, cols...)
}

func opsWide(button map[string]any) map[string]any {
	button["size"], button["width"] = "medium", "fill"
	return button
}

func opsPair(first, second map[string]any) map[string]any {
	return opsColumns("8px", opsColumn("center", true, opsWide(first)), opsColumn("center", true, opsWide(second)))
}

func opsHero(title, publishedURL, meta, cover, spacing string, text []any) map[string]any {
	label := opsText(title)
	if link := feishucard.SafeURL(publishedURL); link != "" {
		label = "[" + label + "](" + link + ")"
	}
	heading := map[string]any{"tag": "div", "text": map[string]any{"tag": "lark_md", "content": "**" + label + "**", "text_size": "heading-3"}}
	body := append([]any{heading}, text...)
	if meta != "" {
		body = append(body, opsPlain(meta, "notation", true, 1))
	}
	column := opsColumn("top", true, body...)
	column["direction"], column["vertical_spacing"] = "vertical", spacing
	if cover == "" {
		return opsColumns("", column)
	}
	image := map[string]any{"tag": "img", "img_key": cover, "alt": feishucard.PlainText("文章封面"), "preview": true,
		"scale_type": "crop_center", "size": "80px 80px", "corner_radius": "8px"}
	return opsColumns("12px", column, opsColumn("top", false, image))
}

// 依据和修改在表单外，避免点击时被必填校验拦下。
func opsLinks(elements []any, destination, label, source, gap string, buttons ...map[string]any) []any {
	var links []string
	if url := feishucard.SafeURL(destination); url != "" {
		links = append(links, "<link icon='readinfo_outlined' url='"+url+"'>"+label+"</link>")
	}
	if url := feishucard.SafeURL(source); url != "" {
		links = append(links, "<link icon='link-copy_outlined' url='"+url+"'>查看原文</link>")
	}
	if len(links) == 0 && len(buttons) == 0 {
		return elements
	}
	text := opsMarkdown(strings.Join(links, "　"))
	if len(buttons) == 0 {
		return append(elements, text)
	}
	if len(links) == 0 {
		text = opsMarkdown("　")
	}
	if len(buttons) == 1 {
		gap = "8px"
	}
	return append(elements, opsRow(gap, text, buttons...))
}

func opsPanel(title string, expanded bool, elements []any) map[string]any {
	return map[string]any{
		"tag": "collapsible_panel", "expanded": expanded,
		"header": map[string]any{
			"title": map[string]any{"tag": "markdown", "content": title}, "width": "fill", "vertical_align": "center",
			"padding": "0px 0px 0px 0px", "icon": map[string]any{"tag": "standard_icon", "token": "down-small-ccm_outlined", "color": "grey"},
			"icon_position": "right", "icon_expanded_angle": -180,
		},
		"padding": "8px 0px 0px 0px", "vertical_spacing": "8px", "elements": elements,
	}
}

func opsProofread(elements []any, notes []string, expanded, compact bool) []any {
	if len(notes) == 0 {
		return elements
	}
	title := fmt.Sprintf("**<font color='orange'>校对提示</font>**　<font color='grey'>共 %d 处</font>", len(notes))
	var rows []any
	for i, note := range notes {
		line := fmt.Sprintf("%d. %s", i+1, note)
		if compact {
			notes[i] = line
		} else {
			rows = append(rows, opsMarkdown(line))
		}
	}
	if compact {
		rows = []any{opsMarkdown(strings.Join(notes, "\n"))}
	}
	panel := opsPanel(title, expanded, rows)
	panel["header"].(map[string]any)["padding"] = "8px 12px 8px 12px"
	panel["padding"] = "0px 12px 12px 12px"
	panel["border"] = map[string]any{"color": "grey-200", "corner_radius": "8px"}
	return append(elements, panel)
}

func opsActionText(name, at, action string) string {
	parts := []string{}
	if name != "" {
		parts = append(parts, name)
	}
	if at != "" {
		parts = append(parts, feishucard.FormatTime(at))
	}
	return strings.Join(append(parts, action), " ")
}

func opsRequestText(name, at, action string) string {
	if name == "" {
		return opsActionText("", at, "已提交"+action+"请求")
	}
	return opsActionText(name, at, "点了"+action)
}

func opsPublishingText(name, action string) string {
	if name == "" {
		if action == "重新发布" {
			return "正在重新发布到 FoodTalks"
		}
		return "正在发到 FoodTalks"
	}
	return name + "点了" + action + "，正在发到 FoodTalks"
}

func opsPublishedText(name, at, action string, available bool, hours int) string {
	if name == "" && action != "已自动发布" {
		action = "已" + action
	}
	line := opsActionText(name, at, action)
	if !available {
		return line
	}
	if hours > 0 {
		return line + fmt.Sprintf("，%d 小时内可下线", hours)
	}
	return line + "，下线不限时间"
}

func opsFailure(state opsCardState, explanation, trail string) map[string]any {
	color := "red-50"
	if state == opsUncertain {
		color = "orange-50"
	}
	col := opsColumn("", true, opsPlain(explanation, "normal", false, 0))
	if trail != "" {
		col["elements"] = append(col["elements"].([]any), opsNote(trail))
	}
	col["background_style"], col["padding"], col["vertical_spacing"] = color, "8px 12px 8px 12px", "4px"
	return opsColumns("", col)
}
