package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
)

func TestOpsReprintHoldsWarningFullDayAndLostCard(t *testing.T) {
	for _, tc := range []struct{ mode, reason string }{{"warning", "风险"}, {"quota", "上限"}, {"failed", "送卡"}} {
		t.Run(tc.mode, func(t *testing.T) {
			opsEnv(t)
			t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
			t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "FBIF 媒体部")
			level := riskcheck.LevelPass
			if tc.mode == "warning" {
				level = riskcheck.LevelWarning
			}
			env := opsReprintEnv(t, level)
			switch tc.mode {
			case "quota":
				t.Setenv("REPRINT_AUTO_DAILY_LIMIT", "1")
				if err := env.store.WriteLocked(publishJobDocument{NextID: 2, Jobs: []publishJob{{ID: 1, Flow: publishFlowAutoReprint, Stage: publishStagePublished, opsRecord: opsPublished(time.Now())}}}); err != nil {
					t.Fatal(err)
				}
			case "failed":
				env.pipeline.notifyCardWithID = func(context.Context, map[string]any) (string, error) { return "", errors.New("发卡失败") }
				env.pipeline.notify = nil
			}
			j := opsSubmitReprint(t, env)
			if j.Stage != publishStageAwaitingReview || j.AutoPublishEligible || j.MachineReview != reviewHold || j.AutoPublished || j.ReviewedBy != "" || !strings.Contains(j.MachineReviewReason, tc.reason) {
				t.Fatalf("%s %s %+v", j.Stage, j.Error, j.opsRecord)
			}
			if tc.mode != "failed" {
				b, _ := json.Marshal(buildReviewBatchCard([]publishJob{j}))
				if !strings.Contains(string(b), tc.reason) || !strings.Contains(string(b), `"action":"`+feishuCardActionReject+`"`) || !strings.Contains(string(b), "ops_reject_note_") {
					t.Fatal(string(b))
				}
			}
			if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), j.ID, publishReviewReject, "ou_reviewer", "", reviewRefusal{note: "文中数据来自十年前"}); err != nil {
				t.Fatal(err)
			}
			off, _ := env.store.ByID(j.ID)
			if off.Stage != publishStageRejected || off.RejectReason != "" {
				t.Fatal("原因必须可不选")
			}
		})
	}
}

func TestOpsNoAutoOnRecoveryBeforeReviewOrCardRetry(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_AUTO_PUBLISH_PRODUCTION", "1")
	env := newFlashTestEnv(t)
	env.src["a1"] = flashTestSource("a1")
	job, _, err := env.p.store.create("a1", "", "")
	if err != nil {
		t.Fatal(err)
	}
	env.p.recover()
	j := waitFlashStage(t, env.p, job.ID, flashStageAwaitingReview)
	if !j.Retried || j.MachineReview != reviewHold || len(env.site.created) != 0 {
		t.Fatal(j.opsRecord)
	}
	env2 := newFlashTestEnv(t)
	env2.p.cards = nil
	f := opsSubmitFlash(t, env2, flashStageAwaitingReview)
	if f.MachineReview != reviewHold || f.ReviewedBy != "" || !strings.Contains(f.MachineReviewReason, "审核卡") {
		t.Fatal(f.opsRecord)
	}
	env2.p.cards = env2.cards
	env2.p.recover()
	f = waitFlashStage(t, env2.p, f.ID, flashStageAwaitingReview)
	if len(env2.site.created) != 0 || f.CardMessageID == "" || f.ReviewedBy != "" {
		t.Fatal("补卡时自动发布了")
	}
}

func TestOpsRecheckBeforePublishingAndNoCreditForHuman(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_AUTO_PUBLISH_PRODUCTION", "1")
	env := newFlashTestEnv(t)
	f, _, err := env.p.store.create("a1", "", "")
	if err != nil {
		t.Fatal(err)
	}
	src := flashTestSource("a1")
	stamp := f.CreatedAt
	f, err = env.p.store.Update(f.ID, func(j *flashJob) {
		j.Stage = flashStagePublishing
		j.Draft = &flashDraft{Title: "最终复查", Body: []string{"第一段", "第二段"}}
		j.Checks = &flashChecks{Version: 1, CheckedAt: stamp, Risk: riskcheck.Assessment{Level: riskcheck.LevelPass}}
		j.Version = 1
		j.Source = &src
		j.CardChatID = env.cards.ChatID()
		j.CardMessageID = "om_1"
		j.ReviewedAt = stamp
		j.PublishIntentAt = stamp
		j.ReviewedBy = publishAutoPublishActor
		j.MachineReview = reviewPass
		j.opsRecord.approve(stamp)
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("FLASH_AUTO_PUBLISH_PRODUCTION", "")
	if err = env.p.stepPublish(f); err != nil {
		t.Fatal(err)
	}
	held, _ := env.p.store.ByID(f.ID)
	if held.Stage != flashStageAwaitingReview || held.MachineReview != reviewHold || len(env.site.created) != 0 {
		t.Fatal(held.opsRecord)
	}
	if _, err = env.p.approve(f.ID, 1, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	human := waitFlashStage(t, env.p, f.ID, flashStagePublished)
	if human.AutoPublished || !strings.Contains(env.site.created[0].Content, flashAINote) {
		t.Fatal("人工补审计入自动发布")
	}
}

func TestOpsCallbackIsAdditiveAndOnlyNewFieldsChangeSequence(t *testing.T) {
	stamp := time.Now().UTC().Format(time.RFC3339)
	f := flashJob{ID: 1, Stage: flashStageAwaitingReview, FoodTalksSite: "production", EditedBy: "ou_editor", UpdatedAt: stamp}
	p := publishJob{ID: 2, Flow: publishFlowAutoReprint, Stage: publishStageAwaitingReview, UpdatedAt: stamp}
	f.StatusCallback.URL = "https://example.com/flash"
	p.StatusCallback.URL = "https://example.com/news"
	if !stampFlashStatusCallback(&f) || !stampPublishStatusCallback(&p) {
		t.Fatal("没登记回调")
	}
	f.machineReview = machineReview{reviewHold, "还要核实"}
	p.machineReview = f.machineReview
	if !stampFlashStatusCallback(&f) || !stampPublishStatusCallback(&p) || stampFlashStatusCallback(&f) || stampPublishStatusCallback(&p) {
		t.Fatal("只改审核字段也应各推一次")
	}
	for event, cb := range map[string]statuscallback.Record{flashStatusCallbackEventType: f.StatusCallback, publishStatusCallbackEventType: p.StatusCallback} {
		b, err := statuscallback.Body(event, 1, cb.Seq, cb.QueuedAt, cb.Snapshot)
		if err != nil {
			t.Fatal(err)
		}
		var old struct {
			Data struct {
				Job struct {
					ID    int64  `json:"id"`
					Stage string `json:"stage"`
				} `json:"job"`
			} `json:"data"`
		}
		if err = json.Unmarshal(b, &old); err != nil || old.Data.Job.Stage != "awaiting_review" || old.Data.Job.ID < 1 || cb.Seq != 2 || !strings.Contains(string(b), `"auto_published":false`) || !strings.Contains(string(b), "还要核实") {
			t.Fatalf("接收不兼容 %s", b)
		}
		if event == flashStatusCallbackEventType && (!strings.Contains(string(b), `"foodtalks_site":"production"`) || !strings.Contains(string(b), `"edited_by":"ou_editor"`)) {
			t.Fatal(string(b))
		}
	}
	p.Flow = ""
	b, _ := json.Marshal(newPublishSyncJobSummary(p))
	if strings.Contains(string(b), "machine_review") || strings.Contains(string(b), "auto_published") {
		t.Fatal("普通文章回执多了自动运营字段")
	}
}
