package main

import (
	"context"
	"testing"
)

func (s *ftStub) setWriteAuthFail(fail bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.writeAuthFail = fail
}

// TestPublishCreateRejectedByCredentialResumesOnRestart 2026-12-05 起 FoodTalks 不认程序账号的凭证，
// 建稿回 401：原来当成「结果不确定」转人工对账，周六到周一 10 篇停着，换了凭证也不会自己补发。
// 401 说明请求没进到业务、站上没建稿：不转人工，换凭证重启后自己建稿，只建一次。
func TestPublishCreateRejectedByCredentialResumesOnRestart(t *testing.T) {
	env := newPublishTestEnv(t)
	env.ft.setWriteAuthFail(true)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.byID(job.ID)
	if got.Stage == publishStageReconciliationRequired || got.StagingIntentKey != "" {
		t.Fatalf("FoodTalks 回 401 站上一定没建稿，不该转人工对账：stage=%q intent=%q error=%q", got.Stage, got.StagingIntentKey, got.Error)
	}
	if got.Stage != publishStageFailed || got.FailedStage != publishStageStaging {
		t.Fatalf("应落 failed(staging) 等凭证，实际 stage=%q failed_stage=%q", got.Stage, got.FailedStage)
	}
	if createN, _ := env.ft.counts(); createN != 0 {
		t.Fatalf("401 的建稿不算建过，实际 %d", createN)
	}

	env.ft.setWriteAuthFail(false) // 中台换好凭证，排版工具重启
	env.pipeline.recoverJobs()
	got, _ = env.store.byID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.FoodTalksNewsID <= 0 {
		t.Fatalf("换好凭证重启后应自己建稿进待审核，实际 stage=%q news=%d error=%q", got.Stage, got.FoodTalksNewsID, got.Error)
	}
	if createN, _ := env.ft.counts(); createN != 1 {
		t.Fatalf("只建一次稿，实际 %d", createN)
	}
}

// TestPublishCreateRejectedByCredentialStillDeadStaysWaiting 重启时凭证还不行：先问一次就停，
// 不把整段排版重跑一遍再去建稿，不转人工、不建稿。
func TestPublishCreateRejectedByCredentialStillDeadStaysWaiting(t *testing.T) {
	env := newPublishTestEnv(t)
	env.ft.setWriteAuthFail(true)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	env.ft.mu.Lock()
	env.ft.searchAuthFail = true // 凭证作废，读也不认
	rejected := env.ft.authRejectedWrites
	env.ft.mu.Unlock()
	env.pipeline.recoverJobs()
	got, _ := env.store.byID(job.ID)
	if got.Stage != publishStageFailed || !got.WaitingFoodTalksCredential || got.StagingIntentKey != "" {
		t.Fatalf("凭证还不行应接着等，实际 stage=%q waiting=%v intent=%q", got.Stage, got.WaitingFoodTalksCredential, got.StagingIntentKey)
	}
	env.ft.mu.Lock()
	again := env.ft.authRejectedWrites - rejected
	env.ft.mu.Unlock()
	if again != 0 {
		t.Fatalf("凭证还不行时重启不该再去建稿，实际又试了 %d 次", again)
	}
	status := currentPublishMonitoring(env.store, true, publishLineFailures{}, pipelineNow(env.pipeline))
	if status.failedUnresolved != 0 || status.FailedRecent != 0 || status.ReconciliationRequired != 0 {
		t.Fatalf("凭证失效时只报凭证这一条，不另报失败、近期失败、待核对：failed=%d recent=%d reconciliation=%d", status.failedUnresolved, status.FailedRecent, status.ReconciliationRequired)
	}
	if status := currentPublishMonitoring(env.store, false, publishLineFailures{}, pipelineNow(env.pipeline)); status.failedUnresolved != 1 || status.FailedRecent != 1 {
		t.Fatalf("凭证好了还停着的要报没处理，实际 unresolved=%d recent=%d", status.failedUnresolved, status.FailedRecent)
	}
}

// TestPublishCreateRejectedByCredentialResumesWhenCredentialRecovers 不重启、鉴权结论从失效翻回有效时也接着做。
func TestPublishCreateRejectedByCredentialResumesWhenCredentialRecovers(t *testing.T) {
	env := newPublishTestEnv(t)
	auth := &foodTalksAuthHealth{}
	env.pipeline.foodTalksAuth = auth
	env.pipeline.foodTalks = func() (foodTalksAPI, error) {
		c, err := newFoodTalksClientFromEnv()
		if err != nil {
			return nil, err
		}
		c.authHealth = auth
		return c, nil
	}
	env.pipeline.watchFoodTalksCredential()
	env.ft.setWriteAuthFail(true)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if !auth.invalid() {
		t.Fatal("建稿回 401 应记成凭证失效")
	}
	env.ft.setWriteAuthFail(false)
	auth.record(true) // 后台对账这一轮 FoodTalks 认了
	got, _ := env.store.byID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.FoodTalksNewsID <= 0 {
		t.Fatalf("凭证翻回有效后应自己建稿，实际 stage=%q error=%q", got.Stage, got.Error)
	}
	if createN, _ := env.ft.counts(); createN != 1 {
		t.Fatalf("只建一次稿，实际 %d", createN)
	}
}

// TestPublishPublicizeRejectedByCredentialResumes 翻公开的 PUT 回 401：站上没公开，不转人工核对；
// 凭证好了带着原来的审核授权接着公开，只公开一次。
func TestPublishPublicizeRejectedByCredentialResumes(t *testing.T) {
	env := newPublishTestEnv(t)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	env.ft.mu.Lock()
	env.ft.forbidPublish = false
	env.ft.mu.Unlock()
	env.ft.setWriteAuthFail(true)
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "admin", ""); err != nil {
		t.Fatalf("approve: %v", err)
	}
	got, _ := env.store.byID(job.ID)
	if got.Stage != publishStageFailed || got.FailedStage != publishStagePublicizing || got.PublicizeIntentKey != "" || !got.WaitingFoodTalksCredential {
		t.Fatalf("公开回 401 应撤回意图、落 failed 等凭证，实际 stage=%q failed_stage=%q intent=%q waiting=%v error=%q",
			got.Stage, got.FailedStage, got.PublicizeIntentKey, got.WaitingFoodTalksCredential, got.Error)
	}
	if got.PublicationAction != "" {
		t.Fatalf("没公开成不该记成已公开动作，实际 %q", got.PublicationAction)
	}

	env.ft.setWriteAuthFail(false)
	env.pipeline.recoverJobs()
	got, _ = env.store.byID(job.ID)
	if got.Stage != publishStagePublished {
		t.Fatalf("凭证好了应接着公开，实际 stage=%q error=%q", got.Stage, got.Error)
	}
	env.ft.mu.Lock()
	published := 0
	for _, status := range env.ft.updateStatuses {
		if status == foodTalksPublishStatusPublished {
			published++
		}
	}
	env.ft.mu.Unlock()
	if published != 1 {
		t.Fatalf("只公开一次，实际 %d", published)
	}
}

// TestPublishCredentialWaitersResumeOffStartupPath 启动扫描不在开放 HTTP 之前逐篇重试等凭证的任务：
// 任务库整份落盘，逐篇改状态会和在跑的任务抢写（2026-12-07 一次上线开机慢了 48 秒，健康检查判失败）。
func TestPublishCredentialWaitersResumeOffStartupPath(t *testing.T) {
	env := newPublishTestEnv(t)
	env.ft.setWriteAuthFail(true)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	env.ft.setWriteAuthFail(false)
	var later []func()
	env.pipeline.externalSpawn = func(f func()) { later = append(later, f) }
	env.ft.mu.Lock()
	searches := env.ft.searchCalls
	env.ft.mu.Unlock()
	env.pipeline.recoverJobs()
	got, _ := env.store.byID(job.ID)
	env.ft.mu.Lock()
	asked := env.ft.searchCalls - searches
	env.ft.mu.Unlock()
	if got.Stage != publishStageFailed || !got.WaitingFoodTalksCredential || asked != 0 {
		t.Fatalf("启动扫描里不该问凭证、改状态，实际 stage=%q waiting=%v 问了 %d 次", got.Stage, got.WaitingFoodTalksCredential, asked)
	}
	if len(later) == 0 {
		t.Fatal("等凭证的任务应交给后台接着做")
	}
	for _, f := range later {
		f()
	}
	got, _ = env.store.byID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.FoodTalksNewsID <= 0 {
		t.Fatalf("后台问过凭证认了应接着建稿，实际 stage=%q error=%q", got.Stage, got.Error)
	}
}
