package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
)

func publishMonitoringHasIssue(status publishMonitoringStatus, prefix string) bool {
	for _, issue := range status.Issues {
		if strings.HasPrefix(issue, prefix) {
			return true
		}
	}
	return false
}

func TestPublishMonitoringReportsOnlyOperationalMetrics(t *testing.T) {
	t.Setenv(publishSyncServiceTokenEnv, "monitor-secret")
	t.Setenv("PUBLISH_ADMIN_SERVICE_TOKEN", "admin-service-token")
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/a", "https://mp.weixin.qq.com/s/a", nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStageRendering
		current.Title = "不得出现在监控响应中的标题"
		current.ContentHTML = "<p>secret body</p>"
		current.NotificationState = publishNotificationStatePending
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Add(20 * time.Minute)
	status := currentPublishMonitoring(store, false, publishLineFailures{}, now)
	if status.Ready || status.Processing != 1 || status.NotificationPending != 1 {
		t.Fatalf("monitoring status = %+v", status)
	}
	for _, prefix := range []string{"business_processing:", "review_notification_pending:"} {
		if !publishMonitoringHasIssue(status, prefix) {
			t.Fatalf("business work in progress must never be reported green; missing %q in %+v", prefix, status.Issues)
		}
	}

	pipeline := &publishPipeline{store: store}
	mux := http.NewServeMux()
	registerPublishRoutes(mux, pipeline)
	req := httptest.NewRequest(http.MethodGet, "/api/publish/monitoring", nil)
	req.Header.Set(publishSyncServiceHeader, "monitor-secret")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("monitoring status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "不得出现在") || strings.Contains(rec.Body.String(), "secret body") {
		t.Fatalf("monitoring response leaked content: %s", rec.Body.String())
	}
	var wire map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	if _, ok := wire["alert_issues"]; !ok {
		t.Fatalf("监控 JSON 必须带 alert_issues 空数组，否则看门狗会把 issues 当 P0：%s", rec.Body.String())
	}

	unauthorized := httptest.NewRecorder()
	mux.ServeHTTP(unauthorized, httptest.NewRequest(http.MethodGet, "/api/publish/monitoring", nil))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("missing service token status=%d body=%s", unauthorized.Code, unauthorized.Body.String())
	}
}

func TestPublishMonitoringSeparatesBusyDegradedAndUnhealthy(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/slow", "https://mp.weixin.qq.com/s/slow", nil)
	if err != nil {
		t.Fatal(err)
	}
	job, err = store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStageRendering
	})
	if err != nil {
		t.Fatal(err)
	}
	updatedAt, err := time.Parse(time.RFC3339, job.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}

	busy := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(5*time.Minute))
	if busy.Ready || !busy.Busy || busy.Health != "busy" || len(busy.AlertIssues) != 0 {
		t.Fatalf("normal processing should be busy without P0 alert: %+v", busy)
	}
	raw, err := json.Marshal(busy)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"alert_issues":[]`) && !strings.Contains(string(raw), `"alert_issues": []`) {
		t.Fatalf("busy 状态必须写出空的 alert_issues，实际 %s", raw)
	}

	degraded := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(11*time.Minute))
	if degraded.Health != "degraded" || len(degraded.AlertIssues) != 0 ||
		!publishMonitoringHasIssue(publishMonitoringStatus{Issues: degraded.Warnings}, "processing_slow:") {
		t.Fatalf("near-SLO processing should be warning-only: %+v", degraded)
	}

	unhealthy := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(21*time.Minute))
	if unhealthy.Health != "unhealthy" || !publishMonitoringHasIssue(publishMonitoringStatus{Issues: unhealthy.AlertIssues}, "processing_stale:") {
		t.Fatalf("over-SLO processing should alert: %+v", unhealthy)
	}
}

// TestPublishMonitoringAlertsSayWhatToDo 每条告警都带人话和怎么办（alert_hints），看门狗照着发：2026-11-20 看门狗自己那张
// 对照表里没有 failed_jobs_recent，私信里一周都只有机器码。人话只写在排版工具这一处，加告警忘了写这里就过不了。
func TestPublishMonitoringAlertsSayWhatToDo(t *testing.T) {
	hour := int64(time.Hour / time.Second)
	status := publishMonitoringStatus{
		StoreValid: true, WorkersPaused: true, AlertIssues: []string{}, AlertHints: map[string]publishMonitoringHint{},
		Processing: 1, OldestProcessingAgeSeconds: hour, OldestExternalPublishingAgeSeconds: hour, OldestExternalReviewingAgeSeconds: 48 * hour,
		OldestQueueAgeSeconds: hour, NotificationPending: 1, OldestNotificationAgeSeconds: hour, NotificationErrors: 1, NotificationDeadLetters: 1,
		ReviewCardsMissing: 1, DuplicateSourceKeys: 1, FailedRecent: 1, failedUnresolved: 1, ReconciliationRequired: 1,
		OldestReconciliationAgeSeconds: hour, ContentConflicts: 1, FoodTalksCredentialInvalid: true, ExternalFidelityMismatches: 1,
		ExternalFidelityUnavailable: 1, StatusCallbackDeadLetters: 1, FlashFailed: 1, ContribFailed: 1,
	}
	status.noteLoginWait(externalAccount{ID: "recTencent", Platform: "tencent", Label: "腾讯号"}, 383)
	finalizePublishMonitoring(&status)
	if len(status.AlertIssues) < 14 {
		t.Fatalf("每类告警都该出现：%v", status.AlertIssues)
	}
	for _, issue := range status.AlertIssues {
		if hint := status.AlertHints[issue]; strings.TrimSpace(hint.Meaning) == "" || strings.TrimSpace(hint.Action) == "" {
			t.Errorf("告警 %s 没写人话或怎么办：%+v", issue, hint)
		}
	}
	if len(status.AlertHints) != len(status.AlertIssues) {
		t.Fatalf("人话只给告警：%d 条人话、%d 条告警", len(status.AlertHints), len(status.AlertIssues))
	}
	quiet := currentPublishMonitoring(newPublishJobStore(t.TempDir()+"/jobs.json"), false, publishLineFailures{}, time.Now())
	raw, err := json.Marshal(quiet)
	if err != nil || !strings.Contains(string(raw), `"alert_hints":{}`) {
		t.Fatalf("没告警时 alert_hints 也写出空的：%s %v", raw, err)
	}
}

func TestPublishMonitoringUsesExternalIntentAgeAcrossResultChecks(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/external-slow", "https://mp.weixin.qq.com/s/external-slow", nil)
	if err != nil {
		t.Fatal(err)
	}
	startedAt := time.Now().UTC().Add(-11 * time.Minute).Truncate(time.Second)
	if _, err := store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStagePublished
		current.ExternalDistributionLanes = []publishExternalLane{{
			AccountID: "acct-1", Name: "头条号", Driver: externalDriverRobot, State: publishExternalDistributionPushing,
			RequestedAt:  startedAt.Add(-time.Minute).Format(time.RFC3339),
			IntentAt:     startedAt.Format(time.RFC3339),
			LastPolledAt: time.Now().UTC().Format(time.RFC3339),
		}}
	}); err != nil {
		t.Fatal(err)
	}
	status := currentPublishMonitoring(store, false, publishLineFailures{}, time.Now().UTC())
	if status.OldestProcessingAgeSeconds < 10*60 ||
		!publishMonitoringHasIssue(publishMonitoringStatus{Issues: status.Warnings}, "processing_slow:") {
		t.Fatalf("查结果更新 UpdatedAt 后仍应按外部分发 intent 计龄：%+v", status)
	}
}

func TestPublishMonitoringAlertsOnStaleQueueAndAgesReconciliation(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	queued, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/queued", "https://mp.weixin.qq.com/s/queued", nil)
	if err != nil {
		t.Fatal(err)
	}
	queuedAt, _ := time.Parse(time.RFC3339, queued.UpdatedAt)
	queueStatus := currentPublishMonitoring(store, false, publishLineFailures{}, queuedAt.Add(16*time.Minute))
	if !publishMonitoringHasIssue(publishMonitoringStatus{Issues: queueStatus.AlertIssues}, "queue_stale:") {
		t.Fatalf("stale queue must alert: %+v", queueStatus)
	}

	reconciliation, err := store.Update(queued.ID, func(current *publishJob) {
		current.Stage = publishStageReconciliationRequired
	})
	if err != nil {
		t.Fatal(err)
	}
	reconciliationAt, _ := time.Parse(time.RFC3339, reconciliation.UpdatedAt)
	warning := currentPublishMonitoring(store, false, publishLineFailures{}, reconciliationAt.Add(5*time.Minute))
	if warning.Health != "degraded" || len(warning.AlertIssues) != 0 {
		t.Fatalf("fresh reconciliation should be warning-only: %+v", warning)
	}
	critical := currentPublishMonitoring(store, false, publishLineFailures{}, reconciliationAt.Add(31*time.Minute))
	if !publishMonitoringHasIssue(publishMonitoringStatus{Issues: critical.AlertIssues}, "reconciliation_stale:") {
		t.Fatalf("stale reconciliation must alert: %+v", critical)
	}
}

func TestPublishMonitoringGuardsReviewNotificationAndDeduplication(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	first, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/first", "https://mp.weixin.qq.com/s/first", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update(first.ID, func(job *publishJob) {
		job.Stage = publishStageAwaitingReview
		job.NotificationKind = publishNotificationReviewPending
		job.NotificationState = publishNotificationStatePending
		job.NotificationError = "feishu unavailable"
	}); err != nil {
		t.Fatal(err)
	}
	missing, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/missing", "https://mp.weixin.qq.com/s/missing", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update(missing.ID, func(job *publishJob) {
		job.Stage = publishStageAwaitingReview
	}); err != nil {
		t.Fatal(err)
	}
	duplicate, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/duplicate", "https://mp.weixin.qq.com/s/duplicate", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update(duplicate.ID, func(job *publishJob) {
		job.SourceKey = first.SourceKey
	}); err != nil {
		t.Fatal(err)
	}

	status := currentPublishMonitoring(store, false, publishLineFailures{}, time.Now().UTC())
	if status.Ready || status.NotificationErrors != 1 || status.ReviewCardsMissing != 1 || status.DuplicateSourceKeys != 1 {
		t.Fatalf("monitoring invariants = %+v", status)
	}
	for _, prefix := range []string{"notification_errors:", "review_cards_missing:", "duplicate_source_keys:"} {
		if !publishMonitoringHasIssue(status, prefix) {
			t.Fatalf("missing issue %q in %+v", prefix, status.Issues)
		}
	}
}

func TestPublishMonitoringReportsNotificationDeadLetters(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/dead-letter", "https://mp.weixin.qq.com/s/dead-letter", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStageAwaitingReview
		current.NotificationKind = publishNotificationReviewPending
		current.NotificationState = publishNotificationStateDeadLetter
		current.NotificationError = "delivery exhausted"
	}); err != nil {
		t.Fatal(err)
	}

	status := currentPublishMonitoring(store, false, publishLineFailures{}, time.Now())
	if status.Ready || status.NotificationDeadLetters != 1 || !publishMonitoringHasIssue(status, "notification_dead_letters:") {
		t.Fatalf("monitoring status = %+v", status)
	}
}

func TestCountDuplicatePublishSourceKeysHandlesAliasesOncePerJob(t *testing.T) {
	jobs := []publishJob{
		{ID: 1, SourceKey: "site:https://mp.weixin.qq.com/s/first", Stage: publishStagePublished},
		{ID: 2, SourceKey: "site:https://mp.weixin.qq.com/s/second", SourceAliases: []string{"site:https://mp.weixin.qq.com/s/first"}, Stage: publishStagePublished},
		{ID: 3, SourceKey: "site:https://mp.weixin.qq.com/s/third", SourceAliases: []string{
			"site:https://mp.weixin.qq.com/s/first",
			"site:https://mp.weixin.qq.com/s/second",
		}, Stage: publishStagePublished},
		{ID: 4, SourceKey: "site:https://mp.weixin.qq.com/s/first", Stage: publishStageSupersededDuplicate},
	}

	if got := countDuplicatePublishSourceKeys(jobs); got != 2 {
		t.Fatalf("duplicate jobs = %d, want 2", got)
	}
}

func TestCountDuplicatePublishSourceKeysScalesLinearly(t *testing.T) {
	const jobCount = 50_000
	jobs := make([]publishJob, jobCount)
	for i := range jobs {
		jobs[i] = publishJob{
			ID:        int64(i + 1),
			SourceKey: fmt.Sprintf("site:https://mp.weixin.qq.com/s/article-%d", i),
			Stage:     publishStagePublished,
		}
	}
	jobs[jobCount-1].SourceAliases = []string{jobs[123].SourceKey}

	started := time.Now()
	if got := countDuplicatePublishSourceKeys(jobs); got != 1 {
		t.Fatalf("duplicate jobs = %d, want 1", got)
	}
	if elapsed := time.Since(started); elapsed > 2*time.Second {
		t.Fatalf("50k duplicate scan took %s; expected indexed linear scan", elapsed)
	}
}

func TestPublishMonitoringUnresolvedFailureDoesNotAgeOut(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/old-failure", "https://mp.weixin.qq.com/s/old-failure", nil)
	if err != nil {
		t.Fatal(err)
	}
	job, err = store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStageFailed
		current.FailedStage = publishStageRendering
	})
	if err != nil {
		t.Fatal(err)
	}
	updatedAt, err := time.Parse(time.RFC3339, job.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}
	recent := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(time.Minute))
	if recent.Ready || recent.Failed != 1 || recent.FailedRecent != 1 || !publishMonitoringHasIssue(recent, "failed_jobs_recent:") {
		t.Fatalf("recent failure = %+v", recent)
	}
	old := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(publishRecentFailureWindow+time.Minute))
	if old.Ready || old.Health != "unhealthy" || old.Failed != 1 || old.FailedRecent != 0 ||
		!publishMonitoringHasIssue(old, "failed_jobs_unresolved:") ||
		!publishMonitoringHasIssue(publishMonitoringStatus{Issues: old.AlertIssues}, "failed_jobs_unresolved:") {
		t.Fatalf("unresolved publishing failure must keep alerting after 24 hours = %+v", old)
	}
	if _, err := store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStageAbandoned
	}); err != nil {
		t.Fatal(err)
	}
	resolved := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(publishRecentFailureWindow+time.Minute))
	if !resolved.Ready || resolved.Failed != 0 || len(resolved.AlertIssues) != 0 {
		t.Fatalf("resolved publishing failure must stop alerting = %+v", resolved)
	}
}

func TestPublishMonitoringPublishedOldSubflowFailuresRemainMetricOnly(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	for _, state := range []string{publishExternalDistributionFailed, publishExternalDistributionPartialFailed, "source_resync"} {
		t.Run(state, func(t *testing.T) {
			store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
			job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/published", "https://mp.weixin.qq.com/s/published", nil)
			if err != nil {
				t.Fatal(err)
			}
			job, err = store.Update(job.ID, func(current *publishJob) {
				current.Stage = publishStagePublished
				if state == "source_resync" {
					current.SourceResyncState = publishSourceResyncFailed
				} else {
					// 汇总为部分失败：一个平台成功、一个受理后失败。
					current.ExternalDistributionLanes = []publishExternalLane{{AccountID: "acct-1", State: publishExternalDistributionFailed, ContentPK: "pk"}}
					if state == publishExternalDistributionPartialFailed {
						current.ExternalDistributionLanes = append(current.ExternalDistributionLanes,
							publishExternalLane{AccountID: "acct-2", State: publishExternalDistributionSucceeded, ContentPK: "pk"})
					}
				}
			})
			if err != nil {
				t.Fatal(err)
			}
			updatedAt, err := time.Parse(time.RFC3339, job.UpdatedAt)
			if err != nil {
				t.Fatal(err)
			}
			old := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(publishRecentFailureWindow+time.Minute))
			if !old.Ready || old.Failed != 1 || old.FailedRecent != 0 || len(old.AlertIssues) != 0 {
				t.Fatalf("published article's old subflow failure must remain metric-only = %+v", old)
			}
		})
	}
}

// TestPublishMonitoringExternalFailureRecencyUsesLaneFailureTime 查结果、改卡都会刷新 job.UpdatedAt；
// 第三方平台失败是否「近期」按 lane 失败时间算，几周前的失败不能因为补查一直告警。
func TestPublishMonitoringExternalFailureRecencyUsesLaneFailureTime(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/old-lane", "https://mp.weixin.qq.com/s/old-lane", nil)
	if err != nil {
		t.Fatal(err)
	}
	failedAt := time.Date(2026, 9, 3, 1, 38, 0, 0, time.UTC)
	job, err = store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStagePublished
		current.ExternalDistributionLanes = []publishExternalLane{
			{AccountID: "acct-1", State: publishExternalDistributionSucceeded, ContentPK: "pk", CompletedAt: failedAt.Format(time.RFC3339)},
			{AccountID: "acct-2", State: publishExternalDistributionFailed, ContentPK: "pk", CompletedAt: failedAt.Format(time.RFC3339)},
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	updatedAt, err := time.Parse(time.RFC3339, job.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}
	polled := currentPublishMonitoring(store, false, publishLineFailures{}, updatedAt.Add(time.Minute))
	if !polled.Ready || polled.Failed != 1 || polled.FailedRecent != 0 {
		t.Fatalf("几周前的第三方失败被补查刷新了任务时间，不得算近期告警 = %+v", polled)
	}
	fresh := currentPublishMonitoring(store, false, publishLineFailures{}, failedAt.Add(time.Hour))
	if fresh.Ready || fresh.FailedRecent != 1 || !publishMonitoringHasIssue(fresh, "failed_jobs_recent:") {
		t.Fatalf("刚失败的第三方平台仍须近期告警 = %+v", fresh)
	}
}

func TestPublishMonitoringIncludesSourceResyncSubstate(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/resync", "https://mp.weixin.qq.com/s/resync", nil)
	if err != nil {
		t.Fatal(err)
	}
	startedAt := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339)
	if _, err := store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStagePublished
		current.SourceResyncState = publishSourceResyncPreparing
		current.SourceResyncRequestedAt = startedAt
	}); err != nil {
		t.Fatal(err)
	}
	processing := currentPublishMonitoring(store, false, publishLineFailures{}, time.Now().UTC())
	if processing.Ready || processing.Processing != 1 || !publishMonitoringHasIssue(processing, "business_processing:") {
		t.Fatalf("重新同步进行中不得报绿：%+v", processing)
	}
	if _, err := store.Update(job.ID, func(current *publishJob) {
		current.SourceResyncState = publishSourceResyncReconciliationRequired
	}); err != nil {
		t.Fatal(err)
	}
	reconciliation := currentPublishMonitoring(store, false, publishLineFailures{}, time.Now().UTC())
	if reconciliation.ReconciliationRequired != 1 || !publishMonitoringHasIssue(reconciliation, "reconciliation_backlog:") {
		t.Fatalf("重新同步待对账必须进入监控积压：%+v", reconciliation)
	}
}

func TestAbandonFailedJobClearsRecentFailureAlert(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	env := newPublishTestEnv(t)
	job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/dead-url", "https://mp.weixin.qq.com/s/dead-url", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.Update(job.ID, func(current *publishJob) {
		current.Stage = publishStageFailed
		current.FailedStage = publishStageFetching
		current.Error = "未能从文章解析出标题"
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pipeline.abandonFailedJob(job.ID, "公众号原文已失效"); err != nil {
		t.Fatalf("结案失败: %v", err)
	}
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stage != publishStageAbandoned || !got.terminal() {
		t.Fatalf("结案后应为 abandoned 终态，实际 %+v", got)
	}
	status := currentPublishMonitoring(env.store, false, publishLineFailures{}, time.Now().UTC())
	if !status.Ready || status.FailedRecent != 0 || publishMonitoringHasIssue(status, "failed_jobs_recent:") {
		t.Fatalf("结案后监控应变绿，实际 %+v", status)
	}
}

func TestPublishMonitorAlertRequiresMachineTokenAndDelivers(t *testing.T) {
	t.Setenv(publishSyncServiceTokenEnv, "monitor-secret")
	t.Setenv("PUBLISH_ADMIN_SERVICE_TOKEN", "admin-service-token")
	var delivered map[string]any
	pipeline := &publishPipeline{
		store: newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json")),
		monitorNotify: func(_ context.Context, card map[string]any) error {
			delivered = card
			return nil
		},
	}
	mux := http.NewServeMux()
	registerPublishRoutes(mux, pipeline)
	payload, err := json.Marshal(publishMonitorAlertRequest{
		Source: "wechat-official", Status: "critical", Summary: "freepublish 轮询停止",
		Details: []string{"failed_endpoints:2", "  notification   reporter  "},
	})
	if err != nil {
		t.Fatal(err)
	}

	adminOnly := httptest.NewRequest(http.MethodPost, "/api/publish/monitor-alert", strings.NewReader(string(payload)))
	adminOnly.Header.Set("X-Publish-Admin-Token", "admin-service-token")
	adminResult := httptest.NewRecorder()
	mux.ServeHTTP(adminResult, adminOnly)
	if adminResult.Code != http.StatusUnauthorized {
		t.Fatalf("admin must not authorize relay: %d %s", adminResult.Code, adminResult.Body.String())
	}

	req := httptest.NewRequest(http.MethodPost, "/api/publish/monitor-alert", strings.NewReader(string(payload)))
	req.Header.Set(publishSyncServiceHeader, "monitor-secret")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || delivered == nil {
		t.Fatalf("relay status=%d body=%s", rec.Code, rec.Body.String())
	}
	header, _ := delivered["header"].(map[string]any)
	cardJSON, _ := json.Marshal(delivered)
	text := string(cardJSON)
	if header["template"] != "red" || !strings.Contains(text, "公众号监控异常") || !strings.Contains(text, "微信官方数据服务") ||
		!strings.Contains(text, "freepublish 轮询停止") || !strings.Contains(text, `failed_endpoints:2\nnotification reporter`) ||
		strings.Contains(text, "  ") || strings.Contains(text, "lark_md") {
		t.Fatalf("告警要排成红色卡片、明细折掉多余空白、只当纯文字显示，实际 %s", text)
	}
}

func TestPublishMonitorAlertNeverFallsBackToReviewGroup(t *testing.T) {
	t.Setenv(publishSyncServiceTokenEnv, "monitor-secret")
	groupMessages := 0
	pipeline := &publishPipeline{
		store: newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json")),
		notify: func(_ context.Context, _ string) error {
			groupMessages++
			return nil
		},
	}
	mux := http.NewServeMux()
	registerPublishRoutes(mux, pipeline)
	req := httptest.NewRequest(http.MethodPost, "/api/publish/monitor-alert", strings.NewReader(
		`{"source":"wechat-official","status":"heartbeat","summary":"日报完成"}`,
	))
	req.Header.Set(publishSyncServiceHeader, "monitor-secret")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable || groupMessages != 0 {
		t.Fatalf("私聊未配置时必须失败且不得回退审核群：status=%d group_messages=%d body=%s", rec.Code, groupMessages, rec.Body.String())
	}
}

// TestPublishMonitoringExternalPublishingAndReviewing 2026-10-30 起第三方平台存完草稿就发布：发布中算处理中，
// 过 30 分钟告警；平台审核中要等平台，不算处理中，24 小时内不报，过了只提醒；平台没通过和失败一样算失败。
func TestPublishMonitoringExternalPublishingAndReviewing(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	enteredAt := time.Date(2026, 10, 30, 2, 0, 0, 0, time.UTC)
	status := func(t *testing.T, state string, after time.Duration) publishMonitoringStatus {
		t.Helper()
		store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
		job, _, err := store.createSeeded("site:https://mp.weixin.qq.com/s/external-"+state, "https://mp.weixin.qq.com/s/external-"+state, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.Update(job.ID, func(current *publishJob) {
			current.Stage = publishStagePublished
			current.ExternalDistributionLanes = []publishExternalLane{{
				AccountID: "acct-1", Name: "百家号", Driver: externalDriverRobot, State: state, ContentPK: "pk",
				IntentAt: enteredAt.Add(-5 * time.Minute).Format(time.RFC3339), CompletedAt: enteredAt.Format(time.RFC3339),
			}}
		}); err != nil {
			t.Fatal(err)
		}
		return currentPublishMonitoring(store, false, publishLineFailures{}, enteredAt.Add(after))
	}
	has := func(issues []string, prefix string) bool {
		return publishMonitoringHasIssue(publishMonitoringStatus{Issues: issues}, prefix)
	}

	reviewing := status(t, publishExternalDistributionReviewing, 23*time.Hour)
	if reviewing.Processing != 0 || reviewing.OldestProcessingAgeSeconds != 0 || reviewing.OldestExternalReviewingAgeSeconds != 23*3600 ||
		has(reviewing.Warnings, "external_reviewing_slow:") || len(reviewing.AlertIssues) != 0 || reviewing.Failed != 0 {
		t.Fatalf("审核中 24 小时内不算处理中、不报：%+v", reviewing)
	}
	slow := status(t, publishExternalDistributionReviewing, 25*time.Hour)
	if !has(slow.Warnings, "external_reviewing_slow:") || len(slow.AlertIssues) != 0 {
		t.Fatalf("审核中过 24 小时只提醒、不告警：%+v", slow)
	}
	publishing := status(t, publishExternalDistributionPublishing, 20*time.Minute)
	if publishing.Processing != 1 || publishing.OldestExternalPublishingAgeSeconds != 20*60 || has(publishing.AlertIssues, "external_publishing_stale:") {
		t.Fatalf("发布中算处理中，30 分钟内不告警：%+v", publishing)
	}
	stale := status(t, publishExternalDistributionPublishing, 31*time.Minute)
	if !has(stale.AlertIssues, "external_publishing_stale:") {
		t.Fatalf("发布中过 30 分钟告警：%+v", stale)
	}
	rejected := status(t, publishExternalDistributionRejected, time.Hour)
	if rejected.Failed != 1 || rejected.FailedRecent != 1 || rejected.Processing != 0 {
		t.Fatalf("平台没通过和失败一样算：%+v", rejected)
	}
}

func TestPublishMonitorAlertCardColorFollowsStatus(t *testing.T) {
	for status, want := range map[string]string{"critical": "red", "recovery": "green", "heartbeat": "blue", "drill": "orange"} {
		card, err := publishMonitorAlertCard(publishMonitorAlertRequest{Source: "watchdog", Status: status, Summary: "s"})
		if err != nil {
			t.Fatal(err)
		}
		if got := card["header"].(map[string]any)["template"]; got != want {
			t.Fatalf("%s 卡片颜色应为 %s，实际 %v", status, want, got)
		}
		if body := card["body"].(map[string]any)["elements"].([]any); len(body) != 1 {
			t.Fatalf("没有明细时只放摘要，实际 %d 块", len(body))
		}
	}
	if _, err := publishMonitorAlertCard(publishMonitorAlertRequest{Source: "watchdog", Status: "critical", Summary: "   "}); err == nil {
		t.Fatal("空摘要必须拒收")
	}
}

func TestPublishMonitorAlertCardFitsFeishuMessageLimit(t *testing.T) {
	long := strings.Repeat("监控<明细>&", 60) // 尖括号和 & 序列化后会变长
	details := make([]string, 20)
	for i := range details {
		details[i] = long
	}
	card, err := publishMonitorAlertCard(publishMonitorAlertRequest{
		Source: "wechat-official", Status: "critical", Summary: strings.Repeat("摘要", 250), Details: details,
	})
	if err != nil {
		t.Fatal(err)
	}
	inner, _ := json.Marshal(card)
	body, _ := json.Marshal(map[string]string{"receive_id": "ou_fixture", "msg_type": "interactive", "content": string(inner)})
	if len(body) > 30<<10 {
		t.Fatalf("消息请求体 %d 字节，超过飞书 30 KB 上限", len(body))
	}
	text := string(inner)
	if !strings.Contains(text, "公众号监控异常") || !strings.Contains(text, strings.Repeat("摘要", 250)) || !strings.Contains(text, "太长没放下") {
		t.Fatalf("放不下时要保住标题和摘要、说明少放了几条：%.300s", text)
	}
	if card["schema"] != "2.0" {
		t.Fatalf("卡片要用 2.0 结构，实际 %v", card["schema"])
	}
	short, _ := publishMonitorAlertCard(publishMonitorAlertRequest{Source: "watchdog", Status: "recovery", Summary: "恢复", Details: []string{"a", "b"}})
	if raw, _ := json.Marshal(short); strings.Contains(string(raw), "没放下") {
		t.Fatalf("正常长度的告警不该少放明细：%s", raw)
	}
}

// 从监控转发入口一路发到飞书桩：桩按飞书的 30 KB 上限拒收，收到的必须是发给监控私聊的 2.0 卡片。
func TestPublishMonitorAlertRelaySendsOversizedAlertAsAcceptedCard(t *testing.T) {
	t.Setenv(publishSyncServiceTokenEnv, "monitor-secret")
	var got struct {
		ReceiveID string `json:"receive_id"`
		MsgType   string `json:"msg_type"`
		Content   string `json:"content"`
	}
	var gotQuery string
	var gotBytes int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			fmt.Fprint(w, `{"code":0,"msg":"ok","tenant_access_token":"tok","expire":7200}`)
		case "/open-apis/im/v1/messages":
			body, err := io.ReadAll(r.Body)
			if err != nil {
				t.Fatal(err)
			}
			gotBytes, gotQuery = len(body), r.URL.RawQuery
			if gotBytes > 30<<10 {
				fmt.Fprint(w, `{"code":230025,"msg":"message content too long"}`)
				return
			}
			if err := json.Unmarshal(body, &got); err != nil {
				t.Fatal(err)
			}
			fmt.Fprint(w, `{"code":0,"msg":"ok","data":{"message_id":"om_fixture"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	notifier := &feishuNotifier{Client: &feishu.Client{BaseURL: srv.URL, AppID: "cli", AppSecret: "secret", HTTPClient: &http.Client{Timeout: 5 * time.Second}}, receiveID: "monitor-user", receiveType: feishuReceiveIDTypeUser}
	pipeline := &publishPipeline{store: newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json")), monitorNotify: notifier.sendCard}
	mux := http.NewServeMux()
	registerPublishRoutes(mux, pipeline)
	details := make([]string, 20)
	for i := range details {
		details[i] = strings.Repeat(`<"&>`, 75) // 两次序列化后最占地方的几种字符
	}
	// 监控端发来的原文不转义尖括号，十几 KB 以内（入口上限 16 KB）；到飞书那一侧要转义两次才会撑大。
	var payload strings.Builder
	enc := json.NewEncoder(&payload)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(publishMonitorAlertRequest{Source: "wechat-official", Status: "critical", Summary: "接口连续失败", Details: details}); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/api/publish/monitor-alert", strings.NewReader(payload.String()))
	req.Header.Set(publishSyncServiceHeader, "monitor-secret")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("超长告警要能送达，实际 %d %s（飞书收到 %d 字节）", rec.Code, rec.Body.String(), gotBytes)
	}
	var card map[string]any
	if err := json.Unmarshal([]byte(got.Content), &card); err != nil {
		t.Fatal(err)
	}
	if got.MsgType != "interactive" || got.ReceiveID != "monitor-user" || gotQuery != "receive_id_type=user_id" ||
		card["schema"] != "2.0" || !strings.Contains(got.Content, "公众号监控异常") || !strings.Contains(got.Content, "接口连续失败") {
		t.Fatalf("要以卡片发给监控私聊：%s %s %s %.200s", got.MsgType, got.ReceiveID, gotQuery, got.Content)
	}
}

// TestContribFailedHintNamesRealLines 告警里写的投稿线名要和管理接口认的一样：
// 以前写「test 或 production」，照着调 /api/publish/contrib-jobs/production/… 回 404「没有这条投稿线」，正式线叫 prod。
func TestContribFailedHintNamesRealLines(t *testing.T) {
	status := currentPublishMonitoring(newPublishJobStore(t.TempDir()+"/jobs.json"), false, publishLineFailures{Contrib: 1}, time.Now())
	action := status.AlertHints["contrib_failed:1"].Action
	_, rest, ok := strings.Cut(action, "线是 ")
	if !ok {
		t.Fatalf("提示要写明线名：%q", action)
	}
	listed, _, _ := strings.Cut(rest, "）")
	var want []string
	for _, line := range contribAllLines {
		want = append(want, line.name)
	}
	if got := strings.Split(listed, " 或 "); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("提示里的线名 %v 要和管理接口认的 %v 一样", got, want)
	}
}
