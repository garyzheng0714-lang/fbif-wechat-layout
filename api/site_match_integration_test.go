package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestSiteCatalogChecksBothKindsPagesDetailsAndSite(t *testing.T) {
	t.Setenv(siteFrontURLEnv, foodTalksTestFrontURL) // 同样的测试域名也不能混用两站的缓存
	now := time.Now()
	var detailCalls atomic.Int32
	var broken atomic.Bool
	// 同一次发布既要读大资讯也要读大快讯。把可判重的正文放在原先 1 MiB 上限之后。
	padding := strings.Repeat(" ", 1_600_000)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Error("查重不能向网站写入")
		}
		w.Header().Set("Content-Type", "application/json")
		var data any
		switch r.URL.Path {
		case foodtalks.NewsPath + "/page":
			if broken.Load() {
				fmt.Fprint(w, `{"code":0,"data":{}}`)
				return
			}
			q := r.URL.Query()
			records := []foodtalks.Flash{{ID: 11, Title: "新闻旧题", PublishStatus: 1}}
			if q.Get("current") == "2" {
				records = []foodtalks.Flash{{ID: 12, Title: "新闻二", PublishStatus: 1}, {ID: 13, Title: "已下线", PublishStatus: 1, IsBanned: 1}}
			}
			data = map[string]any{"records": records, "total": 3}
		case foodtalks.FlashPagePath:
			data = map[string]any{"records": []foodtalks.Flash{{ID: 11, Title: "快讯旧题", PublishStatus: 1}, {ID: 14, Title: "草稿"}}, "total": 2}
		case foodtalks.NewsPath + "/11":
			detailCalls.Add(1)
			data = foodtalks.NewsDetail{ID: 11, Title: "新闻旧题", Content: padding + "<p>同一篇文章</p><p>提示：</p><p>页尾</p>", PublishStatus: 1}
		case foodtalks.NewsPath + "/12":
			detailCalls.Add(1)
			data = foodtalks.NewsDetail{ID: 12, Title: "新闻二", Content: `<p>另外的内容</p><a href="https://mp.weixin.qq.com/s/report?from=old">《原题》</a>`, PublishStatus: 1}
		case foodtalks.FlashPath + "/11":
			detailCalls.Add(1)
			data = foodtalks.Flash{ID: 11, Title: "快讯旧题", SourceURL: "http://example.com/flash?utm_source=old", Content: padding + "快讯正文", PublishStatus: 1}
		default:
			t.Errorf("不该读 %s", r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": data})
	}))
	defer server.Close()
	client, err := wrapFoodTalksClient(foodtalks.New(server.URL, "fake", "", nil))
	if err != nil {
		t.Fatal(err)
	}
	c := &siteCatalog{cache: map[string]cachedSiteBody{}}
	lookup := func(site string, q siteCandidate, kind siteMatchKind, suffix string) {
		t.Helper()
		match, err := c.lookup(context.Background(), site, client, q, now)
		if err != nil || match.Kind != kind || !strings.HasSuffix(match.Link, suffix) {
			t.Fatalf("查重 %v %+v %v", q, match, err)
		}
	}
	q := siteCandidate{title: "新题", body: siteBody("<p>新正文。</p>")}
	lookup(foodTalksSiteTest, q, "", "")
	q.body = siteBody("<div>同一篇文章</div>")
	lookup(foodTalksSiteTest, q, "相同正文", "/news/11")
	q.body = siteBody("<p>快讯正文</p>")
	lookup(foodTalksSiteTest, q, "相同正文", "/flash/11")
	q.body = ""
	q.addSource("https://mp.weixin.qq.com/s/report#share")
	lookup(foodTalksSiteTest, q, "同一篇原文", "/news/12")
	q.sources = nil
	q.addSource("https://example.com/flash")
	lookup(foodTalksSiteTest, q, "同一篇原文", "/flash/11")
	if detailCalls.Load() != 3 {
		t.Fatal("重复读取在架正文", detailCalls.Load())
	}
	lookup(foodTalksSiteMain, q, "同一篇原文", "/flash/11")
	if detailCalls.Load() != 6 {
		t.Fatal("缓存串站")
	}
	broken.Store(true)
	if _, err := c.lookup(context.Background(), foodTalksSiteTest, client, q, now); err == nil {
		t.Fatal("列表缺页放行")
	}
}

func TestSiteCatalogReadsPublishedHistoryOnlyAndHoldsCustomerOnOriginalCard(t *testing.T) {
	cp := newContribTestEnv(t)
	fp := newFlashTestEnv(t)
	p := newReprintTestEnv(t).pipeline
	p.flash = fp.p
	p.contrib = contribLines{cp.p}
	connectSiteCatalog(p)
	if p.catalog == nil || cp.p.catalog != p.catalog || fp.p.catalog != p.catalog {
		t.Fatal("没有共用同一份查重")
	}
	env := publishJobDocument{Jobs: []publishJob{
		{ID: 1, Stage: publishStagePublished, Title: "公众号", FoodTalksNewsID: 10, ContentHTML: "<div>文章</div>"},
		{ID: 2, Stage: publishStagePublished, Title: "转载", Flow: publishFlowAutoReprint, FoodTalksSite: foodTalksSiteTest, FoodTalksNewsID: 11, SourceURL: "https://mp.weixin.qq.com/s/reprint"},
		{ID: 3, Stage: publishStageAwaitingReview, Title: "不公开", FoodTalksSite: foodTalksSiteTest, FoodTalksNewsID: 12},
	}}
	if err := p.store.WriteLocked(env); err != nil {
		t.Fatal(err)
	}
	if err := fp.p.store.WriteLocked(flashJobDocument{Jobs: []flashJob{{ID: 1, FlashID: 11, Stage: flashStagePublished, Draft: &flashDraft{Title: "快讯"}, EventID: "ev"}}}); err != nil {
		t.Fatal(err)
	}
	job, _, err := cp.p.submit(cp.sub(t, 1, "新标题"))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, cp.p, job.ID, contribStageAwaitingReview)
	draft, _ := cp.site.GetNews(context.Background(), job.NewsID)
	cp.site.mu.Lock()
	cp.site.news[17] = foodtalks.NewsDetail{ID: 17, Title: "原来的标题", Content: draft.Content, PublishStatus: 1}
	cp.site.mu.Unlock()
	if _, err := cp.p.approve(job.ID, job.Version, job.CardBatch, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	held := waitContribStage(t, cp.p, job.ID, contribStageAwaitingReview)
	if held.Duplicate == nil || held.Duplicate.Kind != "相同正文" || held.CardMessageID != job.CardMessageID || held.CardBatch == job.CardBatch || cp.cards.sentCount() != 1 {
		t.Fatalf("疑似同文必须留原卡让人复核 %+v", held.Duplicate)
	}
	notice := contribCardText(t, cp.p.card(held))
	if !strings.Contains(notice, "疑似重复") || strings.Contains(notice, "/news/17") || !strings.Contains(notice, cp.p.line.adminURL(held.DraftID)) {
		t.Fatal("通知只提示疑似重复并跳转到本稿后台")
	}
	if match := toContribAdminSubmission(held).Duplicate; match == nil || !strings.HasSuffix(match.URL, "/news/17") {
		t.Fatal("后台必须提供重复原稿的核对链接")
	}
	if _, err := cp.p.approve(job.ID, job.Version, job.CardBatch, "ou_reviewer"); err == nil {
		t.Fatal("旧审核批次越过新提示")
	}
	if _, err := cp.p.approve(job.ID, job.Version, held.CardBatch, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	live := waitContribStage(t, cp.p, job.ID, contribStagePublished)
	testItems, err := p.publishedCandidates(foodTalksSiteTest)
	if err != nil || len(testItems) != 3 || testItems[siteRef{ID: 11}].title != "转载" || testItems[siteRef{Flash: true, ID: 11}].event != "ev" || testItems[siteRef{ID: live.NewsID}].title != "新标题" {
		t.Fatal(testItems, err)
	}
	main, err := p.publishedCandidates(foodTalksSiteMain)
	if err != nil || len(main) != 1 || main[siteRef{ID: 10}].title != "公众号" {
		t.Fatal(main, err)
	}
	// 已落公开意图，上一轮返回时丢了确认，只能读回原编号。
	old := len(cp.site.snapshot())
	interrupted, err := cp.p.store.Update(job.ID, func(j *contribJob) { j.Stage = contribStagePublishing })
	if err != nil {
		t.Fatal(err)
	}
	if err = cp.p.stepPublish(interrupted); err != nil || len(cp.site.snapshot()) != old {
		t.Fatal("重试重复写入", err)
	}
}

func TestOpsTwoNewFlashesWithOneOriginalPublishOnlyOnce(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_AUTO_PUBLISH_PRODUCTION", "1")
	env := newFlashTestEnv(t)
	env.src["a1"] = flashTestSource("a1")
	env.src["a2"] = flashTestSource("a2")
	one, _, _ := env.p.submit("a1", "https://example.com/a1", "")
	two, _, _ := env.p.submit("a2", "https://example.com/a1", "")
	deadline := time.Now().Add(5 * time.Second)
	for env.p.Busy(one.ID) || env.p.Busy(two.ID) {
		if time.Now().After(deadline) {
			t.Fatal("快讯没结束")
		}
		time.Sleep(10 * time.Millisecond)
	}
	jobs, _ := env.p.store.List()
	got := map[string]int{}
	for _, j := range jobs {
		got[j.MachineReview]++
		if j.MachineReview == reviewBlock && j.DuplicateOf == "" {
			t.Fatal("未附已发稿链接")
		}
	}
	if len(jobs) != 2 || len(env.site.created) != 1 || got[reviewBlock] != 1 || got[reviewPass] != 1 {
		t.Fatal(got, len(env.site.created))
	}
}
