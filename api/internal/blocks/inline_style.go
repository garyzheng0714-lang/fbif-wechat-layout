package blocks

import "strings"

// InlineStyleDecl 行内样式里的一条声明。先按 `;` 拆再逐条看属性名，background-color 不会被当成 color。
type InlineStyleDecl struct {
	Text      string // 这一条去掉首尾空白的原文
	Prop      string // 属性名，小写、去空白
	Raw       string // 冒号后面的值，只去首尾空白
	Malformed bool   // 没有冒号
}

// Value 值小写、去掉 !important：只比关键字和长度的调用方用它。
func (d InlineStyleDecl) Value() string {
	return strings.TrimSpace(strings.TrimSuffix(strings.ToLower(d.Raw), "!important"))
}

// ParseInlineStyle 拆行内样式（style 属性）。空的几条不要；没冒号的留着、标 Malformed。
func ParseInlineStyle(style string) []InlineStyleDecl {
	var out []InlineStyleDecl
	for _, piece := range strings.Split(style, ";") {
		text := strings.TrimSpace(piece)
		if text == "" {
			continue
		}
		prop, raw, ok := strings.Cut(piece, ":")
		out = append(out, InlineStyleDecl{
			Text:      text,
			Prop:      strings.ToLower(strings.TrimSpace(prop)),
			Raw:       strings.TrimSpace(raw),
			Malformed: !ok,
		})
	}
	return out
}
