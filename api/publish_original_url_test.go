package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOriginalArticlePageMatchesTitleAndSource(t *testing.T) {
	page := `<html><head><meta property="og:title" content="餐饮零食化，火了猪油渣-钛媒体官方网站"></head>
<body>本文系作者 惊蛰研究所 授权钛媒体发表，作者：娅沁</body></html>`
	if !originalArticlePageMatches(page, "餐饮零食化，火了猪油渣", "惊蛰研究所") {
		t.Fatal("标题和出处都对得上时应判为原文")
	}
	if originalArticlePageMatches(page, "餐饮零食化，火了猪油渣", "小食代") {
		t.Fatal("出处对不上不得判为原文")
	}
	if originalArticlePageMatches(page, "另一篇完全不同的标题", "惊蛰研究所") {
		t.Fatal("标题对不上不得判为原文")
	}
}

func TestSanitizeOriginalURLCandidateDropsSearchHosts(t *testing.T) {
	if _, ok := sanitizeOriginalURLCandidate("https://cn.bing.com/search?q=x"); ok {
		t.Fatal("检索页自己不得当候选")
	}
	if _, ok := sanitizeOriginalURLCandidate("https://www.foodtalks.cn/news/1"); ok {
		t.Fatal("本站成品页不得当原文候选")
	}
	got, ok := sanitizeOriginalURLCandidate("https://www.tmtpost.com/8103277.html")
	if !ok || !strings.Contains(got, "tmtpost.com/8103277") {
		t.Fatalf("钛媒体原文应保留：%q ok=%v", got, ok)
	}
}

func TestResolveRepostOriginalURLPrefersFeedLookup(t *testing.T) {
	prevFeed, prevWechat := lookupFeedOriginalArticleDetail, lookupWechatOriginalArticle
	prevSearch, prevFetch := searchOriginalArticleURLs, fetchOriginalArticlePage
	t.Cleanup(func() {
		lookupFeedOriginalArticleDetail = prevFeed
		lookupWechatOriginalArticle = prevWechat
		searchOriginalArticleURLs = prevSearch
		fetchOriginalArticlePage = prevFetch
	})
	lookupFeedOriginalArticleDetail = func(context.Context, string, string) feedOriginalArticleHit {
		return feedOriginalArticleHit{URL: "http://mp.weixin.qq.com/s?__biz=MzkzNzI3NTc1Mg&mid=1&idx=1&sn=abc"}
	}
	lookupWechatOriginalArticle = func(context.Context, string, string, []string) repostOriginalArticle {
		t.Fatal("Feed 已命中时不应再查 TikHub")
		return repostOriginalArticle{}
	}
	searchOriginalArticleURLs = func(context.Context, string, string) []string {
		t.Fatal("Feed 已命中时不应再去网页检索")
		return nil
	}
	// Feed 按标题对上的原文，真标题可能多几个字（#114 原文《笑死！假瑞幸败诉…》）：抓原文页取真标题。
	fetchOriginalArticlePage = func(raw string) ([]byte, string, error) {
		return []byte(`<meta property="og:title" content="笑死！餐饮零食化，火了猪油渣"><p>惊蛰研究所</p>`), raw, nil
	}
	got := resolveRepostOriginal(context.Background(), "餐饮零食化，火了猪油渣", "惊蛰研究所",
		"https://mp.weixin.qq.com/s/fbif-repost", nil)
	if !strings.Contains(got.URL, "__biz=MzkzNzI3NTc1Mg") || got.Title != "笑死！餐饮零食化，火了猪油渣" {
		t.Fatalf("应采用 Feed 返回的原号链接并带回原文真标题：%+v", got)
	}
	// 标题只差标点空格：不算改过，不填。
	fetchOriginalArticlePage = func(raw string) ([]byte, string, error) {
		return []byte(`<meta property="og:title" content="餐饮零食化 火了猪油渣！"><p>惊蛰研究所</p>`), raw, nil
	}
	if got := resolveRepostOriginal(context.Background(), "餐饮零食化，火了猪油渣", "惊蛰研究所",
		"https://mp.weixin.qq.com/s/fbif-repost", nil); got.Title != "" {
		t.Fatalf("只差标点不算改过标题：%+v", got)
	}
}

func TestDefaultLookupFeedOriginalArticle(t *testing.T) {
	var gotTitle, gotSource, gotToken string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotToken = r.Header.Get("X-Publish-Sync-Token")
		if r.URL.Path != "/api/internal/original-article" {
			t.Fatalf("path = %s", r.URL.Path)
		}
		var req struct {
			Title      string `json:"title"`
			SourceName string `json:"source_name"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Fatal(err)
		}
		gotTitle, gotSource = req.Title, req.SourceName
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"found","source_id":"src-1","url":"http://mp.weixin.qq.com/s?__biz=feed"}`))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("FOODTALKS_FEED_BASE_URL", srv.URL)
	t.Setenv(publishSyncServiceTokenEnv, "sync-secret")
	got := defaultLookupFeedOriginalArticleDetail(context.Background(), "餐饮零食化，火了猪油渣", "惊蛰研究所").URL
	if gotTitle != "餐饮零食化，火了猪油渣" || gotSource != "惊蛰研究所" || gotToken != "sync-secret" {
		t.Fatalf("request title=%q source=%q token=%q", gotTitle, gotSource, gotToken)
	}
	if !strings.Contains(got, "__biz=feed") {
		t.Fatalf("got %q", got)
	}
}

func TestResolveRepostOriginalURLUsesVerifiedCandidate(t *testing.T) {
	prevFeed, prevWechat := lookupFeedOriginalArticleDetail, lookupWechatOriginalArticle
	prevSearch, prevFetch := searchOriginalArticleURLs, fetchOriginalArticlePage
	lookupFeedOriginalArticleDetail = func(context.Context, string, string) feedOriginalArticleHit {
		return feedOriginalArticleHit{}
	}
	lookupWechatOriginalArticle = func(context.Context, string, string, []string) repostOriginalArticle { return repostOriginalArticle{} }
	t.Cleanup(func() {
		lookupFeedOriginalArticleDetail = prevFeed
		lookupWechatOriginalArticle = prevWechat
		searchOriginalArticleURLs = prevSearch
		fetchOriginalArticlePage = prevFetch
	})
	searchOriginalArticleURLs = func(context.Context, string, string) []string {
		return []string{
			"https://cn.bing.com/search?q=x",
			"https://www.foodtalks.cn/news/1",
			"https://www.tmtpost.com/8103277.html",
		}
	}
	fetchOriginalArticlePage = func(raw string) ([]byte, string, error) {
		if !strings.Contains(raw, "tmtpost.com") {
			t.Fatalf("不应去核验被过滤的候选：%s", raw)
		}
		return []byte(`<meta property="og:title" content="餐饮零食化，火了猪油渣"><p>惊蛰研究所</p>`), raw, nil
	}
	got := resolveRepostOriginal(context.Background(), "餐饮零食化，火了猪油渣", "惊蛰研究所",
		"https://mp.weixin.qq.com/s/fbif-repost", nil).URL
	if got != "https://www.tmtpost.com/8103277.html" {
		t.Fatalf("应采用核验通过的原文：%q", got)
	}
}

func TestResolveRepostOriginalURLRejectsUnverifiedCandidate(t *testing.T) {
	prevFeed, prevWechat := lookupFeedOriginalArticleDetail, lookupWechatOriginalArticle
	prevSearch, prevFetch := searchOriginalArticleURLs, fetchOriginalArticlePage
	lookupFeedOriginalArticleDetail = func(context.Context, string, string) feedOriginalArticleHit {
		return feedOriginalArticleHit{}
	}
	lookupWechatOriginalArticle = func(context.Context, string, string, []string) repostOriginalArticle { return repostOriginalArticle{} }
	t.Cleanup(func() {
		lookupFeedOriginalArticleDetail = prevFeed
		lookupWechatOriginalArticle = prevWechat
		searchOriginalArticleURLs = prevSearch
		fetchOriginalArticlePage = prevFetch
	})
	searchOriginalArticleURLs = func(context.Context, string, string) []string {
		return []string{"https://example.com/unrelated"}
	}
	fetchOriginalArticlePage = func(raw string) ([]byte, string, error) {
		return []byte(`<title>无关文章</title><p>别的媒体</p>`), raw, nil
	}
	if got := resolveRepostOriginal(context.Background(), "餐饮零食化，火了猪油渣", "惊蛰研究所", "", nil).URL; got != "" {
		t.Fatalf("核验不过应空着：%q", got)
	}
}

func TestNormalizeSubmittedOriginalSourceURL(t *testing.T) {
	if got := normalizeSubmittedOriginalSourceURL("https://www.tmtpost.com/8103277.html"); got != "https://www.tmtpost.com/8103277.html" {
		t.Fatalf("合法出处应保留：%q", got)
	}
	if got := normalizeSubmittedOriginalSourceURL("javascript:alert(1)"); got != "" {
		t.Fatalf("非 http(s) 应丢弃：%q", got)
	}
	if got := preferOriginalSourceURL("", "https://www.tmtpost.com/8103277.html"); got != "https://www.tmtpost.com/8103277.html" {
		t.Fatalf("网页为空时应保留提交的阅读原文：%q", got)
	}
	if got := preferOriginalSourceURL("https://mp.weixin.qq.com/s/from-page", "https://www.tmtpost.com/8103277.html"); got != "https://mp.weixin.qq.com/s/from-page" {
		t.Fatalf("网页抓到的阅读原文应优先：%q", got)
	}
}

func TestPublishJobIsOwnAccountRepost(t *testing.T) {
	own := publishJob{
		SourceName: "FBIF食品饮料创新",
		BlocksJSON: `[{"k":"txt","text":"来源：惊蛰研究所（ID：jingzheyanjiusuo）"}]`,
	}
	if !publishJobIsOwnAccountRepost(own) {
		t.Fatal("自家号转发应判定为自家转载")
	}
	external := publishJob{
		SourceName: "惊蛰研究所",
		BlocksJSON: `[{"k":"txt","text":"正文"}]`,
	}
	if publishJobIsOwnAccountRepost(external) {
		t.Fatal("外号原文不是自家转载")
	}
}

// TestRepostOriginalForReadMoreTakesRealTitle 自家号转载、阅读原文已指向原号文章：不再检索，
// 抓阅读原文页取真标题（页面里要有来源号名）；外号自己的稿、页面对不上来源号、已记过的都不动。
func TestRepostOriginalForReadMoreTakesRealTitle(t *testing.T) {
	const readMore = "https://mp.weixin.qq.com/s?__biz=MzI0NDQ4NzU0Mw==&mid=2247570609&idx=1&sn=a7c7"
	job := publishJob{ID: 1, Title: "老年软餐市场正在打开，有品牌年增速30%", SourceName: "FBIF食品饮料创新", AISource: "AgeClub",
		SourceURL: "https://mp.weixin.qq.com/s/fbif-repost", OriginalSourceURL: readMore}
	fetches := 0
	page := `<meta property="og:title" content="增速30%，年销千万！老年软餐提速"><strong class="profile_nickname">AgeClub</strong>`
	prevFetch, prevWechat := fetchOriginalArticlePage, lookupWechatOriginalArticle
	fetchOriginalArticlePage = func(raw string) ([]byte, string, error) { fetches++; return []byte(page), raw, nil }
	lookupWechatOriginalArticle = func(context.Context, string, string, []string) repostOriginalArticle {
		t.Fatal("已有阅读原文不得再检索")
		return repostOriginalArticle{}
	}
	t.Cleanup(func() {
		fetchOriginalArticlePage = prevFetch
		lookupWechatOriginalArticle = prevWechat
	})
	got, changed := repostOriginalFor(context.Background(), job)
	if !changed || got.OriginalSourceURL != readMore || publishOriginalTitleForRender(got) != "增速30%，年销千万！老年软餐提速" {
		t.Fatalf("应取阅读原文页的真标题：%+v changed=%v", got, changed)
	}
	if _, changed := repostOriginalFor(context.Background(), got); changed || fetches != 1 {
		t.Fatalf("已记过标题不得再抓：changed=%v fetches=%d", changed, fetches)
	}
	page = `<meta property="og:title" content="别的号的文章">`
	if _, changed := repostOriginalFor(context.Background(), job); changed {
		t.Fatal("页面里没有来源号名不得采用")
	}
	other := job
	other.SourceName, other.AISource = "AgeClub", ""
	fetches = 0
	if _, changed := repostOriginalFor(context.Background(), other); changed || fetches != 0 {
		t.Fatalf("外号自己的稿不得抓阅读原文改标题：changed=%v fetches=%d", changed, fetches)
	}
}
