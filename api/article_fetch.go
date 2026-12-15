package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html"
)

func handleFetchArticleWithStore(store *rulePresetStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			URL       string `json:"url"`
			Account   string `json:"account"`
			AccountID string `json:"account_id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.URL == "" {
			writeError(w, 400, "url is required")
			return
		}

		validatedURL, err := parsePublicWebURL(req.URL)
		if err != nil {
			writeError(w, 400, "invalid or unsafe public URL")
			return
		}
		req.URL = validatedURL.String()

		// Preferred path: direct HTTP → structured Blocks. Preserves visual
		// signals (font-size, color, align, bold) so heading/caption/body
		// classification is deterministic, not inferred from a lossy MD
		// intermediate. See wechat_blocks.go.
		accountID := firstNonEmpty(req.AccountID, req.Account)
		// FoodTalks 网站文章走管理接口取正文（网站是前端渲染，抓网页拿不到），见 foodtalks_news_import.go。
		if news, handled, ferr := foodTalksNewsArticleBlocks(r.Context(), req.URL, articleBlockOptionsForAccount(store, accountID)); handled {
			if ferr != nil || len(news.Blocks) == 0 {
				log.Printf("handleFetchArticle foodtalks news failed for %s: err=%v blocks=%d", req.URL, ferr, len(news.Blocks))
				writeError(w, 502, "FoodTalks 文章读取失败，请稍后重试")
				return
			}
			news.Provenance = articleBlocksProvenance(news.SourceName, news.Blocks, false, "")
			writeJSON(w, 200, news)
			return
		}
		direct, derr := fetchDirectBlocksWithOptions(req.URL, articleBlockOptionsForAccount(store, accountID))
		blocks := direct.Blocks
		if derr == nil && len(blocks) > 0 {
			writeJSON(w, 200, articleBlocksResponse{Title: direct.Title, Blocks: blocks, Source: req.URL,
				SourceName: direct.SourceName, Byline: direct.Byline, OriginalSourceURL: direct.OriginalSourceURL,
				Provenance: articleBlocksProvenance(direct.SourceName, blocks, direct.DeclaredOriginal, direct.RepostedFrom)})
			return
		}
		// Do not hand attacker-controlled URLs to an external reader process:
		// its redirect/DNS behavior cannot share the Go transport's SSRF guard.
		log.Printf("handleFetchArticle failed for %s: direct=%v blocks=%d", req.URL, derr, len(blocks))
		if stub := (*weChatMessagePageError)(nil); errors.As(derr, &stub) {
			writeError(w, 422, stub.Error())
			return
		}
		if errors.Is(derr, errArticlePageTooLarge) {
			writeError(w, 502, derr.Error())
			return
		}
		if !isSafeWeChatArticleURL(req.URL) {
			jinaTitle, content, jerr := fetchArticleMarkdownViaJina(r.Context(), req.URL)
			if jerr == nil {
				writeJSON(w, 200, map[string]interface{}{"title": jinaTitle, "content": content, "source": req.URL})
				return
			}
			log.Printf("handleFetchArticle jina fallback failed for %s: %v", req.URL, jerr)
			writeError(w, 502, "文章抓取失败：这个网页没给出正文（网站可能开了反爬验证）。请在浏览器打开原文，把正文复制到飞书云文档，再点「@ 飞书云文档」导入")
			return
		}
		writeError(w, 502, "文章抓取失败，请稍后重试（公众号可能临时限流）")
	}
}

// directArticle 直抓公众号文章页解出来的内容和页面信息：SourceName 是公众号名（var nickname），
// Byline 是发布者填的结构化作者署名（meta author / var author，没署名就是空）；CoverURL/Digest 是公众号
// 原封面（msg_cdn_url / og:image）与摘要（msg_desc），网站发布直接沿用（2026-10-07 用户裁定）。
type directArticle struct {
	Title, SourceName, Byline, CanonicalURL, OriginalSourceURL, CoverURL, Digest string
	Blocks                                                                       []Block
	DeclaredOriginal                                                             bool   // 公众号标了「原创」
	RepostedFrom                                                                 string // 用公众号「转载」功能转的：原号名（OriginalSourceURL 是原号原文）
}

// fetchDirectBlocksWithOptions 传输失败或拿到空内容都退避重试：公众号间歇限流、偶尔回反爬中间页，
// 过一会儿再取几乎总能拿到。只有每次都是传输失败才返回 err；拿到页面但没正文返回空 Blocks、无 err。
func fetchDirectBlocksWithOptions(url string, opts articleBlockOptions) (directArticle, error) {
	opts = normalizeArticleBlockOptions(opts)
	// 3 attempts, exponential-ish backoff. WeChat 限流通常几百毫秒内恢复。
	backoffs := []time.Duration{0, 600 * time.Millisecond, 1500 * time.Millisecond}
	var transportErr error // 最后一次的传输错误；为 nil 表示最后一次拿到了页面但内容为空
	for i, wait := range backoffs {
		if wait > 0 {
			time.Sleep(wait)
		}
		bodyBytes, finalURL, ferr := fetchArticlePage(context.Background(), url, articleBodyPage)
		if errors.Is(ferr, errArticlePageTooLarge) {
			// 页面大小不会因重试改变，直接如实报告，别伪装成限流。
			return directArticle{}, ferr
		}
		if ferr != nil {
			transportErr = ferr
			log.Printf("fetchDirectBlocks attempt %d/%d transport error: %v", i+1, len(backoffs), ferr)
			continue
		}
		raw := string(bodyBytes)
		if stub := weChatMessagePage(url, raw); stub != nil {
			return directArticle{}, stub
		}
		t, bs, _ := extractArticleBlocksWithOptions(raw, opts)
		if len(bs) > 0 {
			nickname, by, msgSourceURL := extractWechatArticleMeta(raw)
			repostedFrom, repostURL := wechatRepostSource(raw)
			return directArticle{Title: t, Blocks: bs, SourceName: nickname, Byline: by, CanonicalURL: articleSourceURL(url, finalURL, raw),
				OriginalSourceURL: firstNonEmpty(repostURL, msgSourceURL), CoverURL: extractArticleCover(raw), Digest: extractArticleDigest(raw),
				DeclaredOriginal: wechatDeclaredOriginal(raw), RepostedFrom: repostedFrom}, nil
		}
		// 传输成功但无内容：可能是反爬中间页，重试一次可能拿到真正文。
		transportErr = nil
		log.Printf("fetchDirectBlocks attempt %d/%d: empty content (possible anti-scrape page)", i+1, len(backoffs))
	}
	// 全部尝试都没拿到内容：最后一次是传输失败则返回该 err；否则（拿到页面但空）
	// 返回空 blocks 无 err，让调用方决定是否走 Jina Reader（仅非公众号）。
	return directArticle{}, transportErr
}

func articleBlockOptionsForAccount(store *rulePresetStore, accountID string) articleBlockOptions {
	opts := defaultArticleBlockOptions()
	if store == nil {
		return opts
	}
	preset, err := store.activeForAccount(accountID)
	if err != nil {
		return opts
	}
	params, _ := preset.Behavior["params"].(map[string]any)
	opts.CaptionMaxChars = behaviorParamInt(params, "image_caption_max_chars", opts.CaptionMaxChars)
	opts.CaptionCenterMaxChars = behaviorParamInt(params, "image_caption_center_max_chars", opts.CaptionCenterMaxChars)
	opts.CaptionStrongMaxChars = behaviorParamInt(params, "image_caption_strong_max_chars", opts.CaptionStrongMaxChars)
	return normalizeArticleBlockOptions(opts)
}

func behaviorParamInt(params map[string]any, key string, fallback int) int {
	spec, _ := params[key].(map[string]any)
	if spec == nil {
		return fallback
	}
	raw, ok := spec["default"]
	if !ok || raw == nil {
		return fallback
	}
	switch v := raw.(type) {
	case float64:
		return int(v)
	case int:
		return v
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err == nil {
			return n
		}
	}
	return fallback
}

var articleFetchHTTPClient = newOutboundHTTPClient(20*time.Second, publicWebURLPolicy)

// 公众号文章页光内联脚本就约 4.8 MB（2026-10-10 实测），正文稍长整页就过 5 MB
// （hAjWhCtac9CLCgpeLx84-g 冰雪时光对话稿 5.9 MB）。正文抓取与「更多文章」元数据共用此上限。
const maxArticlePageBytes = 16 << 20

var errArticlePageTooLarge = fmt.Errorf("文章抓取失败：页面超过 %d MB", maxArticlePageBytes>>20)

const (
	desktopArticleUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
	wechatArticleUserAgent  = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.49"
)

func newArticleFetchRequest(ctx context.Context, rawURL string) (*http.Request, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, err
	}
	isWeChat := isSafeWeChatArticleURL(u.String())
	if isWeChat {
		query := u.Query()
		query.Del("poc_token")
		u.RawQuery = query.Encode()
		u.ForceQuery = false
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", desktopArticleUserAgent)
	if isWeChat {
		req.Header.Set("User-Agent", wechatArticleUserAgent)
	}
	return req, nil
}

// articlePageOptions 取文章页的两种用法。正文抓取自带 15 秒截止，报错写进任务；
// 「更多文章」、审核卡方图、Mote 标题这类只读页面信息的用调用方的截止时间、带 Accept，报错给编辑看。
type articlePageOptions struct {
	timeout    time.Duration
	accept     string
	statusText string // 非 200 时的报错格式
	readText   string // 读页面出错时的报错格式
}

var (
	articleBodyPage = articlePageOptions{timeout: 15 * time.Second, statusText: "HTTP %d", readText: "%w"}
	articleMetaPage = articlePageOptions{accept: "text/html,application/xhtml+xml", statusText: "upstream HTTP %d", readText: "read body: %w"}
)

// fetchArticlePage 经出站守卫取一张文章页，返回页面和跳转后的最终地址；页面超过上限报 errArticlePageTooLarge。
func fetchArticlePage(ctx context.Context, rawURL string, opts articlePageOptions) ([]byte, string, error) {
	if opts.timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, opts.timeout)
		defer cancel()
	}
	req, err := newArticleFetchRequest(ctx, rawURL)
	if err != nil {
		return nil, "", fmt.Errorf("build request: %w", err)
	}
	if opts.accept != "" {
		req.Header.Set("Accept", opts.accept)
	}
	resp, err := doOutboundRequest(articleFetchHTTPClient, req, publicWebURLPolicy)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	finalURL := resp.Request.URL.String()
	if resp.StatusCode != 200 {
		return nil, finalURL, fmt.Errorf(opts.statusText, resp.StatusCode)
	}
	body, err := readBoundedBody(resp.Body, maxArticlePageBytes)
	if errors.Is(err, errOutboundResponseTooLarge) {
		return nil, finalURL, errArticlePageTooLarge
	}
	if err != nil {
		return nil, finalURL, fmt.Errorf(opts.readText, err)
	}
	return body, finalURL, nil
}

var (
	reMsgCdnURL     = regexp.MustCompile(`var\s+msg_cdn_url\s*=\s*["']((?:[^"'\\]|\\.)*)["']`)
	reCdnURL11      = regexp.MustCompile(`var\s+cdn_url_1_1\s*=\s*["']((?:[^"'\\]|\\.)*)["']`)
	reMsgTitle      = regexp.MustCompile(`var\s+msg_title\s*=\s*["']((?:[^"'\\]|\\.)*)["']`)
	reTitleTag      = regexp.MustCompile(`(?i)<title[^>]*>([^<]+)</title>`)
	reImgDataSrc    = regexp.MustCompile(`(?is)<img\b[^>]+(?:data-src|data-original|data-url|src)\s*=\s*["']([^"']+)["']`)
	reCaptchaTarget = regexp.MustCompile(`target_url\s*:\s*["']((?:[^"'\\]|\\.)*)["']`)
)

// handleFetchArticleMeta fetches a WeChat (or generic) article URL and returns
// the title, cover image, and article body images for the "更多文章" card editor.
func handleFetchArticleMeta(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL string `json:"url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.URL == "" {
		writeError(w, 400, "url is required")
		return
	}
	req.URL = strings.Join(strings.Fields(req.URL), "")
	validatedURL, err := parsePublicWebURL(req.URL)
	if err != nil {
		writeError(w, 400, "invalid or unsafe public URL")
		return
	}
	req.URL = validatedURL.String()

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	page, finalURL, err := fetchArticlePage(ctx, req.URL, articleMetaPage)
	if err != nil {
		writeError(w, 502, "failed to fetch: "+err.Error())
		return
	}
	raw := string(page)

	title, cover := extractArticleMeta(raw)
	imageURLs := extractArticleImageURLs(raw)
	sourceURL := articleSourceURL(req.URL, finalURL, raw)
	if (title == "" && cover == "") || len(imageURLs) == 0 {
		if fallbackURL := weChatMetaFallbackURL(req.URL, finalURL, raw); fallbackURL != "" && fallbackURL != req.URL && fallbackURL != finalURL {
			if fallbackPage, fallbackFinalURL, fetchErr := fetchArticlePage(ctx, fallbackURL, articleMetaPage); fetchErr == nil {
				fallbackRaw := string(fallbackPage)
				fallbackTitle, fallbackCover := extractArticleMeta(fallbackRaw)
				fallbackImageURLs := extractArticleImageURLs(fallbackRaw)
				if fallbackTitle != "" || fallbackCover != "" || len(fallbackImageURLs) > 0 {
					if fallbackTitle != "" {
						title = fallbackTitle
					}
					if fallbackCover != "" {
						cover = fallbackCover
					}
					if len(fallbackImageURLs) > 0 {
						imageURLs = fallbackImageURLs
					}
					sourceURL = articleSourceURL(fallbackURL, fallbackFinalURL, fallbackRaw)
				}
			}
		}
	}
	title = strings.TrimSpace(title)
	if title == "" && cover == "" {
		writeError(w, 422, "未提取到标题或头图，请检查链接是否完整")
		return
	}

	writeJSON(w, 200, map[string]any{
		"title":      title,
		"cover_url":  cover,
		"source_url": sourceURL,
		"image_urls": imageURLs,
	})
}

func extractArticleMeta(raw string) (string, string) {
	cover := extractArticleCover(raw)

	// Title priority: msg_title → og:title → <title>
	title := ""
	if m := reMsgTitle.FindStringSubmatch(raw); len(m) > 1 {
		title = decodeJSString(m[1])
	}
	if title == "" {
		title = extractMeta(raw, "og:title")
	}
	if title == "" {
		if m := reTitleTag.FindStringSubmatch(raw); len(m) > 1 {
			title = strings.TrimSpace(html.UnescapeString(m[1]))
		}
	}
	return strings.TrimSpace(title), cover
}

func articleSourceURL(requestURL, finalURL, raw string) string {
	if v := extractMeta(raw, "og:url"); v != "" {
		return v
	}
	if v := extractWeChatCaptchaTargetURL(raw); v != "" {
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

// extractArticleCover accepts the common shapes seen in WeChat and generic
// article pages: JS vars, Open Graph/Twitter cards, and lazy-loaded images.
func extractArticleCover(raw string) string {
	if m := reMsgCdnURL.FindStringSubmatch(raw); len(m) > 1 {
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
		if cover := normalizeArticleImageURL(extractMeta(raw, key)); cover != "" {
			return cover
		}
	}
	return extractFirstArticleImageURL(raw)
}

func extractFirstArticleImageURL(raw string) string {
	doc, err := html.Parse(strings.NewReader(raw))
	if err == nil {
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

	if m := reImgDataSrc.FindStringSubmatch(raw); len(m) > 1 {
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
