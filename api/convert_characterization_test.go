package main

// 抓链接和转换的各条路今天给出的结果（2026-12 整理转换代码前先钉住）：公开样稿（testdata/heading-exam、
// testdata/wechat、testdata/foodtalks-mp）加几张只为走到页面变量各条分支的假页面，每个调用方的输出都记进
// testdata/convert-characterization.json：转换的角色判定、页面信息、/api/fetch-article 回答、排版接口准备好交给
// 排版程序的载体、/api/html-to-blocks 回答、排版接口和智能体入口怎么认输入。整理只许搬代码，结果一变就失败；
// 看过确认后 GOLDEN_UPDATE=1 go test -run TestConvertCharacterization . 重写。CHAR_DUMP=<目录> 把每项全文写出来方便比。

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

const convertCharacterizationPath = "testdata/convert-characterization.json"

// convertSyntheticPages 只为走到页面变量的各条分支：真样稿去掉了页面脚本，这些变量只有假页面里有。
var convertSyntheticPages = map[string]string{
	"meta-full": `<html><head><title>标签里的标题</title>
<meta property="og:title" content="OG 标题 &amp; 副题">
<meta property="og:url" content="https://mp.weixin.qq.com/s/canonical">
<meta property="og:description" content="og 摘要">
<meta name="author" content="作者甲">
<script>
var nickname = htmlDecode("FBIF食品饮料创新");
var author = "作者乙";
var msg_source_url = 'https://example.com/a?x=1\x26amp;y=2';
var msg_desc = htmlDecode("公众号摘要\x26amp;第二句 \u4e2d \x3c");
var _copyright_stat = "1";
var msg_cdn_url = "https://mmbiz.qpic.cn/cover/0?wx_fmt=jpeg\x26amp;a=1";
var cdn_url_1_1 = "//mmbiz.qpic.cn/square/0?wx_fmt=jpeg";
var msg_title = 'JS 标题 \"引号\" \u4e2d \/ \r 尾';
</script></head><body>
<div class="rich_media_content" id="js_content">
<p style="text-align:center"><img data-src="https://mmbiz.qpic.cn/a.jpg" src="data:image/png;base64,AAA"></p>
<p style="text-align:center"><span style="font-size:12px;color:#888888">图片来源：某机构</span></p>
<p><strong><span style="font-size:18px">一、第一部分</span></strong></p>
<p>正文第一段，写得足够长一些，好让它像正文。正文第一段，写得足够长一些。</p>
<p>正文第二段，<strong>加粗的话</strong>还有普通的话。</p>
<p><img data-original="https://mmbiz.qpic.cn/b.png"></p>
<p><img src="https://res.wx.qq.com/mmbizappmsg/zh_CN/htmledition/images/icon.png"></p>
<p><img src="https://mmbiz.qpic.cn/pic_blank.gif"></p>
<p><img data-url="//mmbiz.qpic.cn/c.gif"></p>
</div></body></html>`,
	"repost-info": `<html><head><title>转载稿</title></head><body><script>
var _copyright_stat = "2";
var nickname = htmlDecode("自家号");
window.cgiData = { copyright_info: { copyright_stat: '2', platform: '轻食\x26amp;online', reprint_url: 'https://mp.weixin.qq.com/s/orig\x26amp;x=1', other: 'y' } };
var msg_source_url = "https://example.com/source";
</script>
<div class="original_primary_nickname">卡片上的号</div>
<div id="js_content"><p>本文为转载文章，正文第一段写得足够长一些。</p><p>正文第二段。</p></div></body></html>`,
	"repost-card-only": `<html><head><title>只有卡片</title></head><body><script>var _copyright_stat = "2";</script>
<div class="original_primary_nickname">卡片&amp;号</div>
<div id="js_content"><p>只有卡片的转载稿，正文第一段写得足够长一些。</p></div></body></html>`,
	"digest-long": `<html><head><title>长摘要</title>
<meta name="description" content="短的描述">
<script>var msg_desc = htmlDecode("` + strings.Repeat("很长的摘要", 30) + `");</script></head>
<body><div id="js_content"><p>正文一段，写得足够长一些。</p></div></body></html>`,
	"digest-newline": `<html><head><TITLE>大写标题标签</TITLE>
<script>var msg_desc = htmlDecode("第一行\n第二行");</script></head>
<body><div id="js_content"><p>正文一段，写得足够长一些。</p></div></body></html>`,
	"escapes": `<html><head><title>转义</title><script>
var msg_title = "高位\xe4\xb8\xad 低位\x26 坏\xZZ 坏\uZZZZ 反斜杠\\ 回车\r";
var msg_desc = htmlDecode("回车\r 斜杠\/ 高位\xe4\xb8\xad \u4e2d");
var msg_source_url = 'https://example.com/\u4e2d?a=1\x26amp;b=2';
var msg_cdn_url = 'https://mmbiz.qpic.cn/\xe4.jpg';
</script></head><body><div id="js_content"><p>正文一段，写得足够长一些。</p></div></body></html>`,
	"message-stub": `<html><head><title>微信公众平台</title></head><body>
<div class="weui-msg"><div class="weui-msg__title warn">参数错误</div></div></body></html>`,
	"captcha": `<html><head><title>环境异常</title><script>
var cgiData = { target_url : 'https://mp.weixin.qq.com/s?__biz=MzA\x26amp;mid=1\x26amp;idx=1\x26amp;sn=abc\x26amp;poc_token=zz' };
</script></head><body><p>完成验证后即可继续访问</p></body></html>`,
	"generic-web": `<html><head><TITLE>Generic &amp; Page</TITLE>
<meta name="twitter:image" content="https://cdn.example.com/tw.jpg">
<meta name="description" content="Generic description.">
</head><body><article><h1>Generic &amp; Page</h1>
<p>First paragraph of a generic web article, long enough to count as body text here.</p>
<p><img src="https://cdn.example.com/body.jpg" alt=""></p>
<p>Second paragraph.</p></article></body></html>`,
}

type convertPageRecord struct {
	BlocksTitle      string   `json:"blocks_title"`
	BlocksAuthor     string   `json:"blocks_author"`
	BlockCount       int      `json:"block_count"`
	BlocksSHA        string   `json:"blocks_sha256"`
	Decisions        []string `json:"role_decisions"`
	Nickname         string   `json:"nickname"`
	Byline           string   `json:"byline"`
	MsgSourceURL     string   `json:"msg_source_url"`
	RepostedFrom     string   `json:"reposted_from"`
	RepostURL        string   `json:"repost_url"`
	DeclaredOriginal bool     `json:"declared_original"`
	Digest           string   `json:"digest"`
	Cover            string   `json:"cover"`
	SquareCover      string   `json:"square_cover"`
	MetaTitle        string   `json:"meta_title"`
	MetaCover        string   `json:"meta_cover"`
	ImageURLs        []string `json:"image_urls"`
	SourceURL        string   `json:"source_url"`
	FallbackURL      string   `json:"fallback_url"`
	OGTitle          string   `json:"og_title"`
	OGURL            string   `json:"og_url"`
	Description      string   `json:"description"`
	JsContentSHA     string   `json:"js_content_sha256"`
	MessagePage      string   `json:"message_page"`
	HTMLToBlocks     string   `json:"html_to_blocks"`
}

type convertFetchRecord struct {
	URL          string `json:"url"`
	FetchStatus  int    `json:"fetch_article_status"`
	FetchBody    string `json:"fetch_article_body"`
	PrepareError string `json:"prepare_error,omitempty"`
	PrepareInput string `json:"prepare_input,omitempty"`
	PrepareView  string `json:"prepare_view,omitempty"`
	PrepareWarn  string `json:"prepare_warnings,omitempty"`
	DirectError  string `json:"direct_error,omitempty"`
	DirectFields string `json:"direct_fields,omitempty"`
}

type convertCharacterization struct {
	Pages     map[string]convertPageRecord  `json:"pages"`
	Fetches   map[string]convertFetchRecord `json:"fetches"`
	HTMLInput map[string]string             `json:"layout_html_input"`
	APIInputs map[string]string             `json:"layout_api_inputs"`
	MCPInputs map[string]string             `json:"mcp_inputs"`
	dumpDir   string
}

func convertSHA(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:8])
}

func (c *convertCharacterization) digest(t *testing.T, name, full string) string {
	t.Helper()
	if c.dumpDir != "" {
		path := filepath.Join(c.dumpDir, strings.NewReplacer("/", "_", " ", "_").Replace(name))
		if err := os.WriteFile(path, []byte(full), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if len(full) <= 600 {
		return full
	}
	return fmt.Sprintf("sha256:%s len=%d", convertSHA(full), len(full))
}

func convertJSON(v any) string {
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return strings.TrimSpace(out.String())
}

func convertPages(t *testing.T) map[string]string {
	t.Helper()
	pages := map[string]string{}
	gz, _ := filepath.Glob(filepath.Join(headingExamDir, "*.html.gz"))
	for _, path := range gz {
		pages["heading-exam/"+strings.TrimSuffix(filepath.Base(path), ".html.gz")] = readHeadingExamPage(t, path)
	}
	plain, _ := filepath.Glob(filepath.Join("testdata", "wechat", "*.html"))
	for _, path := range plain {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		pages["wechat/"+strings.TrimSuffix(filepath.Base(path), ".html")] = string(raw)
	}
	for _, id := range foodTalksMpSampleIDs {
		pages["foodtalks-mp/"+id] = loadFoodTalksMpSample(t, id).Content
	}
	for name, raw := range convertSyntheticPages {
		pages["synthetic/"+name] = raw
	}
	return pages
}

func (c *convertCharacterization) page(t *testing.T, name, raw string) convertPageRecord {
	t.Helper()
	title, blocks, author := extractArticleBlocks(raw)
	decisions := articleRoleDecisions(raw, defaultArticleBlockOptions())
	var rec convertPageRecord
	rec.BlocksTitle, rec.BlocksAuthor, rec.BlockCount = title, author, len(blocks)
	rec.BlocksSHA = c.digest(t, name+".blocks.json", convertJSON(blocks))
	for _, d := range decisions {
		rec.Decisions = append(rec.Decisions, fmt.Sprintf("%d %s %s %s m%d s%d p%d", d.Index, d.Role, d.Group, d.Reason, d.MediaID, d.CaptionScope, d.CaptionProof))
	}
	rec.Nickname, rec.Byline, rec.MsgSourceURL = extractWechatArticleMeta(raw)
	rec.RepostedFrom, rec.RepostURL = wechatRepostSource(raw)
	rec.DeclaredOriginal = wechatDeclaredOriginal(raw)
	rec.Digest = extractArticleDigest(raw)
	rec.Cover = readPageMetaTags(raw).Cover()
	rec.SquareCover = extractWechatSquareCover(raw)
	rec.MetaTitle, rec.MetaCover = extractArticleMeta(raw)
	rec.ImageURLs = extractArticleImageURLs(raw)
	rec.SourceURL = readPageMetaTags(raw).SourceURL("https://mp.weixin.qq.com/s/request", "https://mp.weixin.qq.com/s/final")
	rec.FallbackURL = weChatMetaFallbackURL("https://mp.weixin.qq.com/s/request", "", raw)
	rec.OGTitle, rec.OGURL, rec.Description = extractMeta(raw, "og:title"), extractMeta(raw, "og:url"), extractMeta(raw, "description")
	rec.JsContentSHA = convertSHA(extractJsContent(raw))
	if stub := weChatMessagePage("https://mp.weixin.qq.com/s/request", raw); stub != nil {
		rec.MessagePage = stub.Error()
	}
	body, _ := json.Marshal(map[string]string{"html": raw})
	w := httptest.NewRecorder()
	handleHTMLToBlocks(w, httptest.NewRequest(http.MethodPost, "/api/html-to-blocks", bytes.NewReader(body)))
	rec.HTMLToBlocks = fmt.Sprintf("%d ", w.Code) + c.digest(t, name+".html-to-blocks.json", w.Body.String())
	return rec
}

// convertPageServer 按网址回样稿页面；Jina 阅读模式回固定的一段或失败。
type convertPageServer struct {
	pages map[string]string
	jina  map[string]string
}

func (s *convertPageServer) RoundTrip(req *http.Request) (*http.Response, error) {
	if strings.HasPrefix(req.URL.String(), jinaReaderBase) {
		target := strings.TrimPrefix(req.URL.String(), jinaReaderBase)
		body, ok := s.jina[target]
		if !ok {
			return &http.Response{StatusCode: 451, Body: io.NopCloser(strings.NewReader("blocked")), Request: req}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	}
	raw, ok := s.pages[req.URL.String()]
	if !ok {
		return nil, errors.New("connection refused")
	}
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": []string{"text/html; charset=utf-8"}},
		Body: io.NopCloser(strings.NewReader(raw)), Request: req}, nil
}

func (c *convertCharacterization) fetch(t *testing.T, name, url string) convertFetchRecord {
	t.Helper()
	rec := convertFetchRecord{URL: url}
	w := httptest.NewRecorder()
	body, _ := json.Marshal(map[string]string{"url": url})
	handleFetchArticleWithStore(nil)(w, httptest.NewRequest(http.MethodPost, "/api/fetch-article", bytes.NewReader(body)))
	rec.FetchStatus = w.Code
	rec.FetchBody = c.digest(t, name+".fetch-article.json", w.Body.String())

	base, lerr := layoutRequestBase("ft-default", "", nil)
	if lerr != nil {
		t.Fatal(lerr)
	}
	req, lerr := layoutRequestForURL(base, url)
	if lerr != nil {
		rec.PrepareError = string(lerr.Code)
		return rec
	}
	api := &layoutAPI{fetcher: liveArticleFetcher{}}
	prepared, lerr := api.prepare(context.Background(), &layoutOperation{}, req)
	if lerr != nil {
		rec.PrepareError = fmt.Sprintf("%s %s", lerr.Code, lerr.Error())
	} else {
		rec.PrepareInput = c.digest(t, name+".prepare.json", convertJSON(prepared.Input))
		rec.PrepareView = convertJSON(prepared.View)
		rec.PrepareWarn = convertJSON(prepared.Warnings)
	}
	direct, err := fetchDirectBlocksWithOptions(url, defaultArticleBlockOptions())
	if err != nil {
		rec.DirectError = err.Error()
	}
	direct.Blocks = nil
	rec.DirectFields = convertJSON(direct)
	return rec
}

func convertLayoutAPIInput(body string) string {
	r := httptest.NewRequest(http.MethodPost, "/api/layout/v1/render", strings.NewReader(body))
	req, lerr := parseLayoutJSONRequest(httptest.NewRecorder(), r)
	if lerr != nil {
		return fmt.Sprintf("error %s %s", lerr.Code, lerr.message())
	}
	return fmt.Sprintf("%s url=%q body=%q title=%q wait=%s", req.Kind, req.URL, req.Body, req.Title, req.Wait)
}

func convertMCPInput(in agentLayoutInput) string {
	h := &agentHub{now: func() time.Time { return time.Unix(0, 0) }, uploads: map[string]*agentUpload{}}
	req, rec, err := h.parseLayoutInput("person", in)
	if err != nil {
		return "error " + err.Error()
	}
	return fmt.Sprintf("%s url=%q body=%q file=%q | record %s url=%q text=%q file=%q", req.Kind, req.URL, req.Body, req.FileName,
		rec.Kind, rec.URL, rec.Text, rec.FileName)
}

func TestConvertCharacterization(t *testing.T) {
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	c := &convertCharacterization{
		Pages: map[string]convertPageRecord{}, Fetches: map[string]convertFetchRecord{},
		HTMLInput: map[string]string{}, APIInputs: map[string]string{}, MCPInputs: map[string]string{},
		dumpDir: os.Getenv("CHAR_DUMP"),
	}
	if c.dumpDir != "" {
		if err := os.MkdirAll(c.dumpDir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	pages := convertPages(t)
	names := make([]string, 0, len(pages))
	for name := range pages {
		names = append(names, name)
	}
	sort.Strings(names)
	var pageMu sync.Mutex
	var pageWG sync.WaitGroup
	for _, name := range names {
		pageWG.Add(1)
		go func(name string) {
			defer pageWG.Done()
			rec := c.page(t, name, pages[name])
			pageMu.Lock()
			c.Pages[name] = rec
			pageMu.Unlock()
		}(name)
	}
	pageWG.Wait()

	// 抓链接：公众号链接回样稿、普通网页回假页面，FoodTalks 文章走管理接口。
	server := &convertPageServer{pages: map[string]string{}, jina: map[string]string{
		"https://www.example.com/reader-ok": "Title: 阅读模式标题\n\nURL Source: https://www.example.com/reader-ok\n\nMarkdown Content:\n" +
			strings.Repeat("阅读模式读出来的正文，足够长。", 12),
	}}
	fetchURLs := map[string]string{}
	for _, name := range []string{"heading-exam/115", "heading-exam/151", "wechat/tea-history-63305", "synthetic/meta-full",
		"synthetic/repost-info", "synthetic/escapes", "synthetic/message-stub"} {
		url := "https://mp.weixin.qq.com/s/" + strings.NewReplacer("/", "-").Replace(name)
		server.pages[url] = pages[name]
		fetchURLs[name] = url
	}
	server.pages["https://www.example.com/generic"] = pages["synthetic/generic-web"]
	fetchURLs["web/generic"] = "https://www.example.com/generic"
	server.pages["https://www.example.com/reader-ok"] = "<html><body><script>x</script></body></html>"
	fetchURLs["web/reader-ok"] = "https://www.example.com/reader-ok"
	server.pages["https://www.example.com/reader-fails"] = "<html><body></body></html>"
	fetchURLs["web/reader-fails"] = "https://www.example.com/reader-fails"
	fetchURLs["web/unreachable"] = "https://www.example.com/unreachable"
	server.pages["https://mp.weixin.qq.com/s/empty"] = "<html><body></body></html>"
	fetchURLs["wechat/empty"] = "https://mp.weixin.qq.com/s/empty"
	fetchURLs["wechat/unreachable"] = "https://mp.weixin.qq.com/s/unreachable"
	fetchURLs["foodtalks/63296"] = "https://www.foodtalks.cn/news/63296"
	fetchURLs["foodtalks/missing"] = "https://www.foodtalks.cn/news/1"
	stubFoodTalksNews(t, func(_ context.Context, id int64) (foodtalks.NewsDetail, error) {
		if id == 63296 {
			return loadFoodTalksMpSample(t, "63296"), nil
		}
		return foodtalks.NewsDetail{}, errors.New("not found")
	})
	prevClient, prevJina := articleFetchHTTPClient, jinaReaderHTTPClient
	articleFetchHTTPClient = &http.Client{Transport: server}
	jinaReaderHTTPClient = &http.Client{Transport: server}
	t.Cleanup(func() { articleFetchHTTPClient, jinaReaderHTTPClient = prevClient, prevJina })
	// 没正文、连不上的链接要等满三次退避，各链接并行跑。
	var mu sync.Mutex
	var wg sync.WaitGroup
	for name, url := range fetchURLs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := c.fetch(t, name, url)
			mu.Lock()
			c.Fetches[name] = rec
			mu.Unlock()
		}()
	}
	wg.Wait()

	// 排版接口交 HTML：和 /api/html-to-blocks 同一套切块，另带页面信息。
	api := &layoutAPI{}
	for _, name := range []string{"heading-exam/115", "synthetic/meta-full", "synthetic/generic-web"} {
		base, _ := layoutRequestBase("wowfood", "", nil)
		base.Kind, base.Body = layoutInputHTML, pages[name]
		prepared, lerr := api.prepare(context.Background(), &layoutOperation{}, base)
		if lerr != nil {
			c.HTMLInput[name] = "error " + string(lerr.Code)
			continue
		}
		c.HTMLInput[name] = c.digest(t, name+".prepare-html.json", convertJSON(prepared.Input)) + " view=" + convertJSON(prepared.View)
	}

	for name, body := range map[string]string{
		"url-wechat":     `{"account":"ft-default","url":"  https://mp.weixin.qq.com/s/abc  "}`,
		"url-web":        `{"account":"fbif","url":"https://www.example.com/a","repost":true,"wait_seconds":0}`,
		"url-feishu":     `{"account":"fbif","url":"https://xxx.feishu.cn/docx/AbCdEfGhIjKlMnOpQrStUvWxYz"}`,
		"url-feishu-bad": `{"account":"fbif","url":"https://xxx.feishu.cn/sheets/AbCdEfGh"}`,
		"url-bad":        `{"account":"fbif","url":"ftp://x"}`,
		"html":           `{"account":"wowfood","html":"<p>x</p>","title":"  标题  "}`,
		"markdown":       `{"account":"ft-series","markdown":"# 标题"}`,
		"text":           `{"account":"foodtalks-series","text":"文字"}`,
		"blank-url":      `{"account":"fbif","url":"   "}`,
		"two":            `{"account":"fbif","url":"https://a.com","text":"x"}`,
		"three":          `{"account":"fbif","html":"<p>x</p>","markdown":"x","text":"x"}`,
		"none":           `{"account":"fbif"}`,
		"unknown-field":  `{"account":"fbif","file":"x"}`,
		"bad-account":    `{"account":"nope","text":"x"}`,
		"bad-wait":       `{"account":"fbif","text":"x","wait_seconds":101}`,
		"two-objects":    `{"account":"fbif","text":"x"}{}`,
		"not-json":       `nope`,
	} {
		c.APIInputs[name] = convertLayoutAPIInput(body)
	}

	for name, in := range map[string]agentLayoutInput{
		"url":           {Account: "ft-default", URL: " https://mp.weixin.qq.com/s/abc "},
		"text-is-url":   {Account: "ft-default", Text: "  HTTPS://www.example.com/a  "},
		"text-two-urls": {Account: "ft-default", Text: "https://a.com https://b.com"},
		"text":          {Account: "fbif", Text: "一段文字"},
		"markdown":      {Account: "fbif", Markdown: "# 标题", Title: "a/b:c*?"},
		"markdown-bare": {Account: "fbif", Markdown: "正文"},
		"feishu":        {Account: "fbif", URL: "https://xxx.feishu.cn/wiki/AbCdEfGhIjKlMnOpQrStUvWxYz"},
		"two":           {Account: "fbif", URL: "https://a.com", Markdown: "x"},
		"none":          {Account: "fbif"},
		"blank":         {Account: "fbif", Text: "   "},
		"bad-account":   {Account: "nope", Text: "x"},
		"bad-url":       {Account: "fbif", URL: "ftp://x"},
		"upload-gone":   {Account: "fbif", UploadID: "up_missing"},
	} {
		c.MCPInputs[name] = convertMCPInput(in)
	}

	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(c); err != nil {
		t.Fatal(err)
	}
	if os.Getenv("GOLDEN_UPDATE") != "" {
		if err := os.WriteFile(convertCharacterizationPath, out.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	recorded, err := os.ReadFile(convertCharacterizationPath)
	if err != nil {
		t.Fatalf("没有 %s：GOLDEN_UPDATE=1 go test -run TestConvertCharacterization . 生成", convertCharacterizationPath)
	}
	if !bytes.Equal(recorded, out.Bytes()) {
		var before convertCharacterization
		_ = json.Unmarshal(recorded, &before)
		t.Errorf("抓链接、转换的结果变了：\n%s", convertCharacterizationDiff(before, *c))
	}
}

func convertMapKeys[V any](a, b map[string]V) []string {
	all := map[string]bool{}
	for k := range a {
		all[k] = true
	}
	for k := range b {
		all[k] = true
	}
	out := make([]string, 0, len(all))
	for k := range all {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func convertCharacterizationDiff(before, now convertCharacterization) string {
	var b strings.Builder
	line := func(section, key string, was, is any) {
		if w, i := convertJSON(was), convertJSON(is); w != i {
			fmt.Fprintf(&b, "%s %s\n  原来 %s\n  现在 %s\n", section, key, w, i)
		}
	}
	for _, k := range convertMapKeys(before.Pages, now.Pages) {
		line("page", k, before.Pages[k], now.Pages[k])
	}
	for _, k := range convertMapKeys(before.Fetches, now.Fetches) {
		line("fetch", k, before.Fetches[k], now.Fetches[k])
	}
	for _, pair := range []struct {
		name     string
		was, now map[string]string
	}{{"html", before.HTMLInput, now.HTMLInput}, {"api", before.APIInputs, now.APIInputs}, {"mcp", before.MCPInputs, now.MCPInputs}} {
		for _, k := range convertMapKeys(pair.was, pair.now) {
			line(pair.name, k, pair.was[k], pair.now[k])
		}
	}
	return b.String()
}
