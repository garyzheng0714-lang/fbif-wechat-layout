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
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	stalePath = "/api/publish/ops/close-stale-reviews"
	staleOld  = "2026-11-29T02:00:00Z"
	staleDry  = `{"site":"production","job_ids":[1,2],"dry_run":true}`
	staleRun  = `{"site":"production","job_ids":[1,2],"dry_run":false,"expected":{"reprint":1}}`
	flashRun  = `{"site":"production","flash_job_ids":[1],"dry_run":false,"expected":{"flash":1}}`
)

var staleNow = time.Date(2026, 12, 17, 8, 0, 0, 0, time.UTC)

func oldFlash(id int64) flashJob {
	return flashJob{ID: id, ArticleID: fmt.Sprintf("article-%d", id), Version: 1, Stage: flashStageAwaitingReview,
		CreatedAt: staleOld, ReviewEnteredAt: "2026-12-13T10:03:59Z", FoodTalksSite: foodTalksMain.name,
		CardChatID: "oc_flash_test", CardMessageID: fmt.Sprintf("om_flash_%d", id),
		Draft: &flashDraft{Title: "测试快讯"}, Checks: &flashChecks{Version: 1, Risk: opsTestRisk(riskcheck.LevelPass)}}
}

func oldReprint(id int64) publishJob {
	return publishJob{ID: id, Flow: publishFlowAutoReprint, Stage: publishStageAwaitingReview, RiskLevel: riskcheck.LevelPass,
		SourceKey: fmt.Sprintf("example-%d", id), SourceURL: "https://example.com/article", Title: "测试转载",
		CreatedAt: staleOld, ReviewEnteredAt: staleNow.Add(-30 * time.Hour).Format(time.RFC3339), FoodTalksSite: foodTalksSiteMain,
		publishJobReviewCard: publishJobReviewCard{ReviewCardMsgID: fmt.Sprintf("om_reprint_%d", id)}}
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
	p.now = func() time.Time { return staleNow }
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

type failingCleanupCards struct {
	*fakeReviewCards
	err error
}

func (c *failingCleanupCards) Update(ctx context.Context, id string, card map[string]any) error {
	_ = c.fakeReviewCards.Update(ctx, id, card)
	return c.err
}

func TestStaleReviewScopeAndGuards(t *testing.T) {
	e := newStaleReviewTest(t, nil, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	for _, method := range []string{"GET", "POST"} {
		e.request(t, method, "", staleDry, 401, nil)
		e.request(t, method, e.admin, staleDry, 403, nil)
		if rec := doPublishReq(e.mux, method, stalePath, staleDry, true); rec.Code != 401 {
			t.Fatal("管理服务令牌不能代超级管理员进来")
		}
	}
	p.store.Written = func() { t.Error("被拒的请求不该写任务库") }
	for _, body := range []string{
		strings.Replace(staleDry, "production", "test", 1), strings.Replace(staleRun, "production", "test", 1),
		strings.Replace(flashRun, "production", "test", 1), `{"site":"production","job_ids":[],"flash_job_ids":[],"dry_run":true}`,
		`{"site":"production","dry_run":true}`, `{"site":"production","job_ids":[],"dry_run":false}`,
		`{"site":"production","job_ids":[1]}`, `{"site":"production","job_ids":[1],"before":"2026-12-13T10:04:00Z","dry_run":true}`,
		strings.Replace(staleDry, "true", "null", 1), staleDry + staleRun,
	} {
		e.request(t, "POST", e.super, body, 400, nil)
	}
	t.Setenv(deploymentWritesPausedEnv, "1")
	e.request(t, "POST", e.super, staleDry, 503, nil)
	e.request(t, "POST", e.super, staleRun, 503, nil)
	e.request(t, "POST", e.super, flashRun, 503, nil)
	p.startReviewExpiry()
	if p.staleReviews.expiry.stop != nil {
		t.Fatal("部署暂停时不应启动关卡")
	}
	t.Setenv(deploymentWritesPausedEnv, "")
	for _, body := range []string{strings.Replace(staleDry, "true", "false", 1), strings.Replace(staleRun, `"reprint":1`, `"reprint":2`, 1)} {
		var got struct{ Actual staleReviewPlan }
		e.request(t, "POST", e.super, body, 409, &got)
		if !slices.Equal(got.Actual.Reprint.IDs, []int64{1}) {
			t.Fatalf("没有给出最新计划：%+v", got)
		}
	}
	if p.staleReviews.snapshot().State != "idle" {
		t.Fatal("请求未通过却启动了关卡")
	}
}

func TestStaleReviewDryRunDoesNotWrite(t *testing.T) {
	var jobs []publishJob
	var ids []int64
	for id := int64(1); id <= 165; id++ {
		j := oldReprint(id)
		j.StatusCallback.URL = "https://example.com/job"
		jobs = append(jobs, j)
		ids = append(ids, id)
	}
	jobs[0].StatusCallback.URL = ""
	jobs[1].StatusCallback.State = statuscallback.Gone
	jobs[2].StatusCallback.State = statuscallback.DeadLetter
	e := newStaleReviewTest(t, nil, jobs)
	p := e.env.pipeline
	p.flash = nil
	p.store.Written = func() { t.Error("演练不能写盘") }
	migrated := false
	p.store.Spec.Migrate = func(*publishJobDocument) bool {
		migrated = true
		return true
	}
	p.updateCard = func(context.Context, string, map[string]any) error {
		t.Error("演练不能改卡")
		return nil
	}
	sender := newPublishStatusCallbacks(p.store)
	var plan staleReviewPlan
	b, _ := json.Marshal(ids)
	e.request(t, "POST", e.super, strings.Replace(staleDry, "[1,2]", string(b), 1), 200, &plan)
	line := plan.Reprint
	if line.Count != len(ids) || !slices.Equal(line.IDs, ids) || line.MissingCallback.Count != 1 || !slices.Equal(line.MissingCallback.IDs, []int64{1}) ||
		line.GoneCallback.Count != 1 || !slices.Equal(line.GoneCallback.IDs, []int64{2}) || len(plan.Skipped) > 0 {
		t.Fatalf("演练范围或回执不对：%+v", plan)
	}
	if migrated || p.staleReviews.snapshot().State != "idle" || sender.Queued() != 0 || len(e.env.notified) != 0 {
		t.Fatal("演练产生了副作用")
	}
	p.store.Written = nil
	if _, err := p.store.All(); err != nil || !migrated {
		t.Fatal("演练影响了后续正常打开任务库的迁移")
	}
}

func TestStaleReviewFlashPlanOnlyIncludesUndecidedProductionJobs(t *testing.T) {
	var jobs []flashJob
	for id := int64(1); id <= 8; id++ {
		jobs = append(jobs, oldFlash(id))
	}
	jobs[0].ReviewEnteredAt = staleNow.Format(time.RFC3339) // 按号关不用等 30 小时

	jobs[1].StatusCallback = statuscallback.Record{URL: "https://example.com/flash", State: statuscallback.Gone}
	jobs[2].FoodTalksSite = ""
	jobs[3].FoodTalksSite = "unknown"
	jobs[4].Stage = flashStageRejected
	jobs[5].Stage = flashStageChecking
	jobs[6].ReviewedBy = "ou_reviewer"
	jobs[7].ReviewedAt = staleOld
	e := newStaleReviewTest(t, jobs, nil)
	p := e.env.pipeline
	p.store = nil
	p.flash.store.Written = func() { t.Error("演练不该写快讯库") }
	p.flash.store.Spec.Migrate = func(*flashJobDocument) bool { t.Fatal("演练不该触发迁移"); return true }
	var plan staleReviewPlan
	e.request(t, "POST", e.super, `{"site":"production","flash_job_ids":[1,2,3,4,5,6,7,8,99,2,0],"dry_run":true}`, 200, &plan)
	want := []staleReviewSkip{
		{3, "不属于正式站", opsFlash}, {4, "不属于正式站", opsFlash},
		{5, "已不在待审核状态", opsFlash}, {6, "已不在待审核状态", opsFlash},
		{7, "已有审核决定", opsFlash}, {8, "已有审核决定", opsFlash},
		{99, "未找到快讯任务", opsFlash}, {2, "任务号重复", opsFlash}, {0, "任务号必须是正整数", opsFlash},
	}
	f := plan.Flash
	if f.Count != 2 || !slices.Equal(f.IDs, []int64{1, 2}) || f.MissingCallback.Count != 1 || !slices.Equal(f.MissingCallback.IDs, []int64{1}) ||
		f.GoneCallback.Count != 1 || !slices.Equal(f.GoneCallback.IDs, []int64{2}) || !slices.Equal(plan.Skipped, want) || plan.Reprint.Count != 0 {
		t.Fatalf("快讯演练范围或回执不对：%+v", plan)
	}
	if p.staleReviews.snapshot().State != "idle" || p.flash.store.Callbacks.Queued() != 0 || len(e.flash.cards.updated) != 0 || e.flash.cards.sentCount() != 0 {
		t.Fatal("快讯演练产生了副作用")
	}
}

func TestStaleReviewFlashExpectedGuardsWholeBatch(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	noWrite := func() { t.Error("核对失败不应写任何任务库") }
	p.store.Written, p.flash.store.Written = noWrite, noWrite
	for _, expected := range []string{`{"reprint":1}`, `{"reprint":1,"flash":0}`, `{"flash":1}`, `{"reprint":2,"flash":1}`} {
		body := `{"site":"production","job_ids":[1],"flash_job_ids":[1],"dry_run":false,"expected":` + expected + `}`
		var result struct{ Actual staleReviewPlan }
		e.request(t, "POST", e.super, body, 409, &result)
		if !slices.Equal(result.Actual.Flash.IDs, []int64{1}) || !slices.Equal(result.Actual.Reprint.IDs, []int64{1}) {
			t.Fatalf("没有返回两条线的最新计划：%+v", result)
		}
	}
	e.request(t, "POST", e.super, `{"site":"production","flash_job_ids":[99],"dry_run":false}`, 409, nil)
	if p.staleReviews.snapshot().State != "idle" {
		t.Fatal("没有通过核对却启动了关卡")
	}
	p.flash = nil
	e.request(t, "POST", e.super, flashRun, 503, nil)
}

func TestStaleReviewMixedIDsAreIndependent(t *testing.T) {
	historical := oldFlash(2)
	historical.FoodTalksSite = "test"
	e := newStaleReviewTest(t, []flashJob{oldFlash(1), historical}, []publishJob{oldReprint(1)})
	body := `{"site":"production","job_ids":[1,2],"flash_job_ids":[1,2],"dry_run":false,"expected":{"reprint":1,"flash":1}}`
	var start staleReviewProgress
	e.request(t, "POST", e.super, body, 202, &start)
	want := staleReviewCounts{Total: 2, Skipped: 1}
	skips := []staleReviewSkip{{2, "未找到文章任务", opsReprint}, {2, "不属于正式站", opsFlash}}
	if start.State != "running" || start.Flash != want || start.Reprint != want || !slices.Equal(start.Skipped, skips) {
		t.Fatalf("受理时混淆了同号任务：%+v", start)
	}
	done := e.wait(t)
	want.Closed = 1
	if done.Flash != want || done.Reprint != want || !slices.Equal(done.Skipped, skips) ||
		!slices.Equal(done.ClosedIDs, []int64{1}) || !slices.Equal(done.FlashClosedIDs, []int64{1}) || len(done.Errors) != 0 {
		t.Fatalf("两条线的进度不对：%+v", done)
	}
	if mustJob(t, e.env, 1).Stage != publishStageRejected || waitFlashStage(t, e.flash.p, 1, flashStageRejected).ReviewedBy != publishStaleCleanupActor {
		t.Fatal("同号的两张卡都要关")
	}
	if f, err := e.flash.p.store.ByID(2); err != nil || f.Stage != flashStageAwaitingReview || len(f.History) != 0 {
		t.Fatal("不能动测试站快讯")
	}
}

func TestStaleReviewReprintOnlyKeepsResponse(t *testing.T) {
	e := newStaleReviewTest(t, nil, []publishJob{oldReprint(1)})
	e.env.pipeline.flash = nil
	var plan, progress map[string]json.RawMessage
	e.request(t, "POST", e.super, staleDry, 200, &plan)
	e.request(t, "POST", e.super, staleRun, 202, nil)
	e.wait(t)
	e.request(t, "GET", e.super, "", 200, &progress)
	for _, data := range []map[string]json.RawMessage{plan, progress} {
		var skipped []map[string]any
		if err := json.Unmarshal(data["skipped"], &skipped); err != nil || len(skipped) != 1 || len(skipped[0]) != 2 ||
			skipped[0]["id"] != float64(2) || skipped[0]["reason"] != "未找到文章任务" ||
			data["flash"] != nil || data["flash_closed_ids"] != nil || data["reprint"] == nil {
			t.Fatal("只传 job_ids 的回包字段变了")
		}
	}
	if string(progress["closed_ids"]) != "[1]" {
		t.Fatalf("转载已关任务号不对：%s", progress["closed_ids"])
	}
}

func TestStaleReviewFlashCloseAndReceipt(t *testing.T) {
	receiver := newStatusCallbackReceiver(t)
	f := oldFlash(1)
	f.StatusCallback.URL = receiver.server.URL + "/api/internal/flash-status"
	f.History = []opsAction{{Action: "之前的操作"}}
	e := newStaleReviewTest(t, []flashJob{f}, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	p.store.Written = func() { t.Error("快讯任务号不能关同号转载") }
	p.flash.now = func() time.Time { return staleNow }
	cards := e.flash.cards
	e.request(t, "POST", e.super, flashRun, 202, nil)
	e.wait(t)
	j := waitFlashStage(t, p.flash, 1, flashStageRejected)
	want := opsAction{"reject", "system:stale_cleanup", staleNow.Format(time.RFC3339), "编辑部统一清理，系统已关闭"}
	if j.ReviewedBy != want.By || j.ReviewedAt != want.At || j.RejectReason != "" || j.RejectNote != "" ||
		!slices.Equal(j.History, []opsAction{f.History[0], want}) {
		t.Fatalf("系统清理的审核记录不对：%+v", j.opsRecord)
	}
	if cards.sentCount() != 0 || !slices.Equal(cards.updatedIDs, []string{f.CardMessageID}) || j.CardUpdateState != "" ||
		j.CardUpdateAttempts != 1 || j.CardHash == "" || !strings.Contains(fmt.Sprint(cards.updated), staleReviewReason) {
		t.Fatal("快讯应只改一次原卡，写明系统清理")
	}
	p.flash.store.Callbacks.Drain(t.Context())
	hits := receiver.received()
	if len(hits) != 1 || !validTestWebhook([]byte(testPublishSyncServiceToken), hits[0].header, hits[0].body) {
		t.Fatalf("应只收到一份签名正确的快讯回执，实际 %d 份", len(hits))
	}
	var push statusCallbackPush
	if err := json.Unmarshal(hits[0].body, &push); err != nil || push.Type != "publish.flash.status" || push.Data.JobID != f.ID || push.Data.Seq != 1 {
		t.Fatalf("回执事件不对：%s", hits[0].body)
	}
	var fields map[string]any
	if err := json.Unmarshal(push.Data.Job, &fields); err != nil || fields["reviewed_by"] != want.By || fields["reviewed_at"] != want.At ||
		fields["stage"] != "rejected" || fields["foodtalks_site"] != "production" || fields["reject_reason"] != nil || fields["reject_note"] != nil {
		t.Fatalf("快讯回执不能算作编辑退回：%s", push.Data.Job)
	}
	e.request(t, "POST", e.super, flashRun, 409, nil)
	if _, err := p.flash.approve(1, f.Version, "ou_reviewer"); err == nil {
		t.Fatal("已经关掉的快讯不能再从旧卡发布")
	}
}

func TestStaleReviewJobIDsSkipWithReasons(t *testing.T) {
	var jobs []publishJob
	for id := int64(1); id <= 8; id++ {
		j := oldReprint(id)
		j.ReviewEnteredAt = staleNow.Add(-time.Hour).Format(time.RFC3339)
		jobs = append(jobs, j)
	}
	jobs[1].FoodTalksSite = "test"
	jobs[2].Flow = ""
	jobs[3].Stage = publishStagePublished
	jobs[4].StagingTarget = "test"
	jobs[5].TrailerRepairState = "pending"
	jobs[6].ReviewedBy = "ou_reviewer"
	e := newStaleReviewTest(t, nil, jobs)
	body := strings.Replace(staleDry, "[1,2]", "[1,2,3,4,5,6,7,99,1,-1]", 1)
	var plan staleReviewPlan
	e.request(t, "POST", e.super, body, 200, &plan)
	want := []staleReviewSkip{{2, "不属于正式站", ""}, {3, "不是自动转载", ""}, {4, "已不在待审核状态", ""},
		{5, "不属于正式站", ""}, {6, "排版修复尚未完成", ""}, {7, "已有审核决定", ""}, {99, "未找到文章任务", ""}, {1, "任务号重复", ""}, {-1, "任务号必须是正整数", ""}}
	if !slices.Equal(plan.Reprint.IDs, []int64{1}) || !slices.Equal(plan.Skipped, want) {
		t.Fatalf("演练名单或跳过原因不对：%+v", plan)
	}
	e.request(t, "POST", e.super, strings.Replace(body, "true", `false,"expected":{"reprint":1}`, 1), 202, nil)
	got := e.wait(t)
	if got.Reprint != (staleReviewCounts{Total: 10, Closed: 1, Skipped: 9}) || !slices.Equal(got.ClosedIDs, []int64{1}) ||
		!slices.Equal(got.Skipped, want) || got.FinishedAt == "" || len(got.Errors) != 0 {
		t.Fatalf("执行与演练不符：%+v", got)
	}
	for _, before := range jobs[1:] {
		if j := mustJob(t, e.env, before.ID); j.Stage != before.Stage || len(j.History) != 0 {
			t.Fatalf("不该动任务 %d", j.ID)
		}
	}
}

func TestStaleReviewClosesAtExactlyThirtyHours(t *testing.T) {
	j := oldReprint(1)
	j.ReviewEnteredAt = "2026-12-16T10:00:00+08:00"
	e := newStaleReviewTest(t, nil, []publishJob{j})
	p := e.env.pipeline
	if _, err := p.expireReviews(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := mustJob(t, e.env, j.ID); got.Stage != publishStageRejected || got.ReviewedBy != publishStaleCleanupActor || len(got.History) != 1 {
		t.Fatal("满 30 小时没有自动关卡")
	}
}

func TestStaleReviewOneMinuteShortWaitsForDeadline(t *testing.T) {
	j := oldReprint(1)
	want := staleNow.Add(time.Minute)
	j.ReviewEnteredAt = want.Add(-30 * time.Hour).Format(time.RFC3339)
	e := newStaleReviewTest(t, nil, []publishJob{j})
	if next, err := e.env.pipeline.expireReviews(t.Context()); err != nil || !next.Equal(want) || mustJob(t, e.env, 1).Stage != publishStageAwaitingReview {
		t.Fatalf("差一分钟不能关，应等到 %s，实际 %s %v", want, next, err)
	}
}

func TestStaleReviewTimeFallbackAndInvalidDates(t *testing.T) {
	j := oldReprint(1)
	j.ReviewEnteredAt = ""
	j.CreatedAt = staleNow.Add(-30 * time.Hour).Format(time.RFC3339)
	if !j.reviewDeadline().Equal(staleNow) {
		t.Fatal("没有进审核时间应取建单时间")
	}
	e := newStaleReviewTest(t, nil, []publishJob{j})
	got, err := e.env.store.Update(1, func(cur *publishJob) { cur.ReviewCoverImgKey = "image" })
	if err != nil || !got.reviewDeadline().Equal(staleNow) {
		t.Fatalf("旧卡补写不能重置期限：%v %v", got.reviewDeadline(), err)
	}
	for _, invalid := range []string{"时间不明", "0001-01-01T00:00:00Z"} {
		j.ReviewEnteredAt = invalid
		if !j.reviewDeadline().IsZero() {
			t.Fatal("进审核时间无效不能拿建单时间关卡")
		}
	}
	j.ReviewEnteredAt, j.CreatedAt = "", "时间不明"
	if !j.reviewDeadline().IsZero() {
		t.Fatal("没法确定时间的不能自动关")
	}
}

func TestStaleReviewSkipsHistoricalOrdinaryAndEditorDecisions(t *testing.T) {
	for name, change := range map[string]func(*publishJob){
		"旧测试站":  func(j *publishJob) { j.FoodTalksSite = foodTalksSiteTest },
		"站点不明":  func(j *publishJob) { j.FoodTalksSite = "production" },
		"测试站草稿": func(j *publishJob) { j.StagingTarget = "test" },
		"普通稿":   func(j *publishJob) { j.Flow = "" },
		"修复中":   func(j *publishJob) { j.TrailerRepairState = "pending" },
		"编辑已通过": func(j *publishJob) { j.Stage = publishStagePublicizing },
		"编辑已退回": func(j *publishJob) { j.Stage, j.ReviewedBy = publishStageRejected, "ou_reviewer" },
		"风险补检中": func(j *publishJob) { j.Stage = publishStageAssessingReview },
		"已发布":   func(j *publishJob) { j.Stage = publishStagePublished },
		"已失败":   func(j *publishJob) { j.Stage = publishStageFailed },
		"已下线":   func(j *publishJob) { j.Stage = publishStageOffline },
	} {
		t.Run(name, func(t *testing.T) {
			j := oldReprint(1)
			change(&j)
			e := newStaleReviewTest(t, nil, []publishJob{j})
			e.env.store.Written = func() { t.Error("不该改任务") }
			if at, err := e.env.pipeline.expireReviews(t.Context()); err != nil || !at.IsZero() {
				t.Fatalf("不该安排自动关卡：%v %v", at, err)
			}
		})
	}
}

func TestStaleReviewSkipsFlashAndContribEvenWithSameID(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1), oldFlash(2)}, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	cc := newContribJobStore(contribLineTest, t.TempDir()+"/submissions.json")
	if err := cc.WriteLocked(contribJobDocument{Jobs: []contribJob{{ID: 1, Stage: contribStageAwaitingReview, CreatedAt: staleOld}}}); err != nil {
		t.Fatal(err)
	}
	p.contrib = contribLines{&contribPipeline{store: cc}}
	p.flash.store.Written = func() { t.Error("不可改快讯") }
	cc.Written = func() { t.Error("不可改投稿") }
	var plan staleReviewPlan
	e.request(t, "POST", e.super, staleDry, 200, &plan)
	if !slices.Equal(plan.Reprint.IDs, []int64{1}) || !slices.Equal(plan.Skipped, []staleReviewSkip{{2, "未找到文章任务", ""}}) {
		t.Fatal(plan)
	}
	if _, err := p.expireReviews(t.Context()); err != nil {
		t.Fatal(err)
	}
	if c, err := cc.byID(1); err != nil || c.Stage != contribStageAwaitingReview || mustJob(t, e.env, 1).Stage != publishStageRejected {
		t.Fatal("动了投稿或没关转载")
	}
	for _, id := range []int64{1, 2} {
		if f, err := p.flash.store.ByID(id); err != nil || f.Stage != flashStageAwaitingReview || f.ReviewedBy != "" {
			t.Fatal("动了快讯")
		}
	}
	if e.flash.cards.sentCount() != 0 || len(e.flash.cards.updated) != 0 || p.flash.store.Callbacks.Queued() != 0 {
		t.Fatal("不应发快讯卡或回执")
	}
}

func TestStaleReviewCloseAndReceipts(t *testing.T) {
	for name, timedOut := range map[string]bool{"满时自动关闭": true, "按号关闭": false} {
		t.Run(name, func(t *testing.T) {
			receiver := newStatusCallbackReceiver(t)
			j := oldReprint(1)
			j.StatusCallback.URL = receiver.url
			j.History = []opsAction{{Action: "之前的操作"}}
			j.RejectNote, j.RejectReason = "上一版备注", "other"
			e := newStaleReviewTest(t, nil, []publishJob{j})
			p := e.env.pipeline
			cb := newPublishStatusCallbacks(p.store)
			var message, content string
			p.updateCard = func(_ context.Context, id string, card map[string]any) error {
				message, content = id, fmt.Sprint(card)
				return nil
			}
			want := "编辑部统一清理，系统已关闭"
			if timedOut {
				want = "满 30 小时无人处理，系统已关闭"
				if _, err := p.expireReviews(t.Context()); err != nil {
					t.Fatal(err)
				}
			} else {
				e.request(t, "POST", e.super, staleRun, 202, nil)
				e.wait(t)
			}
			visible := want
			if timedOut {
				visible = "满 30 小时无人处理，系统已自动关闭"
			}
			if message != j.ReviewCardMsgID || !strings.Contains(content, visible) || strings.Contains(content, "system:") || strings.Contains(content, "上一版备注") {
				t.Fatalf("原卡未写清关闭原因或带了代号：%s", content)
			}
			closed := mustJob(t, e.env, 1)
			if closed.Stage != publishStageRejected || closed.ReviewAction != publishReviewReject || closed.FoodTalksNewsID != j.FoodTalksNewsID || closed.NotificationSentAt == "" {
				t.Fatal("没有按不发流程收尾")
			}
			if len(closed.History) != 2 || closed.History[0] != j.History[0] || closed.History[1] != (opsAction{"reject", "system:stale_cleanup", staleNow.Format(time.RFC3339), want}) || closed.RejectReason != "" || closed.RejectNote != "" {
				t.Fatalf("操作记录不对：%+v", closed.opsRecord)
			}
			cb.Drain(t.Context())
			hits := receiver.received()
			if len(hits) != 1 {
				t.Fatalf("收到 %d 份回执", len(hits))
			}
			push := verifyStatusCallbackHit(t, hits[0])
			var fields map[string]any
			if err := json.Unmarshal(push.Data.Job, &fields); err != nil {
				t.Fatal(err)
			}
			_, reason := fields["reject_reason"]
			_, note := fields["reject_note"]
			if push.Data.JobID != 1 || push.Data.Seq != 1 || reason || note || fields["stage"] != "rejected" || fields["reviewed_by"] != "system:stale_cleanup" || fields["reviewed_at"] == nil || fields["auto_published"] != false || fields["foodtalks_site"] != "production" {
				t.Fatalf("系统关卡回执被记为编辑不发：%s", push.Data.Job)
			}
			assertStaleButtonsBlocked(t, e, j)
			var plan staleReviewPlan
			e.request(t, "POST", e.super, staleDry, 200, &plan)
			if plan.Reprint.Count != 0 || len(plan.Skipped) != 2 {
				t.Fatal("已关的卡还在计划里")
			}
			e.request(t, "POST", e.super, staleRun, 409, nil)
		})
	}
}

func assertStaleButtonsBlocked(t *testing.T, e *staleReviewTest, j publishJob) {
	t.Helper()
	raw := fmt.Sprintf(`{"action":"approve","job_id":%d,"review_version":%q}`, j.ID, publishReviewCardVersion(j))
	out := e.env.pipeline.routeCardAction(t.Context(), cardEvent{actor: "ou_reviewer", chat: "oc_flash_test", value: []byte(raw)})
	if out.toastType != "info" || !strings.Contains(out.toastContent, "已被处理") {
		t.Fatal(out.toastContent)
	}
	if a, b := e.env.ft.counts(); a+b != 0 || mustJob(t, e.env, j.ID).Stage != publishStageRejected {
		t.Fatal("过期按钮仍能发布")
	}
}

func TestStaleReviewChecksAgainAtWrite(t *testing.T) {
	e := newStaleReviewTest(t, nil, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	plan, err := p.staleReviewPlan([]int64{1}, nil)
	if err != nil || len(plan.tasks) != 1 {
		t.Fatalf("清理前读任务：%v", err)
	}
	for _, field := range []string{"站点", "流程", "时间", "阶段", "版本", "修复", "暂停"} {
		j := oldReprint(1)
		switch field {
		case "站点":
			j.FoodTalksSite = "test"
		case "流程":
			j.Flow = ""
		case "时间":
			j.ReviewEnteredAt = staleNow.Format(time.RFC3339)
		case "阶段":
			j.Stage = publishStagePublicizing
		case "版本":
			j.ContentVersion++
		case "修复":
			j.TrailerRepairState = "pending"
		case "暂停":
			t.Setenv(deploymentWritesPausedEnv, "1")
		}
		if err := p.store.WriteLocked(publishJobDocument{Jobs: []publishJob{j}}); err != nil {
			t.Fatal(err)
		}
		if why, err := p.closeStaleReview(plan.tasks[0], true); why == "" || err != nil {
			t.Fatalf("%s 已变应跳过，实际 %q %v", field, why, err)
		}
	}
	t.Setenv(deploymentWritesPausedEnv, "")
	if _, err := p.reviewWithRiskVersion(t.Context(), 1, publishReviewReject, "ou_reviewer", "", reviewNotes{refusal: reviewRefusal{"unsuitable", "仅介绍门店促销"}}); err != nil {
		t.Fatal(err)
	}
	if err := p.closeStaleReviews(t.Context(), plan.tasks, false); err != nil {
		t.Fatal(err)
	}
	result := p.staleReviews.snapshot()
	j := mustJob(t, e.env, 1)
	if result.Reprint.Skipped != 1 || len(result.Skipped) != 1 || result.Skipped[0].Reason == "" || j.ReviewedBy != "ou_reviewer" || j.RejectReason != "unsuitable" || j.RejectNote != "仅介绍门店促销" || len(j.History) != 1 {
		t.Fatal("排队期间编辑处理过的卡被覆盖了")
	}
}

func TestStaleReviewFlashChecksAgainAtWrite(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, nil)
	p := e.env.pipeline
	plan, err := p.staleReviewPlan(nil, []int64{1})
	if err != nil || len(plan.tasks) != 1 {
		t.Fatalf("没有取到待审快讯：%v", err)
	}
	task := plan.tasks[0]
	if why, err := p.closeStaleReview(task, true); why == "" || err != nil {
		t.Fatal("快讯不能按时间自动关闭")
	}
	for field, change := range map[string]func(*flashJob){
		"旧测试站": func(j *flashJob) { j.FoodTalksSite = "test" },
		"改稿":   func(j *flashJob) { j.Version++ },
		"通过":   func(j *flashJob) { j.Stage = flashStagePublishing },
		"已决定":  func(j *flashJob) { j.ReviewedBy = "ou_reviewer" },
		"部署暂停": func(*flashJob) { t.Setenv(deploymentWritesPausedEnv, "1") },
	} {
		f := oldFlash(1)
		change(&f)
		if err := p.flash.store.WriteLocked(flashJobDocument{Jobs: []flashJob{f}}); err != nil {
			t.Fatal(err)
		}
		if why, err := p.closeStaleReview(task, false); why == "" || err != nil {
			t.Fatalf("%s 后应跳过，实际 %q %v", field, why, err)
		}
		t.Setenv(deploymentWritesPausedEnv, "")
	}
	if err := p.flash.store.WriteLocked(flashJobDocument{Jobs: []flashJob{oldFlash(1)}}); err != nil {
		t.Fatal(err)
	}
	if _, err := p.flash.reject(1, 1, publishStaleCleanupActor); err == nil {
		t.Fatal("点不发不能冒用清理处理人")
	}
	if _, err := p.flash.reject(1, 1, "ou_reviewer", "duplicate"); err != nil {
		t.Fatal(err)
	}
	if err := p.closeStaleReviews(t.Context(), plan.tasks, false); err != nil {
		t.Fatal(err)
	}
	got := p.staleReviews.snapshot()
	j := waitFlashStage(t, p.flash, 1, flashStageRejected)
	if got.Flash.Skipped != 1 || !slices.Equal(got.Skipped, []staleReviewSkip{{1, "已不在待审核状态", opsFlash}}) ||
		j.ReviewedBy != "ou_reviewer" || j.RejectReason != "duplicate" || len(j.History) != 1 || len(e.flash.cards.updated) != 0 {
		t.Fatal("排队期间不能覆盖编辑的不发决定或改卡")
	}
}

func TestStaleReviewFlashFailureNamesTheLine(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, nil)
	p := e.env.pipeline
	p.flash.store.Path = t.TempDir()
	e.request(t, "POST", e.super, flashRun, 500, nil)
	if err := p.closeStaleReviews(t.Context(), []staleReviewTask{oldFlash(1).reviewCloseTask()}, false); err == nil {
		t.Fatal("没有报告快讯写入失败")
	}
	got := p.staleReviews.snapshot()
	if got.Flash.Failed != 1 || got.Reprint.Failed != 0 || len(got.Errors) != 1 || got.Errors[0].Line != opsFlash || got.Errors[0].ID != 1 {
		t.Fatalf("快讯失败记错了任务：%+v", got)
	}
}

func TestStaleReviewRateLimitAndSingleBatch(t *testing.T) {
	e := newStaleReviewTest(t, nil, []publishJob{oldReprint(1), oldReprint(2)})
	body := strings.Replace(staleRun, `"reprint":1`, `"reprint":2`, 1)
	begin := time.Now()
	var start staleReviewProgress
	e.request(t, "POST", e.super, body, 202, &start)
	if start.State != "running" || start.Reprint.Total != 2 {
		t.Fatal(start)
	}
	e.request(t, "POST", e.super, body, 409, nil)
	if got := e.wait(t); time.Since(begin) < time.Second/2 || got.Reprint.Closed != 2 || !slices.Equal(got.ClosedIDs, []int64{1, 2}) {
		t.Fatal(got)
	}
}

func TestStaleReviewFailureContinuesAndCanResume(t *testing.T) {
	e := newStaleReviewTest(t, nil, []publishJob{oldReprint(1), oldReprint(2)})
	p := e.env.pipeline
	plan, err := p.staleReviewPlan([]int64{1, 2}, nil)
	if err != nil || len(plan.tasks) != 2 {
		t.Fatal(err)
	}
	// 模拟第一篇写入失败，第二篇仍应处理。
	loaded := p.store.Spec.Loaded
	p.store.Spec.Loaded = func(doc publishJobDocument) (publishJobDocument, error) {
		p.store.Spec.Loaded = loaded
		return doc, errors.New("读盘失败")
	}
	if err := p.closeStaleReviews(t.Context(), plan.tasks, false); err == nil {
		t.Fatal("没有报告单条失败")
	}
	result := p.staleReviews.snapshot()
	if result.State != "done" || result.Reprint.Failed != 1 || result.Reprint.Closed != 1 || len(result.Errors) != 1 || result.Errors[0].ID != 1 || result.Errors[0].Error == "" {
		t.Fatal(result)
	}
	e.request(t, "POST", e.super, staleRun, 202, nil)
	if got := e.wait(t); got.Reprint.Closed != 1 || !slices.Equal(got.ClosedIDs, []int64{1}) || len(mustJob(t, e.env, 2).History) != 1 {
		t.Fatalf("重跑应该只处理剩余的一张：%+v", got)
	}
}

func TestStaleReviewRestartDoesNotRepeatDecisionOrReceipt(t *testing.T) {
	receiver := newStatusCallbackReceiver(t)
	j := oldReprint(1)
	j.StatusCallback.URL = receiver.url
	e := newStaleReviewTest(t, nil, []publishJob{j})
	p := e.env.pipeline
	calls := 0
	p.updateCard = func(context.Context, string, map[string]any) error { calls++; return nil }
	newPublishStatusCallbacks(p.store)
	if _, err := p.expireReviews(t.Context()); err != nil {
		t.Fatal(err)
	}
	// 第一次重启时补送未发回执，第二次不能重发。
	for range 2 {
		p.store = newPublishJobStore(p.store.Path)
		e.env.store = p.store
		sender := newPublishStatusCallbacks(p.store)
		p.recoverJobs()
		if next, err := p.expireReviews(t.Context()); err != nil || !next.IsZero() {
			t.Fatalf("重启后重复关卡：%v %v", next, err)
		}
		sender.Drain(t.Context())
	}
	if calls != 1 || len(receiver.received()) != 1 || len(mustJob(t, e.env, 1).History) != 1 {
		t.Fatal("重启后重复改卡、记账或发回执")
	}
}

func TestStaleReviewRestartAndExpiredCards(t *testing.T) {
	// 系统关卡决定已落盘，重启后补改原卡。
	f, j := oldFlash(1), oldReprint(1)
	f.Stage, f.ReviewedBy, f.CardUpdateState = flashStageRejected, publishStaleCleanupActor, publishNotificationStatePending
	j.rejectReview(publishStaleCleanupActor, staleNow.Format(time.RFC3339), "系统已关闭", "")
	e := newStaleReviewTest(t, []flashJob{f}, []publishJob{j})
	p := e.env.pipeline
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
	e := newStaleReviewTest(t, nil, []publishJob{oldReprint(1)})
	p := e.env.pipeline
	var retry func()
	p.retryNotification = func(d time.Duration, f func()) {
		if d > 0 {
			retry = f
		}
	}
	p.updateCard = func(context.Context, string, map[string]any) error { return errors.New("暂时没连上") }
	e.request(t, "POST", e.super, staleRun, 202, nil)
	e.wait(t)
	j := mustJob(t, e.env, 1)
	if retry == nil || j.NotificationState != publishNotificationStatePending || len(e.env.notified) != 0 {
		t.Fatal("原卡暂时改不了，应保留更新任务，不补发")
	}
	p.updateCard = func(context.Context, string, map[string]any) error { return nil }
	retry()
	j = mustJob(t, e.env, 1)
	if j.NotificationState != "" || j.NotificationAttempts != 2 || j.NotificationSentAt == "" || len(j.History) != 1 {
		t.Fatal("重试改卡不应重新做决定")
	}
}

func TestStaleReviewFlashRetriesOnlyTheCard(t *testing.T) {
	e := newStaleReviewTest(t, []flashJob{oldFlash(1)}, nil)
	p := e.flash.p
	p.cards = &failingCleanupCards{e.flash.cards, errors.New("暂时没连上")}
	e.request(t, "POST", e.super, flashRun, 202, nil)
	e.wait(t)
	j := waitFlashStage(t, p, 1, flashStageRejected)
	if !j.pendingCleanupCard() || !p.Scheduled(1) || j.CardUpdateAttempts != 1 {
		t.Fatal("飞书未收到应安排重试改原卡")
	}
	p.cards = e.flash.cards
	p.Advance(1)
	j = waitFlashStage(t, p, 1, flashStageRejected)
	if j.CardUpdateState != "" || j.CardUpdateAttempts != 2 || j.CardHash == "" || len(j.History) != 1 || e.flash.cards.sentCount() != 0 {
		t.Fatal("重试改卡不能补发或重新做决定")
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

func TestStaleReviewFlashWhileOriginalCardIsOnTheWay(t *testing.T) {
	f := oldFlash(1)
	f.CardMessageID = ""
	e := newStaleReviewTest(t, []flashJob{f}, nil)
	p := e.flash.p
	cards := &delayedFlashCard{e.flash.cards, make(chan struct{}), make(chan struct{})}
	p.cards = cards
	p.Kick(f.ID)
	release := sync.OnceFunc(func() { close(cards.release) })
	defer release()
	select {
	case <-cards.started:
	case <-time.After(3 * time.Second):
		t.Fatal("没有开始送原卡")
	}
	e.request(t, "POST", e.super, flashRun, 202, nil)
	e.wait(t)
	release()
	j := waitFlashStage(t, p, 1, flashStageRejected)
	if cards.sentCount() != 1 || len(cards.updated) != 1 || !strings.Contains(fmt.Sprint(cards.updated), staleReviewReason) ||
		j.CardHash == "" || j.pendingCleanupCard() {
		t.Fatal("晚到的原卡盖掉了系统清理结果")
	}
}

func TestStaleReviewNoNewMessages(t *testing.T) {
	j, expired := oldReprint(1), oldReprint(2)
	j.ReviewCardMsgID = ""
	enqueuePublishNotification(&j, publishNotificationReviewPending)
	expired.NotificationState = publishNotificationStateExpired
	expired.NotificationKind = publishNotificationReviewPending
	expired.StatusCallback = statuscallback.Record{URL: "https://example.com/job", State: statuscallback.Gone}
	e := newStaleReviewTest(t, nil, []publishJob{j, expired})
	p := e.env.pipeline
	sender := newPublishStatusCallbacks(p.store)
	p.updateCard = func(context.Context, string, map[string]any) error {
		t.Error("没原卡或已经过期不能再改卡")
		return nil
	}
	p.notifyCardWithID = func(context.Context, map[string]any) (string, error) {
		t.Error("重启时不能先补发已超时的待审核卡")
		return "", errors.New("不应发卡")
	}
	p.recoverPublishNotification(j)
	if _, err := p.expireReviews(t.Context()); err != nil {
		t.Fatal(err)
	}
	if sender.Queued() != 0 || len(e.env.notified) != 0 || mustJob(t, e.env, 2).NotificationState != publishNotificationStateExpired || mustJob(t, e.env, 1).Stage != publishStageRejected {
		t.Fatal("不该补卡或推回执")
	}
}

func TestStaleReviewCannotStartWithoutArticleStore(t *testing.T) {
	e := newStaleReviewTest(t, nil, nil)
	p := e.env.pipeline
	p.store.Path = t.TempDir()
	e.request(t, "POST", e.super, staleRun, 500, nil)
	p.store = nil
	e.request(t, "POST", e.super, staleDry, 503, nil)
	if p.staleReviews.snapshot().State != "idle" {
		t.Fatal("任务库读不出不能开始")
	}
}

func TestStaleReviewWakesOnNewEntryAndNextDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := &publishPipeline{store: newPublishJobStore(t.TempDir() + "/jobs.json"), now: time.Now}
		j := oldReprint(1)
		j.Stage = publishStageStaging
		j.ReviewEnteredAt = ""
		j.CreatedAt = time.Now().Add(-48 * time.Hour).Format(time.RFC3339)
		first := oldReprint(2)
		first.ReviewEnteredAt = time.Now().Add(-30 * time.Hour).Format(time.RFC3339)
		if err := p.store.WriteLocked(publishJobDocument{Jobs: []publishJob{j, first}}); err != nil {
			t.Fatal(err)
		}
		updated := make(chan string, 2)
		p.updateCard = func(_ context.Context, id string, _ map[string]any) error { updated <- id; return nil }
		p.startReviewExpiry()
		defer p.staleReviews.expiry.stop()
		synctest.Wait()
		if len(updated) != 1 || <-updated != first.ReviewCardMsgID {
			t.Fatal("重启未立即处理到期卡")
		}
		_, err := p.store.Update(1, func(j *publishJob) { j.Stage = publishStageAwaitingReview })
		if err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		time.Sleep(29*time.Hour + 59*time.Minute)
		if _, err = p.store.Update(1, func(j *publishJob) { j.ContentVersion++ }); err != nil {
			t.Fatal(err)
		}
		synctest.Wait()
		if len(updated) != 0 {
			t.Fatal("新进待审未满 30 小时")
		}
		time.Sleep(time.Minute)
		synctest.Wait()
		if len(updated) != 1 || <-updated != j.ReviewCardMsgID {
			t.Fatal("到期没关或更新重置了期限")
		}
	})
}

func TestStaleReviewBackoffAndOneAlertUntilRecovery(t *testing.T) {
	e := newStaleReviewTest(t, nil, nil)
	p := e.env.pipeline
	wakes := 0
	p.staleReviews.expiry.notify = func() { wakes++ }
	for i, d := range []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute, 30 * time.Minute} {
		if got := p.staleReviews.expiry.record(errors.New("写盘失败")); got != d {
			t.Fatalf("第 %d 次重试等待 %s", i+1, got)
		}
		s := p.monitoringStatus(staleNow)
		if slices.Contains(s.AlertIssues, "reprint_review_expiry_failed") != (i >= 2) || (i < 2 && wakes != 0) || (i >= 2 && (wakes != 1 || s.AlertHints["reprint_review_expiry_failed"].Action == "")) {
			t.Fatalf("告警时机或次数不对：%v %d", s.AlertIssues, wakes)
		}
	}
	if p.staleReviews.expiry.record(nil) != 0 || wakes != 2 || slices.Contains(p.monitoringStatus(staleNow).AlertIssues, "reprint_review_expiry_failed") {
		t.Fatal("恢复后告警没消除")
	}
}

func TestStaleReviewWhileOriginalCardIsOnTheWay(t *testing.T) {
	j := oldReprint(1)
	j.ReviewCardMsgID = ""
	e := newStaleReviewTest(t, nil, []publishJob{j})
	p := e.env.pipeline
	written := make(chan struct{})
	p.store.OnWrite(sync.OnceFunc(func() { close(written) }))
	var messages []string
	p.updateCard = func(_ context.Context, id string, card map[string]any) error {
		if !strings.Contains(fmt.Sprint(card), "系统已自动关闭") {
			t.Error("晚到的原卡没有改成已关闭")
		}
		messages = append(messages, id)
		return nil
	}
	// 模拟待审卡发送方还持有发送锁，飞书稍后才返回原卡编号。
	p.reviewCardUpdateMu.Lock()
	done := make(chan error, 1)
	go func() {
		_, err := p.expireReviews(t.Context())
		done <- err
	}()
	select {
	case <-written:
	case <-time.After(3 * time.Second):
		p.reviewCardUpdateMu.Unlock()
		t.Fatal("决定没有落盘")
	}
	err := p.rememberReviewCardMessageID(j, "om_original")
	p.reviewCardUpdateMu.Unlock()
	if closeErr := <-done; err != nil || closeErr != nil || !slices.Equal(messages, []string{"om_original"}) || len(e.env.notified) > 0 {
		t.Fatalf("没有只更新原卡：%v %v %v", err, closeErr, messages)
	}
}

func TestStaleReviewReadErrorRetriesAfterBackoff(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		p := &publishPipeline{store: newPublishJobStore(t.TempDir() + "/jobs.json"), now: time.Now}
		j := oldReprint(1)
		j.ReviewEnteredAt = time.Now().Add(-30 * time.Hour).Format(time.RFC3339)
		j.ReviewCardMsgID = ""
		if err := p.store.WriteLocked(publishJobDocument{Jobs: []publishJob{j}}); err != nil {
			t.Fatal(err)
		}
		loaded := p.store.Spec.Loaded
		var reads atomic.Int32
		p.store.Spec.Loaded = func(doc publishJobDocument) (publishJobDocument, error) {
			if reads.Add(1) == 1 {
				return doc, errors.New("读盘失败")
			}
			return loaded(doc)
		}
		p.startReviewExpiry()
		defer p.staleReviews.expiry.stop()
		synctest.Wait()
		p.store.reviewReady <- struct{}{}
		time.Sleep(59 * time.Second)
		synctest.Wait()
		if n := reads.Load(); n != 1 {
			t.Fatalf("退避被打断，读了 %d 次", n)
		}
		time.Sleep(time.Second)
		synctest.Wait()
		got, err := p.store.ByID(1)
		if err != nil || got.Stage != publishStageRejected || len(got.History) != 1 || p.staleReviews.expiry.failures.Load() != 0 {
			t.Fatalf("退避后未补关：%v %v", got.Stage, err)
		}
		before := reads.Load()
		time.Sleep(48 * time.Hour)
		synctest.Wait()
		if reads.Load() != before {
			t.Fatal("已经没有待审稿，不应轮询")
		}
	})
}
