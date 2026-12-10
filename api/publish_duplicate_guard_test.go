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
		if queued != nil {
			queued = append(queued, f)
			mu.Unlock()
			return
		}
		mu.Unlock()
		// 放行后的后续步骤照默认同步跑完：丢到后台没人等，测试结束清理临时文件夹时它还在写（2026-12-10 CI 撞过）
		f()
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

// 2026-12-07 #503/#518：凭证断掉那几天运营手工发了同题稿，流水线的稿接着进审核，卡上只有发布按钮、
// 没人关得掉。进站前查到站上 30 天内已发布同名稿，就记重复终止：不建草稿、不发审核卡。
func TestStagingClosesRecentSiteDuplicate(t *testing.T) {
	env := newPublishTestEnv(t)
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodTalksNewsListItem{{
		ID: 88002, Title: "测试标题", PublishStatus: foodTalksPublishStatusPublished, SourceName: "手工后台",
		PublishTime: time.Now().In(publishSiteTimeZone).Add(-48 * time.Hour).Format("2006-01-02 15:04:05"),
	}}
	env.ft.mu.Unlock()

	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.byID(job.ID)
	if got.Stage != publishStageSupersededDuplicate || got.SiteDuplicateNewsID != 88002 {
		t.Fatalf("近期同题已发布稿应自动关成重复终止，实际 stage=%s dup=%d error=%q", got.Stage, got.SiteDuplicateNewsID, got.Error)
	}
	if createN, updateN := env.ft.counts(); createN != 0 || updateN != 0 || got.FoodTalksNewsID != 0 {
		t.Fatalf("重复稿不得建草稿或改稿，create=%d update=%d news=%d", createN, updateN, got.FoodTalksNewsID)
	}
	if got.NotificationKind != "" || len(got.ReviewDeliveryChatIDs) != 0 || len(env.notified) != 0 {
		t.Fatalf("重复稿不得发审核卡，kind=%q chats=%v notified=%v", got.NotificationKind, got.ReviewDeliveryChatIDs, env.notified)
	}
	if !strings.Contains(got.Error, "88002") || !strings.Contains(got.Error, "手工发布优先") {
		t.Fatalf("要写清关掉的原因：%q", got.Error)
	}
}

// 同名稿发布超过 30 天、或发布时间读不出，可能是隔了很久的同题新文：照旧进审核，由人定。
func TestStagingKeepsOlderSiteDuplicateForReview(t *testing.T) {
	for name, publishTime := range map[string]string{
		"40 天前": time.Now().In(publishSiteTimeZone).Add(-40 * 24 * time.Hour).Format("2006-01-02 15:04:05"),
		"时间读不出": "",
	} {
		t.Run(name, func(t *testing.T) {
			env := newPublishTestEnv(t)
			env.ft.mu.Lock()
			env.ft.searchRecords = []foodTalksNewsListItem{{
				ID: 88003, Title: "测试标题", PublishStatus: foodTalksPublishStatusPublished, PublishTime: publishTime,
			}}
			env.ft.mu.Unlock()
			job, _, err := env.pipeline.submit(testPublishSourceURL)
			if err != nil {
				t.Fatalf("submit: %v", err)
			}
			got, _ := env.store.byID(job.ID)
			if got.Stage != publishStageAwaitingReview {
				t.Fatalf("应照旧进审核，实际 stage=%s error=%q", got.Stage, got.Error)
			}
			if createN, _ := env.ft.counts(); createN != 1 {
				t.Fatalf("应照旧建草稿，create=%d", createN)
			}
		})
	}
}
