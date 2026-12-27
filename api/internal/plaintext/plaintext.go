// Package plaintext 把正文 HTML、模型回复变成干净的纯文本，以及各处取值、截断用的小工具。
package plaintext

import (
	"html"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	// htmlBlockBreakRe 块级收尾/换行标签 → 换行，防剥标签后词句粘连。
	htmlBlockBreakRe = regexp.MustCompile(`(?i)<br\s*/?>|</(p|div|section|h[1-6]|li|tr|blockquote|figcaption)>`)
	htmlAnyTagRe     = regexp.MustCompile(`(?s)<[^>]*>`)
)

// HTMLToPlain 正文 HTML → 纯文本（喂模型 + 摘要兜底用，不追求排版完美）：
// 块级标签转换行 → 剥所有标签 → 实体解码 → 逐行去空白。
func HTMLToPlain(rawHTML string) string {
	s := htmlBlockBreakRe.ReplaceAllString(rawHTML, "\n")
	s = htmlAnyTagRe.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	var lines []string
	for _, line := range strings.Split(s, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}

// StripMarkdownFence 剥 ```json ... ``` / ``` ... ``` 围栏（模型即使被叮嘱也可能加）。
func StripMarkdownFence(s string) string {
	s = strings.TrimSpace(s)
	if !strings.HasPrefix(s, "```") {
		return s
	}
	s = strings.TrimPrefix(s, "```")
	if i := strings.Index(s, "\n"); i >= 0 {
		s = s[i+1:] // 丢掉 ```json 这一行的语言标注
	}
	s = strings.TrimSuffix(strings.TrimSpace(s), "```")
	return strings.TrimSpace(s)
}

// TruncateRunes 按字符数截断（中文一个字算一个，不能按字节截出半个汉字）。
func TruncateRunes(s string, n int) string {
	if n < 0 {
		panic("negative rune limit")
	}
	if len(s) <= n {
		return s
	}
	for i := range s {
		if n == 0 {
			// 截短后只保留前缀，避免摘要一直引用整篇文章。坏字节按原来的 []rune 逐个替换。
			if !utf8.ValidString(s[:i]) {
				return string([]rune(s[:i]))
			}
			return strings.Clone(s[:i])
		}
		n--
	}
	return s
}

// EscapeHTMLAttr 转义放进双引号属性值里的文字。
func EscapeHTMLAttr(s string) string {
	s = strings.ReplaceAll(s, "&", "&amp;")
	s = strings.ReplaceAll(s, `"`, "&quot;")
	s = strings.ReplaceAll(s, "<", "&lt;")
	return s
}

// ParseTagName 从 "<tag attr...>" / "</tag>" 里取小写标签名；注释/doctype 返回空。
func ParseTagName(tag string) (name string, closing bool) {
	inner := strings.TrimSuffix(strings.TrimPrefix(tag, "<"), ">")
	inner = strings.TrimSpace(inner)
	if strings.HasPrefix(inner, "!") || strings.HasPrefix(inner, "?") {
		return "", false
	}
	if strings.HasPrefix(inner, "/") {
		closing = true
		inner = strings.TrimSpace(inner[1:])
	}
	for j := 0; j < len(inner); j++ {
		c := inner[j]
		if c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '/' {
			inner = inner[:j]
			break
		}
	}
	return strings.ToLower(inner), closing
}

// CompactSpaces 连续空白并成一个空格，去掉首尾空白。
func CompactSpaces(value string) string {
	return strings.Join(strings.FieldsFunc(value, unicode.IsSpace), " ")
}

// ModelJSONObject 模型回复里的 JSON 对象：剥掉 ``` 围栏，截第一个 { 到最后一个 }（前后可能有字）。
func ModelJSONObject(text string) string {
	s := StripMarkdownFence(text)
	if start, end := strings.Index(s, "{"), strings.LastIndex(s, "}"); start >= 0 && end > start {
		s = s[start : end+1]
	}
	return s
}
