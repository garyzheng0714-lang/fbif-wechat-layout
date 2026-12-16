package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	stalePath   = "/api/publish/ops/close-stale-reviews"
	staleOld    = "2026-11-29T02:00:00Z"
	staleBefore = "2026-12-13T10:04:00Z"
	staleDry    = `{"site":"test","before":"2026-12-13T10:04:00Z","dry_run":true}`
	staleRun    = `{"site":"test","before":"2026-12-13T10:04:00Z","dry_run":false,"expected":{"flash":1,"reprint":1}}`
)

func oldFlash(id int64) flashJob {
	return flashJob{ID: id, ArticleID: fmt.Sprintf("article-%d", id), Version: 1, Stage: flashStageAwaitingReview,
		CreatedAt: staleOld, ReviewEnteredAt: "2026-12-13T10:03:59Z", FoodTalksSite: foodTalksSiteTest,
		CardChatID: "oc_flash_test", CardMessageID: fmt.Sprintf("om_flash_%d", id),
		Draft: &flashDraft{Title: "测试快讯"}, Checks: &flashChecks{Version: 1, Risk: opsTestRisk(riskcheck.LevelPass)}}
}

func oldReprint(id int64) publishJob {
	return publishJob{ID: id, Flow: publishFlowAutoReprint, Stage: publishStageAwaitingReview, RiskLevel: riskcheck.LevelPass,
		SourceKey: fmt.Sprintf("example-%d", id), SourceURL: "https://example.com/article", Title: "测试转载",
		CreatedAt: staleOld, ReviewEnteredAt: "2026-12-13T18:03:59.999+08:00", FoodTalksSite: foodTalksSiteTest,
		StagingTarget: "test", FoodTalksNewsID: id, publishJobReviewCard: publishJobReviewCard{ReviewCardMsgID: fmt.Sprintf("om_reprint_%d", id)}}
}

type staleReviewTest struct {
	env          *publishTestEnv
	flash        *flashTestEnv
	mux          *http.ServeMux
	super, admin string
}

func newStaleReviewTest(t *testing.T, flashes []flashJob, jobs []publishJob) *staleReviewTest {
	t.Helper()
	opsEnv(t)
	t.Setenv(publishAdminServiceTokenEnv, testPublishAdminToken)
	t.Setenv(publishSyncServiceTokenEnv, testPublishSyncServiceToken)
	e := &staleReviewTest{env: newReprintTestEnv(t), flash: newFlashTestEnv(t), mux: http.NewServeMux()}
	p := e.env.pipeline
	p.flash = e.flash.p
	p.now = func() time.Time { return staleReviewCutoff.Add(time.Hour) }
	p.updateCard = func(context.Context, string, map[string]any) error { return nil }
	p.reviewMemberName = func(context.Context, publishJob, string) (string, error) {
		t.Error("清理不能查审核人的名字")
		return "", errors.New("没有审核人")
	}
	if err := p.flash.store.WriteLocked(flashJobDocument{Jobs: flashes}); err != nil {
		t.Fatal(err)
	}
	if err := p.store.WriteLocked(publishJobDocument{Jobs: jobs}); err != nil {
		t.Fatal(err)
	}
	auth := newTestAuthService(t, &fakeFeishuProvider{})
	auth.config.SuperAdminIDs = map[string]struct{}{"ou_super": {}}
	e.super = mustSessionForUser(t, auth, authUser{ID: "feishu:ou_super", FeishuOpenID: "ou_super", AuthMode: authModeFeishu, Status: authUserActive})
	e.admin = mustSessionForUser(t, auth, authUser{ID: "feishu:ou_admin", FeishuOpenID: "ou_admin", AuthMode: authModeFeishu, Status: authUserActive, Role: authRoleAdmin})
	registerPublishRoutes(e.mux, p, auth)
	return e
}

func (e *staleReviewTest) request(t *testing.T, method, user, body string, want int, out any) {
	t.Helper()
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, requestWithSession(method, stalePath, user, []byte(body)))
	if rec.Code != want {
		t.Fatalf("%s 返回 %d，希望 %d：%s", method, rec.Code, want, rec.Body.String())
	}
	if out != nil {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
}

func (e *staleReviewTest) wait(t *testing.T) staleReviewProgress {
	t.Helper()
	limit := time.Now().Add(6 * time.Second)
	for {
		var progress staleReviewProgress
		e.request(t, "GET", e.super, "", 200, &progress)
		if progress.State == "done" {
			return progress
		}
		if time.Now().After(limit) {
			t.Fatalf("清理没跑完：%+v", progress)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestStaleReviewScopeAndGuards(t *testing.T) {
	var flashes []flashJob
	var jobs []publishJob
	for id := int64(1); id <= 148; id++ {
		f := oldFlash(id)
		f.StatusCallback.URL = "https://example.com/flash"
		flashes = append(flashes, f)
	}
	for id := int64(1); id <= 165; id++ {
		j := oldReprint(id)
		j.StatusCallback.URL = "https://example.com/job"
		jobs = append(jobs, j)
	}
	flashes[0].FoodTalksSite, flashes[0].ReviewEnteredAt, jobs[0].ReviewEnteredAt = "", "", ""
	flashes[0].StatusCallback.URL, jobs[0].StatusCallback.URL = "", ""
	flashes[1].StatusCallback.State, jobs[1].StatusCallback.State = statuscallback.Gone, statuscallback.Gone
	flashes[2].StatusCallback.State, jobs[2].StatusCallback.State = statuscallback.DeadLetter, statuscallback.DeadLetter
	for i, at := range []string{staleBefore, "2026-12-13T19:00:00+08:00", "时间不明"} {
		f, j := oldFlash(int64(621+i)), oldReprint(int64(621+i))
		f.ReviewEnteredAt, j.ReviewEnteredAt = at, at
		f.MachineReview, j.MachineReview = reviewHold, reviewHold
		flashes, jobs = append(flashes, f), append(jobs, j)
	}
	f, j := oldFlash(700), oldReprint(700)
	f.FoodTalksSite, j.FoodTalksSite = "production", "production"
	flashes, jobs = append(flashes, f), append(jobs, j)
	j = oldReprint(701)
	j.FoodTalksSite, j.StagingTarget = "", ""
	jobs = append(jobs, j)
	j = oldReprint(702)
	j.Flow = ""
	jobs = append(jobs, j)
	j = oldReprint(703)
	j.StagingTarget = "production"
	jobs = append(jobs, j)
	for i, stage := range []string{flashStageChecking, flashStagePublishing, flashStagePublished, flashStageFailed, flashStageRejected, flashStageOffline} {
		f := oldFlash(int64(800 + i))
		f.Stage = stage
		flashes = append(flashes, f)
	}
	for i, stage := range []string{publishStageAssessingReview, publishStagePublicizing, publishStagePublished, publishStageFailed, publishStageRejected, publishStageOffline} {
		j := oldReprint(int64(800 + i))
		j.Stage = stage
		jobs = append(jobs, j)
	}
	e := newStaleReviewTest(t, flashes, jobs)
	p := e.env.pipeline
	for _, method := range []string{"GET", "POST"} {
		e.request(t, method, "", staleDry, 401, nil)
		e.request(t, method, e.admin, staleDry, 403, nil)
		if rec := doPublishReq(e.mux, method, stalePath, staleDry, true); rec.Code != 401 {
			t.Fatal("管理服务令牌不能代超级管理员进来")
		}
	}
	// 包括重新写一遍相同数据在内，空跑、条件不符和部署暂停都不得写盘。
	written := func() { t.Error("不该写任务库") }
	p.store.Written, p.flash.store.Written = written, written
	for _, body := range []string{
		strings.Replace(staleDry, "test", "production", 1), strings.Replace(staleRun, "test", "production", 1),
		strings.Replace(staleDry, staleBefore, "2026-12-13T10:04:01Z", 1),
		`{"site":"test","dry_run":true}`, `{"site":"test","before":"2026-12-13T10:04:00Z"}`,
		strings.Replace(staleDry, "true", "null", 1), staleDry + staleRun,
	} {
		e.request(t, "POST", e.super, body, 400, nil)
	}
	now := p.now
	p.now = func() time.Time { return staleReviewCutoff.Add(-time.Second) }
	e.request(t, "POST", e.super, staleDry, 400, nil)
	p.now = now
	t.Setenv(deploymentWritesPausedEnv, "1")
	e.request(t, "POST", e.super, staleDry, 503, nil)
	e.request(t, "POST", e.super, staleRun, 503, nil)
	t.Setenv(deploymentWritesPausedEnv, "")
	var plan staleReviewPlan
	e.request(t, "POST", e.super, staleDry, 200, &plan)
	for count, line := range map[int]staleReviewList{148: plan.Flash, 165: plan.Reprint} {
		if line.Count != count || len(line.IDs) != count || line.MissingCallback.Count != 1 || !slices.Equal(line.MissingCallback.IDs, []int64{1}) ||
			line.GoneCallback.Count != 1 || !slices.Equal(line.GoneCallback.IDs, []int64{2}) {
			t.Fatalf("范围或回执不对：%+v", line)
		}
		slices.Sort(line.IDs)
		for i, id := range line.IDs {
			if id != int64(i+1) {
				t.Fatalf("第 %d 条混入了 %d", i+1, id)
			}
		}
	}
	for _, body := range []string{strings.Replace(staleDry, "true", "false", 1), strings.Replace(staleRun, `"flash":1`, `"flash":148`, 1),
		strings.Replace(staleRun, `"reprint":1`, `"reprint":165`, 1)} {
		e.request(t, "POST", e.super, body, 409, nil)
	}
	if p.staleReviews.snapshot().State != "idle" {
		t.Fatal("只空跑不应启动清理")
	}
}

func TestStaleReviewCloseAndReceipts(t *testing.T) {
	receiver := newStatusCallbackReceiver(t)
	f, j := oldFlash(1), oldReprint(1)
	f.StatusCallback.URL = receiver.server.URL + "/api/internal/flash-status"
	j.StatusCallback.URL = receiver.url
	f.History, j.History = []opsAction{{Action: "之前的操作"}}, []opsAction{{Action: "之前的操作"}}
	ordinary := oldReprint(2)
	ordinary.Flow = ""
	e := newStaleReviewTest(t, []flashJob{f}, []publishJob{j, ordinary})
	p := e.env.pipeline
	cc := newContribJobStore(contribLineTest, t.TempDir()+"/submissions.json")
	if err := cc.WriteLocked(contribJobDocument{Jobs: []contribJob{{ID: 1, Stage: contribStageAwaitingReview, CreatedAt: staleOld}}}); err != nil {
		t.Fatal(err)
	}
	p.contrib = contribLines{&contribPipeline{store: cc}}
	cb := newPublishStatusCallbacks(p.store)
	var message, content string
	p.updateCard = func(_ context.Context, id string, card map[string]any) error {
		message, content = id, fmt.Sprint(card)
		return nil
	}
	var start staleReviewProgress
	begin := time.Now()
	e.request(t, "POST", e.super, staleRun, 202, &start)
	if start.State != "running" || start.Flash.Total != 1 || start.Reprint.Total != 1 {
		t.Fatal(start)
	}
	e.request(t, "POST", e.super, staleRun, 409, nil)
	result := e.wait(t)
	want := staleReviewCounts{Total: 1, Closed: 1}
	if time.Since(begin) < time.Second/2 || result.Flash != want || result.Reprint != want || result.FinishedAt == "" || len(result.Errors) != 0 {
		t.Fatalf("进度不对或未限速：%+v", result)
	}
	if message != j.ReviewCardMsgID || !strings.Contains(content, "不发 · 系统清理") || len(e.flash.cards.updated) != 1 || !strings.Contains(fmt.Sprint(e.flash.cards.updated), "不发 · 系统清理") {
		t.Fatal("没有在原卡上写明系统清理")
	}
	if c, err := cc.byID(1); err != nil || c.Stage != contribStageAwaitingReview || mustJob(t, e.env, 2).Stage != publishStageAwaitingReview {
		t.Fatal("碰了投稿或普通文章")
	}
	closedFlash := waitFlashStage(t, p.flash, 1, flashStageRejected)
	closedJob := mustJob(t, e.env, 1)
	if closedJob.Stage != publishStageRejected || closedJob.ReviewAction != publishReviewReject || closedJob.FoodTalksNewsID != j.FoodTalksNewsID || closedJob.NotificationSentAt == "" || closedFlash.CardHash == "" {
		t.Fatal("任务没有按不发收尾")
	}
	for _, r := range []opsRecord{closedFlash.opsRecord, closedJob.opsRecord} {
		if len(r.History) != 2 || r.History[0].Action != "之前的操作" || r.History[1].Action != "reject" || r.History[1].Reason != "测试期旧卡清理" || r.History[1].By != "system:stale_cleanup" || r.RejectReason != "" {
			t.Fatalf("清理记录不对：%+v", r)
		}
	}
	ctx := context.Background()
	p.flash.store.Callbacks.Drain(ctx)
	cb.Drain(ctx)
	hits := receiver.received()
	if len(hits) != 2 {
		t.Fatalf("收到 %d 份回执", len(hits))
	}
	verifyStatusCallbackHit(t, hits[1])
	for i, kind := range []string{"publish.flash.status", "publish.job.status"} {
		var push statusCallbackPush
		if err := json.Unmarshal(hits[i].body, &push); err != nil || push.Type != kind || push.Data.JobID != 1 || push.Data.Seq != 1 {
			t.Fatalf("回执不对：%s", hits[i].body)
		}
		var fields map[string]any
		if err := json.Unmarshal(push.Data.Job, &fields); err != nil {
			t.Fatal(err)
		}
		_, reason := fields["reject_reason"]
		if reason || fields["stage"] != "rejected" || fields["reviewed_by"] != "system:stale_cleanup" || fields["reviewed_at"] == nil || fields["auto_published"] != false || fields["foodtalks_site"] != "test" {
			t.Fatalf("回执不能把清理算成人工不发：%s", push.Data.Job)
		}
	}
	assertStaleButtonsBlocked(t, e, j)
	var plan staleReviewPlan
	e.request(t, "POST", e.super, staleDry, 200, &plan)
	if plan.Flash.Count != 0 || plan.Reprint.Count != 0 {
		t.Fatal("已关的卡还在计划里")
	}
	e.request(t, "POST", e.super, staleRun, 409, nil)
	e.request(t, "POST", e.super, strings.Replace(staleRun, `,"reprint":1`, "", 1), 409, nil)
	e.request(t, "POST", e.super, strings.Replace(staleRun, `"flash":1,"reprint":1`, `"flash":0,"reprint":0`, 1), 202, nil)
	if got := e.wait(t); got.Flash.Total != 0 || got.Reprint.Total != 0 || len(mustJob(t, e.env, 1).History) != 2 {
		t.Fatal("重复清理了旧卡")
	}
}

func assertStaleButtonsBlocked(t *testing.T, e *staleReviewTest, j publishJob) {
	t.Helper()
	p := e.env.pipeline
	click := func(raw string) reviewCardOutcome {
		return p.routeCardAction(context.Background(), cardEvent{actor: "ou_reviewer", chat: "oc_flash_test", value: []byte(raw)})
	}
	if out := click(`{"action":"flash_approve","flash_id":1,"version":1}`); out.toastType != "error" || !strings.Contains(out.toastContent, "不能发") {
		t.Fatal(out.toastContent)
	}
	raw := fmt.Sprintf(`{"action":"approve","job_id":%d,"review_version":%q}`, j.ID, publishReviewCardVersion(j))
	if out := click(raw); out.toastType != "info" || !strings.Contains(out.toastContent, "已被处理") {
		t.Fatal(out.toastContent)
	}
	if a, b := e.env.ft.counts(); a+b != 0 || len(e.flash.site.created) != 0 || mustJob(t, e.env, j.ID).Stage != publishStageRejected {
		t.Fatal("过期按钮仍能发布")
	}
	waitFlashStage(t, p.flash, 1, flashStageRejected)
}

func TestStaleReviewChecksAgainAtWrite(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	plan, err := p.staleReviewPlan(staleReviewCutoff)
	if err != nil || len(plan.tasks) != 2 {
		t.Fatalf("清理前读任务：%v", err)
	}
	for _, field := range []string{"站点", "时间", "阶段", "版本", "暂停"} {
		f, j := oldFlash(1), oldReprint(1)
		switch field {
		case "站点":
			f.FoodTalksSite, j.FoodTalksSite = "production", ""
		case "时间":
			f.ReviewEnteredAt, j.ReviewEnteredAt = staleBefore, staleBefore
		case "阶段":
			f.Stage, j.Stage = flashStageChecking, publishStagePublicizing
		case "版本":
			f.Version++
			j.ContentVersion++
		case "暂停":
			t.Setenv(deploymentWritesPausedEnv, "1")
		}
		if _, err := p.flash.store.Update(1, func(cur *flashJob) { *cur = f }); err != nil {
			t.Fatal(err)
		}
		if _, err := p.store.Update(1, func(cur *publishJob) { *cur = j }); err != nil {
			t.Fatal(err)
		}
		for _, task := range plan.tasks {
			if closed, err := p.closeStaleReview(task, staleReviewCutoff); closed || err != nil {
				t.Fatalf("%s 已变应跳过，实际 %v %v", field, closed, err)
			}
		}
	}
	t.Setenv(deploymentWritesPausedEnv, "")
	if _, err := p.flash.reject(1, 1, "ou_reviewer", "duplicate"); err != nil {
		t.Fatal(err)
	}
	if _, err := p.reviewWithRiskVersion(context.Background(), 1, publishReviewReject, "ou_reviewer", "", reviewRefusal{"unsuitable", "仅介绍门店促销"}); err != nil {
		t.Fatal(err)
	}
	p.closeStaleReviews(staleReviewCutoff, plan.tasks)
	progress := p.staleReviews.snapshot()
	f := waitFlashStage(t, p.flash, 1, flashStageRejected)
	j := mustJob(t, e.env, 1)
	if progress.Flash.Skipped != 1 || progress.Reprint.Skipped != 1 || f.ReviewedBy != "ou_reviewer" || j.ReviewedBy != "ou_reviewer" ||
		f.RejectReason != "duplicate" || j.RejectReason != "unsuitable" || len(f.History) != 1 || len(j.History) != 1 {
		t.Fatal("排队期间人点过的卡被覆盖了")
	}
}

func TestStaleReviewFailureContinuesAndCanResume(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	plan, err := p.staleReviewPlan(staleReviewCutoff)
	if err != nil || len(plan.tasks) != 2 {
		t.Fatal(err)
	}
	// 让第一条读不到任务库，第二条转载仍能处理。恢复后只剩一条快讯。
	path := p.flash.store.Path
	p.flash.store.Path = t.TempDir()
	p.closeStaleReviews(staleReviewCutoff, plan.tasks)
	p.flash.store.Path = path
	result := p.staleReviews.snapshot()
	if result.State != "done" || result.Flash.Failed != 1 || result.Reprint.Closed != 1 || len(result.Errors) != 1 || result.Errors[0].ID != 1 ||
		result.Errors[0].Line != opsFlash || result.Errors[0].Error == "" {
		t.Fatalf("单条失败没有记下或中断了：%+v", result)
	}
	e.request(t, "POST", e.super, strings.Replace(staleRun, `"reprint":1`, `"reprint":0`, 1), 202, nil)
	if got := e.wait(t); got.Flash.Closed != 1 || got.Reprint.Total != 0 || len(mustJob(t, e.env, 1).History) != 1 {
		t.Fatalf("重跑应该只处理剩余的快讯：%+v", got)
	}
}

type failingCleanupCards struct {
	*fakeReviewCards
	err error
}

func (c *failingCleanupCards) Update(ctx context.Context, id string, card map[string]any) error {
	_ = c.fakeReviewCards.Update(ctx, id, card)
	return c.err
}

func TestStaleReviewRestartAndExpiredCards(t *testing.T) {
	f, j := oldFlash(1), oldReprint(1)
	e := newStaleReviewTest(t, []flashJob{f}, []publishJob{j})
	p := e.env.pipeline
	// 模拟决定落盘、还没来得及改卡就重启。
	if _, ok, err := p.flash.rejectIf(1, 1, publishStaleCleanupActor, "", staleReviewCutoff); !ok || err != nil {
		t.Fatal(err)
	}
	if _, ok, err := p.rejectIf(1, publishReviewCardVersion(j), publishStaleCleanupActor, staleBefore, reviewRefusal{}, staleReviewCutoff); !ok || err != nil {
		t.Fatal(err)
	}
	p.store = newPublishJobStore(p.store.Path)
	e.env.store = p.store
	p.flash = newFlashPipeline(newFlashJobStore(p.flash.store.Path), foodTalksClients{})
	t.Cleanup(p.flash.Stop)
	p.flash.cards = &failingCleanupCards{e.flash.cards, feishu.ErrMessageExpired}
	calls := 0
	p.updateCard = func(context.Context, string, map[string]any) error { calls++; return feishu.ErrMessageExpired }
	p.flash.recover()
	p.recoverPublishNotification(mustJob(t, e.env, 1))
	flash := waitFlashStage(t, p.flash, 1, flashStageRejected)
	article := mustJob(t, e.env, 1)
	if flash.CardUpdateState != "expired" || article.NotificationState != "expired" || article.Stage != publishStageRejected || flash.CardUpdateAttempts != 1 {
		t.Fatalf("过期卡必须照关并记 expired：%s %s", flash.CardUpdateState, article.NotificationState)
	}
	p.flash.recover()
	p.recoverPublishNotification(article)
	assertStaleButtonsBlocked(t, e, j)
	if len(e.flash.cards.updated) != 1 || calls != 1 || e.flash.cards.sentCount() != 0 || len(e.env.notified) != 0 {
		t.Fatal("过期卡不能重试或补发")
	}
}

func TestStaleReviewCardFailureRetriesOnlyTheCard(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	p.flash.cards = &failingCleanupCards{e.flash.cards, errors.New("暂时没连上")}
	p.updateCard = func(context.Context, string, map[string]any) error { return errors.New("暂时没连上") }
	e.request(t, "POST", e.super, staleRun, 202, nil)
	e.wait(t)
	f := waitFlashStage(t, p.flash, 1, flashStageRejected)
	j := mustJob(t, e.env, 1)
	if !f.pendingCleanupCard() || j.NotificationState != publishNotificationStatePending || len(e.env.notified) != 0 {
		t.Fatal("原卡暂时改不了，应保留更新任务，不补发")
	}
	p.flash.cards = e.flash.cards
	p.updateCard = func(context.Context, string, map[string]any) error { return nil }
	p.flash.Advance(1)
	p.dispatchPublishNotification(1)
	f = waitFlashStage(t, p.flash, 1, flashStageRejected)
	j = mustJob(t, e.env, 1)
	if f.CardUpdateState != "" || f.CardUpdateAttempts != 2 || f.CardHash == "" || j.NotificationState != "" || j.NotificationSentAt == "" || len(f.History) != 1 || len(j.History) != 1 {
		t.Fatal("重试改卡不应重新做决定")
	}
}

type delayedFlashCard struct {
	*fakeReviewCards
	started chan struct{}
	release chan struct{}
}

func (c *delayedFlashCard) Send(ctx context.Context, card map[string]any) (string, error) {
	close(c.started)
	select {
	case <-ctx.Done():
		return "", ctx.Err()
	case <-c.release:
		return c.fakeReviewCards.Send(ctx, card)
	}
}

func TestStaleReviewWhileOriginalCardIsOnTheWay(t *testing.T) {
	f := oldFlash(1)
	f.CardMessageID = ""
	e := newStaleReviewTest(t, []flashJob{f}, nil)
	p := e.env.pipeline
	cards := &delayedFlashCard{e.flash.cards, make(chan struct{}), make(chan struct{})}
	p.flash.cards = cards
	p.flash.Kick(f.ID)
	select {
	case <-cards.started:
	case <-time.After(3 * time.Second):
		t.Fatal("没有开始送原卡")
	}
	closed, err := p.closeStaleReview(staleReviewTask{line: flashOpsLine, id: 1, flashVersion: 1}, staleReviewCutoff)
	close(cards.release)
	if err != nil || !closed {
		t.Fatalf("没关掉：%v", err)
	}
	j := waitFlashStage(t, p.flash, 1, flashStageRejected)
	if cards.sentCount() != 1 || len(cards.updated) != 1 || !strings.Contains(fmt.Sprint(cards.updated), "系统清理") ||
		j.CardHash != feishucard.Fingerprint(p.flash.card(j)) || j.pendingCleanupCard() {
		t.Fatal("晚到的旧卡盖掉了系统清理结果")
	}
}

func TestStaleReviewNoNewMessages(t *testing.T) {
	f, j, expired := oldFlash(1), oldReprint(1), oldReprint(2)
	f.CardMessageID, j.ReviewCardMsgID = "", ""
	expired.NotificationState = publishNotificationStateExpired
	expired.NotificationKind = publishNotificationReviewPending
	expired.StatusCallback = statuscallback.Record{URL: "https://example.com/job", State: statuscallback.Gone}
	e := newStaleReviewTest(t, []flashJob{f}, []publishJob{j, expired})
	p := e.env.pipeline
	sender := newPublishStatusCallbacks(p.store)
	p.updateCard = func(context.Context, string, map[string]any) error {
		t.Error("没原卡或已经过期不能再改卡")
		return nil
	}
	plan, err := p.staleReviewPlan(staleReviewCutoff)
	if err != nil || len(plan.tasks) != 3 {
		t.Fatal(err)
	}
	for _, task := range plan.tasks {
		if closed, err := p.closeStaleReview(task, staleReviewCutoff); !closed || err != nil {
			t.Fatalf("回执推不到也照常关单：%v", err)
		}
	}
	if sender.Queued() != 0 || p.flash.store.Callbacks.Queued() != 0 || len(e.env.notified) != 0 || e.flash.cards.sentCount() != 0 ||
		len(e.flash.cards.updated) != 0 || mustJob(t, e.env, 2).NotificationState != publishNotificationStateExpired {
		t.Fatal("不该补卡或推回执")
	}
}

func TestStaleReviewCannotStartWithoutBothStores(t *testing.T) {
	e := newStaleReviewTest(t, nil, nil)
	p := e.env.pipeline
	flash := p.flash
	p.flash = nil
	e.request(t, "POST", e.super, staleDry, 503, nil)
	p.flash = flash
	for _, path := range []*string{&p.store.Path, &p.flash.store.Path} {
		original := *path
		*path = t.TempDir()
		e.request(t, "POST", e.super, staleRun, 500, nil)
		*path = original
	}
	if p.staleReviews.snapshot().State != "idle" {
		t.Fatal("有一本任务库读不出，不能开始")
	}
}
