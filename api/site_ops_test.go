package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func opsEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"FLASH_AUTO_PUBLISH_TEST", "FLASH_AUTO_PUBLISH_PRODUCTION", "REPRINT_AUTO_PUBLISH_TEST", "REPRINT_AUTO_PUBLISH_PRODUCTION", "FLASH_AUTO_DAILY_LIMIT", "REPRINT_AUTO_DAILY_LIMIT", "REPRINT_AUTO_EDITOR_TEST", "REPRINT_AUTO_EDITOR_PRODUCTION", "FOODTALKS_SPOTCHECK_TIMES"} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv(foodTalksAutoOpsChatEnv, "oc_flash_test")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer")
	t.Setenv("FLASH_FOODTALKS_TARGET", "test")
}
func opsSubmitFlash(t *testing.T, env *flashTestEnv, stage string) flashJob {
	t.Helper()
	env.src["a1"] = flashTestSource("a1")
	j, exists, err := env.p.submit("a1", "https://example.com/a1", "")
	if err != nil || exists {
		t.Fatalf("快讯建单失败 %v %v", exists, err)
	}
	return waitFlashStage(t, env.p, j.ID, stage)
}
func opsReprintEnv(t *testing.T, level string) *publishTestEnv {
	t.Helper()
	env := newReprintTestEnv(t)
	env.pipeline.assessRisk = func(context.Context, publishJob) (publishRiskAssessment, error) {
		return opsTestRisk(level), nil
	}
	env.pipeline.notifyCardWithID = func(context.Context, map[string]any) (string, error) { return "om_test", nil }
	env.pipeline.updateCard = func(_ context.Context, id string, card map[string]any) error {
		if id != "om_test" {
			t.Fatal("换了卡")
		}
		return nil
	}
	return env
}
func opsSubmitReprint(t *testing.T, env *publishTestEnv) publishJob {
	t.Helper()
	rec := doPublishServiceReq(newPublishTestMux(t, env), http.MethodPost, "/api/publish/site-sync", fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("建单失败 %s", rec.Body.String())
	}
	j, err := env.store.byID(decodeSiteSyncJob(t, rec.Body.Bytes()).ID)
	if err != nil {
		t.Fatal(err)
	}
	return j
}

func TestOpsFlashAutomaticToFakeTestSite(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_AUTO_PUBLISH_TEST", "1")
	env := newFlashTestEnv(t)
	j := opsSubmitFlash(t, env, flashStagePublished)
	if j.MachineReview != reviewPass || !j.AutoPublished || j.ReviewedBy != publishAutoPublishActor || j.ReviewedAt == "" || len(j.History) != 1 || j.History[0].By != publishAutoPublishActor || env.cards.sentCount() != 1 || len(env.site.created) != 1 {
		t.Fatalf("自动发布记录异常 %+v", j.opsRecord)
	}
	if body := env.site.created[0].Content; strings.Contains(body, flashAINote) || strings.Count(body, flashAutoAINote) != 1 {
		t.Fatalf("说明不对 %s", body)
	}
	card, _ := json.Marshal(env.p.card(j))
	if !strings.Contains(string(card), "已自动发布") || !strings.Contains(string(card), j.FlashURL) || !strings.Contains(string(card), "下线") {
		t.Fatal(string(card))
	}
	v, _ := json.Marshal(flashCardActionValue{Action: flashCardActionUnpublish, FlashID: j.ID, Version: j.Version})
	for _, reason := range []string{"", "bad", "fact_error"} {
		out, handled := env.p.cardAction("ou_reviewer", "oc_flash_test", v, map[string]any{opsReasonField(j.ID): reason})
		if !handled || (out.toastType == "success") != (reason == "fact_error") {
			t.Fatalf("快讯下线 %q %+v", reason, out)
		}
	}
	off := waitFlashStage(t, env.p, j.ID, flashStageOffline)
	if f, err := env.site.GetFlash(context.Background(), j.FlashID); err != nil || f.IsBanned != 1 || len(env.site.flashes) != 1 {
		t.Fatalf("下架未生效 %+v %v", f, err)
	}
	if off.UnpublishReason != "fact_error" || off.UnpublishedBy != "ou_reviewer" || off.UnpublishedAt == "" || off.PausedAt != "" || env.cards.sentCount() != 1 {
		t.Fatalf("下线审计 %+v", off.opsRecord)
	}
	assertOpsSummary(t, newFlashJobSummary(off), true, "fact_error")
}
func assertOpsSummary(t *testing.T, summary any, auto bool, reason string) {
	t.Helper()
	b, err := json.Marshal(summary)
	if err != nil {
		t.Fatal(err)
	}
	var data map[string]any
	if err = json.Unmarshal(b, &data); err != nil {
		t.Fatal(err)
	}
	if data["auto_published"] != auto || data["machine_review"] == nil || data["machine_review_reason"] == nil || data["reviewed_by"] == nil || data["reviewed_at"] == nil {
		t.Fatalf("推送缺审核结果 %s", b)
	}
	if auto && (data["unpublish_reason"] != reason || data["unpublished_by"] == nil || data["unpublished_at"] == nil || data["stage"] != "offline") {
		t.Fatalf("推送缺下线信息 %s", b)
	}
	if !auto && data["reject_reason"] != reason {
		t.Fatalf("推送缺不发原因 %s", b)
	}
}
func TestOpsReprintAutomaticToFakeTestSite(t *testing.T) {
	opsEnv(t)
	t.Setenv("REPRINT_AUTO_PUBLISH_TEST", "1")
	t.Setenv("REPRINT_AUTO_EDITOR_TEST", "FBIF 媒体部")
	env := opsReprintEnv(t, publishRiskPass)
	env.ft.forbidPublish = false
	j := opsSubmitReprint(t, env)
	if !j.AutoPublished || j.Stage != publishStagePublished || j.ReviewedBy != publishAutoPublishActor || j.ReviewedByName != "FBIF 媒体部" || len(j.History) != 1 || j.History[0].By != publishAutoPublishActor || !strings.Contains(env.ft.lastPut.Content, "责任编辑：FBIF 媒体部") {
		t.Fatalf("自动转载失败 %s %s %+v reviewed=%s risk=%s eligible=%v attempts=%d sent=%s card=%s", j.Stage, j.Error, j.opsRecord, j.ReviewedBy, j.RiskLevel, j.AutoPublishEligible, j.NotificationAttempts, j.NotificationSentAt, j.ReviewCardMsgID)
	}
	card, _ := json.Marshal(buildReviewBatchCard([]publishJob{j}))
	if !strings.Contains(string(card), "已自动发布") || !strings.Contains(string(card), "下线原因") {
		t.Fatal(string(card))
	}
	for _, reason := range []string{"", "invalid"} {
		if _, err := env.pipeline.requestUnpublish(j.ID, "ou_reviewer", publishLifecycleCardVersion(j), reason); err == nil {
			t.Fatal("无原因能下线")
		}
	}
	if _, err := env.pipeline.requestUnpublish(j.ID, "ou_reviewer", publishLifecycleCardVersion(j), "other"); err != nil {
		t.Fatal(err)
	}
	off, _ := env.store.byID(j.ID)
	if off.Stage != publishStageOffline || off.UnpublishReason != "other" || off.UnpublishedBy != "ou_reviewer" || off.UnpublishedAt == "" {
		t.Fatalf("转载下线失败 %s %s %+v", off.Stage, off.Error, off.opsRecord)
	}
	assertOpsSummary(t, newPublishSyncJobSummary(off), true, "other")
}
func TestOpsMissingEnvironmentKeepsHumanReview(t *testing.T) {
	opsEnv(t)
	for _, line := range []string{opsFlash, opsReprint} {
		for _, site := range []string{foodTalksSiteTest, foodTalksSiteMain} {
			cfg := loadOpsPolicy(line, site)
			if cfg.enabled || cfg.editor != "" || cfg.limit != 15 {
				t.Fatal(cfg)
			}
		}
	}
	env := newFlashTestEnv(t)
	j := opsSubmitFlash(t, env, flashStageAwaitingReview)
	j0 := j
	j0.opsRecord = opsRecord{}
	if j.AutoIntake || len(env.site.created) != 0 || j.ReviewedBy != "" || reviewCardFingerprint(env.p.card(j)) != reviewCardFingerprint(env.p.card(j0)) {
		t.Fatal("开关关着改变了快讯")
	}
	penv := opsReprintEnv(t, publishRiskPass)
	p := opsSubmitReprint(t, penv)
	p0 := p
	p0.opsRecord = opsRecord{}
	if p.Stage != publishStageAwaitingReview || p.AutoIntake || p.AutoPublishEligible || p.ReviewedBy != "" || reviewCardFingerprint(buildReviewBatchCard([]publishJob{p})) != reviewCardFingerprint(buildReviewBatchCard([]publishJob{p0})) {
		t.Fatal("开关关着改变了转载")
	}
}
func TestOpsReviewAndConfiguration(t *testing.T) {
	opsEnv(t)
	for _, bad := range []string{" 1", "1 ", "true", "yes", "0", "garbage"} {
		t.Setenv("FLASH_AUTO_PUBLISH_TEST", bad)
		if loadOpsPolicy(opsFlash, foodTalksSiteTest).enabled {
			t.Fatal("开关误开")
		}
	}
	for _, line := range []string{opsFlash, opsReprint} {
		key := strings.ToUpper(line)
		t.Setenv(key+"_AUTO_PUBLISH_TEST", "1")
		t.Setenv(key+"_AUTO_DAILY_LIMIT", "9")
		if c := loadOpsPolicy(line, foodTalksSiteTest); !c.enabled || c.limit != 9 || loadOpsPolicy(line, foodTalksSiteMain).enabled {
			t.Fatal(c)
		}
		t.Setenv(key+"_AUTO_PUBLISH_PRODUCTION", "1")
		t.Setenv(key+"_AUTO_PUBLISH_TEST", "")
		if !loadOpsPolicy(line, foodTalksSiteMain).enabled || loadOpsPolicy(line, foodTalksSiteTest).enabled || loadOpsPolicy(line, "invalid").enabled {
			t.Fatal(line)
		}
	}
	t.Setenv("REPRINT_AUTO_EDITOR_TEST", "FBIF 媒体部")
	if loadOpsPolicy(opsReprint, foodTalksSiteMain).editor != "" {
		t.Fatal("借用了测试站署名")
	}
	t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "正式编辑")
	t.Setenv("REPRINT_AUTO_EDITOR_TEST", " ")
	if loadOpsPolicy(opsReprint, foodTalksSiteTest).editor != "" || loadOpsPolicy(opsReprint, foodTalksSiteMain).editor != "正式编辑" {
		t.Fatal("署名串站")
	}
	now := time.Now().UTC().Truncate(time.Second)
	for _, tc := range []struct {
		grade string
		mod   func(*reviewEvidence)
	}{
		{reviewPass, func(e *reviewEvidence) {}}, {reviewHold, func(e *reviewEvidence) { e.created = now.Add(-24*time.Hour - time.Second).Format(time.RFC3339) }},
		{reviewHold, func(e *reviewEvidence) { e.created = "bad" }}, {reviewHold, func(e *reviewEvidence) { e.created = now.Add(time.Second).Format(time.RFC3339) }},
		{reviewHold, func(e *reviewEvidence) { e.retried = true }}, {reviewHold, func(e *reviewEvidence) { e.risk = publishRiskWarning }},
		{reviewHold, func(e *reviewEvidence) { e.risk = "" }}, {reviewBlock, func(e *reviewEvidence) { e.risk = publishRiskBlock }},
		{reviewHold, func(e *reviewEvidence) { e.first = false }}, {reviewHold, func(e *reviewEvidence) { e.lookupErr = errors.New("down") }},
		{reviewBlock, func(e *reviewEvidence) { e.duplicate = siteMatch{"同一事件", "https://example.com/1"} }},
	} {
		ev := reviewEvidence{first: true, risk: publishRiskPass, created: now.Add(-24 * time.Hour).Format(time.RFC3339)}
		tc.mod(&ev)
		got := ev.grade(now)
		if got.MachineReview != tc.grade || got.MachineReviewReason == "" {
			t.Fatalf("%+v %+v", ev, got)
		}
	}
}

func opsTestRisk(level string) publishRiskAssessment {
	r := publishRiskAssessment{Level: level, Headline: "检查完成"}
	if level != publishRiskPass {
		r.Items = []publishRiskItem{{Level: level, Category: publishRiskCategoryCompliance, Evidence: "证据", Reason: "有风险"}}
	}
	return r
}
