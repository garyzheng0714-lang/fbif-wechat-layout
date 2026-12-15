package main

import (
	"path/filepath"
	"slices"
	"testing"
	"time"
)

// B2：下线、重新发布卡在中途，或卡在它们的外调窗口、待核对，监控和别的阶段一样数进处理中、待核对，
// 卡久了照样告警（以前监控的阶段清单漏了这几个，卡多久都不报）。
func TestPublishMonitoringCountsLifecycleStages(t *testing.T) {
	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	stale := now.Add(-40 * time.Minute).Format(time.RFC3339)
	store := newPublishJobStore(filepath.Join(t.TempDir(), "publish-jobs.json"))
	stages := []string{
		publishStageUnpublishing, publishStageRepublishing,
		publishStageUnpublishingUpdating, publishStageRepublishingUpdating,
		publishStageUnpublishReconciliationRequired, publishStageRepublishReconciliationRequired,
	}
	doc := publishJobDocument{NextID: int64(len(stages) + 1)}
	for i, stage := range stages {
		doc.Jobs = append(doc.Jobs, publishJob{ID: int64(i + 1), SourceKey: "site:lifecycle-" + stage, Stage: stage,
			CreatedAt: stale, UpdatedAt: stale})
	}
	if err := store.writeLocked(doc); err != nil {
		t.Fatal(err)
	}
	status := currentPublishMonitoring(store, false, publishLineFailures{}, now)
	if status.Processing != 2 || status.OldestProcessingAgeSeconds != 2400 {
		t.Fatalf("下线中、重新发布中要算处理中：processing=%d oldest=%d", status.Processing, status.OldestProcessingAgeSeconds)
	}
	if status.ReconciliationRequired != 4 || status.OldestReconciliationAgeSeconds != 2400 {
		t.Fatalf("下线、重新发布的外调窗口和待核对要算待核对：%d oldest=%d", status.ReconciliationRequired, status.OldestReconciliationAgeSeconds)
	}
	for _, issue := range []string{"processing_stale:2400s", "reconciliation_stale:2400s"} {
		if !slices.Contains(status.AlertIssues, issue) {
			t.Fatalf("卡了 40 分钟要告警 %s：%v", issue, status.AlertIssues)
		}
	}
	for _, job := range doc.Jobs[2:] {
		if !newPublishSyncJobSummary(job).ReconcileRequired {
			t.Fatalf("%s 的 sync 摘要要说待核对", job.Stage)
		}
	}
}

// B12：sync 摘要推给资讯订阅的 retryable 和 retry() 是同一条规则。草稿建在别的环境的失败单，retry() 会摘锚重暂存，
// 摘要以前却按失败那一步（公开、没有批准）说不能重试。草稿记在正式站、测试连的是本机假站，就是建在别的环境。
func TestPublishSyncSummaryRetryableMatchesRetry(t *testing.T) {
	cases := []struct {
		name      string
		newsID    int64
		retryable bool
	}{
		{"别的环境的旧锚点：摘锚重暂存", 7272, true},
		{"没有批准就公开：不能重试", 0, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newPublishTestEnv(t)
			job, _, err := env.pipeline.submit(testPublishSourceURL)
			if err != nil {
				t.Fatalf("submit: %v", err)
			}
			if _, err := env.store.update(job.ID, func(j *publishJob) {
				j.FoodTalksNewsID = tc.newsID
				j.StagingTarget = "production"
				j.Stage = publishStageFailed
				j.FailedStage = publishStagePublicizing
				j.Error = "环境守卫：草稿建在别的环境"
			}); err != nil {
				t.Fatal(err)
			}
			summary := newPublishSyncJobSummary(mustJob(t, env, job.ID))
			_, retryErr := env.pipeline.retry(job.ID)
			if summary.Retryable != tc.retryable || (retryErr == nil) != tc.retryable {
				t.Fatalf("摘要 retryable=%v（%s），retry() err=%v；都应是 %v", summary.Retryable, summary.RetryBlockReason, retryErr, tc.retryable)
			}
		})
	}
}

// 审核卡上的状态字改从阶段表读：每个阶段和以前那份 switch 写的一样。
func TestReviewBatchStatusReadsStageTable(t *testing.T) {
	want := map[string]string{
		publishStagePublicizing: "发布中/blue", publishStagePublicizingUpdating: "发布中/blue",
		publishStagePublished: "已发布/green", publishStageOffline: "已下线/neutral", publishStageRejected: "已驳回/red",
		publishStageUnpublishing: "下线中/blue", publishStageUnpublishingUpdating: "下线中/blue",
		publishStageRepublishing: "重新发布中/blue", publishStageRepublishingUpdating: "重新发布中/blue",
		publishStageStagingCreating: "待人工核对/orange", publishStageReconciliationRequired: "待人工核对/orange",
		publishStagePublicizeReconciliationRequired: "待人工核对/orange", publishStageUnpublishReconciliationRequired: "待人工核对/orange",
		publishStageRepublishReconciliationRequired: "待人工核对/orange", publishStageSupersededDuplicate: "重复终止/red",
		"not-a-stage": "处理失败/red",
	}
	for stage := range publishStageTable {
		if _, ok := want[stage]; !ok && stage != publishStageAwaitingReview {
			want[stage] = "处理失败/red"
		}
	}
	for stage, w := range want {
		if text, color := reviewBatchStatus(publishJob{Stage: stage}); text+"/"+color != w {
			t.Errorf("%s：%s/%s，应是 %s", stage, text, color, w)
		}
	}
	auto := publishJob{Stage: publishStagePublished}
	auto.AutoPublished = true
	reprint := publishJob{Stage: publishStageRejected}
	reprint.Flow = publishFlowAutoReprint
	cleaned := reprint
	cleaned.ReviewedBy = publishStaleCleanupActor
	for job, w := range map[*publishJob]string{&auto: "已自动发布/green", &reprint: "不发/neutral", &cleaned: "不发 · 系统清理/neutral"} {
		if text, color := reviewBatchStatus(*job); text+"/"+color != w {
			t.Errorf("%+v：%s/%s，应是 %s", job.Stage, text, color, w)
		}
	}
}
