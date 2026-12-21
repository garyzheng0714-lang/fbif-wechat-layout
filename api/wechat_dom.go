package main

// wechat_dom.go — 把正文 HTML 走成一串观察到的块（ObservedBlock）：继承下来的字号、字色、对齐、加粗，行内样式怎么读。

import (
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/net/html"

	"fbif-wechat-layout/api/internal/plaintext"
)

// computedStyle carries the CSS signals needed for classification as they
// inherit down the DOM tree. Every block is classified against a resolved
// snapshot of its ancestor chain's styles plus its own overrides.
type computedStyle struct {
	FontSize       float64
	FontSizeSet    bool
	Color          string
	ColorSet       bool
	Align          string
	FontWeightBold bool
	BoldTag        bool
	Italic         bool
	Sup            bool
	Sub            bool
}

func observeArticleHTML(rawHTML string) []ObservedBlock {
	contentHTML := resolveContentHTML(rawHTML)

	contentHTML = regexp.MustCompile(`(?is)<script[^>]*>.*?</script>`).ReplaceAllString(contentHTML, "")
	contentHTML = regexp.MustCompile(`(?is)<style[^>]*>.*?</style>`).ReplaceAllString(contentHTML, "")
	contentHTML = regexp.MustCompile(`(?s)<!--.*?-->`).ReplaceAllString(contentHTML, "")

	doc, err := html.Parse(strings.NewReader(contentHTML))
	if err != nil {
		return nil
	}

	w := newBlockWalker(doc)
	w.walk(doc, nil, computedStyle{FontSize: 16})
	return w.observed
}

func newBlockWalker(root *html.Node) *blockWalker {
	return &blockWalker{captionIndex: buildCaptionDOMIndex(root)}
}

func mediaSourceForNode(n *html.Node) (kind, src string) {
	if n == nil || n.Type != html.ElementNode {
		return "", ""
	}
	switch strings.ToLower(n.Data) {
	case "img":
		src = plaintext.Attr(n, "data-src")
		if src == "" {
			src = plaintext.Attr(n, "src")
		}
		if src == "" || strings.Contains(src, "data:image") || isDecorativeImage(n) {
			return "", ""
		}
		return "img", src
	case "video":
		src = plaintext.Attr(n, "src")
		if src == "" {
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				if c.Type == html.ElementNode && strings.EqualFold(c.Data, "source") {
					if candidate := plaintext.Attr(c, "src"); candidate != "" {
						src = candidate
						break
					}
				}
			}
		}
		if src != "" {
			return "video", src
		}
	}
	return "", ""
}

// 原文里显示得很小的图或超窄纯色横条是排版装饰（引号、细竖线、小图标、色块装饰条），不是配图，整张不要：
// 零售商业财经开头的引号显示 20px、署名旁竖线 1px，按配图排会被放大成 600 宽的大灰引号、
// 400 宽的大黑块（2026-10-28）；2026-12-21 自动转载截图中首图上方残留的细长纯色装饰条同理。
// 原文配图显示宽实测都在几百像素，二维码也 ≥150，正常横幅图高宽比也 > 0.05。
const (
	decorativeImageMaxWidth       = 60
	decorativeImageMaxHeight      = 24
	decorativeStripMaxAspectRatio = 0.045
)

func isDecorativeImage(n *html.Node) bool {
	if w := imageDisplayWidth(n); w > 0 && w <= decorativeImageMaxWidth {
		return true
	}
	if h := imageDisplayHeight(n); h > 0 && h <= decorativeImageMaxHeight {
		return true
	}
	w := parsePositiveFloat(plaintext.Attr(n, "data-w"))
	h := parsePositiveFloat(plaintext.Attr(n, "data-h"))
	if w > 0 && w <= decorativeImageMaxWidth {
		return true
	}
	if h > 0 && h <= decorativeImageMaxHeight {
		return true
	}
	ratio := parsePositiveFloat(plaintext.Attr(n, "data-ratio"))
	if ratio == 0 && w > 0 && h > 0 {
		ratio = h / w
	}
	if ratio > 0 && ratio <= decorativeStripMaxAspectRatio {
		return true
	}
	// 公众号 SVG 占位/装饰条（mmbiz_svg / wx_fmt=svg / data-type="svg"）：非正文信息图时直接滤掉。
	src := strings.ToLower(plaintext.FirstNonEmpty(plaintext.Attr(n, "data-src"), plaintext.Attr(n, "src")))
	isSVG := strings.EqualFold(strings.TrimSpace(plaintext.Attr(n, "data-type")), "svg") ||
		strings.Contains(src, "wx_fmt=svg") || strings.Contains(src, "/mmbiz_svg/") || strings.HasSuffix(src, ".svg")
	if isSVG && (ratio == 0 || ratio <= 0.15 || (h > 0 && h <= 60) || (w > 0 && w <= 120)) {
		return true
	}
	return false
}

// imageDisplayWidth 取原文写死的显示宽（style 的 width:Npx，其次 width 属性），百分比/auto 不算。
func imageDisplayWidth(n *html.Node) float64 {
	return imageDisplayDimension(n, "width")
}

// imageDisplayHeight 取原文写死的显示高（style 的 height:Npx，其次 height 属性），百分比/auto 不算。
func imageDisplayHeight(n *html.Node) float64 {
	return imageDisplayDimension(n, "height")
}

func imageDisplayDimension(n *html.Node, prop string) float64 {
	for _, decl := range inlineStyleDecls(plaintext.Attr(n, "style")) {
		if decl.Malformed || decl.Prop != prop {
			continue
		}
		val := strings.TrimSpace(strings.TrimSuffix(decl.Raw, "!important"))
		if px, ok := strings.CutSuffix(strings.TrimSpace(val), "px"); ok {
			return parsePositiveFloat(px)
		}
		return 0
	}
	return parsePositiveFloat(plaintext.Attr(n, prop))
}

func appendUniqueInt(values []int, value int) []int {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}
	return append(values, value)
}

func nearestElement(n *html.Node, tag string) *html.Node {
	for cur := n; cur != nil; cur = cur.Parent {
		if cur.Type == html.ElementNode && strings.EqualFold(cur.Data, tag) {
			return cur
		}
	}
	return nil
}

type blockWalker struct {
	observed           []ObservedBlock
	pendingBlankBefore bool
	// spaceSinceLast 上一块之后原文留没留出竖向间距（段距、空格段、分隔线），见 wechat_spacing.go。
	spaceSinceLast bool
	// sideBySide 正在几层左右并排的容器里（flex、grid、表格排布），里面的段不算上下紧贴。
	sideBySide int
	// swipe 正在第几组滑动图的外框里（0 是不在），swipeGroups 这篇已经数到第几组，见 wechat_swipe.go。
	swipe        int
	swipeGroups  int
	captionIndex *captionDOMIndex
}

type blockCtx struct {
	node     *html.Node
	tag      string
	classes  []string
	style    computedStyle
	runs     []Run
	hadBreak bool
	// hadBlankText 只有不间断空格、全角空格的一段，公众号上是一个空行。
	hadBlankText bool
	hrefStack    []string
	// computed style at each text node; WeChat commonly puts visual styling on
	// an inner span rather than the enclosing block.
	textStyles []computedStyle
}

func isBlockTag(tag string) bool {
	switch tag {
	case "p", "section", "div", "li", "blockquote",
		"h1", "h2", "h3", "h4", "h5", "h6",
		"article", "main", "header", "footer",
		"ul", "ol", "table", "tr", "td", "th",
		"figure", "figcaption":
		return true
	}
	return false
}

func isHeadingTag(tag string) bool {
	return len(tag) == 2 && tag[0] == 'h' && tag[1] >= '1' && tag[1] <= '6'
}

func (w *blockWalker) walk(n *html.Node, cur *blockCtx, inherited computedStyle) {
	switch n.Type {
	case html.TextNode:
		if cur == nil {
			return
		}
		if cur.runs == nil && strings.TrimSpace(n.Data) == "" {
			cur.hadBlankText = cur.hadBlankText || hasBlankLineText(n.Data)
			return
		}
		cur.runs = append(cur.runs, w.makeTextRun(cur, n.Data, inherited))
		cur.textStyles = append(cur.textStyles, inherited)
		return

	case html.ElementNode:
		tag := strings.ToLower(n.Data)
		switch tag {
		case "script", "style", "noscript", "iframe":
			return
		case "br":
			if cur != nil {
				// 不给换行补 textStyles。字号判定在两边长度不一致时保持保守，
				// 段尾一个装饰性 <br> 不能把后面的正文升成小标题。
				cur.hadBreak = true
				cur.runs = append(cur.runs, Run{Type: "br"})
			}
			return
		case "img":
			_, src := mediaSourceForNode(n)
			if src == "" {
				return
			}
			if cur != nil && hasContent(cur.runs) {
				w.emit(cur)
				cur.runs = nil
				cur.textStyles = nil
			}
			w.appendImageBlock(n, Block{
				K:         "img",
				Src:       src,
				DataW:     plaintext.FirstNonEmpty(plaintext.Attr(n, "data-w"), plaintext.Attr(n, "width")),
				DataH:     plaintext.FirstNonEmpty(plaintext.Attr(n, "data-h"), plaintext.Attr(n, "height")),
				DataRatio: plaintext.Attr(n, "data-ratio"),
				Swipe:     w.swipe,
			})
			return
		case "video":
			// FoodTalks 网站文章视频 = <video src=mp4 poster=jpg>（成品口径）。
			_, vsrc := mediaSourceForNode(n)
			if vsrc == "" {
				return
			}
			if cur != nil && hasContent(cur.runs) {
				w.emit(cur)
				cur.runs = nil
				cur.textStyles = nil
			}
			w.appendImageBlock(n, Block{K: "video", Src: vsrc, Poster: plaintext.Attr(n, "poster")})
			return
		case "table":
			// 表格保结构：拦在通用 block 拍平之前。先冲掉未结块，再整表走 walkTable。
			if cur != nil && hasContent(cur.runs) {
				w.emit(cur)
				cur.runs = nil
				cur.textStyles = nil
			}
			w.walkTable(n, inherited)
			return
		case "a":
			// 链接自己 style 上的加粗也算（公众号编辑器把链接存成 leaf 里带样式的 <a>，粗体就写在它上面）。
			linkStyle := mergeStyle(inherited, parseInlineStyle(plaintext.Attr(n, "style")))
			href := plaintext.Attr(n, "href")
			if cur != nil && href != "" && !strings.HasPrefix(href, "javascript:") {
				cur.hrefStack = append(cur.hrefStack, href)
				w.walkChildren(n, cur, linkStyle)
				cur.hrefStack = cur.hrefStack[:len(cur.hrefStack)-1]
				return
			}
			w.walkChildren(n, cur, inherited)
			return
		case "strong", "b":
			boldStyle := inherited
			boldStyle.FontWeightBold = true
			boldStyle.BoldTag = true
			w.walkChildren(n, cur, boldStyle)
			return
		case "em", "i":
			italicStyle := inherited
			italicStyle.Italic = true
			w.walkChildren(n, cur, italicStyle)
			return
		case "sup":
			supStyle := inherited
			supStyle.Sup = true
			supStyle.Sub = false
			w.walkChildren(n, cur, supStyle)
			return
		case "sub":
			subStyle := inherited
			subStyle.Sub = true
			subStyle.Sup = false
			w.walkChildren(n, cur, subStyle)
			return
		}

		if w.swipe == 0 && isImageSwipeBox(n) {
			w.swipeGroups++
			w.swipe = w.swipeGroups
			defer func() { w.swipe = 0 }()
		}

		nodeStyle := parseInlineStyle(plaintext.Attr(n, "style"))
		merged := mergeStyle(inherited, nodeStyle)

		if tag == "hr" || tag == "svg" {
			w.spaceSinceLast = true
		}
		if isBlockTag(tag) {
			if cur != nil && hasContent(cur.runs) {
				w.emit(cur)
				cur.runs = nil
				cur.textStyles = nil
			}
			if boxLeavesSpace(n, tag, true) {
				w.spaceSinceLast = true
			}
			sideBySide := laysOutSideBySide(n)
			if sideBySide {
				w.sideBySide++
			}
			child := &blockCtx{
				node:    n,
				tag:     tag,
				classes: strings.Fields(plaintext.Attr(n, "class")),
				style:   merged,
			}
			if cur != nil {
				child.hrefStack = append([]string(nil), cur.hrefStack...)
			}
			w.walkChildren(n, child, merged)
			w.emit(child)
			if sideBySide {
				w.sideBySide--
			}
			if boxLeavesSpace(n, tag, false) {
				w.spaceSinceLast = true
			}
			return
		}

		box := isBoxElement(n)
		if box && boxLeavesSpace(n, tag, true) {
			w.spaceSinceLast = true
		}
		sideBySide := box && laysOutSideBySide(n)
		if sideBySide {
			w.sideBySide++
		}
		w.walkChildren(n, cur, merged)
		if sideBySide {
			w.sideBySide--
		}
		if box && boxLeavesSpace(n, tag, false) {
			w.spaceSinceLast = true
		}
		return
	}

	w.walkChildren(n, cur, inherited)
}

func (w *blockWalker) walkChildren(n *html.Node, cur *blockCtx, style computedStyle) {
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		w.walk(c, cur, style)
	}
}

// walkTable builds a structured K=="table" Block from a <table> subtree,
// preserving the row/cell grid the generic block walker would otherwise
// flatten into one paragraph per cell. Header cells are <th> or any cell
// inside <thead>.
func (w *blockWalker) walkTable(n *html.Node, inherited computedStyle) {
	var rows [][]TableCell
	var walkRows func(node *html.Node, inThead bool)
	walkRows = func(node *html.Node, inThead bool) {
		for c := node.FirstChild; c != nil; c = c.NextSibling {
			if c.Type != html.ElementNode {
				continue
			}
			switch strings.ToLower(c.Data) {
			case "thead":
				walkRows(c, true)
			case "tbody", "tfoot", "colgroup":
				walkRows(c, false)
			case "tr":
				if row := w.buildTableRow(c, inThead, inherited); len(row) > 0 {
					rows = append(rows, row)
				}
			default:
				walkRows(c, inThead)
			}
		}
	}
	walkRows(n, false)
	if len(rows) > 0 {
		// 清洗微信编辑器用空白纯色表格拼出来的装饰条 / 占位色块：所有单元格均无可见文字时丢弃。
		if !tableHasVisibleContent(rows) {
			w.spaceSinceLast = true
			return
		}
		w.appendTableBlock(Block{K: "table", Rows: rows})
	}
}

func tableHasVisibleContent(rows [][]TableCell) bool {
	for _, row := range rows {
		for _, cell := range row {
			if hasContent(cell.Runs) {
				return true
			}
		}
	}
	return false
}

func (w *blockWalker) buildTableRow(tr *html.Node, inThead bool, inherited computedStyle) []TableCell {
	var cells []TableCell
	for c := tr.FirstChild; c != nil; c = c.NextSibling {
		if c.Type != html.ElementNode {
			continue
		}
		tag := strings.ToLower(c.Data)
		if tag != "td" && tag != "th" {
			continue
		}
		cell := &blockCtx{style: mergeStyle(inherited, parseInlineStyle(plaintext.Attr(c, "style")))}
		w.collectCellRuns(c, cell, cell.style)
		cells = append(cells, TableCell{Runs: normalizeRuns(cell.runs), Header: inThead || tag == "th"})
	}
	return cells
}

// collectCellRuns gathers inline runs from a table-cell subtree WITHOUT
// emitting separate blocks. Block-level descendants (section/p/div) are
// flattened into the cell's runs; <br> becomes a space (table cells are
// single-line in practice); <img> inside cells is dropped.
func (w *blockWalker) collectCellRuns(n *html.Node, cur *blockCtx, inherited computedStyle) {
	switch n.Type {
	case html.TextNode:
		if cur.runs == nil && strings.TrimSpace(n.Data) == "" {
			return
		}
		cur.runs = append(cur.runs, w.makeTextRun(cur, n.Data, inherited))
		return
	case html.ElementNode:
		switch strings.ToLower(n.Data) {
		case "script", "style", "noscript", "iframe", "img":
			return
		case "br":
			cur.runs = append(cur.runs, Run{Type: "txt", Text: " "})
			return
		case "a":
			href := plaintext.Attr(n, "href")
			if href != "" && !strings.HasPrefix(href, "javascript:") {
				linkStyle := mergeStyle(inherited, parseInlineStyle(plaintext.Attr(n, "style")))
				cur.hrefStack = append(cur.hrefStack, href)
				for c := n.FirstChild; c != nil; c = c.NextSibling {
					w.collectCellRuns(c, cur, linkStyle)
				}
				cur.hrefStack = cur.hrefStack[:len(cur.hrefStack)-1]
				return
			}
		case "strong", "b":
			boldStyle := inherited
			boldStyle.FontWeightBold = true
			boldStyle.BoldTag = true
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				w.collectCellRuns(c, cur, boldStyle)
			}
			return
		case "em", "i":
			italicStyle := inherited
			italicStyle.Italic = true
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				w.collectCellRuns(c, cur, italicStyle)
			}
			return
		case "sup":
			supStyle := inherited
			supStyle.Sup = true
			supStyle.Sub = false
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				w.collectCellRuns(c, cur, supStyle)
			}
			return
		case "sub":
			subStyle := inherited
			subStyle.Sub = true
			subStyle.Sup = false
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				w.collectCellRuns(c, cur, subStyle)
			}
			return
		}
		nodeStyle := parseInlineStyle(plaintext.Attr(n, "style"))
		merged := mergeStyle(inherited, nodeStyle)
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			w.collectCellRuns(c, cur, merged)
		}
		return
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		w.collectCellRuns(c, cur, inherited)
	}
}

func (w *blockWalker) makeTextRun(cur *blockCtx, text string, style computedStyle) Run {
	run := Run{Type: "txt", Text: text, Bold: style.FontWeightBold, Italic: style.Italic, Sup: style.Sup, Sub: style.Sub}
	if len(cur.hrefStack) > 0 {
		run.Type = "link"
		run.Href = cur.hrefStack[len(cur.hrefStack)-1]
		return run
	}
	if style.ColorSet {
		if c := emphasisColor(style.Color); c != "" {
			run.Color = c
		}
	}
	if style.FontSizeSet && style.FontSize > 0 && !style.Sup && !style.Sub {
		run.FontSize = int(style.FontSize + 0.5)
	}
	return run
}

func (w *blockWalker) emit(cx *blockCtx) {
	runs := normalizeRuns(cx.runs)
	if !hasContent(runs) {
		if cx.hadBreak && len(w.observed) > 0 {
			w.pendingBlankBefore = true
		}
		if cx.hadBreak || cx.hadBlankText {
			w.spaceSinceLast = true
		}
		return
	}

	switch cx.tag {
	case "blockquote":
		w.appendTextBlock(cx, Block{K: "bq", Runs: runs})
	case "li":
		w.appendTextBlock(cx, Block{K: "li", Runs: runs, Ordered: inOrderedList(cx.node)})
	default:
		w.appendTextBlock(cx, Block{K: "txt", Runs: runs})
	}
}

func isTextCentered(cx *blockCtx) bool {
	if cx.style.Align == "center" {
		return true
	}
	if len(cx.runs) == 0 || len(cx.runs) != len(cx.textStyles) {
		return false
	}
	sawText := false
	for i, r := range cx.runs {
		if strings.TrimSpace(r.Text) == "" {
			continue
		}
		if cx.textStyles[i].Align != "center" {
			return false
		}
		sawText = true
	}
	return sawText
}

// hasHeadingFontSize reports whether every non-empty text run is visually larger
// than normal WeChat body text. WeChat often puts font-size on inner spans, so
// the block-level style alone is not enough.
func hasHeadingFontSize(cx *blockCtx) bool {
	if cx.style.FontSizeSet && cx.style.FontSize >= 18 {
		return true
	}
	if len(cx.runs) == 0 || len(cx.runs) != len(cx.textStyles) {
		return false
	}
	sawText := false
	for i, r := range cx.runs {
		if strings.TrimSpace(r.Text) == "" {
			continue
		}
		s := cx.textStyles[i]
		if !s.FontSizeSet || s.FontSize < 18 {
			return false
		}
		sawText = true
	}
	return sawText
}

// ObservedBlock is the internal fact layer for URL imports. It records what
// the DOM said in order, but it is not the final public h/txt/cap decision.
type ObservedBlock struct {
	Index             int
	BaseBlock         Block
	RawKind           string
	NodeID            int
	MediaID           int
	CaptionScopeID    int
	CaptionProof      CaptionProof
	Tag               string
	Classes           []string
	Style             computedStyle
	TextStyles        []computedStyle
	Text              string
	TextLen           int
	Centered          bool
	HeadingFontSize   bool
	AllBold           bool
	AllUnderBoldTag   bool
	MutedOrSmallStyle bool
	ImageSourceLine   bool
	ReferenceHead     bool
	ReferenceItem     bool
	ReferenceContinue bool
	BodyLikeEnding    bool
	ImageRatio        float64
	// ContinuesVisualHeading records an explicit source-DOM line break inside
	// one visual heading. WeChat editors commonly split a two-line heading into
	// sibling <section> nodes and set margin-bottom:0 on every line except the
	// last. The resolver can then join only those lines without collapsing
	// genuine adjacent h2/h3 headings.
	ContinuesVisualHeading bool
}

func (w *blockWalker) appendTableBlock(b Block) {
	w.appendObservedBlock(b, ObservedBlock{RawKind: "table"})
}

// inOrderedList 列表项挂在最近的 ol 下才是有序列表；最近的是 ul 或都没有就是无序。
func inOrderedList(n *html.Node) bool {
	for p := n.Parent; p != nil; p = p.Parent {
		if p.Type != html.ElementNode {
			continue
		}
		switch strings.ToLower(p.Data) {
		case "ol":
			return true
		case "ul":
			return false
		}
	}
	return false
}

func (w *blockWalker) appendTextBlock(cx *blockCtx, b Block) {
	trimmed := strings.TrimSpace(b.PlainText())
	proof, scopeID, mediaID := w.captionIndex.captionEvidenceForNode(cx.node)
	obs := ObservedBlock{
		RawKind:                "text",
		NodeID:                 w.captionIndex.nodeIDs[cx.node],
		MediaID:                mediaID,
		CaptionScopeID:         scopeID,
		CaptionProof:           proof,
		Tag:                    cx.tag,
		Classes:                append([]string(nil), cx.classes...),
		Style:                  cx.style,
		TextStyles:             append([]computedStyle(nil), cx.textStyles...),
		Text:                   trimmed,
		TextLen:                utf8.RuneCountInString(trimmed),
		Centered:               isTextCentered(cx),
		HeadingFontSize:        hasHeadingFontSize(cx),
		AllBold:                allRunsBold(b.Runs),
		AllUnderBoldTag:        allRunsUnderBoldTag(cx),
		MutedOrSmallStyle:      hasMutedOrSmallStyle(cx),
		ImageSourceLine:        isImageSourceLine(trimmed),
		ReferenceHead:          refSectionHeadRe.MatchString(trimmed),
		ReferenceItem:          refItemRe.MatchString(trimmed),
		ReferenceContinue:      refContinuationRe.MatchString(trimmed),
		BodyLikeEnding:         sentenceEndsLikeBody(trimmed),
		ContinuesVisualHeading: hasExplicitZeroMarginBottom(cx.node),
	}
	w.appendObservedBlock(b, obs)
}

func (w *blockWalker) appendImageBlock(node *html.Node, b Block) {
	w.appendObservedBlock(b, ObservedBlock{
		RawKind:    "media",
		NodeID:     w.captionIndex.nodeIDs[node],
		MediaID:    w.captionIndex.mediaIDs[node],
		ImageRatio: imageRatioFromBlock(b),
	})
}

func (w *blockWalker) appendObservedBlock(b Block, obs ObservedBlock) {
	if w.pendingBlankBefore && len(w.observed) > 0 {
		b.BlankBefore = true
	}
	b.TightBefore = !b.BlankBefore && !w.spaceSinceLast && w.sideBySide == 0 && len(w.observed) > 0 &&
		isTightTextKind(b.K) && isTightTextKind(w.observed[len(w.observed)-1].BaseBlock.K)
	w.pendingBlankBefore = false
	w.spaceSinceLast = false
	obs.Index = len(w.observed)
	obs.BaseBlock = b
	w.observed = append(w.observed, obs)
}

func imageRatioFromBlock(b Block) float64 {
	if r := parsePositiveFloat(b.DataRatio); r > 0 {
		return r
	}
	w := parsePositiveFloat(b.DataW)
	h := parsePositiveFloat(b.DataH)
	if w > 0 && h > 0 {
		return h / w
	}
	return 0
}

func parsePositiveFloat(s string) float64 {
	v, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil || v <= 0 {
		return 0
	}
	return v
}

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
