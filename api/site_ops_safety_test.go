package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestOpsOld308CardsCannotRunOnEnable(t *testing.T) {
	opsEnv(t)
	f := newFlashTestEnv(t)
	p := newReprintTestEnv(t)
	stamp := time.Now().UTC().Format(time.RFC3339)
	var flashes flashJobDocument
	var articles publishJobDocument
	for i := int64(1); i <= 148; i++ {
		j := flashJob{ID: i, Stage: flashStageAwaitingReview, Version: 1, CreatedAt: stamp, CardMessageID: fmt.Sprintf("om_flash_%d", i), CardChatID: f.cards.chatID(), Draft: &flashDraft{Title: "此前待审快讯"}, Checks: &flashChecks{Version: 1, Risk: publishRiskAssessment{Level: publishRiskPass}, CheckedAt: stamp}}
		j.CardHash = reviewCardFingerprint(f.p.card(j))
		flashes.Jobs = append(flashes.Jobs, j)
	}
	for i := int64(1); i <= 160; i++ {
		j := publishJob{ID: i, Flow: publishFlowAutoReprint, Stage: publishStageAwaitingReview, FoodTalksSite: foodTalksSiteTest, StagingTarget: "test", FoodTalksNewsID: i, CreatedAt: stamp, RiskLevel: publishRiskPass, publishJobReviewCard: publishJobReviewCard{ReviewCardMsgID: fmt.Sprintf("om_reprint_%d", i)}}
		articles.Jobs = append(articles.Jobs, j)
	}
	if err := f.p.store.writeLocked(flashes); err != nil {
		t.Fatal(err)
	}
	if err := p.store.writeLocked(articles); err != nil {
		t.Fatal(err)
	}
	read := func(path string) []byte {
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	beforeF, beforeP := read(f.p.store.path), read(p.store.path)
	t.Setenv("FLASH_AUTO_PUBLISH_TEST", "1")
	t.Setenv("REPRINT_AUTO_PUBLISH_TEST", "1")
	t.Setenv("REPRINT_AUTO_EDITOR_TEST", "FBIF 媒体部")
	f.p.recover()
	p.pipeline.recoverJobs()
	for _, j := range flashes.Jobs {
		if f.p.busy(j.ID) {
			t.Fatal("排了旧的快讯卡")
		}
	}
	if !bytes.Equal(beforeF, read(f.p.store.path)) || !bytes.Equal(beforeP, read(p.store.path)) || f.cards.sentCount() != 0 || len(f.cards.updated) != 0 || len(f.site.created) != 0 || len(p.notified) != 0 {
		t.Fatal("308 张旧卡被修改、重发或发布")
	}
	if created, updated := p.ft.counts(); created+updated != 0 {
		t.Fatal("重启写了站点")
	}
}

func TestOpsFlashReviewRequiresEveryCondition(t *testing.T) {
	now := time.Now().UTC()
	stamp := now.Format(time.RFC3339)
	for _, tc := range []struct {
		reason string
		change func(*flashJob)
	}{
		{"检查完", func(j *flashJob) { j.Checks = nil }},
		{"检查完", func(j *flashJob) { j.Checks.Version = 2 }},
		{"检查完", func(j *flashJob) { j.Checks.CheckedAt = "" }},
		{"改过", func(j *flashJob) { j.EditedBy = "ou_reviewer" }},
		{"改过", func(j *flashJob) { j.PublishAfterCheck = "ou_reviewer" }},
		{"改过", func(j *flashJob) { j.Version = 2; j.Checks.Version = 2 }},
		{"对不上", func(j *flashJob) { j.Checks.Unsupported = []string{"证据"} }},
		{"不推荐", func(j *flashJob) { j.Checks.Avoid = []string{"用词"} }},
		{"核实", func(j *flashJob) { j.Draft.Hints = []string{"提示"} }},
		{"核实", func(j *flashJob) { j.Source.Judgment.Flags = []string{"verify"} }},
		{"核实", func(j *flashJob) { j.Source.Judgment.Flags = []string{"controversy"} }},
		{"风险", func(j *flashJob) { j.Checks.Risk.Level = publishRiskWarning }},
		{"进过", func(j *flashJob) { j.ReviewEnteredAt = stamp }},
		{"进过", func(j *flashJob) { j.CardMessageID = "old" }},
		{"重试", func(j *flashJob) { j.Retried = true }},
		{"重试", func(j *flashJob) { j.PublishAttempts = 1 }},
		{"24", func(j *flashJob) { j.CreatedAt = now.Add(-25 * time.Hour).Format(time.RFC3339) }},
	} {
		src := flashTestSource("x")
		j := flashJob{Source: &src, CreatedAt: stamp, Draft: &flashDraft{}, Checks: &flashChecks{CheckedAt: stamp, Version: 1, Risk: publishRiskAssessment{Level: publishRiskPass}}, Version: 1}
		tc.change(&j)
		g := flashReviewEvidence(j).grade(now)
		if g.MachineReview != reviewHold || !strings.Contains(g.MachineReviewReason, tc.reason) {
			t.Errorf("没挡住 %s %+v", tc.reason, g)
		}
	}
}

func TestOpsHoldBlockAndOptionalReason(t *testing.T) {
	for _, level := range []string{publishRiskWarning, publishRiskBlock, publishRiskPass} {
		t.Run(level, func(t *testing.T) {
			opsEnv(t)
			t.Setenv("FLASH_AUTO_PUBLISH_TEST", "1")
			t.Setenv("REPRINT_AUTO_PUBLISH_TEST", "1")
			t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "仅正式站")
			penv := opsReprintEnv(t, level)
			j := opsSubmitReprint(t, penv)
			if level == publishRiskBlock {
				if j.Stage != publishStageRejected || j.MachineReview != reviewBlock {
					t.Fatalf("转载风险阻断 %s %+v", j.Stage, j.opsRecord)
				}
			} else {
				if j.Stage != publishStageAwaitingReview || j.MachineReview != reviewHold || j.ReviewedBy != "" || j.AutoPublishEligible || !strings.Contains(j.MachineReviewReason, "责任编辑") {
					t.Fatalf("测试站借用了正式站姓名 %+v", j.opsRecord)
				}
				if _, err := penv.pipeline.reviewWithRiskVersion(context.Background(), j.ID, publishReviewReject, "ou_reviewer", publishReviewCardVersion(j), "duplicate"); err != nil {
					t.Fatal(err)
				}
				off, _ := penv.store.byID(j.ID)
				assertOpsSummary(t, newPublishSyncJobSummary(off), false, "duplicate")
			}
			if level == publishRiskPass {
				return
			}
			env := newFlashTestEnv(t)
			env.p.risk = func(context.Context, string, string, string) (publishRiskAssessment, error) {
				return opsTestRisk(level), nil
			}
			stage := flashStageAwaitingReview
			if level == publishRiskBlock {
				stage = flashStageSkipped
			}
			f := opsSubmitFlash(t, env, stage)
			if len(env.site.created) != 0 || f.MachineReviewReason == "" {
				t.Fatal(f.opsRecord)
			}
			if level == publishRiskBlock {
				if f.MachineReview != reviewBlock {
					t.Fatal(f.opsRecord)
				}
				return
			}
			if f.MachineReview != reviewHold || !strings.Contains(fmt.Sprint(env.p.card(f)), f.MachineReviewReason) {
				t.Fatal(f.opsRecord)
			}
			rejected, err := env.p.reject(f.ID, f.Version, "ou_reviewer", "unsuitable")
			if err != nil {
				t.Fatal(err)
			}
			assertOpsSummary(t, newFlashJobSummary(rejected), false, "unsuitable")
		})
	}
}

func opsPublished(stamp time.Time) opsRecord {
	at := stamp.UTC().Format(time.RFC3339)
	r := opsRecord{AutoIntake: true}
	r.approve(at)
	r.published(at)
	return r
}

func TestOpsSafetyPausesOnlyAfterTwoDistinctAutomaticArticles(t *testing.T) {
	opsEnv(t)
	now := time.Date(2026, 12, 13, 0, 5, 0, 0, beijing)
	jobs := []publishJob{}
	for i := range 4 {
		r := opsPublished(now.Add(-time.Duration(i) * time.Hour))
		if i == 2 {
			r.AutoPublished = false
		}
		at := now.Add(-time.Minute)
		if i == 3 {
			at = now.Add(-24*time.Hour - time.Second)
		}
		r.offline("ou_editor", at.UTC().Format(time.RFC3339))
		jobs = append(jobs, publishJob{Flow: publishFlowAutoReprint, opsRecord: r})
	}
	s := reprintSafety(jobs, now)
	if s.today != 1 || len(s.offline) != 2 || s.paused || s.hold(opsPolicy{limit: 1}) == "" {
		t.Fatal(s)
	}
	s.stopIfNeeded(&jobs[0].opsRecord, now)
	s = reprintSafety(jobs, now.Add(72*time.Hour))
	if !s.paused || s.today != 0 || s.hold(opsPolicy{limit: 10}) == "" {
		t.Fatal("等几天不能自己恢复")
	}
	jobs[0].resume("ou_reviewer", now)
	s = reprintSafety(jobs, now.Add(time.Second))
	s.stopIfNeeded(&jobs[0].opsRecord, now)
	if jobs[0].PausedAt != "" {
		t.Fatal("恢复前的记录重复触发")
	}
}

func TestOpsPauseMonitorResumeAndDailyCap(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_AUTO_PUBLISH_TEST", "1")
	t.Setenv("FLASH_AUTO_DAILY_LIMIT", "2")
	env := newFlashTestEnv(t)
	p := newReprintTestEnv(t).pipeline
	p.flash = env.p
	now := time.Now().UTC().Truncate(time.Second)
	var doc flashJobDocument
	for id := int64(1); id <= 2; id++ {
		doc.Jobs = append(doc.Jobs, flashJob{ID: id, ArticleID: fmt.Sprint(id), Stage: flashStagePublished, CardChatID: "oc_flash_test", CardMessageID: fmt.Sprint(id), Version: 1, opsRecord: opsPublished(now)})
	}
	if err := env.p.store.writeLocked(doc); err != nil {
		t.Fatal(err)
	}
	fresh := opsSubmitFlash(t, env, flashStageAwaitingReview)
	if fresh.MachineReview != reviewHold || !strings.Contains(fresh.MachineReviewReason, "上限") || len(env.site.created) != 0 {
		t.Fatal(fresh.opsRecord)
	}
	for id := int64(1); id <= 2; id++ {
		j, err := env.p.store.update(id, func(j *flashJob) {
			j.Stage = flashStageOffline
			j.PendingReason = "other"
			j.offline("ou_editor", now.Format(time.RFC3339))
		})
		if err != nil || (id == 2) != (j.PausedAt != "") {
			t.Fatal(j.opsRecord, err)
		}
	}
	j, _ := env.p.store.byID(2)
	if !strings.Contains(fmt.Sprint(env.p.card(j)), "恢复快讯自动发布") {
		t.Fatal("原卡上没有恢复按钮")
	}
	status := p.monitoringStatus(now)
	if !status.Ready || !slices.Contains(status.AlertIssues, "flash_auto_paused") || !slices.Equal(status.AutoPublish, []opsLineStatus{{"flash", "test", true, true, 2, 2}, {"reprint", "test", false, false, 15, 0}}) {
		t.Fatalf("监控不对 %+v %+v", status.AutoPublish, status.AlertIssues)
	}
	data, _ := json.Marshal(status)
	if !strings.Contains(string(data), `"auto_publish":[{"line":"flash","site":"test","enabled":true,"paused":true,"daily_limit":2,"published_today":2},{"line":"reprint","site":"test","enabled":false,"paused":false,"daily_limit":15,"published_today":0}]`) {
		t.Fatal("看板字段变了")
	}
	raw, _ := json.Marshal(map[string]any{"action": "ops_resume", "job_id": 2, "line": "flash", "paused_at": j.PausedAt})
	for n, u := range []string{"ou_member", "ou_reviewer", "ou_reviewer"} {
		out, ok := p.resumeOps(cardEvent{actor: u, chat: "oc_flash_test", value: raw}, opsResumeAllowed)
		if !ok || (out.toastType == "success") != (n == 1) {
			t.Fatal(n, out.toastContent)
		}
	}
	if p.monitoringStatus(now).AutoPublish[0].Paused {
		t.Fatal("没解除")
	}
}

func TestOpsMonitoringNewSiteAndReprintPause(t *testing.T) {
	opsEnv(t)
	env := newReprintTestEnv(t)
	t.Setenv(reprintFoodTalksTargetEnv, "production")
	t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
	now := time.Now().UTC()
	var doc publishJobDocument
	for id := int64(1); id <= 2; id++ {
		doc.Jobs = append(doc.Jobs, publishJob{ID: id, Flow: publishFlowAutoReprint, Stage: publishStagePublished, FoodTalksSite: foodTalksSiteTest, opsRecord: opsPublished(now), publishJobReviewCard: publishJobReviewCard{ReviewDeliveryChatIDs: []string{"oc_flash_test"}}})
	}
	if err := env.store.writeLocked(doc); err != nil {
		t.Fatal(err)
	}
	for id := int64(1); id <= 2; id++ {
		if _, err := env.store.update(id, func(j *publishJob) {
			j.Stage = publishStageOffline
			j.PendingReason = "duplicate"
			j.PublicationAction = publishPublicationActionUnpublish
			j.PublicationActor = "ou_editor"
			j.UnpublishedAt = now.Format(time.RFC3339)
		}); err != nil {
			t.Fatal(err)
		}
	}
	s := env.pipeline.monitoringStatus(now)
	if !s.Ready || s.AutoPublish[1] != (opsLineStatus{"reprint", "production", true, true, 15, 2}) || !slices.Contains(s.AlertIssues, "reprint_auto_paused") || s.AlertHints["reprint_auto_paused"].Action == "" {
		t.Fatal(s.AutoPublish, s.AlertIssues)
	}
	j, _ := env.store.byID(2)
	raw, _ := json.Marshal(map[string]any{"action": "ops_resume", "line": "reprint", "job_id": 2, "paused_at": j.PausedAt})
	env.pipeline.spawn = nil
	out, ok := env.pipeline.resumeOps(cardEvent{actor: "ou_reviewer", chat: "oc_flash_test", value: raw}, opsResumeAllowed)
	if !ok || out.toastType != "success" || env.pipeline.monitoringStatus(now).AutoPublish[1].Paused {
		t.Fatal(out.toastContent)
	}
}
