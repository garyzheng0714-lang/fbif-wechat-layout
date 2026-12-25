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
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/plaintext"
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

		validatedURL, err := outbound.ParsePublicWebURL(req.URL)
		if err != nil {
			writeError(w, 400, "invalid or unsafe public URL")
			return
		}
		req.URL = validatedURL.String()

		imp := importArticleURL(r.Context(), liveArticleFetcher{}, req.URL,
			articleBlockOptionsForAccount(store, plaintext.FirstNonEmpty(req.AccountID, req.Account)))
		switch {
		case imp.Failure == articleImportOK && imp.FromReader:
			writeJSON(w, 200, map[string]interface{}{"title": imp.ReaderTitle, "content": imp.ReaderMarkdown, "source": req.URL})
			return
		case imp.Failure == articleImportOK:
			a := imp.Article
			writeJSON(w, 200, articleBlocksResponse{Title: a.Title, Blocks: a.Blocks, Source: req.URL,
				SourceName: a.SourceName, Byline: a.Byline, OriginalSourceURL: a.OriginalSourceURL,
				CoverURL: a.CoverURL, Digest: a.Digest, Provenance: a.provenance()})
			return
		case imp.Failure == articleImportFoodTalksFailed:
			log.Printf("handleFetchArticle foodtalks news failed for %s: err=%v blocks=%d", req.URL, imp.Err, len(imp.Article.Blocks))
			writeError(w, 502, "FoodTalks 文章读取失败，请稍后重试")
			return
		}
		log.Printf("handleFetchArticle failed for %s: direct=%v blocks=%d", req.URL, imp.Err, len(imp.Article.Blocks))
		switch imp.Failure {
		case articleImportMessagePage:
			var stub *weChatMessagePageError
			errors.As(imp.Err, &stub)
			writeError(w, 422, stub.Error())
		case articleImportPageTooLarge:
			writeError(w, 502, imp.Err.Error())
		case articleImportReaderFailed:
			log.Printf("handleFetchArticle jina fallback failed for %s: %v", req.URL, imp.ReaderErr)
			writeError(w, 502, "文章抓取失败：这个网页没给出正文（网站可能开了反爬验证）。请在浏览器打开原文，把正文复制到飞书云文档，再点「@ 飞书云文档」导入")
		default:
			writeError(w, 502, "文章抓取失败，请稍后重试（公众号可能临时限流）")
		}
	}
}

// articleFetcher 抓一个链接：直抓正文块（FoodTalks 文章走管理接口），和 Jina 阅读模式。单独成口子好在测试里换假的。
type articleFetcher interface {
	FetchArticle(ctx context.Context, url string, opts articleBlockOptions) (directArticle, error)
	FetchReader(ctx context.Context, url string) (title, markdown string, err error)
}

// liveArticleFetcher 生产用：直抓（最多 3 次）+ Jina 阅读模式；FoodTalks 文章链接走管理接口取正文（foodtalks_news_import.go）。
type liveArticleFetcher struct{}

func (liveArticleFetcher) FetchArticle(ctx context.Context, url string, opts articleBlockOptions) (directArticle, error) {
	if news, handled, err := foodTalksNewsArticleBlocks(ctx, url, opts); handled {
		return directArticle{Title: news.Title, Blocks: news.Blocks, SourceName: news.SourceName, Byline: news.Byline}, err
	}
	return fetchDirectBlocksWithOptions(url, opts)
}

func (liveArticleFetcher) FetchReader(ctx context.Context, url string) (string, string, error) {
	return fetchArticleMarkdownViaJina(ctx, url)
}

// articleImportFailure 一个链接没导成的原因。网页导入（/api/fetch-article）和排版接口共用 importArticleURL，
// 各自只把它翻成自己的回答：网页按 HTTP 状态和提示语，接口按错误码。
type articleImportFailure int

const (
	articleImportOK              articleImportFailure = iota
	articleImportFoodTalksFailed                      // FoodTalks 文章读不到或没正文；不退到阅读模式（前端渲染的页面读出来是导航和页脚）
	articleImportMessagePage                          // 公众号提示页（参数错误、文章被删），Err 是 *weChatMessagePageError
	articleImportPageTooLarge                         // 页面超过上限，重试也一样
	articleImportWechatNoBody                         // 公众号文章：每次都是传输失败（Err 非空），或拿到页面没正文（验证页，Err 为空）
	articleImportReaderFailed                         // 普通网页直抓没块（Err 是直抓的错，可能为空），阅读模式也没读出来（ReaderErr）
)

// articleURLImport 一个链接导进来的结果：有块给 Article；普通网页没块退到阅读模式（FromReader）；没成看 Failure。
type articleURLImport struct {
	Article                     directArticle
	FromReader                  bool
	ReaderTitle, ReaderMarkdown string
	Failure                     articleImportFailure
	Err, ReaderErr              error
}

// importArticleURL 有块就交块；FoodTalks 读不到就报错；公众号没块说提示页、验证页或限流；普通网页没块退到 Jina 阅读模式。
// 不把调用方的网址交给阅读服务以外的进程：它的跳转和 DNS 不走 Go 这边的 SSRF 防护；Jina 走自己的出口代理。
func importArticleURL(ctx context.Context, f articleFetcher, url string, opts articleBlockOptions) articleURLImport {
	article, err := f.FetchArticle(ctx, url, opts)
	imp := articleURLImport{Article: article, Err: err}
	switch {
	case err == nil && len(article.Blocks) > 0:
		return imp
	case isFoodTalksNewsURL(url):
		imp.Failure = articleImportFoodTalksFailed
	case errors.As(err, new(*weChatMessagePageError)):
		imp.Failure = articleImportMessagePage
	case errors.Is(err, errArticlePageTooLarge):
		imp.Failure = articleImportPageTooLarge
	case isSafeWeChatArticleURL(url):
		imp.Failure = articleImportWechatNoBody
	default:
		imp.ReaderTitle, imp.ReaderMarkdown, imp.ReaderErr = f.FetchReader(ctx, url)
		if imp.ReaderErr != nil {
			imp.Failure = articleImportReaderFailed
		} else {
			imp.FromReader = true
		}
	}
	return imp
}

func isFoodTalksNewsURL(url string) bool {
	_, ok := foodTalksNewsIDFromURL(url)
	return ok
}

// provenance 原创还是转载：和发布流程同一个判定，网页导入和排版接口都照它写开头署名和文末声明。
func (a directArticle) provenance() *articleProvenance {
	return articleBlocksProvenance(a.SourceName, a.Blocks, a.DeclaredOriginal, a.RepostedFrom)
}

// directArticle 直抓公众号文章页解出来的内容和页面信息：SourceName 是公众号名（var nickname），
// Byline 是发布者填的结构化作者署名（meta author / var author，没署名就是空）；CoverURL/Digest 是公众号
// 原封面（msg_cdn_url / og:image）与摘要（msg_desc），网站发布直接沿用（2026-10-07 用户裁定）。
type directArticle struct {
	articlePage                                                                  bool // 仅供群内发稿校验，不进转换结果
	Title, SourceName, Byline, CanonicalURL, OriginalSourceURL, CoverURL, Digest string
	Blocks                                                                       []Block
	DeclaredOriginal                                                             bool   // 公众号标了「原创」
	RepostedFrom                                                                 string // 用公众号「转载」功能转的：原号名（OriginalSourceURL 是原号原文）
}

// articleFetchBackoffs 传输失败或空页面时的退避等待（生产默认 0 / 600ms / 1500ms，单测进程在 TestMain 置零避免空等）。
var articleFetchBackoffs = []time.Duration{0, 600 * time.Millisecond, 1500 * time.Millisecond}

// fetchDirectBlocksWithOptions 传输失败或拿到空内容都退避重试：公众号间歇限流、偶尔回反爬中间页，
// 过一会儿再取几乎总能拿到。只有每次都是传输失败才返回 err；拿到页面但没正文返回空 Blocks、无 err。
func fetchDirectBlocksWithOptions(url string, opts articleBlockOptions) (directArticle, error) {
	// 3 attempts, exponential-ish backoff. WeChat 限流通常几百毫秒内恢复。
	backoffs := articleFetchBackoffs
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
		page := parseWechatPage(string(bodyBytes), wechatPageOptions{URL: url, Blocks: opts})
		if page.Stub != nil {
			return directArticle{}, page.Stub
		}
		if len(page.Blocks) > 0 {
			_, verifiedURL := groupArticleURL(finalURL)
			return directArticle{Title: page.Title, Blocks: page.Blocks, SourceName: page.SourceName, Byline: page.Byline, articlePage: verifiedURL && page.ArticlePage(),
				CanonicalURL: page.CanonicalURL(url, finalURL), OriginalSourceURL: page.OriginalSourceURL(), CoverURL: page.CoverURL,
				Digest: page.Digest, DeclaredOriginal: page.DeclaredOriginal, RepostedFrom: page.RepostedFrom}, nil
		}
		// 传输成功但无内容：可能是反爬中间页，重试一次可能拿到真正文。
		transportErr = nil
		log.Printf("fetchDirectBlocks attempt %d/%d: empty content (possible anti-scrape page)", i+1, len(backoffs))
	}
	// 全部尝试都没拿到内容：最后一次是传输失败则返回该 err；否则（拿到页面但空）
	// 返回空 blocks 无 err，让调用方决定是否走 Jina Reader（仅非公众号）。
	return directArticle{}, transportErr
}

var articleFetchHTTPClient = outbound.NewClient(20*time.Second, outbound.PublicWebURLPolicy)

var errArticlePageTooLarge = fmt.Errorf("文章抓取失败：页面超过 %d MB", outbound.MaxPageBytes>>20)

const (
	desktopArticleUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
	wechatArticleUserAgent  = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 MicroMessenger/8.0.49"
)

var (
	groupArticlePart   = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	groupArticleBiz    = regexp.MustCompile(`^[A-Za-z0-9_+/=-]+$`)
	groupArticleNumber = regexp.MustCompile(`^[1-9][0-9]{0,19}$`)
)

// 群消息要展示为卡片链接。只保留本篇标识和微信签名，不把分享人的跟踪参数带进卡和任务。
func groupArticleURL(raw string) (string, bool) {
	key, err := normalizeSiteSourceKey(raw)
	if err != nil {
		return "", false
	}
	u, err := url.Parse(raw)
	if err != nil || u.RawPath != "" || !strings.EqualFold(u.Host, "mp.weixin.qq.com") {
		return "", false
	}
	canonical := strings.TrimPrefix(key, "site:")
	if publishSourceKeyIsShort(key) {
		return canonical, groupArticlePart.MatchString(strings.TrimPrefix(canonical, "https://mp.weixin.qq.com/s/"))
	}
	q, err := url.ParseQuery(u.RawQuery)
	if err != nil || len(q["__biz"]) != 1 || len(q["mid"]) != 1 || len(q["idx"]) != 1 ||
		!groupArticleBiz.MatchString(q.Get("__biz")) || !groupArticleNumber.MatchString(q.Get("mid")) || !groupArticleNumber.MatchString(q.Get("idx")) {
		return "", false
	}
	for k := range q {
		switch k {
		case "__biz", "mid", "idx":
		case "sn", "chksm":
			if len(q[k]) != 1 || !groupArticlePart.MatchString(q.Get(k)) {
				return "", false
			}
		default:
			q.Del(k)
		}
	}
	return "https://mp.weixin.qq.com/s?" + q.Encode(), true
}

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
	resp, err := outbound.Do(articleFetchHTTPClient, req, outbound.PublicWebURLPolicy)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	finalURL := resp.Request.URL.String()
	if resp.StatusCode != 200 {
		return nil, finalURL, fmt.Errorf(opts.statusText, resp.StatusCode)
	}
	body, err := outbound.ReadBounded(resp.Body, outbound.MaxPageBytes)
	if errors.Is(err, outbound.ErrResponseTooLarge) {
		return nil, finalURL, errArticlePageTooLarge
	}
	if err != nil {
		return nil, finalURL, fmt.Errorf(opts.readText, err)
	}
	return body, finalURL, nil
}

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
	validatedURL, err := outbound.ParsePublicWebURL(req.URL)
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

	tags := readPageMetaTags(raw)
	title, cover := tags.CardTitle(), tags.Cover()
	imageURLs := extractArticleImageURLs(raw)
	sourceURL := tags.SourceURL(req.URL, finalURL)
	if (title == "" && cover == "") || len(imageURLs) == 0 {
		if fallbackURL := weChatMetaFallbackURL(req.URL, finalURL, raw); fallbackURL != "" && fallbackURL != req.URL && fallbackURL != finalURL {
			if fallbackPage, fallbackFinalURL, fetchErr := fetchArticlePage(ctx, fallbackURL, articleMetaPage); fetchErr == nil {
				fallbackRaw := string(fallbackPage)
				fallbackTags := readPageMetaTags(fallbackRaw)
				fallbackTitle, fallbackCover := fallbackTags.CardTitle(), fallbackTags.Cover()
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
					sourceURL = fallbackTags.SourceURL(fallbackURL, fallbackFinalURL)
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
