package main

import (
	"context"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestCrossLineSiteEvidence(t *testing.T) {
	a := newsCandidate(publishJob{Title: "甲公司融资", ContentHTML: "<p>投资计划在明年启动。</p>", SourceURL: "https://mp.weixin.qq.com/s/one?from=a", FoodTalksNewsID: 1})
	b := flashCandidate(flashJob{FlashID: 1, Draft: &flashDraft{Title: "新标题", Body: []string{"投资计划在明年启动。", flashAINote}}})
	if a.match(b) != "相同正文" {
		t.Fatal("跨线同编号，改标题正文未变")
	}
	b.body = siteBody("<p>另外的内容</p>")
	b.addSource("http://mp.weixin.qq.com/s/one?scene=3")
	if b.match(a) != "同一篇原文" {
		t.Fatal("来源的跟踪参数不参与身份")
	}
	b.sources = nil
	b.reports = a.sources
	if a.match(b) != "同一事件" {
		t.Fatal("同一件事其他报道")
	}
	b.reports = nil
	b.title = a.title
	if a.match(b) != "相同标题" {
		t.Fatal("同题独立文章不能算同文")
	}
	b.title = "甲公司研发"
	if a.match(b) != "" || a.match(a) != "" {
		t.Fatal("同品牌或自己不重复")
	}
	b.event = "one"
	a.event = "one"
	if a.match(b) != "同一事件" {
		t.Fatal("事件编号相同")
	}
}

func TestSiteMatcherExcludesOfflineAndSelf(t *testing.T) {
	s := &fakeFlashSite{news: []foodtalks.NewsListItem{{ID: 5, Title: "甲", PublishStatus: 1}}}
	s.flashes = []foodtalks.Flash{{ID: 1, Title: "甲", PublishStatus: 1, IsBanned: 1}, {ID: 2, Title: "甲"}}
	q := siteCandidate{siteRef: siteRef{ID: 5}, title: "甲"}
	c := &siteCatalog{}
	if m, err := c.lookup(context.Background(), foodTalksSiteTest, s, q, time.Now()); err != nil || m.found() {
		t.Fatal(m, err)
	}
	s.flashes[0].IsBanned = 0
	if m, err := c.lookup(context.Background(), foodTalksSiteTest, s, q, time.Now()); err != nil || m.Link != foodTalksTestFrontURL+"/flash/1" {
		t.Fatal(m, err)
	}
}
