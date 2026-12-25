package wechat

// wechat_page.go — 文章页（公众号页或普通网页）的页面信息：标题、公众号名、署名、阅读原文、转载来源、原创声明、封面、摘要。
// 抓链接用 parseWechatPage，整页只解析一次；只要一项的调用方用下面的单项函数，读法同一份。

import (
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"golang.org/x/net/html"

	"fbif-wechat-layout/api/internal/plaintext"
)

type wechatPageOptions struct {
	URL    string              // 抓的哪个链接：只有公众号文章链接才认提示页
	Blocks articleBlockOptions // 图注字数上限（账号规则）
}

// wechatPage 一张文章页解析出来的全部东西。
type wechatPage struct {
	Title            string // 转换器口径的标题（pageMetaTags.converterTitle）
	Blocks           []Block
	SourceName       string // 公众号名（var nickname）
	Byline           string // 发布者填的作者署名（meta author，其次 var author）
	MsgSourceURL     string // 阅读原文（var msg_source_url）
	RepostedFrom     string // 用公众号「转载」功能转的：原号名
	RepostURL        string // 同上：原号原文
	CoverURL         string
	Digest           string
	DeclaredOriginal bool                    // 标了「原创」
	Stub             *weChatMessagePageError // 公众号提示页（参数错误、文章被删）：这时其余字段都是空的
	tags             pageMetaTags
	scriptURL        string
	notArticle       bool
}

func parseWechatPage(raw string, opts wechatPageOptions) wechatPage {
	if stub := weChatMessagePage(opts.URL, raw); stub != nil {
		return wechatPage{Stub: stub}
	}
	tags := readPageMetaTags(raw)
	page := wechatPage{Title: tags.converterTitle(), Blocks: articleBlocks(raw, opts.Blocks), CoverURL: tags.cover(),
		Digest: tags.digest(), DeclaredOriginal: wechatDeclaredOriginal(raw), tags: tags}
	page.SourceName, page.Byline, page.MsgSourceURL = extractWechatArticleMeta(raw)
	page.RepostedFrom, page.RepostURL = wechatRepostSource(raw)
	if isSafeWeChatArticleURL(opts.URL) {
		page.scriptURL, page.notArticle = tags.articleIdentity()
	}
	return page
}

// OriginalSourceURL 原文出处：转载功能记的原号原文优先，其次阅读原文。
func (p wechatPage) OriginalSourceURL() string {
	return plaintext.FirstNonEmpty(p.RepostURL, p.MsgSourceURL)
}

// ArticlePage 群里交来的链接没有资讯订阅的载体证据。只认实际文章容器，不采纳整页兜底解析出的菜单或图集说明。
func (p wechatPage) ArticlePage() bool {
	if p.notArticle || p.tags.doc == nil || p.SourceName == "" || p.Title == "" || len(p.Blocks) == 0 || !isSafeWeChatArticleURL(p.tags.get("og:url")) {
		return false
	}
	for n := range p.tags.doc.Descendants() {
		if n.Type != html.ElementNode || n.Data != "div" {
			continue
		}
		for _, a := range n.Attr {
			if a.Key == "id" && a.Val == "js_content" {
				for child := range n.Descendants() {
					if child.Type == html.TextNode && child.Parent.Data != "script" && child.Parent.Data != "style" && strings.TrimSpace(child.Data) != "" {
						return true
					}
				}
				return false
			}
		}
	}
	return false
}

var (
	articleIdentityVar = regexp.MustCompile(`\bvar\s+(biz|sn|mid|idx)\s*=\s*(?:["']["']\s*\|\|\s*)*["']([A-Za-z0-9+/=_-]+)["']`)
	articleShowType    = regexp.MustCompile(`\bvar\s+item_show_type\s*=\s*["']?([0-9]+)`)
)

// 微信的 og:url 可能仍是分享短链。只认同一段脚本完整声明的本篇参数，不扫描正文中引用的其他文章。
func (p pageMetaTags) articleIdentity() (canonical string, invalid bool) {
	if p.doc == nil {
		return "", true
	}
	for n := range p.doc.Descendants() {
		if n.Type != html.ElementNode || n.Data != "script" || n.FirstChild == nil {
			continue
		}
		script := n.FirstChild.Data
		if strings.Contains(script, "item_show_type") {
			for _, m := range articleShowType.FindAllStringSubmatch(script, -1) {
				if m[1] != "0" {
					return "", true
				}
			}
		}
		if !strings.Contains(script, "biz") || !strings.Contains(script, "mid") || !strings.Contains(script, "idx") {
			continue
		}
		q := url.Values{}
		for _, m := range articleIdentityVar.FindAllStringSubmatch(script, -1) {
			key := m[1]
			if key == "biz" {
				key = "__biz"
			}
			if old := q.Get(key); old != "" && old != m[2] {
				return "", true
			}
			q.Set(key, m[2])
		}
		if len(q) != 4 {
			continue
		}
		for _, key := range []string{"mid", "idx"} {
			if v, err := strconv.ParseUint(q.Get(key), 10, 64); err != nil || v == 0 {
				return "", true
			}
		}
		link := "https://mp.weixin.qq.com/s?" + q.Encode()
		if canonical != "" && canonical != link {
			return "", true
		}
		canonical = link
	}
	return canonical, false
}

// CanonicalURL 优先用本篇 og:url。它还是短链时，再从本篇脚本展开。
func (p wechatPage) CanonicalURL(requestURL, finalURL string) string {
	raw := p.tags.sourceURL(requestURL, finalURL)
	if p.scriptURL == "" || !isSafeWeChatArticleURL(raw) {
		return raw
	}
	meta, _ := url.Parse(raw)
	request, err := url.Parse(requestURL)
	if err != nil {
		return raw
	}
	if !strings.HasPrefix(meta.Path, "/s/") {
		script, _ := url.Parse(p.scriptURL)
		declared, actual := meta.Query(), script.Query()
		for _, k := range []string{"__biz", "mid", "idx"} {
			if declared.Get(k) != actual.Get(k) {
				return ""
			}
		}
		return raw
	}
	if strings.HasPrefix(request.Path, "/s/") && strings.TrimRight(meta.Path, "/") != strings.TrimRight(request.Path, "/") {
		return ""
	}
	return p.scriptURL
}

// pageMetaTags 整页只解析一次，<meta> 和第一张图都从这棵树上读；树上读不到的 <meta> 再按原文正则兜底
// （属性顺序反着写、标签没闭合的页面）。
type pageMetaTags struct {
	raw string
	doc *html.Node // 解析失败时为 nil
}

func readPageMetaTags(raw string) pageMetaTags {
	doc, err := html.Parse(strings.NewReader(raw))
	if err != nil {
		doc = nil
	}
	return pageMetaTags{raw: raw, doc: doc}
}

var reConverterTitleTag = regexp.MustCompile(`<title[^>]*>([^<]+)</title>`)

// 一张页面有两种标题口径，各给各的调用方，今天两边结果可能不同（2026-12 记下，没统一）：
// converterTitle 是转换器的：og:title，其次 <title>（只认小写标签）。抓链接、/api/html-to-blocks、排版接口交 HTML 用它。
// cardTitle 是「更多文章」卡片的：msg_title，其次 og:title，其次 <title>（不分大小写）。/api/fetch-article-meta、Mote 链接改站内用它。
func (p pageMetaTags) converterTitle() string {
	if title := p.get("og:title"); title != "" {
		return title
	}
	if m := reConverterTitleTag.FindStringSubmatch(p.raw); len(m) > 1 {
		return strings.TrimSpace(html.UnescapeString(m[1]))
	}
	return ""
}

func (p pageMetaTags) cardTitle() string {
	title := ""
	if m := reMsgTitle.FindStringSubmatch(p.raw); len(m) > 1 {
		title = decodeJSString(m[1])
	}
	if title == "" {
		title = p.get("og:title")
	}
	if title == "" {
		if m := reTitleTag.FindStringSubmatch(p.raw); len(m) > 1 {
			title = strings.TrimSpace(html.UnescapeString(m[1]))
		}
	}
	return strings.TrimSpace(title)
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

func extractArticleDigest(rawHTML string) string { return readPageMetaTags(rawHTML).digest() }

// digest 公众号摘要：优先 msg_desc 原值，其次 og:description / description；
// 超过 120 字视为没有摘要（返回空，由 AI 兜底）。
func (p pageMetaTags) digest() string {
	candidates := []string{}
	if m := wxDigestRe.FindStringSubmatch(p.raw); len(m) > 1 {
		candidates = append(candidates, m[1])
	}
	for _, key := range []string{"og:description", "description"} {
		candidates = append(candidates, p.get(key))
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

// 两个 JS 字符串解码各管各的变量，今天结果不同（2026-12 记下，没统一；样子见 testdata/convert-characterization.json
// 的 synthetic/escapes）：unescapeJSString 管 msg_desc、msg_source_url、转载信息，认 \n \t \xNN（含 0x80 以上的字节），
// 别的反斜杠只去掉反斜杠（\r 成了 r、\uXXXX 成了 uXXXX）；decodeJSString 管 msg_title、封面、验证页目标地址，
// 认 \" \\ \/ \n \t \r \uXXXX，\xNN 只认 0x7f 以下，认不出的反斜杠原样留着。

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

var (
	reMsgCdnURL     = regexp.MustCompile(`var\s+msg_cdn_url\s*=\s*["']((?:[^"'\\]|\\.)*)["']`)
	reCdnURL11      = regexp.MustCompile(`var\s+cdn_url_1_1\s*=\s*["']((?:[^"'\\]|\\.)*)["']`)
	reMsgTitle      = regexp.MustCompile(`var\s+msg_title\s*=\s*["']((?:[^"'\\]|\\.)*)["']`)
	reTitleTag      = regexp.MustCompile(`(?i)<title[^>]*>([^<]+)</title>`)
	reImgDataSrc    = regexp.MustCompile(`(?is)<img\b[^>]+(?:data-src|data-original|data-url|src)\s*=\s*["']([^"']+)["']`)
	reCaptchaTarget = regexp.MustCompile(`target_url\s*:\s*["']((?:[^"'\\]|\\.)*)["']`)
)

// extractArticleMeta「更多文章」卡片的标题和封面。
func extractArticleMeta(raw string) (string, string) {
	tags := readPageMetaTags(raw)
	return tags.cardTitle(), tags.cover()
}

func (p pageMetaTags) sourceURL(requestURL, finalURL string) string {
	if v := p.get("og:url"); v != "" {
		return v
	}
	if v := extractWeChatCaptchaTargetURL(p.raw); v != "" {
		return v
	}
	if finalURL != "" {
		return finalURL
	}
	return requestURL
}

func extractWeChatCaptchaTargetURL(raw string) string {
	if m := reCaptchaTarget.FindStringSubmatch(raw); len(m) > 1 {
		return strings.TrimSpace(html.UnescapeString(decodeJSString(m[1])))
	}
	return ""
}

func weChatMetaFallbackURL(requestURL, finalURL, raw string) string {
	for _, candidate := range []string{extractWeChatCaptchaTargetURL(raw), finalURL, requestURL} {
		if fallback := addWeChatMetaFallbackParams(candidate); fallback != "" {
			return fallback
		}
	}
	return ""
}

func addWeChatMetaFallbackParams(rawURL string) string {
	rawURL = strings.TrimSpace(html.UnescapeString(decodeJSString(rawURL)))
	if rawURL == "" {
		return ""
	}
	u, err := url.Parse(rawURL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	if u.Host != "mp.weixin.qq.com" || u.Path != "/s" {
		return ""
	}
	q := u.Query()
	if q.Get("__biz") == "" || q.Get("mid") == "" || q.Get("sn") == "" {
		return ""
	}
	q.Del("poc_token")
	if q.Get("chksm") == "" {
		q.Set("chksm", strings.Repeat("0", 32))
	}
	u.RawQuery = q.Encode()
	u.Fragment = ""
	return u.String()
}

// extractWechatSquareCover 公众号编辑为「次条」列表位选的 1:1 封面（页面 JS 变量
// cdn_url_1_1）。没有时返回空串，调用方退回横版封面。
func extractWechatSquareCover(raw string) string {
	if m := reCdnURL11.FindStringSubmatch(raw); len(m) > 1 {
		return normalizeArticleImageURL(m[1])
	}
	return ""
}

// cover accepts the common shapes seen in WeChat and generic
// article pages: JS vars, Open Graph/Twitter cards, and lazy-loaded images.
func (p pageMetaTags) cover() string {
	if m := reMsgCdnURL.FindStringSubmatch(p.raw); len(m) > 1 {
		if cover := normalizeArticleImageURL(m[1]); cover != "" {
			return cover
		}
	}
	for _, key := range []string{
		"og:image",
		"og:image:url",
		"og:image:secure_url",
		"twitter:image",
		"twitter:image:src",
	} {
		if cover := normalizeArticleImageURL(p.get(key)); cover != "" {
			return cover
		}
	}
	return p.firstImageURL()
}

// firstImageURL 封面兜底：页面上第一张图，懒加载的地址优先（data-src、data-original、data-url，最后 src）。
// 正文图片（mediaSourceForNode）只认 data-src、src，两边今天不一样（2026-12 记下，没统一）。
func (p pageMetaTags) firstImageURL() string {
	if doc := p.doc; doc != nil {
		var walk func(*html.Node) string
		walk = func(n *html.Node) string {
			if n.Type == html.ElementNode && strings.EqualFold(n.Data, "img") {
				for _, name := range []string{"data-src", "data-original", "data-url", "src"} {
					for _, a := range n.Attr {
						if strings.EqualFold(a.Key, name) {
							if src := normalizeArticleImageURL(a.Val); src != "" {
								return src
							}
						}
					}
				}
			}
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				if v := walk(c); v != "" {
					return v
				}
			}
			return ""
		}
		if src := walk(doc); src != "" {
			return src
		}
	}

	if m := reImgDataSrc.FindStringSubmatch(p.raw); len(m) > 1 {
		return normalizeArticleImageURL(m[1])
	}
	return ""
}

func extractArticleImageURLs(raw string) []string {
	content := extractJsContent(raw)
	if content == "" {
		content = raw
	}

	const maxImages = 80
	out := make([]string, 0, 16)
	seen := map[string]bool{}
	add := func(src string) {
		src = normalizeArticleImageURL(src)
		if src == "" || isIgnoredArticleImageURL(src) || seen[src] {
			return
		}
		seen[src] = true
		out = append(out, src)
	}

	if doc, err := html.Parse(strings.NewReader(content)); err == nil {
		var walk func(*html.Node)
		walk = func(n *html.Node) {
			if len(out) >= maxImages {
				return
			}
			if n.Type == html.ElementNode && strings.EqualFold(n.Data, "img") {
				for _, name := range []string{"data-src", "data-original", "data-url", "src"} {
					for _, a := range n.Attr {
						if strings.EqualFold(a.Key, name) {
							add(a.Val)
							return
						}
					}
				}
			}
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				walk(c)
				if len(out) >= maxImages {
					return
				}
			}
		}
		walk(doc)
	}

	if len(out) < maxImages {
		for _, m := range reImgDataSrc.FindAllStringSubmatch(content, -1) {
			if len(m) > 1 {
				add(m[1])
			}
			if len(out) >= maxImages {
				break
			}
		}
	}

	return out
}

func isIgnoredArticleImageURL(src string) bool {
	lower := strings.ToLower(src)
	return strings.Contains(lower, "/pic_blank.gif") ||
		strings.Contains(lower, "res.wx.qq.com/mmbizappmsg") ||
		strings.HasPrefix(lower, "data:image")
}

func normalizeArticleImageURL(raw string) string {
	s := strings.TrimSpace(html.UnescapeString(decodeJSString(raw)))
	if strings.HasPrefix(s, "//") {
		s = "https:" + s
	}
	if strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://") {
		return s
	}
	return ""
}

// decodeJSString handles simple backslash escapes found in WeChat's var msg_title
// (e.g. \", \\, \n, 中).
func decodeJSString(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c != '\\' || i+1 >= len(s) {
			b.WriteByte(c)
			continue
		}
		nc := s[i+1]
		switch nc {
		case '"', '\\', '/':
			b.WriteByte(nc)
			i++
		case 'n':
			b.WriteByte('\n')
			i++
		case 't':
			b.WriteByte('\t')
			i++
		case 'r':
			b.WriteByte('\r')
			i++
		case 'u':
			if i+5 < len(s) {
				if code, err := strconv.ParseInt(s[i+2:i+6], 16, 32); err == nil {
					b.WriteRune(rune(code))
					i += 5
				} else {
					b.WriteByte(c)
				}
			} else {
				b.WriteByte(c)
			}
		case 'x':
			if i+3 < len(s) {
				if code, err := strconv.ParseInt(s[i+2:i+4], 16, 8); err == nil {
					b.WriteByte(byte(code))
					i += 3
				} else {
					b.WriteByte(c)
				}
			} else {
				b.WriteByte(c)
			}
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

func extractMeta(rawHTML, property string) string { return readPageMetaTags(rawHTML).get(property) }

// get 一个 <meta> 的 content（property、name、itemprop 都认，不分大小写）。
func (p pageMetaTags) get(property string) string {
	target := strings.ToLower(strings.TrimSpace(property))
	if target == "" {
		return ""
	}
	if v := metaContent(p.doc, target); v != "" {
		return v
	}
	rawHTML := p.raw

	re := regexp.MustCompile(`(?is)<meta\s+[^>]*(?:property|name|itemprop)\s*=\s*["']` + regexp.QuoteMeta(target) + `["'][^>]*content\s*=\s*["']([^"']*)["']`)
	if m := re.FindStringSubmatch(rawHTML); len(m) > 1 {
		return strings.TrimSpace(html.UnescapeString(m[1]))
	}
	// Try reversed order (content before property/name/itemprop).
	re2 := regexp.MustCompile(`(?is)<meta\s+[^>]*content\s*=\s*["']([^"']*)["'][^>]*(?:property|name|itemprop)\s*=\s*["']` + regexp.QuoteMeta(target) + `["']`)
	if m := re2.FindStringSubmatch(rawHTML); len(m) > 1 {
		return strings.TrimSpace(html.UnescapeString(m[1]))
	}
	return ""
}

func metaContent(doc *html.Node, target string) string {
	if doc == nil {
		return ""
	}
	var walk func(*html.Node) string
	walk = func(n *html.Node) string {
		if n.Type == html.ElementNode && strings.EqualFold(n.Data, "meta") {
			var content string
			matched := false
			for _, a := range n.Attr {
				key := strings.ToLower(a.Key)
				val := strings.TrimSpace(a.Val)
				switch key {
				case "content":
					content = val
				case "property", "name", "itemprop":
					if strings.EqualFold(val, target) {
						matched = true
					}
				}
			}
			if matched && content != "" {
				return strings.TrimSpace(html.UnescapeString(content))
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if v := walk(c); v != "" {
				return v
			}
		}
		return ""
	}
	return walk(doc)
}
