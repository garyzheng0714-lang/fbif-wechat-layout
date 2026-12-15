package main

// foodtalks_search_live_test.go — FoodTalks 后台标题检索是不是写完马上就搜得到（平时跳过）。
// 同题排队（lockPublishTitle）靠它：前一篇翻公开返回后，后一篇查重得立刻看到。只在测试站建一篇草稿、
// 改一次标题，不公开；草稿标题写明可删。跑法：在服务器上带中台的 FOODTALKS_TEST_TOKEN、
// FOODTALKS_SEARCH_LIVE_TEST=1 跑这一条（测试站只认服务器出口）。

import (
	"context"
	"os"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestFoodTalksTitleSearchSeesWritesAtOnce(t *testing.T) {
	if os.Getenv("FOODTALKS_SEARCH_LIVE_TEST") != "1" {
		t.Skip("FOODTALKS_SEARCH_LIVE_TEST=1 才跑")
	}
	ft, err := foodTalksClients{}.client(foodTalksTest)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	now := time.Now().In(beijing.Zone)
	title := "排版工具自测草稿可删 同题查重 " + now.Format("20060102150405")
	news := foodtalks.News{
		Title: title, Summary: "排版工具自测草稿，可删", Author: "排版工具", Content: "<p>排版工具自测草稿，可删。</p>",
		PublishStatus: foodtalks.PublishStatusDraft, IsPublic: 1, IsLatest: 0, CommentEnable: 0, Language: "ZH",
		PublishTime: now.Format("2006-01-02 15:04:05"), PrimaryCategoryID: 53, CategoryIDs: []int64{53}, // 53 综合，两个站同一个编号
	}
	id, err := ft.CreateNews(ctx, news)
	if err != nil {
		t.Fatalf("测试站建草稿：%v", err)
	}
	t.Logf("测试站草稿 news/%d：%s", id, title)
	found := func(want string) (foodtalks.NewsListItem, bool) {
		items, err := ft.SearchNewsByTitle(ctx, want)
		if err != nil {
			t.Fatalf("标题检索：%v", err)
		}
		for _, item := range items {
			if item.ID == id && normalizeSiteTitle(item.Title) == normalizeSiteTitle(want) {
				return item, true
			}
		}
		return foodtalks.NewsListItem{}, false
	}
	if item, ok := found(title); !ok || item.PublishStatus != foodtalks.PublishStatusDraft {
		t.Fatalf("建完马上按标题搜不到草稿 news/%d：%+v", id, item)
	}
	news.ID = id
	news.Title = title + " 改"
	if err := ft.UpdateNews(ctx, news); err != nil {
		t.Fatalf("改标题：%v", err)
	}
	if _, ok := found(news.Title); !ok {
		t.Fatalf("改完马上按新标题搜不到 news/%d：列表不是直接读库，同题排队挡不住并发", id)
	}
	t.Logf("写完马上搜得到：建草稿、改标题都立刻反映在标题检索里")
}
