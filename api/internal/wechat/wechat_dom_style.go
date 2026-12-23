package wechat

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/net/html"

	"fbif-wechat-layout/api/internal/plaintext"
)

func hasExplicitZeroMarginBottom(n *html.Node) bool {
	if n == nil {
		return false
	}
	for _, decl := range inlineStyleDecls(plaintext.Attr(n, "style")) {
		if decl.Malformed {
			continue
		}
		value := decl.Value()
		switch decl.Prop {
		case "margin-bottom":
			return cssLengthIsZero(value)
		case "margin":
			parts := strings.Fields(value)
			switch len(parts) {
			case 1, 2:
				return cssLengthIsZero(parts[0])
			case 3, 4:
				return cssLengthIsZero(parts[2])
			}
		}
	}
	return false
}

func cssLengthIsZero(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" {
		return false
	}
	for _, suffix := range []string{"rem", "px", "pt", "em", "%"} {
		value = strings.TrimSuffix(value, suffix)
	}
	number, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
	return err == nil && number == 0
}

// hasMutedOrSmallStyle only records visual facts. It is used after a
// structural caption proof to select a length ceiling and by heading guards;
// it must never create cap.
func hasMutedOrSmallStyle(cx *blockCtx) bool {
	if mutedOrSmallStyle(cx.style) {
		return true
	}
	for _, s := range cx.textStyles {
		if mutedOrSmallStyle(s) {
			return true
		}
	}
	return false
}

func mutedOrSmallStyle(s computedStyle) bool {
	if s.Sup || s.Sub {
		return false
	}
	if s.FontSizeSet && s.FontSize > 0 && s.FontSize <= 14 {
		return true
	}
	if s.ColorSet && isGreyHex(s.Color) {
		return true
	}
	return false
}

type parsedStyle struct {
	computedStyle
	fontWeightSet  bool
	fontWeightBold bool
	italicSet      bool
	scriptSet      bool
}

var reFontSizeValue = regexp.MustCompile(`^\s*([0-9]*\.?[0-9]+)\s*(px|pt|em|rem|%)?`)

var reFontWeightBoldValue = regexp.MustCompile(`^(bold|bolder|[6-9]\d\d)\b`)

var reFontWeightNormalValue = regexp.MustCompile(`^(normal|lighter|[1-5]\d\d)\b`)

func parseInlineStyle(style string) parsedStyle {
	out := parsedStyle{}
	if style == "" {
		return out
	}
	for _, decl := range inlineStyleDecls(style) {
		val := decl.Raw
		if decl.Malformed || val == "" {
			continue
		}
		switch decl.Prop {
		case "font-size":
			if m := reFontSizeValue.FindStringSubmatch(val); m != nil {
				if v, err := strconv.ParseFloat(m[1], 64); err == nil {
					switch strings.ToLower(m[2]) {
					case "", "px":
						out.FontSize = v
					case "pt":
						// 点→像素按 96dpi 精确换算（96/72），不要用截断的 1.333：
						// 13.5pt 精确等于 18px，但 13.5*1.333=17.9955 会漏在 ≥18 标题阈值之外。
						out.FontSize = v * 96.0 / 72.0
					case "em", "rem":
						out.FontSize = v * 16
					case "%":
						out.FontSize = v * 16 / 100
					}
					if out.FontSize > 0 {
						out.FontSizeSet = true
					}
				}
			}
		case "color":
			if hex := normalizeColor(val); hex != "" {
				out.Color = hex
				out.ColorSet = true
			}
		case "text-align":
			out.Align = strings.ToLower(strings.Fields(val)[0])
		case "font-weight":
			lower := strings.ToLower(val)
			if reFontWeightBoldValue.MatchString(lower) {
				out.fontWeightSet = true
				out.fontWeightBold = true
			} else if reFontWeightNormalValue.MatchString(lower) {
				out.fontWeightSet = true
				out.fontWeightBold = false
			}
		case "font-style":
			fields := strings.Fields(val)
			if len(fields) == 0 {
				continue
			}
			switch strings.ToLower(fields[0]) {
			case "italic", "oblique":
				out.italicSet = true
				out.Italic = true
			case "normal":
				out.italicSet = true
				out.Italic = false
			}
		case "vertical-align":
			fields := strings.Fields(val)
			if len(fields) == 0 {
				continue
			}
			switch strings.ToLower(fields[0]) {
			case "super":
				out.scriptSet = true
				out.Sup = true
				out.Sub = false
			case "sub":
				out.scriptSet = true
				out.Sub = true
				out.Sup = false
			case "baseline":
				out.scriptSet = true
				out.Sup = false
				out.Sub = false
			}
		}
	}
	return out
}

func mergeStyle(parent computedStyle, child parsedStyle) computedStyle {
	out := parent
	if child.FontSizeSet {
		out.FontSize = child.FontSize
		out.FontSizeSet = true
	}
	if child.ColorSet {
		out.Color = child.Color
		out.ColorSet = true
	}
	if child.Align != "" {
		out.Align = child.Align
	}
	if child.fontWeightSet {
		out.FontWeightBold = child.fontWeightBold
	}
	if child.italicSet {
		out.Italic = child.Italic
	}
	if child.scriptSet {
		out.Sup = child.Sup
		out.Sub = child.Sub
	}
	return out
}

var reHex3 = regexp.MustCompile(`^#([0-9a-f])([0-9a-f])([0-9a-f])$`)

var reHex6 = regexp.MustCompile(`^#([0-9a-f]{6})$`)

var reRgb = regexp.MustCompile(`^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)`)

func normalizeColor(v string) string {
	v = strings.ToLower(strings.TrimSpace(v))
	if m := reHex6.FindStringSubmatch(v); m != nil {
		return m[1]
	}
	if m := reHex3.FindStringSubmatch(v); m != nil {
		return m[1] + m[1] + m[2] + m[2] + m[3] + m[3]
	}
	if m := reRgb.FindStringSubmatch(v); m != nil {
		r, _ := strconv.Atoi(m[1])
		g, _ := strconv.Atoi(m[2])
		b, _ := strconv.Atoi(m[3])
		return toHex(r) + toHex(g) + toHex(b)
	}
	return ""
}

func toHex(v int) string {
	if v < 0 {
		v = 0
	} else if v > 255 {
		v = 255
	}
	s := strconv.FormatInt(int64(v), 16)
	if len(s) == 1 {
		return "0" + s
	}
	return s
}

// isGreyHex tests a 6-hex color for "neutral grey suitable for captions":
// every channel within 30 of the others AND all in the [100, 200] band.
// Rejects pure black/white, tinted greys, and dark body text (#333 etc.).
func isGreyHex(hex string) bool {
	if len(hex) != 6 {
		return false
	}
	r, err := strconv.ParseInt(hex[0:2], 16, 0)
	if err != nil {
		return false
	}
	g, err := strconv.ParseInt(hex[2:4], 16, 0)
	if err != nil {
		return false
	}
	b, err := strconv.ParseInt(hex[4:6], 16, 0)
	if err != nil {
		return false
	}
	lo, hi := r, r
	for _, v := range []int64{g, b} {
		if v < lo {
			lo = v
		}
		if v > hi {
			hi = v
		}
	}
	if hi-lo > 30 {
		return false
	}
	return lo >= 100 && hi <= 200
}

func hasVisibleText(s string) bool {
	for _, r := range s {
		if unicode.IsSpace(r) || r == '\u200b' || r == '\u200c' || r == '\u200d' || r == '\ufeff' || r == '\u00ad' {
			continue
		}
		return true
	}
	return false
}

func hasContent(runs []Run) bool {
	for _, r := range runs {
		if hasVisibleText(r.Text) {
			return true
		}
	}
	return false
}

// allRunsUnderBoldTag 报告块内所有非空文本 run 是否都处在 <b>/<strong> 祖先下（BoldTag，
// 不被内联 font-weight:normal 覆盖）。用于区分「整块加粗的小标题」（即便视觉加粗被 leaf
// <span> 的 normal 抹掉、allBold=false）与「只夹了个加粗词的居中短正文」——后者并非全部
// run 在 <b> 下，不应升级为标题。runs 与 textStyles 长度不齐（含 <br> 等）时保守返回
// false，交由 allBold 主路径判断。
func allRunsUnderBoldTag(cx *blockCtx) bool {
	if len(cx.runs) == 0 || len(cx.runs) != len(cx.textStyles) {
		return false
	}
	saw := false
	for i, r := range cx.runs {
		if strings.TrimSpace(r.Text) == "" {
			continue
		}
		if !cx.textStyles[i].BoldTag {
			return false
		}
		saw = true
	}
	return saw
}

func allRunsBold(runs []Run) bool {
	saw := false
	for _, r := range runs {
		if strings.TrimSpace(r.Text) == "" {
			continue
		}
		if !r.Bold {
			return false
		}
		saw = true
	}
	return saw
}

var reWhitespace = regexp.MustCompile(`[\s]+`)

func collapseWhitespace(s string) string {
	return reWhitespace.ReplaceAllString(s, " ")
}

func sameRunFace(a, b Run) bool {
	return a.Type == b.Type && a.Bold == b.Bold && a.Italic == b.Italic && a.Sup == b.Sup && a.Sub == b.Sub && a.Color == b.Color && a.FontSize == b.FontSize && a.Href == b.Href
}

func normalizeRuns(runs []Run) []Run {
	if len(runs) == 0 {
		return runs
	}
	out := make([]Run, 0, len(runs))
	for _, r := range runs {
		if r.Type == "br" {
			out = append(out, Run{Type: "txt", Text: "\n"})
			continue
		}
		r.Text = collapseWhitespace(r.Text)
		if r.Text == "" {
			continue
		}
		if n := len(out); n > 0 && out[n-1].Text != "\n" && sameRunFace(out[n-1], r) {
			out[n-1].Text += r.Text
			continue
		}
		out = append(out, r)
	}
	for len(out) > 0 && out[0].Text == "\n" {
		out = out[1:]
	}
	for len(out) > 0 && out[len(out)-1].Text == "\n" {
		out = out[:len(out)-1]
	}
	return out
}
