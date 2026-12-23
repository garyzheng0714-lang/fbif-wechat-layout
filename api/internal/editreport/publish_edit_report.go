package editreport

// publish_edit_report.go — 每周手改清单：比对与归类。
//
// 2026-10-15 用户裁定（「每周一份短清单，私发给我，只列编辑手改 3 次以上的，不发审核群」）：
// 编辑在 FoodTalks 后台反复手改流水线发出的稿，说明排版规则有漏洞。每周一上午把上一周已发布的
// 流水线稿逐篇拿「我们发出去的正文」（job.ContentHTML）和 FoodTalks 上现在的正文按段对齐，
// 把差异归成几类（开头署名、转载声明、小标题、删行、改字、图片……）；同一类有 3 篇以上才列出，
// 每类附几个这篇自己的真实例子。投递、调度与接口在 publish_edit_report_delivery.go。
//
// 只比文字与结构：组装层给正文加的公司链接、系列链接、目录锚点只动标签不动字，不会被当成手改；
// 编辑重新上传的同一张图（文件名前 12 位相同）也不算换图。规则后来改好了的手改见 splitEditReportFixed。

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// 同一类问题至少手改了几篇才列进清单（用户裁定：3 次以上）。
const publishEditReportMinArticles = 3

// 每类最多举几个例子；其余只列编号。
const publishEditReportMaxExamples = 3

// 整篇对得上的段落不到这个比例，算编辑整篇重新排过，不再逐处归类。
const publishEditReportRewriteRatio = 0.5

// 手改类别。顺序即同篇数时清单里的先后。
const (
	editReportByline        = "byline"
	editReportRepostNotice  = "repost_notice"
	editReportHeadingDemote = "heading_removed"
	editReportHeadingAdd    = "heading_added"
	editReportHeadingLevel  = "heading_level"
	editReportHeadingMerge  = "heading_merged"
	editReportHeadingText   = "heading_text"
	editReportCaptionSwap   = "caption_changed"
	editReportNoteSwap      = "note_changed"
	editReportCaptionText   = "caption_text"
	editReportHeadDeleted   = "head_deleted"
	editReportTailDeleted   = "tail_deleted"
	editReportBodyDeleted   = "body_deleted"
	editReportAdded         = "added"
	editReportMerged        = "merged"
	editReportBold          = "bold_changed"
	editReportTextEdit      = "text_edit"
	editReportImageReplaced = "image_replaced"
	editReportImageRemoved  = "image_removed"
	editReportImageAdded    = "image_added"
	editReportRewritten     = "rewritten"
)

var publishEditReportCategoryOrder = []string{
	editReportByline, editReportRepostNotice,
	editReportHeadingDemote, editReportHeadingAdd, editReportHeadingLevel, editReportHeadingMerge, editReportHeadingText,
	editReportCaptionSwap, editReportNoteSwap, editReportCaptionText,
	editReportHeadDeleted, editReportTailDeleted, editReportBodyDeleted, editReportAdded, editReportMerged,
	editReportBold, editReportTextEdit,
	editReportImageReplaced, editReportImageRemoved, editReportImageAdded,
	editReportRewritten,
}

// 给不懂编程的人看的类名（「标题1/标题2」是 FoodTalks 后台的叫法）。
var publishEditReportCategoryLabels = map[string]string{
	editReportByline:        "开头署名",
	editReportRepostNotice:  "文末转载声明",
	editReportHeadingDemote: "小标题改回正文",
	editReportHeadingAdd:    "正文改成小标题",
	editReportHeadingLevel:  "小标题级别（标题1/标题2）",
	editReportHeadingMerge:  "小标题合并或拆开",
	editReportHeadingText:   "小标题改字",
	editReportCaptionSwap:   "图注和正文互换",
	editReportNoteSwap:      "灰色小字和正文互换",
	editReportCaptionText:   "图注改字",
	editReportHeadDeleted:   "删掉开头几行",
	editReportTailDeleted:   "删掉文末几行",
	editReportBodyDeleted:   "删掉正文中间的段落",
	editReportAdded:         "加了段落",
	editReportMerged:        "段落合并或拆开",
	editReportBold:          "加粗",
	editReportTextEdit:      "正文改字",
	editReportImageReplaced: "换了图片",
	editReportImageRemoved:  "删了图片",
	editReportImageAdded:    "加了图片",
	editReportRewritten:     "整篇重新排过",
}

// editReportBlock 正文里的一段：小标题、正文段、图注、灰色小字或一张图。
type editReportBlock struct {
	Kind string // h1…h6 / p / cap（图注）/ note（灰色小字）/ img
	Text string // 显示用（空白折叠）；图片是文件名
	Key  string // 对齐用：去掉全部空白；图片是文件名前 12 位
	// BoldMask 与 Key 逐字对应：1 是加粗的字。局部加粗、拆开的 <strong> 都按字比，不按标签比。
	BoldMask string
}

func (b editReportBlock) heading() bool {
	return len(b.Kind) == 2 && b.Kind[0] == 'h' && b.Kind[1] >= '1' && b.Kind[1] <= '6'
}

func (b editReportBlock) image() bool { return b.Kind == "img" }

// editReportChange 一篇里的一处手改。Detail 是给人看的一句话（含原文片段）。
type editReportChange struct {
	Category string `json:"category"`
	Detail   string `json:"detail"`
}

var editReportLeafTags = map[string]bool{
	"p": true, "h1": true, "h2": true, "h3": true, "h4": true, "h5": true, "h6": true,
	"li": true, "figcaption": true, "td": true, "th": true, "blockquote": true, "dt": true, "dd": true, "pre": true,
}

var editReportContainerTags = map[string]bool{
	"div": true, "section": true, "figure": true, "ul": true, "ol": true, "dl": true, "table": true,
	"thead": true, "tbody": true, "tfoot": true, "tr": true, "article": true, "header": true, "footer": true,
	"main": true, "aside": true, "nav": true, "body": true, "html": true,
}

// editReportBlocks 把正文 HTML 拆成段序列。
func editReportBlocks(raw string) []editReportBlock {
	ctx := &html.Node{Type: html.ElementNode, Data: "div", DataAtom: atom.Div}
	nodes, err := html.ParseFragment(strings.NewReader(raw), ctx)
	if err != nil {
		return nil
	}
	var out []editReportBlock
	for _, n := range nodes {
		editReportWalk(n, false, &out)
	}
	return out
}

func editReportStructural(n *html.Node) bool {
	return n.Type == html.ElementNode && (editReportLeafTags[n.Data] || editReportContainerTags[n.Data])
}

func editReportHasStructuralDescendant(n *html.Node) bool {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if editReportStructural(c) || editReportHasStructuralDescendant(c) {
			return true
		}
	}
	return false
}

func editReportWalk(n *html.Node, inCaption bool, out *[]editReportBlock) {
	switch n.Type {
	case html.TextNode:
		if text := editReportCollapse(n.Data); text != "" {
			block := editReportTextBlock("p", text)
			block.BoldMask = strings.Repeat("0", utf8.RuneCountInString(block.Key))
			*out = append(*out, block)
		}
		return
	case html.ElementNode:
	default:
		return
	}
	switch n.Data {
	case "script", "style", "noscript", "template":
		return
	case "img":
		*out = append(*out, editReportImageBlock(n))
		return
	}
	caption := inCaption || n.Data == "figcaption"
	if editReportLeafTags[n.Data] && !editReportHasStructuralDescendant(n) {
		editReportLeaf([]*html.Node{n}, n, caption, out)
		return
	}
	// 容器（或里面还套着段落的块）：结构子节点各自成段，夹在中间的零散文字并成一段。
	var run []*html.Node
	flush := func() {
		if len(run) > 0 {
			editReportLeaf(run, n, caption, out)
			run = nil
		}
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if editReportStructural(c) || (c.Type == html.ElementNode && editReportHasStructuralDescendant(c)) {
			flush()
			editReportWalk(c, caption, out)
			continue
		}
		run = append(run, c)
	}
	flush()
}

// editReportLeaf 一段的文字、样式与加粗；段里的图片按出现顺序单独成段。
func editReportLeaf(nodes []*html.Node, owner *html.Node, caption bool, out *[]editReportBlock) {
	var text strings.Builder
	var styles strings.Builder
	var mask strings.Builder
	styles.WriteString(editReportAttr(owner, "style"))
	emit := func() {
		collapsed := editReportCollapse(text.String())
		text.Reset()
		boldMask := mask.String()
		mask.Reset()
		if collapsed == "" {
			return
		}
		kind := editReportKind(owner, caption, styles.String())
		block := editReportTextBlock(kind, collapsed)
		block.BoldMask = boldMask
		*out = append(*out, block)
	}
	var walk func(n *html.Node, bold bool)
	walk = func(n *html.Node, bold bool) {
		switch n.Type {
		case html.TextNode:
			text.WriteString(n.Data)
			for _, r := range n.Data {
				if !editReportSpace(r) {
					if bold {
						mask.WriteByte('1')
					} else {
						mask.WriteByte('0')
					}
				}
			}
			return
		case html.ElementNode:
		default:
			return
		}
		switch n.Data {
		case "script", "style", "noscript", "template":
			return
		case "br":
			text.WriteString(" ")
			return
		case "img":
			emit()
			*out = append(*out, editReportImageBlock(n))
			return
		}
		style := editReportAttr(n, "style")
		styles.WriteString(";" + style)
		childBold := bold || n.Data == "strong" || n.Data == "b" ||
			strings.Contains(style, "font-weight:bold") || strings.Contains(style, "font-weight:700")
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c, childBold)
		}
	}
	ownerStyle := editReportAttr(owner, "style")
	ownerBold := strings.Contains(ownerStyle, "font-weight:bold") || strings.Contains(ownerStyle, "font-weight:700")
	for _, n := range nodes {
		walk(n, ownerBold)
	}
	emit()
}

// editReportKind 段的种类：标题看标签；图注是 figcaption 或居中的灰色小字；其余灰色小字是署名/注释。
func editReportKind(owner *html.Node, caption bool, styles string) string {
	if owner != nil && owner.Type == html.ElementNode {
		switch owner.Data {
		case "h1", "h2", "h3", "h4", "h5", "h6":
			return owner.Data
		}
	}
	if caption {
		return "cap"
	}
	if styleHasAny(styles, siteNoteFontSizes) && styleHasAny(styles, siteNoteGrays) {
		if strings.Contains(styles, "text-align:center") {
			return "cap"
		}
		return "note"
	}
	return "p"
}

func editReportAttr(n *html.Node, name string) string {
	if n == nil || n.Type != html.ElementNode {
		return ""
	}
	for _, a := range n.Attr {
		if a.Key == name {
			return strings.Map(func(r rune) rune {
				if editReportSpace(r) {
					return -1
				}
				return unicode.ToLower(r)
			}, a.Val)
		}
	}
	return ""
}

func editReportTextBlock(kind, text string) editReportBlock {
	return editReportBlock{Kind: kind, Text: text, Key: editReportKey(text)}
}

func editReportImageBlock(n *html.Node) editReportBlock {
	src := ""
	for _, a := range n.Attr {
		if a.Key == "src" || (src == "" && a.Key == "data-src") {
			src = strings.TrimSpace(a.Val)
		}
	}
	name := src
	if i := strings.IndexAny(name, "?#"); i >= 0 {
		name = name[:i]
	}
	if i := strings.LastIndex(name, "/"); i >= 0 {
		name = name[i+1:]
	}
	key := strings.ToLower(name)
	if i := strings.LastIndex(key, "."); i > 0 {
		key = key[:i]
	}
	if utf8.RuneCountInString(key) > 12 {
		key = string([]rune(key)[:12])
	}
	if strings.HasPrefix(src, "data:") {
		key = "data"
	}
	return editReportBlock{Kind: "img", Text: name, Key: key}
}

func editReportSpace(r rune) bool {
	return unicode.IsSpace(r) || r == '\u00a0' || r == '\u3000' || r == '\u200b' || r == '\ufeff'
}

func editReportCollapse(s string) string {
	return strings.Join(strings.FieldsFunc(s, editReportSpace), " ")
}

func editReportKey(s string) string {
	return strings.Map(func(r rune) rune {
		if editReportSpace(r) {
			return -1
		}
		return r
	}, s)
}

// editReportLoose 合并判定用：去掉标点符号（「A」+「B」合成「A，B」也算合并）。
func editReportLoose(s string) string {
	return strings.Map(func(r rune) rune {
		if editReportSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			return -1
		}
		return r
	}, s)
}

// 开头署名行：「本文为X原创…」或「作者/来源/编辑…：」。
var editReportBylineRE = regexp.MustCompile(`^(?:\*?本文(?:为|来自)|(?:作者|来源|出处|编辑|责编|主编|撰文|撰稿|文|翻译|编译|采访|整理|口述|策划|出品|统筹|审校)\s*[：:｜|/])`)

func editReportBylineLine(text string) bool { return editReportBylineRE.MatchString(text) }

// editReportRepostNoticeLine 文末转载声明「*本文为X原创《标题》，不代表FoodTalks立场…」。
func editReportRepostNoticeLine(text string) bool {
	return editReportRepostNoticeRE.MatchString(text)
}

// editReportRegion 段在稿里的位置：开头 5 段、FoodTalks「提示：」之前 10 段起到文末，其余是中间。
type editReportRegion struct {
	textIndex []int // 每个块在文字段里的序号（图片取前一段的序号）
	tailFrom  int
}

const (
	editReportRegionHead = "head"
	editReportRegionBody = "body"
	editReportRegionTail = "tail"
)

func newEditReportRegion(blocks []editReportBlock) editReportRegion {
	r := editReportRegion{textIndex: make([]int, len(blocks))}
	n, tip := 0, -1
	for i, b := range blocks {
		r.textIndex[i] = n
		if b.image() {
			continue
		}
		if tip < 0 && (b.Key == "提示：" || b.Key == "提示:") {
			tip = n
		}
		n++
	}
	if tip < 0 {
		tip = n
	}
	r.tailFrom = tip - 10
	return r
}

func (r editReportRegion) at(i int) string {
	if i < 0 || i >= len(r.textIndex) {
		return editReportRegionBody
	}
	idx := r.textIndex[i]
	switch {
	case idx < 5:
		return editReportRegionHead
	case idx >= r.tailFrom:
		return editReportRegionTail
	default:
		return editReportRegionBody
	}
}

// compareEditReport 我们发出的正文（ours）与 FoodTalks 上现在的正文（live）之间的手改，按出现顺序。
// 一字未动返回 nil。
