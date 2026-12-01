package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

type dupSearchStub struct {
	newsTagStub
	items []foodTalksNewsListItem
	err   error
}

func (s *dupSearchStub) SearchNewsByTitle(context.Context, string) ([]foodTalksNewsListItem, error) {
	return s.items, s.err
}

func (s *dupSearchStub) SearchCompanies(context.Context, string) ([]foodTalksCompany, error) {
	return nil, nil
}

// 2026-08-14 实案：#78 的草稿（62760）与运营手工发布的 62773 同题并存，
// 流水线 source_key 幂等看不见手工稿，审核一点通过就会出现两篇重复文章。
func TestFindPublishedSiteDuplicate(t *testing.T) {
	stub := &dupSearchStub{items: []foodTalksNewsListItem{
		{ID: 62760, Title: "喜茶海外走红，大家都误解了“拙趣”", PublishStatus: 0},                     // 自己的草稿
		{ID: 62773, Title: " 喜茶海外走红，大家都误解了“拙趣” ", PublishStatus: 1, SourceName: "数英"}, // 手工发布（含空白差异）
		{ID: 62659, Title: "喜茶海外社媒设计，原来还能这样玩！", PublishStatus: 1},                     // 同关键词不同题
	}}
	p := &publishPipeline{now: time.Now, foodTalks: func() (foodTalksAPI, error) { return stub, nil }}
	job := publishJob{ID: 78, Title: "喜茶海外走红，大家都误解了“拙趣”", FoodTalksNewsID: 62760}
	dup, found, err := p.findPublishedSiteDuplicate(context.Background(), job)
	if err != nil || !found || dup.ID != 62773 {
		t.Fatalf("应命中手工发布的 62773：dup=%+v found=%v err=%v", dup, found, err)
	}
	// 自身锚点是唯一同题已发布稿时不算重复（正常发布后的自身状态）
	self := publishJob{Title: "喜茶海外走红，大家都误解了“拙趣”", FoodTalksNewsID: 62773}
	if _, found, _ := p.findPublishedSiteDuplicate(context.Background(), self); found {
		t.Fatalf("自身锚点不得判为重复")
	}
}

func TestSitePublishDuplicateGateFailsClosed(t *testing.T) {
	hit := &dupSearchStub{items: []foodTalksNewsListItem{{ID: 62773, Title: "T", PublishStatus: 1, SourceName: "数英"}}}
	p := &publishPipeline{now: time.Now, foodTalks: func() (foodTalksAPI, error) { return hit, nil }}
	err := p.sitePublishDuplicateGate(context.Background(), publishJob{Title: "T", FoodTalksNewsID: 62760})
	if err == nil || !strings.Contains(err.Error(), "62773") || !strings.Contains(err.Error(), "手工发布优先") {
		t.Fatalf("命中同题已发布稿必须拦下并说明原因：%v", err)
	}
	// 查询失败同样 fail closed（红线 26 口径：不确定不公开），错误可重试
	broken := &dupSearchStub{err: errors.New("cms down")}
	p2 := &publishPipeline{now: time.Now, foodTalks: func() (foodTalksAPI, error) { return broken, nil }}
	if err := p2.sitePublishDuplicateGate(context.Background(), publishJob{Title: "T"}); err == nil {
		t.Fatalf("同题检查失败必须 fail closed")
	}
	// 无重复放行
	clean := &dupSearchStub{}
	p3 := &publishPipeline{now: time.Now, foodTalks: func() (foodTalksAPI, error) { return clean, nil }}
	if err := p3.sitePublishDuplicateGate(context.Background(), publishJob{Title: "T", FoodTalksNewsID: 62760}); err != nil {
		t.Fatalf("无重复应放行：%v", err)
	}
}

func TestReviewPendingCardShowsDuplicateWarning(t *testing.T) {
	job := publishJob{ID: 78, Title: "标题", RiskLevel: "warning", SiteDuplicateNewsID: 62773}
	raw, err := json.Marshal(buildReviewPendingCard(job, ""))
	if err != nil {
		t.Fatal(err)
	}
	card := string(raw)
	if !strings.Contains(card, "同题防重") || !strings.Contains(card, "62773") || !strings.Contains(card, "手工发布优先") {
		t.Fatalf("卡片应标红同题提醒：%s", card[:400])
	}
	if !strings.Contains(card, "待审核·重复发布") {
		t.Fatalf("同题命中时头部状态应写「待审核·重复发布」：%s", card[:400])
	}
	job.SiteDuplicateNewsID = 0
	raw, _ = json.Marshal(buildReviewPendingCard(job, ""))
	if strings.Contains(string(raw), "同题防重") || strings.Contains(string(raw), "重复发布") {
		t.Fatalf("无重复时不得出现提醒")
	}
}

// 聚合卡每篇标题前的状态标签：同题命中写「待审核·重复发布」（2026-10-26 用户裁定）。
func TestReviewBatchCardMarksDuplicatePending(t *testing.T) {
	dup := reviewCardTestJob(publishStageAwaitingReview)
	dup.ID = 315
	dup.SiteDuplicateNewsID = 63282
	clean := reviewCardTestJob(publishStageAwaitingReview)
	clean.ID = 316
	body := cardJSON(t, buildReviewBatchCard([]publishJob{dup, clean}))
	tag := func(text string) string {
		return `\u003ctext_tag color='orange'\u003e` + text + `\u003c/text_tag\u003e`
	}
	if strings.Count(body, tag("待审核·重复发布")) != 1 || strings.Count(body, tag("待审核")) != 1 {
		t.Fatalf("应只有同题那篇标「待审核·重复发布」、另一篇仍是「待审核」: %s", body)
	}
}

// 端到端：走真实 sendReviewPendingNotification（真实 store），断言同题标记被持久化。
func TestSendReviewPendingNotificationPersistsDuplicateFlag(t *testing.T) {
	dir := t.TempDir()
	store := newPublishJobStore(dir + "/jobs.json")
	job, _, err := store.create("site:dup", "https://example.test/dup")
	if err != nil {
		t.Fatal(err)
	}
	job, err = store.update(job.ID, func(current *publishJob) {
		current.Stage = publishStageAwaitingReview
		current.Title = "喜茶海外走红，大家都误解了“拙趣”"
		current.FoodTalksNewsID = 62760
	})
	if err != nil {
		t.Fatal(err)
	}
	stub := &dupSearchStub{items: []foodTalksNewsListItem{{ID: 62773, Title: "喜茶海外走红，大家都误解了“拙趣”", PublishStatus: 1, SourceName: "数英"}}}
	sentCards := 0
	p := &publishPipeline{
		store:     store,
		now:       time.Now,
		foodTalks: func() (foodTalksAPI, error) { return stub, nil },
		notifyCard: func(ctx context.Context, card map[string]any) error {
			sentCards++
			raw, _ := json.Marshal(card)
			if !strings.Contains(string(raw), "同题防重") {
				t.Errorf("发出的卡片缺少同题提醒")
			}
			return nil
		},
	}
	if err := p.sendReviewPendingNotification(context.Background(), job); err != nil {
		t.Fatalf("send: %v", err)
	}
	stored, err := store.byID(job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.SiteDuplicateNewsID != 62773 {
		t.Fatalf("同题标记未持久化：%d", stored.SiteDuplicateNewsID)
	}
	if sentCards != 1 {
		t.Fatalf("卡片应发出一次，实际 %d", sentCards)
	}
}

// TestSameTitleJobsPublicizeOneAtATime 两个来源不同、标题相同的稿同时翻公开，只能公开一篇
// （2026-12-01 Codex 复审）：各自查重时都看见对方还是草稿，就会都发出去。
func TestSameTitleJobsPublicizeOneAtATime(t *testing.T) {
	env := newPublishTestEnv(t)
	first, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	second, _, err := env.pipeline.submit(strings.Replace(testPublishSourceURL, "mid=123", "mid=456", 1))
	if err != nil || second.ID == first.ID {
		t.Fatalf("第二篇应另建一单：%v", err)
	}
	if _, err := env.store.update(second.ID, func(j *publishJob) { j.FoodTalksNewsID = 7241 }); err != nil {
		t.Fatal(err)
	}
	env.ft.mu.Lock()
	env.ft.forbidPublish = false
	env.ft.putDelay = 300 * time.Millisecond
	env.ft.searchSeesPublished = true
	env.ft.mu.Unlock()

	var mu sync.Mutex
	var queued []func()
	env.pipeline.spawn = func(f func()) {
		mu.Lock()
		defer mu.Unlock()
		if queued != nil {
			queued = append(queued, f)
			return
		}
		go f()
	}
	queued = []func(){}
	for _, id := range []int64{first.ID, second.ID} {
		if _, err := env.pipeline.review(context.Background(), id, publishReviewApprove, "ou_reviewer"); err != nil {
			t.Fatalf("review #%d: %v", id, err)
		}
	}
	mu.Lock()
	run := queued
	queued = nil
	mu.Unlock()
	var wg sync.WaitGroup
	for _, f := range run {
		wg.Add(1)
		go func(f func()) { defer wg.Done(); f() }(f)
	}
	wg.Wait()

	env.ft.mu.Lock()
	published := len(env.ft.published)
	env.ft.mu.Unlock()
	if published != 1 {
		t.Fatalf("同题两篇只能公开一篇，实际公开 %d 篇", published)
	}
}
