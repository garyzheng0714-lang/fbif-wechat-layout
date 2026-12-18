package main

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
)

const (
	opsProofVisible = 10
	opsProofBudget  = 24 * 1024
	opsCardMaxBytes = 28 * 1024
)

type opsLayout struct {
	compact bool // 快讯正文段落过多时合并正文，收起反馈表单。
	total   int
	lines   []string // 已排好序号的完整提示，只保留有机会装进卡片的前缀。
}

// 原文长度只是下界，最终以整张卡的 json.Marshal 为准。前缀已经装不下时不再拼后面的引文。
func opsProofLines(total int, format func(int) string) opsLayout {
	layout := opsLayout{total: total}
	left := opsProofBudget
	for i := range total {
		line := fmt.Sprintf("%d. %s", i+1, format(i))
		left -= len(line)
		if left < 0 {
			break
		}
		layout.lines = append(layout.lines, line)
	}
	return layout
}

func (layout opsLayout) proofread(elements []any, expanded bool) []any {
	if layout.total == 0 {
		return elements
	}
	title := fmt.Sprintf("**<font color='orange'>校对提示</font>**　<font color='grey'>共 %d 处</font>", layout.total)
	n := min(opsProofVisible, len(layout.lines))
	var rows []any
	for _, line := range layout.lines[:n] {
		rows = append(rows, opsMarkdown(line))
	}
	missing := layout.total - len(layout.lines)
	notice := fmt.Sprintf("其余 %d 处卡片里放不下，没有列出。", missing)
	if n == 0 {
		rows = append(rows, opsNote(notice))
	}
	panel := opsPanel(title, expanded, rows)
	panel["header"].(map[string]any)["padding"] = "8px 12px 8px 12px"
	panel["padding"] = "0px 12px 12px 12px"
	panel["border"] = map[string]any{"color": "grey-200", "corner_radius": "8px"}
	elements = append(elements, panel)
	// 折叠面板平级，后续所有提示共用一个富文本组件。
	if rest := layout.lines[n:]; len(rest) > 0 {
		fold := opsPanel(fmt.Sprintf("<font color='grey'>另有 %d 处</font>", len(rest)), false, []any{opsMarkdown(strings.Join(rest, "\n"))})
		header := fold["header"].(map[string]any)
		header["width"], header["icon_position"] = "auto_when_fold", "follow_text"
		elements = append(elements, fold)
	}
	if n > 0 && missing > 0 {
		elements = append(elements, opsNote(notice))
	}
	return elements
}

// 和发送、改卡一样，先编码卡片，再按请求体中的 content 字符串计量，含外层引号和转义。
func opsCardBytes(card map[string]any) int {
	raw, err := json.Marshal(card)
	if err != nil {
		return opsCardMaxBytes + 1
	}
	content, err := json.Marshal(string(raw))
	if err != nil {
		return opsCardMaxBytes + 1
	}
	return len(content)
}

func fitOpsCard(line, title string, state opsCardState, layout opsLayout, elements func(opsLayout) []any) map[string]any {
	return fitOpsCardShell(layout, func(l opsLayout) map[string]any {
		return opsCard(line, title, state, elements(l))
	}, func(l opsLayout) map[string]any {
		// 历史稿的标题、正文、风险引文、链接及外部报错都可能单独超限。
		// 不能截掉半份稿让人审批，也不能截断修改表单。标题完整装得下才保留。
		l.lines = nil
		notice := l.proofread([]any{opsNote("内容太长，卡片无法完整显示，请联系管理员核对完整稿件。")}, true)
		if len(title) <= opsCardMaxBytes {
			head := opsHero(title, "", "", "", "4px", nil)
			warning := opsCard(line, title, state, append(head, notice...))
			if opsCardBytes(warning) <= opsCardMaxBytes {
				return warning
			}
		}
		return opsCard(line, "", state, notice)
	})
}

func fitOpsCardShell(layout opsLayout, build, fallback func(opsLayout) map[string]any) map[string]any {
	card := build(layout)
	if feishucard.ElementCount(card) > feishucard.ElementLimit {
		layout.compact = true
		card = build(layout)
	}
	size := opsCardBytes(card)
	if size > opsProofBudget && len(layout.lines) > 0 {
		// 只试完整前缀，连同省略说明一起算。先去掉折叠区末尾，再去掉展开区末尾。
		lines := layout.lines
		firstTooBig := sort.Search(len(lines), func(n int) bool {
			layout.lines = lines[:n]
			return opsCardBytes(build(layout)) > opsProofBudget
		})
		layout.lines = lines[:max(0, firstTooBig-1)]
		card = build(layout)
		size = opsCardBytes(card)
	}
	if size > opsCardMaxBytes && !layout.compact {
		layout.compact = true
		card = build(layout)
		size = opsCardBytes(card)
	}
	if size <= opsCardMaxBytes && feishucard.ElementCount(card) <= feishucard.ElementLimit {
		return card
	}
	return fallback(layout)
}
