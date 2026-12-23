package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
)

func seedManualCMSJob(t *testing.T, env *publishTestEnv, stage string, newsID int64, title string) publishJob {
	t.Helper()
	job, created, err := env.store.createSeeded(
		fmt.Sprintf("site:https://mp.weixin.qq.com/s/manual-cms-%d", newsID),
		fmt.Sprintf("https://mp.weixin.qq.com/s/manual-cms-%d", newsID),
		func(j *publishJob) {
			j.Stage = stage
			j.Title = title
			j.FoodTalksNewsID = newsID
			j.ReviewCardMsgIDs = map[string]string{"oc_test": "om_test"}
			if stage == publishStageFailed {
				j.FailedStage = publishStageStaging
				j.Error = "FoodTalks 业务错误 code=1 msg=不允许将已发布的资讯改为草稿状态！"
			}
		},
	)
	if err != nil || !created {
		t.Fatalf("seed job: created=%v err=%v", created, err)
	}
	return job
}

func TestReviewDoneCardNotesManualCMSPublish(t *testing.T) {
	job := reviewCardTestJob(publishStagePublished)
	job.PublicationAction = publishPublicationActionManualCMS
	body := cardJSON(t, buildReviewDoneCard(job))
	if !strings.Contains(body, "已发布") {
		t.Fatalf("后台发布卡必须带已发布标签: %s", body)
	}
	if !strings.Contains(body, "这篇文章是人工手动后台发布") {
		t.Fatalf("后台发布卡必须备注人工手动后台发布: %s", body)
	}
	if !strings.Contains(body, "确认本文已由人工在后台发布") {
		t.Fatalf("后台发布卡必须写清操作留痕: %s", body)
	}
	if strings.Contains(body, "通过并发布了本文") {
		t.Fatalf("后台发布不得伪装成审核通过: %s", body)
	}
}

func TestAckManualCMSPublicationDoesNotUpdateNews(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	title := "餐饮零食化，火了猪油渣"
	job := seedManualCMSJob(t, env, publishStageFailed, 62848, title)
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 62848, Title: title, PublishStatus: foodtalks.PublishStatusPublished, SourceName: "惊蛰研究所",
	}}
	env.ft.mu.Unlock()

	got, err := env.pipeline.ackManualCMSPublication(context.Background(), job.ID)
	if err != nil {
		t.Fatalf("ack: %v", err)
	}
	if got.Stage != publishStagePublished {
		t.Fatalf("应记为已发布，实际 %s", got.Stage)
	}
	if got.PublicationAction != publishPublicationActionManualCMS {
		t.Fatalf("publication_action=%q", got.PublicationAction)
	}
	if got.ArticleURL != "https://www.foodtalks.cn/news/62848" {
		t.Fatalf("article_url=%q", got.ArticleURL)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("后台对账不得调用 UpdateNews，实际 update=%d", updateN)
	}
	if len(env.notified) == 0 {
		t.Fatal("应对已有审核卡发出刷新")
	}
}

func TestAckManualCMSPublicationRejectsWhenCMSNotPublished(t *testing.T) {
	env := newPublishTestEnv(t)
	job := seedManualCMSJob(t, env, publishStageFailed, 62847, "蛋白质焦虑，带来了多少新生意")
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 62847, Title: job.Title, PublishStatus: foodtalks.PublishStatusDraft,
	}}
	env.ft.mu.Unlock()

	got, err := env.pipeline.ackManualCMSPublication(context.Background(), job.ID)
	if err == nil {
		t.Fatalf("网站未发布时应失败，实际 job=%+v", got)
	}
	if got.Stage != publishStageFailed {
		t.Fatalf("失败时不得改阶段，实际 %s", got.Stage)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("核对失败也不得 UpdateNews，实际 update=%d", updateN)
	}
}

func TestStageStageAcksWhenCMSAlreadyPublished(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	title := "从山姆30年里，看见长期主义"
	job := seedManualCMSJob(t, env, publishStageStaging, 62846, title)
	if _, err := env.store.Update(job.ID, func(current *publishJob) {
		current.ContentHTML = "<p>正文</p>"
		current.ContentVersion = 1
		current.StagingTarget = currentFoodTalksTarget()
	}); err != nil {
		t.Fatalf("prepare staging job: %v", err)
	}
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 62846, Title: title, PublishStatus: foodtalks.PublishStatusPublished,
	}}
	env.ft.mu.Unlock()

	current, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if err := env.pipeline.stageStage(context.Background(), current); err != nil {
		t.Fatalf("stageStage: %v", err)
	}
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if got.Stage != publishStagePublished || got.PublicationAction != publishPublicationActionManualCMS {
		t.Fatalf("已发布稿应只对账，实际 stage=%s action=%s", got.Stage, got.PublicationAction)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("已发布稿再暂存不得 UpdateNews，实际 update=%d", updateN)
	}
}

func TestAckCMSPublishedHTTP(t *testing.T) {
	env := newPublishTestEnv(t)
	mux := newPublishTestMux(t, env)
	title := "蛋白质焦虑，带来了多少新生意"
	job := seedManualCMSJob(t, env, publishStageAssessing, 62847, title)
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 62847, Title: title, PublishStatus: foodtalks.PublishStatusPublished,
	}}
	env.ft.mu.Unlock()

	if rec := doPublishReq(mux, http.MethodPost, fmt.Sprintf("/api/publish/jobs/%d/ack-cms-published", job.ID), "", false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("无凭证应 401，实际 %d", rec.Code)
	}
	if rec := doPublishServiceReq(mux, http.MethodPost, fmt.Sprintf("/api/publish/jobs/%d/ack-cms-published", job.ID), ""); rec.Code == http.StatusOK {
		t.Fatalf("同步服务凭证不得标记后台发布，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	rec := doPublishReq(mux, http.MethodPost, fmt.Sprintf("/api/publish/jobs/%d/ack-cms-published", job.ID), "", true)
	if rec.Code != http.StatusOK {
		t.Fatalf("管理员应对账成功，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		Acked bool                  `json:"acked"`
		Job   publishSyncJobSummary `json:"job"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || !body.Acked || body.Job.Stage != publishStagePublished {
		t.Fatalf("响应应是已发布: err=%v body=%s", err, rec.Body.String())
	}
	if body.Job.PublicationAction != publishPublicationActionManualCMS {
		t.Fatalf("publication_action=%q", body.Job.PublicationAction)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("HTTP 对账不得 UpdateNews，实际 update=%d", updateN)
	}
}

func TestSyncManualCMSPublicationsUpdatesAwaitingReviewCard(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	title := "餐饮零食化，火了猪油渣"
	job := seedManualCMSJob(t, env, publishStageAwaitingReview, 62848, title)
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 62848, Title: title, PublishStatus: foodtalks.PublishStatusPublished, SourceName: "惊蛰研究所",
	}}
	env.ft.mu.Unlock()

	env.pipeline.syncManualCMSPublications(context.Background())
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if got.Stage != publishStagePublished || got.PublicationAction != publishPublicationActionManualCMS {
		t.Fatalf("待审卡应对账为后台已发布，实际 stage=%s action=%s", got.Stage, got.PublicationAction)
	}
	if len(env.notified) == 0 {
		t.Fatal("应对群里已有审核卡发出刷新")
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("定时对账不得 UpdateNews，实际 update=%d", updateN)
	}
}

func TestSyncManualCMSPublicationsLeavesDraftJobsAlone(t *testing.T) {
	env := newPublishTestEnv(t)
	job := seedManualCMSJob(t, env, publishStageAwaitingReview, 62847, "蛋白质焦虑，带来了多少新生意")
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 62847, Title: job.Title, PublishStatus: foodtalks.PublishStatusDraft,
	}}
	env.ft.mu.Unlock()

	env.pipeline.syncManualCMSPublications(context.Background())
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("网站仍是草稿时不得改阶段，实际 %s", got.Stage)
	}
	if len(env.notified) != 0 {
		t.Fatalf("草稿不得刷卡，实际 notified=%d", len(env.notified))
	}
}

func TestSyncManualCMSPublicationsSkipsStaleJobs(t *testing.T) {
	// 2026-10-12 网站侧反馈分页查询过多：39 篇待审稿（多为 7、8 月积压）每 2 分钟
	// 各调一次标题检索。超过 7 天没建单也没发卡的稿不再定时对账。
	env := newPublishTestEnv(t)
	now := time.Now().UTC()
	stale := seedManualCMSJob(t, env, publishStageAwaitingReview, 63101, "七月积压待审稿")
	resent := seedManualCMSJob(t, env, publishStageAwaitingReview, 63102, "重新同步后刚发卡")
	fresh := seedManualCMSJob(t, env, publishStageAwaitingReview, 63103, "今天刚建的待审稿")
	for _, tc := range []struct {
		id         int64
		createdAt  time.Time
		cardSentAt time.Time
	}{
		{stale.ID, now.Add(-80 * 24 * time.Hour), now.Add(-79 * 24 * time.Hour)},
		{resent.ID, now.Add(-80 * 24 * time.Hour), now.Add(-time.Hour)},
	} {
		if _, err := env.store.Update(tc.id, func(j *publishJob) {
			j.CreatedAt = tc.createdAt.Format(time.RFC3339)
			j.NotificationSentAt = tc.cardSentAt.Format(time.RFC3339)
		}); err != nil {
			t.Fatalf("backdate #%d: %v", tc.id, err)
		}
	}
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{
		{ID: 63101, Title: stale.Title, PublishStatus: foodtalks.PublishStatusPublished},
		{ID: 63102, Title: resent.Title, PublishStatus: foodtalks.PublishStatusPublished},
		{ID: 63103, Title: fresh.Title, PublishStatus: foodtalks.PublishStatusPublished},
	}
	env.ft.mu.Unlock()

	env.pipeline.syncManualCMSPublications(context.Background())

	env.ft.mu.Lock()
	calls := env.ft.searchCalls
	env.ft.mu.Unlock()
	// 单页兜底对账：不论近期有多少篇待比对卡片，本轮只发 1 次单页列表请求，命中直接落盘改卡不再二次查站。
	if calls != 1 {
		t.Fatalf("应只发 1 次单页列表请求并同时完成两篇近期稿对账，实际 %d 次", calls)
	}
	for _, want := range []struct {
		id    int64
		stage string
	}{
		{stale.ID, publishStageAwaitingReview},
		{resent.ID, publishStagePublished},
		{fresh.ID, publishStagePublished},
	} {
		got, err := env.store.ByID(want.id)
		if err != nil {
			t.Fatalf("reload #%d: %v", want.id, err)
		}
		if got.Stage != want.stage {
			t.Fatalf("#%d 应为 %s，实际 %s", want.id, want.stage, got.Stage)
		}
	}
}

func TestCMSPublicationSyncWaitFollowsTidalHours(t *testing.T) {
	cases := []struct {
		name string
		now  time.Time
		want time.Duration
		busy bool
	}{
		{"上班前一分钟提前醒", time.Date(2026, 8, 19, 8, 29, 0, 0, beijing.Zone), time.Minute, false},
		{"八点半整点开始半小时", time.Date(2026, 8, 19, 8, 30, 0, 0, beijing.Zone), 30 * time.Minute, true},
		{"中午仍是半小时", time.Date(2026, 8, 19, 12, 0, 0, 0, beijing.Zone), 30 * time.Minute, true},
		{"下班前一分钟提前醒", time.Date(2026, 8, 19, 17, 59, 0, 0, beijing.Zone), time.Minute, true},
		{"十八点整改一小时", time.Date(2026, 8, 19, 18, 0, 0, 0, beijing.Zone), time.Hour, false},
		{"夜里一小时", time.Date(2026, 8, 19, 22, 0, 0, 0, beijing.Zone), time.Hour, false},
		{"凌晨一小时，不一次睡到上班", time.Date(2026, 8, 19, 0, 0, 0, 0, beijing.Zone), time.Hour, false},
		{"UTC 零点半等于北京八点半", time.Date(2026, 8, 19, 0, 30, 0, 0, time.UTC), 30 * time.Minute, true},
		{"UTC 十点等于北京十八点", time.Date(2026, 8, 19, 10, 0, 0, 0, time.UTC), time.Hour, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := defaultJobIntervals.cmsPeakWindow.contains(tc.now); got != tc.busy {
				t.Fatalf("busy=%v, want %v", got, tc.busy)
			}
			if got := defaultJobIntervals.cmsWait(tc.now); got != tc.want {
				t.Fatalf("wait=%s, want %s", got, tc.want)
			}
		})
	}
}

func TestCMSPublicationSyncIntervalHonorsOverride(t *testing.T) {
	p := &publishPipeline{cmsSyncInterval: 5 * time.Second}
	if got := p.cmsPublicationSyncInterval(); got != 5*time.Second {
		t.Fatalf("override=%s", got)
	}
	p = &publishPipeline{now: func() time.Time {
		return time.Date(2026, 8, 19, 12, 0, 0, 0, beijing.Zone)
	}}
	if got := p.cmsPublicationSyncInterval(); got != 30*time.Minute {
		t.Fatalf("白天潮汐=%s", got)
	}
	p.now = func() time.Time {
		return time.Date(2026, 8, 19, 22, 0, 0, 0, beijing.Zone)
	}
	if got := p.cmsPublicationSyncInterval(); got != time.Hour {
		t.Fatalf("夜里潮汐=%s", got)
	}
}

func TestSyncManualCMSPublicationsStopsRoundOnUnauthorized(t *testing.T) {
	// 2026-09-24 事故：凭证失效后每轮对每个待审单各检索一次、各记一条 401 日志，
	// 每天约 2.5 万行。凭证失效对所有任务同样成立，本轮应在第一次 401 后停下。
	env := newPublishTestEnv(t)
	jobs := []publishJob{
		seedManualCMSJob(t, env, publishStageAwaitingReview, 63001, "凭证失效对账一"),
		seedManualCMSJob(t, env, publishStageAwaitingReview, 63002, "凭证失效对账二"),
		seedManualCMSJob(t, env, publishStageAwaitingReview, 63003, "凭证失效对账三"),
	}
	env.ft.mu.Lock()
	env.ft.searchAuthFail = true
	env.ft.mu.Unlock()

	env.pipeline.syncManualCMSPublications(context.Background())

	env.ft.mu.Lock()
	calls := env.ft.searchCalls
	env.ft.mu.Unlock()
	if calls != 1 {
		t.Fatalf("凭证失效后本轮应只检索 1 次，实际 %d 次", calls)
	}
	for _, job := range jobs {
		got, err := env.store.ByID(job.ID)
		if err != nil {
			t.Fatalf("reload #%d: %v", job.ID, err)
		}
		if got.Stage != publishStageAwaitingReview {
			t.Fatalf("凭证失效不得改任务阶段，#%d 实际 %s", job.ID, got.Stage)
		}
	}
}

// TestCMSPublicationSyncDoesNotHoldWorkerPool 对账死循环不进 worker 池：否则部署重启时池子
// 永远等不完，每次都干等满 30 秒才退出，端口已关的这段时间请求全是 502（2026-11-01）。
func TestCMSPublicationSyncDoesNotHoldWorkerPool(t *testing.T) {
	p := &publishPipeline{cmsSyncInterval: time.Hour}
	p.enableBoundedWorkers(1, 1)
	p.startCMSPublicationSync()
	ran := make(chan struct{})
	p.spawn(func() { close(ran) })
	select {
	case <-ran:
	case <-time.After(time.Second):
		t.Fatalf("对账循环占住了唯一的 worker，别的任务排不上")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := p.shutdownWorkers(ctx); err != nil {
		t.Fatalf("对账循环在跑时 worker 池应能马上停下：%v", err)
	}
}

func TestSyncManualCMSPublicationsUpdatesAwaitingAutoReprintCard(t *testing.T) {
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	fixedNow := time.Date(2026, 12, 22, 14, 30, 0, 0, time.UTC) // 北京时间 22:30
	env.pipeline.now = func() time.Time { return fixedNow }

	var updatedCards []struct {
		msgID string
		card  map[string]any
	}
	env.pipeline.updateCard = func(_ context.Context, msgID string, card map[string]any) error {
		updatedCards = append(updatedCards, struct {
			msgID string
			card  map[string]any
		}{msgID: msgID, card: card})
		return nil
	}

	// 1. 正式站待审自动转载（无草稿 FoodTalksNewsID==0），匹配近期后台手工发布
	recentJob, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint-cms-1", "https://mp.weixin.qq.com/s/reprint-cms-1", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "伊利、大窑等近二十款礼盒上新"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_cms_1"
		j.CreatedAt = fixedNow.Add(-2 * time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}
	// 2. 只有 60 天前同名老稿的待审转载：绝不误认
	oldMatchJob, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint-cms-old", "https://mp.weixin.qq.com/s/reprint-cms-old", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "同名旧闻不该误认"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_cms_old"
		j.CreatedAt = fixedNow.Add(-time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}
	// 3. 历史测试站自动转载：只读，绝不对账
	retiredJob, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint-cms-retired", "https://mp.weixin.qq.com/s/reprint-cms-retired", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteTest
		j.Stage = publishStageAwaitingReview
		j.Title = "伊利、大窑等近二十款礼盒上新"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_cms_retired"
		j.CreatedAt = fixedNow.Add(-time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}

	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{
		{ID: 64101, Title: "伊利、大窑等近二十款礼盒上新", PublishStatus: foodtalks.PublishStatusDraft, PublishTime: "2026-12-22 21:00:00"},
		{ID: 64102, Title: "伊利、大窑等近二十款礼盒上新", PublishStatus: foodtalks.PublishStatusPublished, IsBanned: 1, PublishTime: "2026-12-22 21:10:00"},
		{ID: 64103, Title: "伊利、大窑等近二十款礼盒上新", PublishStatus: foodtalks.PublishStatusPublished, IsBanned: 0, PublishTime: "2026-12-22 21:15:00"},
		{ID: 60001, Title: "同名旧闻不该误认", PublishStatus: foodtalks.PublishStatusPublished, IsBanned: 0, PublishTime: "2026-10-01 10:00:00"},
	}
	env.ft.mu.Unlock()

	env.pipeline.syncManualCMSPublications(context.Background())

	got, err := env.store.ByID(recentJob.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stage != publishStagePublished || got.FoodTalksNewsID != 64103 ||
		got.ArticleURL != "https://www.foodtalks.cn/news/64103" ||
		got.PublicationAction != publishPublicationActionManualCMS ||
		publishUnpublishAvailable(got, fixedNow) {
		t.Fatalf("正式站待审转载应对账为后台已发布且不开下线: %+v", got)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("后台对账绝不能调用 UpdateNews，实际 %d", updateN)
	}
	if len(updatedCards) != 1 || updatedCards[0].msgID != "om_reprint_cms_1" {
		t.Fatalf("应原位更新正式站待审转载卡，实际 %+v", updatedCards)
	}
	raw := cardJSON(t, updatedCards[0].card)
	if !strings.Contains(raw, "转载已发布") || !strings.Contains(raw, "打开官网文章") || !strings.Contains(raw, "已在后台手动发布") {
		t.Fatalf("自动转载后台对账卡面不符: %s", raw)
	}

	if gotOld, _ := env.store.ByID(oldMatchJob.ID); gotOld.Stage != publishStageAwaitingReview {
		t.Fatalf("60 天前同名旧闻不应误认，实际 %s", gotOld.Stage)
	}
	if gotRet, _ := env.store.ByID(retiredJob.ID); gotRet.Stage != publishStageAwaitingReview {
		t.Fatalf("历史测试站转载单不应被改动，实际 %s", gotRet.Stage)
	}
	env.ft.mu.Lock()
	calls := env.ft.searchCalls
	env.ft.mu.Unlock()
	if calls != 1 {
		t.Fatalf("两张正式站待审转载卡本轮只应发 1 次单页列表请求，实际 %d", calls)
	}
}

func TestSyncManualCMSPublicationsSkipsExpiredCardsAndZeroRequestsWhenNoneActive(t *testing.T) {
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	fixedNow := time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC) // 北京时间 10:00
	env.pipeline.now = func() time.Time { return fixedNow }

	// 1. 超过 30 小时审稿期限的自动转载卡（即使关卡协程还没来得及关）
	expiredReprint, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint-exp-30h", "https://mp.weixin.qq.com/s/reprint-exp-30h", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "已过 30 小时自动转载"
		j.ReviewCardMsgID = "om_exp_30h"
		j.CreatedAt = fixedNow.Add(-31 * time.Hour).Format(time.RFC3339)
		j.ReviewEnteredAt = fixedNow.Add(-31 * time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}
	// 2. 飞书 14 天过期标记的卡片
	expiredCardState, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/card-exp-state", "https://mp.weixin.qq.com/s/card-exp-state", func(j *publishJob) {
		j.Stage = publishStageAwaitingReview
		j.Title = "飞书已标过期卡"
		j.FoodTalksNewsID = 64201
		j.ReviewCardMsgID = "om_exp_state"
		j.NotificationState = publishNotificationStateExpired
		j.CreatedAt = fixedNow.Add(-2 * time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}
	// 3. 飞书发卡已满 14 天（即便 CreatedAt 异常为空也不入列）
	expiredCard14d, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/card-exp-14d", "https://mp.weixin.qq.com/s/card-exp-14d", func(j *publishJob) {
		j.Stage = publishStageAwaitingReview
		j.Title = "飞书 14 天到期卡"
		j.FoodTalksNewsID = 64202
		j.ReviewCardMsgID = "om_exp_14d"
		j.CreatedAt = ""
		j.NotificationSentAt = fixedNow.Add(-15 * 24 * time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}
	// 4. 群里根本没发过卡片的任务
	noCard, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/no-card-job", "https://mp.weixin.qq.com/s/no-card-job", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "未发卡任务"
		j.CreatedAt = fixedNow.Add(-time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}

	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{
		{ID: 64200, Title: "已过 30 小时自动转载", PublishStatus: foodtalks.PublishStatusPublished, PublishTime: "2026-12-23 09:00:00"},
		{ID: 64201, Title: "飞书已标过期卡", PublishStatus: foodtalks.PublishStatusPublished, PublishTime: "2026-12-23 09:00:00"},
		{ID: 64202, Title: "飞书 14 天到期卡", PublishStatus: foodtalks.PublishStatusPublished, PublishTime: "2026-12-23 09:00:00"},
		{ID: 64203, Title: "未发卡任务", PublishStatus: foodtalks.PublishStatusPublished, PublishTime: "2026-12-23 09:00:00"},
	}
	env.ft.mu.Unlock()

	env.pipeline.syncManualCMSPublications(context.Background())

	env.ft.mu.Lock()
	calls := env.ft.searchCalls
	env.ft.mu.Unlock()
	if calls != 0 {
		t.Fatalf("群里没有任何未过期待比对卡片时必须 0 次请求官网，实际 %d 次", calls)
	}
	for _, id := range []int64{expiredReprint.ID, expiredCardState.ID, expiredCard14d.ID, noCard.ID} {
		got, _ := env.store.ByID(id)
		if got.Stage != publishStageAwaitingReview {
			t.Fatalf("过期或无卡任务 #%d 不得被自动改状态，实际 %s", id, got.Stage)
		}
	}
}

func TestCMSPublishedSyncPushEndpoint(t *testing.T) {
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	fixedNow := time.Date(2026, 12, 23, 2, 0, 0, 0, time.UTC)
	env.pipeline.now = func() time.Time { return fixedNow }

	var updatedCards []struct {
		msgID string
		card  map[string]any
	}
	env.pipeline.updateCard = func(_ context.Context, msgID string, card map[string]any) error {
		updatedCards = append(updatedCards, struct {
			msgID string
			card  map[string]any
		}{msgID: msgID, card: card})
		return nil
	}

	mux := newPublishTestMux(t, env)

	// 1. 鉴权和入参检查
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/cms-published-sync", `{"articles":[{"news_id":1,"title":"甲"}]}`, false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("无凭证应 401，实际 %d", rec.Code)
	}
	if rec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/cms-published-sync", `{"site":"test","articles":[{"news_id":1,"title":"甲"}]}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("非正式站应 400，实际 %d", rec.Code)
	}
	if rec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/cms-published-sync", `{"articles":[]}`); rec.Code != http.StatusBadRequest {
		t.Fatalf("空列表应 400，实际 %d", rec.Code)
	}

	// 2. 群里无待比对卡片：直接返回 checked=0，零官网请求
	emptyRec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/cms-published-sync", `{"site":"production","articles":[{"news_id":64301,"title":"任意标题","published_at":"2026-12-23T01:30:00Z"}]}`)
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("空队列推送应 200，实际 %d body=%s", emptyRec.Code, emptyRec.Body.String())
	}
	var emptyRes cmsPublishedSyncResult
	_ = json.Unmarshal(emptyRec.Body.Bytes(), &emptyRes)
	if emptyRes.Checked != 0 || emptyRes.Matched != 0 || emptyRes.Updated != 0 {
		t.Fatalf("无待比对卡片时应直接短路：%+v", emptyRes)
	}

	// 3. 放入有效待审自动转载 + 有效待审普通稿 + 过期自动转载 + 历史测试站转载
	activeReprint, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/push-reprint-active", "https://mp.weixin.qq.com/s/push-reprint-active", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "烘焙 Omakase 拿捏白领"
		j.SourceName = "红餐网"
		j.ReviewCardMsgID = "om_push_reprint_active"
		j.CreatedAt = fixedNow.Add(-2 * time.Hour).Format(time.RFC3339)
		j.ReviewEnteredAt = fixedNow.Add(-2 * time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}
	activeNormal := seedManualCMSJob(t, env, publishStageAwaitingReview, 64302, "普通待审稿")
	expiredReprint, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/push-reprint-expired", "https://mp.weixin.qq.com/s/push-reprint-expired", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "已过期的自动转载"
		j.ReviewCardMsgID = "om_push_reprint_expired"
		j.CreatedAt = fixedNow.Add(-32 * time.Hour).Format(time.RFC3339)
		j.ReviewEnteredAt = fixedNow.Add(-32 * time.Hour).Format(time.RFC3339)
	})
	if err != nil {
		t.Fatal(err)
	}

	body := `{
		"site":"production",
		"articles":[
			{"news_id":64301,"title":"烘焙 Omakase 拿捏白领","published_at":"2026-12-23T01:40:00Z"},
			{"news_id":64302,"title":"普通待审稿","published_at":"2026-12-23T01:45:00Z"},
			{"news_id":64303,"title":"已过期的自动转载","published_at":"2026-12-23T01:50:00Z"}
		]
	}`
	rec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/cms-published-sync", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("推送比对应 200，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	var res cmsPublishedSyncResult
	_ = json.Unmarshal(rec.Body.Bytes(), &res)
	if res.Checked != 2 || res.Matched != 2 || res.Updated != 2 || res.Errors != 0 {
		t.Fatalf("只应比对 2 张未过期有效卡并全部更新，实际 %+v", res)
	}
	env.ft.mu.Lock()
	searchCalls := env.ft.searchCalls
	env.ft.mu.Unlock()
	if searchCalls != 0 {
		t.Fatalf("资讯订阅推送触发的改卡必须 0 次请求 FoodTalks 后台，实际 %d 次", searchCalls)
	}
	gotReprint, _ := env.store.ByID(activeReprint.ID)
	if gotReprint.Stage != publishStagePublished || gotReprint.FoodTalksNewsID != 64301 || gotReprint.PublicationAction != publishPublicationActionManualCMS {
		t.Fatalf("有效转载卡未更新: %+v", gotReprint)
	}
	gotNormal, _ := env.store.ByID(activeNormal.ID)
	if gotNormal.Stage != publishStagePublished || gotNormal.PublicationAction != publishPublicationActionManualCMS {
		t.Fatalf("有效普通卡未更新: %+v", gotNormal)
	}
	gotExp, _ := env.store.ByID(expiredReprint.ID)
	if gotExp.Stage != publishStageAwaitingReview {
		t.Fatalf("已过期转载卡不得加入比对被改状态: %+v", gotExp)
	}
	if len(updatedCards) == 0 || !strings.Contains(cardJSON(t, updatedCards[0].card), "已在后台手动发布") {
		t.Fatalf("转载群卡应原位刷新并标明已在后台手动发布: %+v", updatedCards)
	}
}
