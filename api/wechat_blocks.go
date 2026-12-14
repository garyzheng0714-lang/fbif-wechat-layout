package main

import (
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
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
}

const (
	defaultImageCaptionMaxChars       = 80
	defaultImageCaptionCenterMaxChars = 40
	// 小字号/灰色的图注允许使用更高的最终字数上限。
	defaultImageCaptionStrongMaxChars = 200
)

type articleBlockOptions struct {
	CaptionMaxChars       int
	CaptionCenterMaxChars int
	CaptionStrongMaxChars int
}

func defaultArticleBlockOptions() articleBlockOptions {
	return articleBlockOptions{
		CaptionMaxChars:       defaultImageCaptionMaxChars,
		CaptionCenterMaxChars: defaultImageCaptionCenterMaxChars,
		CaptionStrongMaxChars: defaultImageCaptionStrongMaxChars,
	}
}

func normalizeArticleBlockOptions(opts articleBlockOptions) articleBlockOptions {
	defaults := defaultArticleBlockOptions()
	if opts.CaptionMaxChars <= 0 || opts.CaptionMaxChars > 500 {
		opts.CaptionMaxChars = defaults.CaptionMaxChars
	}
	if opts.CaptionCenterMaxChars <= 0 || opts.CaptionCenterMaxChars > opts.CaptionMaxChars {
		opts.CaptionCenterMaxChars = defaults.CaptionCenterMaxChars
	}
	if opts.CaptionStrongMaxChars <= 0 || opts.CaptionStrongMaxChars > 1000 {
		opts.CaptionStrongMaxChars = defaults.CaptionStrongMaxChars
	}
	// 小字/灰色图注的放宽上限不应比基础上限还严。
	if opts.CaptionStrongMaxChars < opts.CaptionMaxChars {
		opts.CaptionStrongMaxChars = opts.CaptionMaxChars
	}
	return opts
}

// 公众号文章页的结构化元数据锚点（2026-07-10 真实页面实测，M7）：
// 公众号名在 `var nickname = htmlDecode("...")`（htmlDecode 包裹可有可无），
// 作者署名在 `<meta name="author" content="...">` 与 `var author = "..."` 双写。
// 这是发布者自己填的结构化字段——确定性规则直取，比模型从正文里猜准确（规则五）。
var (
	wxNicknameRe   = regexp.MustCompile(`var nickname = (?:htmlDecode\()?"([^"]*)"`)
	wxAuthorMetaRe = regexp.MustCompile(`<meta\s+name="author"\s+content="([^"]*)"`)
	wxAuthorVarRe  = regexp.MustCompile(`var author = "([^"]*)"`)
	// 转载文章「阅读原文」指向的原文地址（发布者填的结构化字段）。FBIF 转载稿惯例
	// 把它设为原账号原文——网站转载声明《标题》超链接优先用它（排版规范：来源处
	// 超链接到原文链接，不能指回自家转载页）。单双引号双写兼容。
	wxSourceURLRe = regexp.MustCompile(`var msg_source_url = ['"]([^'"]*)['"]`)
	// 公众号摘要（发布者在后台填的「摘要」）。网站摘要必须与它一致（2026-10-07 用户裁定）。
	wxDigestRe = regexp.MustCompile(`var msg_desc = htmlDecode\("((?:[^"\\]|\\.)*)"\)`)
)

// wechatDigestMaxRunes 公众号后台「摘要」上限 120 字。超长的不是编辑填的摘要：图片消息
// （item_show_type=8）没有 msg_desc，og:description 装的是全文（2026-10-08 #5 实证）。
const wechatDigestMaxRunes = 120

// extractArticleDigest 公众号摘要：优先 msg_desc 原值，其次 og:description / description；
// 超过 120 字视为没有摘要（返回空，由 AI 兜底）。
func extractArticleDigest(rawHTML string) string {
	candidates := []string{}
	if m := wxDigestRe.FindStringSubmatch(rawHTML); len(m) > 1 {
		candidates = append(candidates, m[1])
	}
	for _, key := range []string{"og:description", "description"} {
		candidates = append(candidates, extractMeta(rawHTML, key))
	}
	for _, raw := range candidates {
		v := strings.TrimSpace(html.UnescapeString(unescapeJSString(raw)))
		if v == "" {
			continue
		}
		if len([]rune(v)) > wechatDigestMaxRunes || strings.ContainsAny(v, "\n\r") {
			return ""
		}
		return v
	}
	return ""
}

// unescapeJSString 还原 JS 双引号字符串里的反斜杠转义（\" \\ \n \xNN）。
func unescapeJSString(s string) string {
	if !strings.Contains(s, `\`) {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' || i+1 >= len(s) {
			b.WriteByte(s[i])
			continue
		}
		i++
		switch s[i] {
		case 'n':
			b.WriteByte('\n')
		case 't':
			b.WriteByte('\t')
		case 'x':
			if i+2 < len(s) {
				if v, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
					b.WriteByte(byte(v))
					i += 2
					continue
				}
			}
			b.WriteByte('x')
		default:
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

// extractWechatArticleMeta 公众号页面原始 HTML → (公众号名, 作者署名, 阅读原文链接)。
// 没署名的文章两个作者锚点都是空串——空值原样返回（空也是有效信号，宁空勿造）。
func extractWechatArticleMeta(rawHTML string) (nickname, byline, sourceURL string) {
	if m := wxNicknameRe.FindStringSubmatch(rawHTML); len(m) > 1 {
		nickname = strings.TrimSpace(html.UnescapeString(m[1]))
	}
	if m := wxAuthorMetaRe.FindStringSubmatch(rawHTML); len(m) > 1 {
		byline = strings.TrimSpace(html.UnescapeString(m[1]))
	}
	if byline == "" {
		if m := wxAuthorVarRe.FindStringSubmatch(rawHTML); len(m) > 1 {
			byline = strings.TrimSpace(html.UnescapeString(m[1]))
		}
	}
	if m := wxSourceURLRe.FindStringSubmatch(rawHTML); len(m) > 1 {
		// 页面里写的是 JS 字符串，& 转成了 \x26amp;，先还原 JS 转义再还原实体。
		u := strings.TrimSpace(html.UnescapeString(unescapeJSString(m[1])))
		if strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://") {
			sourceURL = u
		}
	}
	return nickname, byline, sourceURL
}

// wxCopyrightStatRe 公众号文章页的原创声明：var _copyright_stat = "1" 是标了「原创」，"2" 是转载，"0" 是没声明。
var wxCopyrightStatRe = regexp.MustCompile(`var _copyright_stat\s*=\s*"(\d+)"`)

// wechatDeclaredOriginal 这篇公众号文章标了「原创」（页面标题下那个「原创」）。
func wechatDeclaredOriginal(rawHTML string) bool {
	m := wxCopyrightStatRe.FindStringSubmatch(rawHTML)
	return len(m) > 1 && m[1] == "1"
}

// 用公众号「转载」功能转的文章（_copyright_stat 是 2），页面开头有张「以下文章来源于X，作者Y」的卡片，
// 页面数据 copyright_info 里记着原号名（platform）和原号原文（reprint_url）。
var (
	wxCopyrightInfoRe  = regexp.MustCompile(`copyright_info:\s*\{\s*copyright_stat:\s*'2'[^}]*`)
	wxRepostPlatformRe = regexp.MustCompile(`\bplatform:\s*'((?:[^'\\]|\\.)*)'`)
	wxRepostURLRe      = regexp.MustCompile(`\breprint_url:\s*'((?:[^'\\]|\\.)*)'`)
	wxRepostCardNameRe = regexp.MustCompile(`class="original_primary_nickname">([^<]+)<`)
)

// wechatRepostSource 用公众号「转载」功能转来的文章：转自哪个号、那个号的原文地址（2026-11-03 #337：
// 自家号转了轻食online，正文只写「本文为转载文章」，网站来源被记成自家号）。不是转载的回两个空串。
func wechatRepostSource(rawHTML string) (from, originalURL string) {
	if m := wxCopyrightStatRe.FindStringSubmatch(rawHTML); len(m) < 2 || m[1] != "2" {
		return "", ""
	}
	if info := wxCopyrightInfoRe.FindString(rawHTML); info != "" {
		if m := wxRepostPlatformRe.FindStringSubmatch(info); len(m) > 1 {
			from = strings.TrimSpace(html.UnescapeString(unescapeJSString(m[1])))
		}
		if m := wxRepostURLRe.FindStringSubmatch(info); len(m) > 1 {
			if u := strings.TrimSpace(html.UnescapeString(unescapeJSString(m[1]))); isHTTPURL(u) {
				originalURL = u
			}
		}
	}
	if from == "" {
		if m := wxRepostCardNameRe.FindStringSubmatch(rawHTML); len(m) > 1 {
			from = strings.TrimSpace(html.UnescapeString(m[1]))
		}
	}
	return from, originalURL
}

// extractArticleBlocks walks WeChat article HTML into a sequence of Blocks
// (article_blocks.go). It reads the visual signals (font-size, color, align,
// bold) to tell heading, pullquote, caption and body apart, which Markdown
// cannot represent.
func extractArticleBlocks(rawHTML string) (title string, blocks []Block, author string) {
	return extractArticleBlocksWithOptions(rawHTML, defaultArticleBlockOptions())
}

func extractArticleBlocksWithOptions(rawHTML string, opts articleBlockOptions) (title string, blocks []Block, author string) {
	title, decisions, author := extractArticleRoleDecisionsWithOptions(rawHTML, opts)
	return title, blocksFromRoleDecisions(decisions), author
}

func extractArticleRoleDecisionsForTest(rawHTML string) []RoleDecision {
	_, decisions, _ := extractArticleRoleDecisionsWithOptions(rawHTML, defaultArticleBlockOptions())
	return decisions
}

func extractObservedBlocksForTest(rawHTML string) []ObservedBlock {
	return observeArticleHTML(rawHTML)
}

func extractArticleRoleDecisionsWithOptions(rawHTML string, opts articleBlockOptions) (title string, decisions []RoleDecision, author string) {
	opts = normalizeArticleBlockOptions(opts)
	title = extractMeta(rawHTML, "og:title")
	if title == "" {
		if m := regexp.MustCompile(`<title[^>]*>([^<]+)</title>`).FindStringSubmatch(rawHTML); len(m) > 1 {
			title = strings.TrimSpace(html.UnescapeString(m[1]))
		}
	}

	observed := observeArticleHTML(rawHTML)
	profile := buildArticleProfile(observed)
	explicitBindings := proveCaptionBindings(projectCaptionStructure(observed))
	bindings := inferCompatibleCaptionBindings(observed, profile, explicitBindings, opts)
	bindings = applyCaptionLengthLimits(observed, bindHeadImageCredit(observed, bindings), opts)
	decisions = placeHeadImageCredit(resolveRoleDecisions(observed, profile, bindings), observed)
	return title, decisions, ""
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

// ---- Walker ----

type CaptionProof uint8

const (
	CaptionProofNone CaptionProof = iota
	CaptionProofFigcaption
	CaptionProofAriaDescribedBy
	CaptionProofLegacyAssociation
)

type captionDOMIndex struct {
	nodeIDs          map[*html.Node]int
	mediaIDs         map[*html.Node]int
	figureMediaIDs   map[*html.Node][]int
	describedByMedia map[string][]int
	elementIDCounts  map[string]int
}

func newBlockWalker(root *html.Node) *blockWalker {
	return &blockWalker{captionIndex: buildCaptionDOMIndex(root)}
}

func buildCaptionDOMIndex(root *html.Node) *captionDOMIndex {
	idx := &captionDOMIndex{
		nodeIDs:          map[*html.Node]int{},
		mediaIDs:         map[*html.Node]int{},
		figureMediaIDs:   map[*html.Node][]int{},
		describedByMedia: map[string][]int{},
		elementIDCounts:  map[string]int{},
	}
	nextNodeID := 1
	nextMediaID := 1
	var indexNodes func(*html.Node, *html.Node)
	indexNodes = func(n *html.Node, figure *html.Node) {
		if n.Type == html.ElementNode {
			idx.nodeIDs[n] = nextNodeID
			nextNodeID++
			if elementID := strings.TrimSpace(getAttr(n, "id")); elementID != "" {
				idx.elementIDCounts[elementID]++
			}
			if strings.EqualFold(n.Data, "figure") {
				figure = n
			}
			if _, src := mediaSourceForNode(n); src != "" {
				idx.mediaIDs[n] = nextMediaID
				if figure != nil {
					idx.figureMediaIDs[figure] = append(idx.figureMediaIDs[figure], nextMediaID)
				}
				nextMediaID++
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			indexNodes(c, figure)
		}
	}
	indexNodes(root, nil)

	for node, mediaID := range idx.mediaIDs {
		for _, targetID := range strings.Fields(getAttr(node, "aria-describedby")) {
			idx.describedByMedia[targetID] = appendUniqueInt(idx.describedByMedia[targetID], mediaID)
		}
	}
	return idx
}

func mediaSourceForNode(n *html.Node) (kind, src string) {
	if n == nil || n.Type != html.ElementNode {
		return "", ""
	}
	switch strings.ToLower(n.Data) {
	case "img":
		src = getAttr(n, "data-src")
		if src == "" {
			src = getAttr(n, "src")
		}
		if src == "" || strings.Contains(src, "data:image") || isDecorativeImage(n) {
			return "", ""
		}
		return "img", src
	case "video":
		src = getAttr(n, "src")
		if src == "" {
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				if c.Type == html.ElementNode && strings.EqualFold(c.Data, "source") {
					if candidate := getAttr(c, "src"); candidate != "" {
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

// 原文里显示得很小的图是排版装饰（引号、细竖线、小图标），不是配图，整张不要：
// 零售商业财经开头的引号显示 20px、署名旁竖线 1px，按配图排会被放大成 600 宽的大灰引号、
// 400 宽的大黑块（2026-10-28）。原文配图显示宽实测都在几百像素，二维码也 ≥150。
const decorativeImageMaxWidth = 60

func isDecorativeImage(n *html.Node) bool {
	if w := imageDisplayWidth(n); w > 0 {
		return w <= decorativeImageMaxWidth
	}
	w := parsePositiveFloat(getAttr(n, "data-w"))
	return w > 0 && w <= decorativeImageMaxWidth
}

// imageDisplayWidth 取原文写死的显示宽（style 的 width:Npx，其次 width 属性），百分比/auto 不算。
func imageDisplayWidth(n *html.Node) float64 {
	for _, decl := range strings.Split(getAttr(n, "style"), ";") {
		kv := strings.SplitN(decl, ":", 2)
		if len(kv) != 2 || !strings.EqualFold(strings.TrimSpace(kv[0]), "width") {
			continue
		}
		val := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(kv[1]), "!important"))
		if px, ok := strings.CutSuffix(strings.TrimSpace(val), "px"); ok {
			return parsePositiveFloat(px)
		}
		return 0
	}
	return parsePositiveFloat(getAttr(n, "width"))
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

func singleMediaID(ids []int) (int, bool) {
	if len(ids) != 1 || ids[0] <= 0 {
		return 0, false
	}
	return ids[0], true
}

func (idx *captionDOMIndex) captionEvidenceForNode(n *html.Node) (proof CaptionProof, scopeID, mediaID int) {
	if idx == nil || n == nil {
		return CaptionProofNone, 0, 0
	}
	if figcaption := nearestElement(n, "figcaption"); figcaption != nil {
		if figure := nearestElement(figcaption.Parent, "figure"); figure != nil {
			if boundMediaID, ok := singleMediaID(idx.figureMediaIDs[figure]); ok {
				return CaptionProofFigcaption, idx.nodeIDs[figcaption], boundMediaID
			}
		}
	}
	for cur := n; cur != nil; cur = cur.Parent {
		if cur.Type != html.ElementNode {
			continue
		}
		targetID := strings.TrimSpace(getAttr(cur, "id"))
		if targetID == "" || idx.elementIDCounts[targetID] != 1 {
			continue
		}
		if boundMediaID, ok := singleMediaID(idx.describedByMedia[targetID]); ok {
			return CaptionProofAriaDescribedBy, idx.nodeIDs[cur], boundMediaID
		}
	}
	return CaptionProofNone, 0, 0
}

type blockWalker struct {
	blocks             []Block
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
				DataW:     firstNonEmpty(getAttr(n, "data-w"), getAttr(n, "width")),
				DataH:     firstNonEmpty(getAttr(n, "data-h"), getAttr(n, "height")),
				DataRatio: getAttr(n, "data-ratio"),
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
			w.appendImageBlock(n, Block{K: "video", Src: vsrc, Poster: getAttr(n, "poster")})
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
			linkStyle := mergeStyle(inherited, parseInlineStyle(getAttr(n, "style")))
			href := getAttr(n, "href")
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
		}

		if w.swipe == 0 && isImageSwipeBox(n) {
			w.swipeGroups++
			w.swipe = w.swipeGroups
			defer func() { w.swipe = 0 }()
		}

		nodeStyle := parseInlineStyle(getAttr(n, "style"))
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
				classes: strings.Fields(getAttr(n, "class")),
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
		w.appendBlock(Block{K: "table", Rows: rows})
	}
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
		cell := &blockCtx{style: mergeStyle(inherited, parseInlineStyle(getAttr(c, "style")))}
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
			href := getAttr(n, "href")
			if href != "" && !strings.HasPrefix(href, "javascript:") {
				linkStyle := mergeStyle(inherited, parseInlineStyle(getAttr(n, "style")))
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
		}
		nodeStyle := parseInlineStyle(getAttr(n, "style"))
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
	run := Run{Type: "txt", Text: text, Bold: style.FontWeightBold, Italic: style.Italic}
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
	if style.FontSizeSet && style.FontSize > 0 {
		run.FontSize = int(style.FontSize + 0.5)
	}
	return run
}

// ---- Classification ----

func (w *blockWalker) emit(cx *blockCtx) {
	runs := normalizeRuns(cx.runs)
	if !hasContent(runs) {
		if cx.hadBreak && len(w.blocks) > 0 {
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

// 居中短标题的共同条件。调用方另验字号：独立大标题至少 18px，
// 同篇反复出现的整行粗体则须大于该篇正文。
//
// 历史教训：早期版本额外要求「文本含冒号」或「run 全在 <b> 下」，这两条都是某一篇
// 样例文章的巧合属性（作者恰好那样写），换一篇没冒号、没加粗的真标题就漏判——
// 「四大品牌差异化竞争策略拆解」正是被那条冒号闸门挡在门外。根因与防再犯协议见
// openspec/specs/wechat-heading-detection/spec.md。
func isCenteredLargeHeadingObservation(obs ObservedBlock) bool {
	if obs.TextLen == 0 || obs.TextLen > 40 {
		return false
	}
	// 章节标题是「短语标签」，不是完整句子：以句号/逗号/分号收尾的是居中金句/导语/强调整句，
	// 不升级为标题（与 DOCX 侧 isBoldHeading 判据一致）。问号/感叹号放行——疑问/感叹式章节
	// 标题真实存在（如「毕业20年的老粉凭什么"回坑"？」）。
	if sentenceEndsLikeBody(obs.Text) {
		return false
	}
	if obs.ImageSourceLine || obs.ReferenceHead || obs.MutedOrSmallStyle {
		return false
	}
	return obs.Centered
}

// sentenceEndsLikeBody 报告文本是否以「正文句子」的收尾标点结束（句号/逗号/顿号/分号）。
// 标题不这样收尾；居中金句、导语、强调整句会。放行 ？！——疑问/感叹标题真实存在。
func sentenceEndsLikeBody(trimmed string) bool {
	return sentenceEndRe.MatchString(trimmed)
}

var sentenceEndRe = regexp.MustCompile(`[。.．，,、；;]["'”’）)】]*$`)

// sentenceEndsLikeProse is deliberately broader than sentenceEndsLikeBody for
// article-local body-flow profiling. Question/exclamation marks remain valid
// section-title endings, so the heading-specific predicate stays narrower.
func sentenceEndsLikeProse(trimmed string) bool {
	return proseSentenceEndRe.MatchString(strings.TrimSpace(trimmed))
}

var proseSentenceEndRe = regexp.MustCompile(`[。.．，,、；;？！!?]["'”’）)】]*$`)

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

type articleProfile struct {
	bodyFlow      map[int]bool
	refFlow       map[int]bool
	headingSignal map[int]bool
	bodyVisuals   map[textVisualSignature]bool
}

// textVisualSignature captures the article-local body typography that matters
// to caption compatibility. Caption-looking values such as 14px or #555 are
// not treated as special when the article uses the same values for its body.
type textVisualSignature struct {
	FontSize float64
	Color    string
	Align    string
}

type CaptionBinding struct {
	TextIndex int
	MediaID   int
	ScopeID   int
	Proof     CaptionProof
	Reason    string
}

// captionStructureObservation is a deliberate type barrier: the proof stage
// cannot access text, classes, color, font size, alignment or adjacency.
type captionStructureObservation struct {
	TextIndex int
	MediaID   int
	ScopeID   int
	Proof     CaptionProof
}

type RoleDecision struct {
	Index        int
	Role         string
	Group        string
	Reason       string
	MediaID      int
	CaptionScope int
	CaptionProof CaptionProof
	Block        Block
}

func (w *blockWalker) appendBlock(b Block) {
	w.appendObservedBlock(b, ObservedBlock{})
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
	text := b.Text
	if text == "" {
		text = textFromRuns(b.Runs)
	}
	trimmed := strings.TrimSpace(text)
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
	if w.pendingBlankBefore && len(w.blocks) > 0 {
		b.BlankBefore = true
	}
	b.TightBefore = !b.BlankBefore && !w.spaceSinceLast && w.sideBySide == 0 && len(w.blocks) > 0 &&
		isTightTextKind(b.K) && isTightTextKind(w.blocks[len(w.blocks)-1].K)
	w.pendingBlankBefore = false
	w.spaceSinceLast = false
	w.blocks = append(w.blocks, b)
	obs.Index = len(w.observed)
	obs.BaseBlock = b
	if obs.RawKind == "" {
		switch b.K {
		case "img", "video":
			obs.RawKind = "media"
			obs.ImageRatio = imageRatioFromBlock(b)
		case "table":
			obs.RawKind = "table"
		default:
			obs.RawKind = "text"
			if obs.Text == "" {
				obs.Text = b.Text
				if obs.Text == "" {
					obs.Text = textFromRuns(b.Runs)
				}
				obs.Text = strings.TrimSpace(obs.Text)
				obs.TextLen = utf8.RuneCountInString(obs.Text)
			}
		}
	}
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

func standaloneHeadingReason(obs ObservedBlock) (string, bool) {
	if isHeadingTag(obs.Tag) {
		return "heading-tag", true
	}
	for _, className := range obs.Classes {
		lc := strings.ToLower(className)
		if lc == "rich_media_title" || lc == "js_article_title" {
			return "heading-class", true
		}
	}
	if !obs.HeadingFontSize || obs.TextLen == 0 || obs.TextLen > 80 {
		return "", false
	}
	if obs.AllBold || obs.AllUnderBoldTag || isCenteredLargeHeadingObservation(obs) {
		return "visual-heading", true
	}
	return "", false
}

func isStandaloneHeadingObservation(obs ObservedBlock) bool {
	_, ok := standaloneHeadingReason(obs)
	return ok
}

func buildArticleProfile(observed []ObservedBlock) articleProfile {
	profile := articleProfile{
		bodyFlow:      map[int]bool{},
		refFlow:       map[int]bool{},
		headingSignal: map[int]bool{},
		bodyVisuals:   map[textVisualSignature]bool{},
	}
	inRefSection := false
	for _, obs := range observed {
		if obs.RawKind != "text" {
			continue
		}
		if hasSectionHeaderSignal(obs) {
			profile.headingSignal[obs.Index] = true
		}
		if obs.ReferenceHead {
			inRefSection = true
			profile.refFlow[obs.Index] = true
			continue
		}
		if inRefSection {
			if obs.ReferenceItem || obs.ReferenceContinue {
				profile.refFlow[obs.Index] = true
				continue
			}
			inRefSection = false
		}
		if isBodyFlowObservation(obs) {
			profile.bodyFlow[obs.Index] = true
		}
	}
	for i, obs := range observed {
		if !profile.bodyFlow[obs.Index] || obs.CaptionProof != CaptionProofNone ||
			!sentenceEndsLikeProse(obs.Text) {
			continue
		}
		// A long, styled caption can itself look like prose. Do not let the
		// first text immediately following a media item define the body style;
		// learn it from the surrounding article instead.
		if previous := previousMeaningfulIndex(observed, i); previous >= 0 && observed[previous].RawKind == "media" {
			continue
		}
		// Neither may the rest of a centered, muted run hanging off a media
		// item (#280: three caption-styled lines translating a screenshot ended
		// in "！" and taught the caption style as body, so every later caption
		// became body text).
		if inCaptionStyledRunAfterMedia(observed, i) {
			continue
		}
		profile.bodyVisuals[visualSignatureForObservation(obs)] = true
	}
	return profile
}

// inCaptionStyledRunAfterMedia: observed[i] and every text between it and the
// media item before it are centered and muted/small, i.e. a caption block.
func inCaptionStyledRunAfterMedia(observed []ObservedBlock, i int) bool {
	for k := i; k >= 0; k = previousMeaningfulIndex(observed, k) {
		obs := observed[k]
		if obs.RawKind == "media" {
			return k != i
		}
		if obs.RawKind != "text" || !obs.Centered || !obs.MutedOrSmallStyle {
			return false
		}
	}
	return false
}

func visualSignatureForObservation(obs ObservedBlock) textVisualSignature {
	style := obs.Style
	for _, textStyle := range obs.TextStyles {
		if textStyle.FontSizeSet {
			style.FontSize = textStyle.FontSize
			style.FontSizeSet = true
		}
		if textStyle.ColorSet {
			style.Color = textStyle.Color
			style.ColorSet = true
		}
		if textStyle.Align != "" {
			style.Align = textStyle.Align
		}
	}
	align := strings.ToLower(strings.TrimSpace(style.Align))
	if align == "" || align == "start" {
		align = "left"
	}
	return textVisualSignature{
		FontSize: style.FontSize,
		Color:    strings.ToLower(strings.TrimSpace(style.Color)),
		Align:    align,
	}
}

func matchesArticleBodyVisual(obs ObservedBlock, profile articleProfile) bool {
	return profile.bodyVisuals[visualSignatureForObservation(obs)]
}

func projectCaptionStructure(observed []ObservedBlock) []captionStructureObservation {
	structure := make([]captionStructureObservation, 0, len(observed))
	for _, obs := range observed {
		if obs.RawKind != "text" {
			continue
		}
		structure = append(structure, captionStructureObservation{
			TextIndex: obs.Index,
			MediaID:   obs.MediaID,
			ScopeID:   obs.CaptionScopeID,
			Proof:     obs.CaptionProof,
		})
	}
	return structure
}

// proveCaptionBindings is intentionally restricted by its input type to DOM
// relationships. Visual style, text content, adjacency and class names cannot
// be consulted here and therefore cannot create cap.
func proveCaptionBindings(structure []captionStructureObservation) map[int]CaptionBinding {
	bindings := map[int]CaptionBinding{}
	for _, obs := range structure {
		if obs.Proof == CaptionProofNone || obs.ScopeID <= 0 || obs.MediaID <= 0 {
			continue
		}
		bindings[obs.TextIndex] = CaptionBinding{
			TextIndex: obs.TextIndex,
			MediaID:   obs.MediaID,
			ScopeID:   obs.ScopeID,
			Proof:     obs.Proof,
			Reason:    captionProofReason(obs.Proof),
		}
	}
	return bindings
}

// inferCompatibleCaptionBindings preserves the caption forms supported before
// explicit DOM bindings were introduced. Unlike the old global caption flag,
// every inferred group is attached to one concrete media block, is stopped by
// article-local body typography, and cannot cross another media boundary.
func inferCompatibleCaptionBindings(
	observed []ObservedBlock,
	profile articleProfile,
	explicit map[int]CaptionBinding,
	opts articleBlockOptions,
) map[int]CaptionBinding {
	bindings := make(map[int]CaptionBinding, len(explicit))
	explicitMedia := map[int]bool{}
	for index, binding := range explicit {
		bindings[index] = binding
		explicitMedia[binding.MediaID] = true
	}

	for mediaIndex, media := range observed {
		if media.RawKind != "media" || media.MediaID <= 0 || explicitMedia[media.MediaID] ||
			isConfirmedSectionMarkerMedia(observed, profile, mediaIndex) {
			continue
		}
		textIndex := nextMeaningfulIndex(observed, mediaIndex)
		if textIndex < 0 {
			continue
		}
		if _, alreadyBound := bindings[textIndex]; alreadyBound {
			continue
		}
		if observed[textIndex].RawKind != "text" ||
			!isCompatibleCaptionFirstLine(media, observed[textIndex], profile, opts) {
			continue
		}

		scopeID := media.NodeID
		if scopeID <= 0 {
			scopeID = media.Index + 1
		}
		first := observed[textIndex]
		bindings[textIndex] = CaptionBinding{
			TextIndex: textIndex,
			MediaID:   media.MediaID,
			ScopeID:   scopeID,
			Proof:     CaptionProofLegacyAssociation,
			Reason:    compatibleCaptionReason(first, false),
		}
		// A source line is a natural terminal for a caption group. This keeps
		// the following body from inheriting caption state.
		if endsCaptionGroup(first) {
			continue
		}

		for next := nextMeaningfulIndex(observed, textIndex); next >= 0; next = nextMeaningfulIndex(observed, next) {
			if _, alreadyBound := bindings[next]; alreadyBound {
				break
			}
			candidate := observed[next]
			if candidate.RawKind != "text" || !isCompatibleCaptionContinuation(candidate, profile, opts) {
				break
			}
			bindings[next] = CaptionBinding{
				TextIndex: next,
				MediaID:   media.MediaID,
				ScopeID:   scopeID,
				Proof:     CaptionProofLegacyAssociation,
				Reason:    compatibleCaptionReason(candidate, true),
			}
			if endsCaptionGroup(candidate) {
				break
			}
		}
	}
	return bindings
}

// endsCaptionGroup: a source line closes the caption group. 「图为…」 is a
// description that also signals a caption, but the source line may still
// follow it (#178: 图为…效果图 → 图片来源：…).
func endsCaptionGroup(obs ObservedBlock) bool {
	return obs.ImageSourceLine && !strings.HasPrefix(strings.TrimLeft(strings.TrimSpace(obs.Text), "（([【 "), "图为")
}

func isCompatibleCaptionTextCandidate(obs ObservedBlock, profile articleProfile) bool {
	return obs.RawKind == "text" && obs.TextLen > 0 && !profile.refFlow[obs.Index] &&
		!blocksCaptionAssociationAsArticleCredit(obs.Text) && !isStandaloneHeadingObservation(obs)
}

func isCompatibleCaptionFirstLine(media ObservedBlock, obs ObservedBlock, profile articleProfile, opts articleBlockOptions) bool {
	if !isCompatibleCaptionTextCandidate(obs, profile) {
		return false
	}
	if obs.ImageSourceLine || classListSignalsCaption(obs.Classes) {
		return true
	}
	if matchesArticleBodyVisual(obs, profile) {
		return false
	}
	if obs.MutedOrSmallStyle {
		return obs.TextLen <= opts.CaptionStrongMaxChars
	}
	if obs.BodyLikeEnding {
		return false
	}
	if obs.HeadingFontSize || media.ImageRatio <= 0 || !obs.Centered {
		return false
	}
	return obs.TextLen <= min(opts.CaptionMaxChars, opts.CaptionCenterMaxChars)
}

func isCompatibleCaptionContinuation(obs ObservedBlock, profile articleProfile, opts articleBlockOptions) bool {
	if !isCompatibleCaptionTextCandidate(obs, profile) {
		return false
	}
	if obs.ImageSourceLine || classListSignalsCaption(obs.Classes) {
		return true
	}
	if matchesArticleBodyVisual(obs, profile) {
		return false
	}
	return obs.MutedOrSmallStyle && obs.TextLen <= opts.CaptionStrongMaxChars
}

func compatibleCaptionReason(obs ObservedBlock, continuation bool) string {
	if continuation {
		return "media-caption-continuation"
	}
	if obs.ImageSourceLine {
		return "source-prefix-after-content-image"
	}
	return "media-caption"
}

const headImageCreditReason = "head-image-credit"

// 「题图｜视觉中国」说的是文章第一张图（题图、头图），原文常把它和作者、编辑排在开头那组署名里，
// 不挨着图（#418 图、出品、作者、编辑、题图；#427 图、导语、作者、编辑、题图）。认成第一张图的图片来源
// （红线 16），排的时候挪到那张图下面（placeHeadImageCredit），原文写明同属这张图的前后几行、紧跟着的
// 「图片来源：X」一起挪。
// 只认：第一个媒体是图片且在它前面、中间没有第二个媒体；原文写明它是这张图的说明，或它在开头署名组里
// （inHeadCreditGroup）。正文里的「封面图：…」小标题不算，前面没图的（说的是只当封面那张）照旧不动。
// 和这张图原有的图注算一组，字数照普通图注的上限（先绑再限）。
func bindHeadImageCredit(observed []ObservedBlock, bindings map[int]CaptionBinding) map[int]CaptionBinding {
	first := -1
	for i, obs := range observed {
		switch obs.RawKind {
		case "media":
			if first >= 0 || obs.MediaID <= 0 || obs.BaseBlock.K != "img" {
				return bindings
			}
			first = i
		case "text":
			if first < 0 || !isHeadImageCreditLine(obs.Text) {
				continue
			}
			media := observed[first]
			bound, ok := bindings[i]
			switch {
			case ok && bound.MediaID != media.MediaID:
				return bindings // 原文挂在别的图上的不动
			case !ok && !inHeadCreditGroup(observed, bindings, i, first):
				continue
			case !ok:
				bound = CaptionBinding{TextIndex: i, MediaID: media.MediaID, ScopeID: captionScopeFor(media, bindings),
					Proof: CaptionProofLegacyAssociation}
			}
			if bindings == nil {
				bindings = map[int]CaptionBinding{}
			}
			bound.Reason = headImageCreditReason
			bindings[i] = bound
			for j := previousMeaningfulIndex(observed, i); j > first && observed[j].RawKind == "text"; j = previousMeaningfulIndex(observed, j) {
				prev, ok := bindings[j]
				if !ok || prev.MediaID != media.MediaID {
					break
				}
				prev.Reason = headImageCreditReason
				bindings[j] = prev
			}
			for j := nextMeaningfulIndex(observed, i); j >= 0 && observed[j].RawKind == "text"; j = nextMeaningfulIndex(observed, j) {
				next, ok := bindings[j]
				if ok && next.MediaID != media.MediaID {
					break
				}
				if !ok {
					if !imageSourceCreditRE.MatchString(strings.TrimLeft(strings.TrimSpace(observed[j].Text), "（([【 ")) {
						break
					}
					next = CaptionBinding{TextIndex: j, MediaID: media.MediaID, ScopeID: bound.ScopeID, Proof: CaptionProofLegacyAssociation}
				}
				next.Reason = headImageCreditReason
				bindings[j] = next
			}
			return bindings
		}
	}
	return bindings
}

// captionScopeFor 这张图的图注组：已有图注就跟它们算一组（字数一起算），没有就按图自己的节点。
func captionScopeFor(media ObservedBlock, bindings map[int]CaptionBinding) int {
	at := -1
	for i, b := range bindings {
		if b.MediaID == media.MediaID && (at < 0 || i < at) {
			at = i
		}
	}
	if at >= 0 {
		return bindings[at].ScopeID
	}
	if media.NodeID > 0 {
		return media.NodeID
	}
	return media.Index + 1
}

// placeHeadImageCredit 把认成题图来源的那几行（照原来的先后）挪到第一张图和它原有图注的后面。
func placeHeadImageCredit(decisions []RoleDecision, observed []ObservedBlock) []RoleDecision {
	var credits []RoleDecision
	rest := make([]RoleDecision, 0, len(decisions))
	for _, d := range decisions {
		if d.Role == "cap" && d.Reason == headImageCreditReason {
			credits = append(credits, d)
			continue
		}
		rest = append(rest, d)
	}
	if len(credits) == 0 {
		return decisions
	}
	mediaID := credits[0].MediaID
	to := -1
	for i, d := range rest {
		if d.Index < len(observed) && observed[d.Index].RawKind == "media" && observed[d.Index].MediaID == mediaID {
			to = i + 1
			break
		}
	}
	if to < 0 {
		return decisions
	}
	for to < len(rest) && rest[to].Role == "cap" && rest[to].MediaID == mediaID && rest[to].Index < credits[0].Index {
		to++
	}
	out := make([]RoleDecision, 0, len(decisions))
	out = append(out, rest[:to]...)
	out = append(out, credits...)
	return append(out, rest[to:]...)
}

// headImageCreditLabel 题图来源的开头；外发缩写图注时也靠它认出来源、原样保留（publish_external_captions.go）。
const headImageCreditLabel = `(?:题图|头图|封面图)\s*[：:｜|/]`

var headImageCreditRE = regexp.MustCompile(`^` + headImageCreditLabel + `\s*\S`)

func isHeadImageCreditLine(text string) bool {
	return headImageCreditRE.MatchString(strings.TrimLeft(strings.TrimSpace(text), "（([【 "))
}

// headCreditScanBlocks 开头署名组只看前 5 段文字（图注不算），和网站认开头署名一样
// （public/js/rule-behavior-foodtalks.js HEAD_CREDIT_SCAN）。
const headCreditScanBlocks = 5

var (
	headCreditLineRE = regexp.MustCompile(tailCreditRegexDefault)
	// 题图行后面一起挪的图片来源要带冒号竖线（「图片来源：品牌档案馆」），「图片来源是否合法…」这类正文不算。
	imageSourceCreditRE = regexp.MustCompile(`^(?:图片来源|图源)\s*[：:｜|/]`)
)

func isHeadCreditLine(text string) bool {
	return headCreditLineRE.MatchString(strings.TrimLeft(strings.TrimSpace(text), "（([【 "))
}

// inHeadCreditGroup 题图行在开头署名那组里：前面的正文（署名行、图注不算）不到 5 段，紧跟第一张图（或它的图注），
// 或前后挨着一行署名（作者、编辑、责编、出品…，冒号竖线都认）。
func inHeadCreditGroup(observed []ObservedBlock, bindings map[int]CaptionBinding, i, first int) bool {
	texts := 0
	for j := 0; j < i; j++ {
		if _, isCap := bindings[j]; !isCap && observed[j].RawKind == "text" && strings.TrimSpace(observed[j].Text) != "" &&
			!isHeadCreditLine(observed[j].Text) {
			texts++
		}
	}
	if texts >= headCreditScanBlocks {
		return false
	}
	prev := previousMeaningfulIndex(observed, i)
	if b, ok := bindings[prev]; prev == first || (ok && b.MediaID == observed[first].MediaID) {
		return true
	}
	for _, j := range []int{prev, nextMeaningfulIndex(observed, i)} {
		if j >= 0 && observed[j].RawKind == "text" && isHeadCreditLine(observed[j].Text) {
			return true
		}
	}
	return false
}

func blocksCaptionAssociationAsArticleCredit(text string) bool {
	t := strings.TrimLeft(strings.TrimSpace(text), "（([【 ")
	for _, prefix := range []string{"作者", "撰文", "文", "编辑", "出品", "声明"} {
		if strings.HasPrefix(t, prefix+"：") || strings.HasPrefix(t, prefix+":") ||
			strings.HasPrefix(t, prefix+" |") || strings.HasPrefix(t, prefix+"｜") {
			return true
		}
	}
	return false
}

type captionGroupKey struct {
	MediaID int
	ScopeID int
}

type captionLimitState struct {
	Started bool
	Closed  bool
	Chars   int
	Limit   int
}

// applyCaptionLengthLimits runs after a caption has been attached to one media
// item. Once that scope exceeds either its per-block or cumulative limit, the
// rest of the scope stays txt.
func applyCaptionLengthLimits(observed []ObservedBlock, proven map[int]CaptionBinding, opts articleBlockOptions) map[int]CaptionBinding {
	bounded := map[int]CaptionBinding{}
	states := map[captionGroupKey]captionLimitState{}
	for _, obs := range observed {
		binding, ok := proven[obs.Index]
		if !ok {
			continue
		}
		key := captionGroupKey{MediaID: binding.MediaID, ScopeID: binding.ScopeID}
		state := states[key]
		if state.Closed {
			continue
		}
		blockLimit := captionTextCharLimit(obs, opts)
		if !state.Started {
			state.Started = true
			state.Limit = blockLimit
		}
		if obs.TextLen == 0 || obs.TextLen > blockLimit || state.Chars+obs.TextLen > state.Limit {
			state.Closed = true
			states[key] = state
			continue
		}
		bounded[obs.Index] = binding
		state.Chars += obs.TextLen
		states[key] = state
	}
	return bounded
}

func captionProofReason(proof CaptionProof) string {
	switch proof {
	case CaptionProofFigcaption:
		return "figcaption"
	case CaptionProofAriaDescribedBy:
		return "aria-describedby"
	case CaptionProofLegacyAssociation:
		return "media-caption"
	default:
		return ""
	}
}

// 只用同篇长正文段中占多数的显式字号作比较。混排段不取其中某一片的字号。
func uniformTextSize(obs ObservedBlock) int {
	size := 0
	for _, run := range obs.BaseBlock.Runs {
		if strings.TrimSpace(run.Text) == "" {
			continue
		}
		if run.FontSize == 0 || (size != 0 && size != run.FontSize) {
			return 0
		}
		size = run.FontSize
	}
	return size
}

// 访谈问答和整行引语也常用相同的居中粗体。保留不带问答标记的疑问式标题。
var interviewOrQuoteLineRe = regexp.MustCompile(`(?i)^(?:[qa问答]\s*[:：]|“[^”]+”$|"[^"]+"$|「[^」]+」$)`)

// 微信正文可能本身就有 17px。小于 18px 的居中粗体只有在不同正文段前
// 反复用作同款标题时才认。折成几行只算一次，图注和后面没接正文的行不参与。
func repeatedHeadingLines(observed []ObservedBlock, profile articleProfile, captions map[int]CaptionBinding) map[int]bool {
	isBody := func(i int) bool {
		obs := observed[i]
		_, caption := captions[i]
		return profile.bodyFlow[i] && !profile.refFlow[i] && !caption && !obs.Centered && !obs.AllBold
	}
	sizes := map[int]int{}
	total := 0
	for i, obs := range observed {
		if isBody(i) && obs.TextLen > 40 {
			sizes[uniformTextSize(obs)]++
			total++
		}
	}
	bodySize := majorityInt(sizes)
	if bodySize == 0 || sizes[bodySize] < 2 || sizes[bodySize]*2 <= total {
		return nil
	}

	counts := map[textVisualSignature]int{}
	candidates := map[int]textVisualSignature{}
	for i := 1; i < len(observed); i++ {
		if !isBody(i) {
			continue
		}
		// 从正文往前找相邻的一组标题行，沿用原稿显式折行的边界。
		style := visualSignatureForObservation(observed[i-1])
		for j := i - 1; j >= 0; j-- {
			obs := observed[j]
			if j < i-1 && (!obs.ContinuesVisualHeading || observed[j+1].BaseBlock.BlankBefore ||
				visualSignatureForObservation(obs) != style) {
				break
			}
			_, caption := captions[j]
			if caption || obs.CaptionProof != CaptionProofNone || profile.refFlow[j] ||
				obs.BaseBlock.K != "txt" || !obs.AllBold || obs.HeadingFontSize ||
				!isCenteredLargeHeadingObservation(obs) || obs.ReferenceItem || obs.ReferenceContinue ||
				isPrefaceMetadataLine(obs.Text) || interviewOrQuoteLineRe.MatchString(obs.Text) ||
				uniformTextSize(obs) <= bodySize {
				break
			}
			if j == i-1 {
				counts[style]++
			}
			candidates[j] = style
		}
	}
	lines := map[int]bool{}
	for i, style := range candidates {
		lines[i] = counts[style] >= 2
	}
	return lines
}

func resolveRoleDecisions(observed []ObservedBlock, profile articleProfile, captions map[int]CaptionBinding) []RoleDecision {
	sectionTitles := map[int]bool{}
	sectionNumbers := map[int]bool{}
	for i, obs := range observed {
		if title := sectionNumberTitle(observed, i); title >= 0 {
			sectionNumbers[i] = true
			sectionTitles[title] = true
			continue
		}
		if obs.RawKind != "media" || !isDecorativeMarkerCandidate(obs) {
			continue
		}
		for _, idx := range collectSectionHeaderGroup(observed, profile, i) {
			sectionTitles[idx] = true
		}
	}

	repeated := repeatedHeadingLines(observed, profile, captions)
	decisions := make([]RoleDecision, 0, len(observed))
	firstBody := firstBodyFlowIndex(profile)
	for _, obs := range observed {
		if obs.RawKind != "text" {
			decisions = append(decisions, RoleDecision{
				Index:  obs.Index,
				Role:   obs.BaseBlock.K,
				Group:  "Media",
				Reason: obs.RawKind,
				Block:  obs.BaseBlock,
			})
			continue
		}

		role := obs.BaseBlock.K
		reason := "default-text"
		group := defaultRoleDecisionGroup(obs, role)
		binding, isCaption := captions[obs.Index]
		if isCaption {
			role = "cap"
			group = "MediaGroup"
			reason = binding.Reason
			if reason == "" {
				reason = captionProofReason(binding.Proof)
			}
		} else if profile.refFlow[obs.Index] {
			role = "txt"
			group = "RefGroup"
			reason = "ref-section"
		} else if sectionNumbers[obs.Index] {
			role = "h"
			group = "SectionNumber"
			reason = "section-number"
		} else if sectionTitles[obs.Index] {
			role = "h"
			group = "SectionHeaderGroup"
			reason = "marker-title-body"
		} else if isPrefaceMetadataLine(obs.Text) && (firstBody == -1 || obs.Index < firstBody) {
			role = "txt"
			group = "MetadataPreface"
			reason = "preface-metadata"
		} else if headingReason, ok := standaloneHeadingReason(obs); ok {
			role = "h"
			group = "StandaloneHeading"
			reason = headingReason
		} else if repeated[obs.Index] {
			role = "h"
			group = "RepeatedHeading"
			reason = "visual-heading"
		} else if profile.bodyFlow[obs.Index] {
			role = "txt"
			group = "BodyFlow"
			reason = "body-flow"
		}

		decisions = append(decisions, RoleDecision{
			Index:        obs.Index,
			Role:         role,
			Group:        group,
			Reason:       reason,
			MediaID:      binding.MediaID,
			CaptionScope: binding.ScopeID,
			CaptionProof: binding.Proof,
			Block:        blockFromRoleDecision(obs, role),
		})
	}
	return mergeVisualHeadingContinuations(decisions, observed)
}

func mergeVisualHeadingContinuations(decisions []RoleDecision, observed []ObservedBlock) []RoleDecision {
	if len(decisions) < 2 {
		return decisions
	}
	out := make([]RoleDecision, 0, len(decisions))
	for i := 0; i < len(decisions); i++ {
		merged := decisions[i]
		lines := []string{merged.Block.Text}
		last := i
		for last+1 < len(decisions) &&
			canMergeVisualHeadingContinuation(merged, decisions[last+1], observed, decisions[last].Index) {
			lines = append(lines, decisions[last+1].Block.Text)
			last++
		}
		if len(lines) > 1 {
			merged.Block.Text = joinVisualHeadingLines(lines)
			merged.Block.Runs = nil
			merged.Reason = "visual-heading-lines"
		}
		out = append(out, merged)
		i = last
	}
	return out
}

func canMergeVisualHeadingContinuation(current, next RoleDecision, observed []ObservedBlock, currentObservedIndex int) bool {
	if current.Role != "h" || next.Role != "h" ||
		current.Group != next.Group ||
		!mergeableVisualHeadingDecision(current) || !mergeableVisualHeadingDecision(next) ||
		currentObservedIndex < 0 || currentObservedIndex >= len(observed) ||
		next.Index != currentObservedIndex+1 || next.Block.BlankBefore {
		return false
	}
	curObs := observed[currentObservedIndex]
	nextObs := observed[next.Index]
	// 左对齐的两行标题同样会拆成两个 section（#128「嘴上要健康，/手却伸向全糖」、
	// #146、#169，编辑都手工合成一行）；只要求两行对齐方式一致。
	if !curObs.ContinuesVisualHeading || curObs.Centered != nextObs.Centered ||
		(current.Group != "RepeatedHeading" && (!curObs.HeadingFontSize || !nextObs.HeadingFontSize)) ||
		!curObs.AllBold || !nextObs.AllBold {
		return false
	}
	return utf8.RuneCountInString(strings.TrimSpace(current.Block.Text)+strings.TrimSpace(next.Block.Text)) <= 80
}

func mergeableVisualHeadingDecision(decision RoleDecision) bool {
	if decision.Group == "SectionHeaderGroup" &&
		(decision.Reason == "marker-title-body" || decision.Reason == "visual-heading-lines") {
		return true
	}
	return (decision.Group == "StandaloneHeading" || decision.Group == "RepeatedHeading") &&
		(decision.Reason == "visual-heading" || decision.Reason == "visual-heading-lines")
}

// joinVisualHeadingLines 把一个标题的几行接回一行。两行时多是两个短语，补逗号
// （「六线并进，一个标准仓的收支账」「进入中国近30年，从合资扩张到股权变局」）；作者
// 已在行尾写了标点（#169「AI先改写的不是效率，」）、第一行以「的」收尾（#128「逃不出的
// “周末限定款”？」）、第二行以「与/和/都」接续（「一切业务都在向合伙人收敛」）的直接接上。
// 三行及以上是按宽度折的行，整句直接接上（#146「品牌资产：用口号背书、故事和视觉建立
// 高端化认知」）。编辑手工合并过的 #128、#146、#169 除「找到榴芒一刻真正的价值」外都是这个口径。
func joinVisualHeadingLines(lines []string) string {
	parts := make([]string, 0, len(lines))
	for _, line := range lines {
		if line = strings.TrimSpace(line); line != "" {
			parts = append(parts, line)
		}
	}
	if len(parts) != 2 {
		return strings.Join(parts, "")
	}
	first, second := parts[0], parts[1]
	// “从…到”在介词后折行，下一行是终点。“没想到”等普通句尾仍按两句处理。
	if hasHeadingJoinPunctuation(first) || strings.HasSuffix(first, "的") || strings.HasSuffix(first, "之") ||
		(strings.HasPrefix(first, "从") && strings.HasSuffix(first, "到")) {
		return first + second
	}
	for _, prefix := range []string{"与", "和", "及", "暨", "以及", "或", "都"} {
		if strings.HasPrefix(second, prefix) {
			return first + second
		}
	}
	return first + "，" + second
}

func hasHeadingJoinPunctuation(text string) bool {
	for _, suffix := range []string{"，", ",", "、", "：", ":", "；", ";", "—", "-"} {
		if strings.HasSuffix(text, suffix) {
			return true
		}
	}
	return false
}

func hasExplicitZeroMarginBottom(n *html.Node) bool {
	if n == nil {
		return false
	}
	for _, decl := range strings.Split(getAttr(n, "style"), ";") {
		kv := strings.SplitN(decl, ":", 2)
		if len(kv) != 2 {
			continue
		}
		prop := strings.ToLower(strings.TrimSpace(kv[0]))
		value := strings.TrimSpace(strings.TrimSuffix(strings.ToLower(strings.TrimSpace(kv[1])), "!important"))
		switch prop {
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

func defaultRoleDecisionGroup(obs ObservedBlock, role string) string {
	switch role {
	case "h":
		return "StandaloneHeading"
	case "txt", "bq", "li":
		if obs.RawKind == "text" {
			return "Unknown"
		}
	case "cap":
		return "Unknown"
	}
	if obs.RawKind != "" {
		return obs.RawKind
	}
	return "Unknown"
}

func blocksFromRoleDecisions(decisions []RoleDecision) []Block {
	keepSourceTightness(decisions)
	out := make([]Block, 0, len(decisions))
	for _, d := range decisions {
		out = append(out, d.Block)
	}
	emphasizeAgainstBody(out)
	return out
}

// emphasizeAgainstBody 丢掉跟整篇正文一样的字色和字号。
// 公众号编辑器给每一片都写上正文色和正文字号。这些如果都留着，网站会把每一段都套上字色，盖住网站自己的正文色。
// 只有跟正文不一样的颜色和字号才留下来。原文没写颜色或字号时，写了的那一片就是强调，整篇留着。
func emphasizeAgainstBody(blocks []Block) {
	colorVotes := map[string]int{}
	sizeVotes := map[int]int{}
	plainColor, plainSize := 0, 0
	tally := func(runs []Run) {
		for _, r := range runs {
			n := utf8.RuneCountInString(strings.TrimSpace(r.Text))
			if n == 0 {
				continue
			}
			if r.Color == "" {
				plainColor += n
			} else {
				colorVotes[r.Color] += n
			}
			if r.FontSize == 0 {
				plainSize += n
			} else {
				sizeVotes[r.FontSize] += n
			}
		}
	}
	for i := range blocks {
		tally(blocks[i].Runs)
		for _, row := range blocks[i].Rows {
			for _, cell := range row {
				tally(cell.Runs)
			}
		}
	}
	colorTotal := plainColor
	for _, n := range colorVotes {
		colorTotal += n
	}
	bodyColor := ""
	if colorTotal > 0 {
		candidate := majorityString(colorVotes)
		// 占全文过半的颜色是正文色。没写颜色的片段（含丢掉的白字）不因此把正文色留在每一段上。
		if colorVotes[candidate]*2 > colorTotal {
			bodyColor = candidate
		}
	}
	sizeTotal := plainSize
	for _, n := range sizeVotes {
		sizeTotal += n
	}
	bodySize := 0
	if sizeTotal > 0 {
		candidate := majorityInt(sizeVotes)
		if sizeVotes[candidate]*2 > sizeTotal {
			bodySize = candidate
		}
	}
	strip := func(runs []Run) {
		for i := range runs {
			if bodyColor != "" && runs[i].Color == bodyColor {
				runs[i].Color = ""
			}
			if bodySize > 0 && runs[i].FontSize == bodySize {
				runs[i].FontSize = 0
			}
		}
	}
	for i := range blocks {
		strip(blocks[i].Runs)
		for ri := range blocks[i].Rows {
			for ci := range blocks[i].Rows[ri] {
				strip(blocks[i].Rows[ri][ci].Runs)
			}
		}
	}
}

func majorityString(votes map[string]int) string {
	best, n := "", 0
	for k, v := range votes {
		if v > n || (v == n && (best == "" || k < best)) {
			best, n = k, v
		}
	}
	return best
}

// emphasisColor 丢掉贴在白底上读不清的浅色。公众号常用白字叠在色块上做装饰，
// 色块本身不会进正文，白字若留下来，在网站和公众号复制层都会消失。
func emphasisColor(hex string) string {
	if len(hex) != 6 {
		return ""
	}
	channels := [3]int64{}
	for i := 0; i < 3; i++ {
		n, err := strconv.ParseInt(hex[i*2:i*2+2], 16, 0)
		if err != nil {
			return ""
		}
		channels[i] = n
	}
	for _, n := range channels {
		if n < 230 {
			return hex
		}
	}
	return ""
}

func majorityInt(votes map[int]int) int {
	best, n := 0, 0
	for k, v := range votes {
		if v > n || (v == n && (best == 0 || k < best)) {
			best, n = k, v
		}
	}
	return best
}

func firstBodyFlowIndex(profile articleProfile) int {
	first := -1
	for idx := range profile.bodyFlow {
		if first == -1 || idx < first {
			first = idx
		}
	}
	return first
}

func isBodyFlowObservation(obs ObservedBlock) bool {
	if obs.RawKind != "text" || obs.TextLen == 0 || obs.CaptionProof != CaptionProofNone ||
		obs.ImageSourceLine || obs.ReferenceHead {
		return false
	}
	if obs.BaseBlock.K == "bq" || obs.BaseBlock.K == "li" || isStandaloneHeadingObservation(obs) {
		return false
	}
	if obs.TextLen > 40 || sentenceEndsLikeProse(obs.Text) {
		return true
	}
	return obs.BaseBlock.K == "txt" && !obs.Centered && !obs.MutedOrSmallStyle && obs.TextLen >= 18
}

func collectSectionHeaderGroup(observed []ObservedBlock, profile articleProfile, markerIdx int) []int {
	var titles []int
	next := nextMeaningfulIndex(observed, markerIdx)
	for next >= 0 && len(titles) < 2 {
		obs := observed[next]
		if obs.RawKind != "text" {
			return nil
		}
		if profile.bodyFlow[obs.Index] {
			if len(titles) > 0 {
				if sectionHeaderGroupHasEvidence(observed[markerIdx], observed, titles) {
					return titles
				}
			}
			return nil
		}
		if !isSectionHeaderCandidate(obs) {
			return nil
		}
		titles = append(titles, obs.Index)
		following := nextMeaningfulIndex(observed, next)
		if following < 0 {
			return nil
		}
		if observed[following].RawKind == "text" && profile.bodyFlow[observed[following].Index] {
			if sectionHeaderGroupHasEvidence(observed[markerIdx], observed, titles) {
				return titles
			}
			return nil
		}
		next = following
	}
	return nil
}

// 标题模板常把章节号单独排一行、下一行才是标题：135 编辑器把 14px 白字「01」叠在小底图上、
// 标题 17px 加粗（零售圈《山姆悄悄布局了四家"县级"店》），灵兽是大字「1」接加粗标题。
// 两行都认成小标题、各占一块（章节号块只有号）：FBIF 照原样排成紧挨的两行，
// FoodTalks、第三方平台去掉号，FoodTalks食品资讯换成饼干序号图（isSectionNumberHeading）。
var sectionNumberLineRe = regexp.MustCompile(`(?i)^(?:part\s*\.?\s*)?(?:0?\d{1,2}|[一二三四五六七八九十]{1,3})$`)

func sectionNumberTitle(observed []ObservedBlock, i int) int {
	if observed[i].RawKind != "text" || !sectionNumberLineRe.MatchString(observed[i].Text) {
		return -1
	}
	next := nextMeaningfulIndex(observed, i)
	if next < 0 || !isSectionHeaderCandidate(observed[next]) || !hasSectionHeaderSignal(observed[next]) ||
		sectionNumberLineRe.MatchString(observed[next].Text) {
		return -1
	}
	return next
}

func isSectionHeaderCandidate(obs ObservedBlock) bool {
	if obs.RawKind != "text" || obs.TextLen == 0 || obs.TextLen > 40 {
		return false
	}
	if obs.ImageSourceLine || obs.ReferenceHead || obs.ReferenceItem || obs.ReferenceContinue {
		return false
	}
	if obs.BodyLikeEnding {
		return false
	}
	return true
}

func sectionHeaderGroupHasEvidence(marker ObservedBlock, observed []ObservedBlock, titles []int) bool {
	if isFlatSectionMarkerCandidate(marker) && len(titles) > 0 &&
		titles[0] >= 0 && titles[0] < len(observed) &&
		!observed[titles[0]].MutedOrSmallStyle {
		return true
	}
	for _, idx := range titles {
		if idx >= 0 && idx < len(observed) && hasSectionHeaderSignal(observed[idx]) {
			return true
		}
	}
	return false
}

func isDecorativeMarkerCandidate(obs ObservedBlock) bool {
	if obs.RawKind != "media" {
		return false
	}
	return obs.ImageRatio == 0 || obs.ImageRatio <= 0.33
}

func isFlatSectionMarkerCandidate(obs ObservedBlock) bool {
	return obs.ImageRatio > 0 && isDecorativeMarkerCandidate(obs) && obs.ImageRatio <= 0.13
}

func isConfirmedSectionMarkerMedia(observed []ObservedBlock, profile articleProfile, markerIdx int) bool {
	return markerIdx >= 0 && markerIdx < len(observed) &&
		isDecorativeMarkerCandidate(observed[markerIdx]) &&
		len(collectSectionHeaderGroup(observed, profile, markerIdx)) > 0
}

func hasSectionHeaderSignal(obs ObservedBlock) bool {
	if obs.HeadingFontSize {
		return true
	}
	for _, s := range obs.TextStyles {
		if s.ColorSet && !isGreyHex(s.Color) {
			return true
		}
		if s.FontWeightBold || s.BoldTag {
			return true
		}
	}
	if obs.Style.ColorSet && !isGreyHex(obs.Style.Color) {
		return true
	}
	return obs.Style.FontWeightBold || obs.Style.BoldTag
}

// captionTextCharLimit applies only after a caption has been attached to one
// media item. Muted/small visual styling selects the documented relaxed ceiling.
func captionTextCharLimit(obs ObservedBlock, opts articleBlockOptions) int {
	if obs.MutedOrSmallStyle {
		return opts.CaptionStrongMaxChars
	}
	return opts.CaptionMaxChars
}

func previousMeaningfulIndex(observed []ObservedBlock, i int) int {
	for j := i - 1; j >= 0; j-- {
		if observed[j].RawKind != "" {
			return j
		}
	}
	return -1
}

func nextMeaningfulIndex(observed []ObservedBlock, i int) int {
	for j := i + 1; j < len(observed); j++ {
		if observed[j].RawKind != "" {
			return j
		}
	}
	return -1
}

func isPrefaceMetadataLine(text string) bool {
	t := strings.TrimSpace(text)
	t = strings.TrimLeft(t, "（([【 ")
	if t == "" {
		return false
	}
	prefixes := []string{"作者", "撰文", "文", "来源", "编辑", "出品"}
	for _, p := range prefixes {
		if strings.HasPrefix(t, p+"：") || strings.HasPrefix(t, p+":") || strings.HasPrefix(t, p+" |") || strings.HasPrefix(t, p+"｜") {
			return true
		}
	}
	return false
}

func blockFromRoleDecision(obs ObservedBlock, role string) Block {
	b := obs.BaseBlock
	switch role {
	case "h":
		b.K = "h"
		b.Level = headingLevelFromTag(obs.Tag)
		if isSiteSecondaryHeadingText(obs.Text) {
			// 网站二级标题（（一）/ 1、2、3）固定 level=3。公众号渲染器不读 Level，
			// 网站按 h3 输出（第三方平台按加粗段），避免被收成一级目录。
			b.Level = 3
		}
		b.Text = obs.Text
		b.Runs = nil
	case "cap":
		b.K = "cap"
		b.Text = obs.Text
		b.Runs = nil
	case "txt":
		b.K = "txt"
		b.Text = ""
		if len(b.Runs) == 0 && obs.Text != "" {
			b.Runs = []Run{{Type: "txt", Text: obs.Text}}
		}
	}
	return b
}

// headingLevelFromTag preserves explicit source semantics for the website
// renderer. Heuristically detected visual headings intentionally return zero
// so existing account renderers can keep applying their own default level.
func headingLevelFromTag(tag string) int {
	switch strings.ToLower(strings.TrimSpace(tag)) {
	case "h1", "h2":
		return 2
	case "h3":
		return 3
	case "h4", "h5", "h6":
		return 4
	default:
		return 0
	}
}

// isSiteSecondaryHeadingText 判定网站二级标题：括号序号「（一）」或阿拉伯数字
// 「1、」「2.」「1）」后跟正文。一级是「一、二、三」或无序号章节句，不在此列。
// 「.」后紧挨数字是小数点（「1.8万家店」「3.9元」，#199、#218），隔了空格就是序号
// （「3. 108种茶」，#292）。与 public/js/heading-detect.js 同一口径。
var siteParenHeadingRe = regexp.MustCompile(`^[（(]\s*(?:[一二三四五六七八九十]+|[0-9]+)\s*[)）]`)
var siteArabicHeadingRe = regexp.MustCompile(`^\d+\s*[、.．)）]\s*\S`)
var siteDecimalRe = regexp.MustCompile(`^\d+\s*[.．]\d`)

func isSiteSecondaryHeadingText(text string) bool {
	t := strings.TrimSpace(text)
	if t == "" {
		return false
	}
	return siteParenHeadingRe.MatchString(t) ||
		siteArabicHeadingRe.MatchString(t) && !siteDecimalRe.MatchString(t)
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

func isImageSourceLine(text string) bool {
	t := strings.ToLower(strings.TrimSpace(text))
	t = strings.TrimLeft(t, "（([【 ")
	return strings.HasPrefix(t, "图片来源") ||
		strings.HasPrefix(t, "图源") ||
		strings.HasPrefix(t, "图为") ||
		strings.HasPrefix(t, "图片源") ||
		strings.HasPrefix(t, "image source") ||
		strings.HasPrefix(t, "photo source") ||
		strings.HasPrefix(t, "source:")
}

func classListSignalsCaption(classes []string) bool {
	for _, className := range classes {
		if classSignalsCaption(className) {
			return true
		}
	}
	return false
}

func classSignalsCaption(className string) bool {
	lower := strings.ToLower(className)
	return strings.Contains(lower, "caption") ||
		strings.Contains(lower, "img_des") ||
		strings.Contains(lower, "imgdesc")
}

func mutedOrSmallStyle(s computedStyle) bool {
	if s.FontSizeSet && s.FontSize > 0 && s.FontSize <= 14 {
		return true
	}
	if s.ColorSet && isGreyHex(s.Color) {
		return true
	}
	return false
}

// ---- Style parsing ----

type parsedStyle struct {
	computedStyle
	fontWeightSet  bool
	fontWeightBold bool
	italicSet      bool
}

// parseInlineStyle walks `a: b; c: d` declarations. Splitting on `;` up
// front (instead of running regexes over the whole string) makes it
// impossible for a substring like `background-color` to accidentally
// match the `color` rule, and makes per-property logic trivial.
// 参考来源识别：头部「参考来源：/参考资料：」、条目「[n]」、说明延续行「— – ─ -」开头。
var refSectionHeadRe = regexp.MustCompile(`^参考(?:来源|资料)[：:]?\s*$`)
var refItemRe = regexp.MustCompile(`^\[\d+\]`)
var refContinuationRe = regexp.MustCompile(`^[—–─-]`)

var reFontSizeValue = regexp.MustCompile(`^\s*([0-9]*\.?[0-9]+)\s*(px|pt|em|rem|%)?`)
var reFontWeightBoldValue = regexp.MustCompile(`^(bold|bolder|[6-9]\d\d)\b`)
var reFontWeightNormalValue = regexp.MustCompile(`^(normal|lighter|[1-5]\d\d)\b`)

func parseInlineStyle(style string) parsedStyle {
	out := parsedStyle{}
	if style == "" {
		return out
	}
	for _, decl := range strings.Split(style, ";") {
		kv := strings.SplitN(decl, ":", 2)
		if len(kv) != 2 {
			continue
		}
		prop := strings.ToLower(strings.TrimSpace(kv[0]))
		val := strings.TrimSpace(kv[1])
		if val == "" {
			continue
		}
		switch prop {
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

// ---- Run helpers ----

func hasContent(runs []Run) bool {
	for _, r := range runs {
		if strings.TrimSpace(r.Text) != "" {
			return true
		}
	}
	return false
}

func textFromRuns(runs []Run) string {
	var sb strings.Builder
	for _, r := range runs {
		sb.WriteString(r.Text)
	}
	return strings.TrimSpace(sb.String())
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
	return a.Type == b.Type && a.Bold == b.Bold && a.Italic == b.Italic && a.Color == b.Color && a.FontSize == b.FontSize && a.Href == b.Href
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
