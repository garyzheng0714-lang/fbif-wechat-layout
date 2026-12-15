package main

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func enableAutoPublish(t *testing.T, env *publishTestEnv) {
	t.Helper()
	store := newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	if err := store.write(publishDeliverySettings{
		AppProfileID: "default",
		ChatIDs:      []string{"oc_review"},
		AutoPublish:  true,
	}); err != nil {
		t.Fatal(err)
	}
	env.pipeline.deliverySettings = store
}

func TestAutoPublishPublishesWithoutHumanApprove(t *testing.T) {
	env := newPublishTestEnv(t)
	enableAutoPublish(t, env)
	env.ft.mu.Lock()
	env.ft.forbidPublish = false
	env.ft.mu.Unlock()

	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stage != publishStagePublished {
		t.Fatalf("自动发布应落到 published，实际 %s error=%q", got.Stage, got.Error)
	}
	if got.ReviewedBy != publishAutoPublishActor || got.ReviewAction != publishReviewApprove {
		t.Fatalf("应留下系统自动发布授权：reviewed_by=%q action=%q", got.ReviewedBy, got.ReviewAction)
	}
	_, updateN := env.ft.counts()
	if updateN == 0 || env.ft.updateStatuses[len(env.ft.updateStatuses)-1] != foodtalks.PublishStatusPublished {
		t.Fatalf("应把 publishStatus=1 写进 FoodTalks，statuses=%v", env.ft.updateStatuses)
	}
	card := buildReviewDoneCard(got)
	raw, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), "自动发布了本文") {
		t.Fatalf("终态卡应标明自动发布：%s", raw)
	}
	if !strings.Contains(string(raw), "下线文章") {
		t.Fatalf("终态卡应保留下线按钮：%s", raw)
	}
}

func TestAutoPublishSkipsBlockRisk(t *testing.T) {
	env := newPublishTestEnv(t)
	enableAutoPublish(t, env)
	env.pipeline.assessRisk = func(_ context.Context, _ publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{
			Level:    riskcheck.LevelBlock,
			Headline: "有已证实的实质性错误",
			Items: []riskcheck.Item{{
				Category:  riskcheck.CategoryFactual,
				Level:     riskcheck.LevelBlock,
				Certainty: riskcheck.CertaintyConfirmed,
				Evidence:  "原文写了与公开财报冲突的营收",
				Reason:    "营收数字与可核验来源不一致",
			}},
		}, nil
	}

	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("阻断级风险应停在待审核等人强制发布，实际 %s", got.Stage)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("阻断级不得自动翻公开，UpdateNews=%d", updateN)
	}
}

func TestAutoPublishSkipsDuplicateTitle(t *testing.T) {
	env := newPublishTestEnv(t)
	enableAutoPublish(t, env)
	env.ft.mu.Lock()
	env.ft.searchRecords = []foodtalks.NewsListItem{{
		ID: 88001, Title: "测试标题", PublishStatus: foodtalks.PublishStatusPublished, SourceName: "手工后台",
	}}
	env.ft.mu.Unlock()

	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("同题已发布稿应停在待审核，实际 %s error=%q", got.Stage, got.Error)
	}
	if got.SiteDuplicateNewsID != 88001 {
		t.Fatalf("应记下同题稿 id，实际 %d", got.SiteDuplicateNewsID)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("同题不得自动翻公开，UpdateNews=%d", updateN)
	}
}

func TestAutoPublishOffStillStopsForReview(t *testing.T) {
	env := newPublishTestEnv(t)
	store := newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	if err := store.write(publishDeliverySettings{
		AppProfileID: "default",
		ChatIDs:      []string{"oc_review"},
		AutoPublish:  false,
	}); err != nil {
		t.Fatal(err)
	}
	env.pipeline.deliverySettings = store

	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("开关关闭应停在待审核，实际 %s", got.Stage)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("开关关闭不得翻公开，UpdateNews=%d", updateN)
	}
}

// TestAutoPublishSkipsRestagedLegacyReview 2026-10-08 事故回归：早已在审核群挂卡的老待审稿，
// 回源重排后再次暂存，即使自动发布已开也必须停在待审核，不得被系统公开。
func TestAutoPublishSkipsRestagedLegacyReview(t *testing.T) {
	env := newPublishTestEnv(t)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if _, err := env.store.Update(job.ID, func(j *publishJob) {
		j.ReviewCardMsgIDs = map[string]string{"oc_review": "om_legacy_card"}
		j.NotificationSentAt = "2026-07-17T08:00:00Z"
	}); err != nil {
		t.Fatal(err)
	}
	enableAutoPublish(t, env)
	env.ft.mu.Lock()
	env.ft.forbidPublish = true // 红线守卫：任何 publishStatus=1 都算失败
	env.ft.mu.Unlock()

	if _, err := env.pipeline.refetchLatestWithRulePack(context.Background(), job.ID, ""); err != nil {
		t.Fatalf("refetch: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.ReviewedBy != "" || got.AutoPublishEligible {
		t.Fatalf("老待审稿重排后必须停在待审核：stage=%s reviewed_by=%q eligible=%v", got.Stage, got.ReviewedBy, got.AutoPublishEligible)
	}
}

// TestAutoPublishSkipsRestageBeforeCardSent 进过一次待审核、审核卡还没发出去（发卡失败或还在排队）的稿，
// 当天回源重排再次进审核，也不算第一次进审核（2026-12-01 Codex 复审）：只看卡片字段时会被当新稿自动公开。
func TestAutoPublishSkipsRestageBeforeCardSent(t *testing.T) {
	env := newPublishTestEnv(t)
	env.notifyErr = errors.New("审核卡发送失败")
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.NotificationSentAt != "" || got.ReviewCardMsgID != "" || len(got.ReviewCardMsgIDs) != 0 {
		t.Fatalf("前提：进了待审核、卡没发出去；stage=%s sent=%q", got.Stage, got.NotificationSentAt)
	}
	enableAutoPublish(t, env)
	env.ft.mu.Lock()
	env.ft.forbidPublish = true
	env.ft.mu.Unlock()

	if _, err := env.pipeline.refetchLatestWithRulePack(context.Background(), job.ID, ""); err != nil {
		t.Fatalf("refetch: %v", err)
	}
	got, _ = env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.ReviewedBy != "" || got.AutoPublishEligible {
		t.Fatalf("进过待审核的稿重排后必须停在待审核：stage=%s reviewed_by=%q eligible=%v", got.Stage, got.ReviewedBy, got.AutoPublishEligible)
	}
}

// TestAutoPublishEligibleRules 自动发布资格：自动转载稿一律等人点（红线 54，切到正式站也一样，2026-12-01 Codex 复审），
// 建单时间在未来的不算当天新稿。
func TestAutoPublishEligibleRules(t *testing.T) {
	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	fresh := publishJob{FoodTalksSite: foodTalksSiteMain, CreatedAt: now.Add(-3 * time.Hour).Format(time.RFC3339)}
	if !publishAutoPublishEligible(&fresh, now) {
		t.Fatalf("主站当天第一次进审核的普通稿应能自动发")
	}
	reprint := fresh
	reprint.Flow = publishFlowAutoReprint
	if publishAutoPublishEligible(&reprint, now) {
		t.Fatalf("自动转载稿切到正式站也不得自动公开")
	}
	future := fresh
	future.CreatedAt = now.Add(time.Hour).Format(time.RFC3339)
	if publishAutoPublishEligible(&future, now) {
		t.Fatalf("建单时间在未来的稿不算当天新稿")
	}
	reviewed := fresh
	reviewed.ReviewEnteredAt = now.Add(-time.Hour).Format(time.RFC3339)
	if publishAutoPublishEligible(&reviewed, now) {
		t.Fatalf("进过待审核的稿不算第一次进审核")
	}
}

// TestSystemApproveRequiresEligibility 系统身份的批准在落库那一刻再核对资格（2026-12-01 Codex 复审）：
// 判断之后被重排、再进审核的稿不再有资格，系统不得批。
func TestSystemApproveRequiresEligibility(t *testing.T) {
	env := newPublishTestEnv(t)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if _, err := env.store.Update(job.ID, func(j *publishJob) { j.AutoPublishEligible = false }); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, publishAutoPublishActor, ""); err == nil {
		t.Fatalf("没有自动发布资格的稿，系统身份批准必须被拒")
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.ReviewedBy != "" {
		t.Fatalf("应留在待审核：stage=%s reviewed_by=%q", got.Stage, got.ReviewedBy)
	}
}
