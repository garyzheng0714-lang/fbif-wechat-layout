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

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func opsEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"FLASH_AUTO_PUBLISH_PRODUCTION", "REPRINT_AUTO_PUBLISH_PRODUCTION", "FLASH_AUTO_DAILY_LIMIT", "REPRINT_AUTO_DAILY_LIMIT", "REPRINT_AUTO_EDITOR_PRODUCTION", "FOODTALKS_SPOTCHECK_TIMES"} {
		t.Setenv(key, "")
		if err := os.Unsetenv(key); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv(foodTalksAutoOpsChatEnv, "oc_flash_test")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer")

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
	env.pipeline.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
		return parseEnrichmentJSON(`{"source_name":""}`, nil)
	}
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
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

func TestOpsReprintSourceAtReview(t *testing.T) {
	for _, tc := range []struct {
		name, repost, ai, text, problem string
	}{
		{"没有另署出处", "", `{"source_name":""}`, "正文", ""},
		{"名称清洗后是同一个号", "", `{"source_name":"《示 例周刊》"}`, "正文", ""},
		{"原号优先", "样本财经", `{"source_name":"示例周刊"}`, "来源：其他媒体", "样本财经"},
		{"AI 读出出处", "", `{"source_name":"样本财经"}`, "据样本财经，行业有新消息。", "样本财经"},
		{"头尾声明", "", `{"source_name":""}`, "来源：样本财经（ID：example）", "样本财经"},
		{"同时缺责任编辑", "样本财经", `{"source_name":""}`, "正文", "样本财经"},
		{"预填失败", "", "invalid", "正文", "出处还没核实"},
		{"没回答出处", "", `{}`, "正文", "出处还没核实"},
		{"出处不是字符串", "", `{"source_name":null}`, "正文", "出处还没核实"},
		{"出处缺少证据", "", `{"source_name":"找不到的名字"}`, "正文", "出处还没核实"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opsEnv(t)
			t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
			if tc.name != "同时缺责任编辑" {
				t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "测试编辑")
			}
			env := opsReprintEnv(t, riskcheck.LevelPass)
			env.ft.forbidPublish = tc.problem != ""
			env.pipeline.fetch = func(_ context.Context, url string) (publishFetchedArticle, error) {
				return publishFetchedArticle{Title: "报道", SourceName: "示例周刊", RepostedFrom: tc.repost,
					CanonicalURL: url, BlocksJSON: strings.Replace(testPublishBlocksJSON, "正文", tc.text, 1)}, nil
			}
			env.pipeline.enrich = func(_ context.Context, j publishJob) (publishEnrichment, error) {
				if j.SourceRepostedFrom != tc.repost || !strings.Contains(j.BlocksJSON, tc.text) {
					t.Fatal("抓取结果没有先落库")
				}
				result, err := parseEnrichmentJSON(tc.ai, nil)
				return enforceEnrichmentEvidence(result, tc.text+"《示例周刊》"), err
			}
			j := opsSubmitReprint(t, env)
			if tc.problem == "" {
				if j.MachineReview != reviewPass || !j.AutoPublished {
					t.Fatalf("同一公众号应照常自动发布：%s %+v", j.Stage, j.opsRecord)
				}
				return
			}
			if j.Stage != publishStageAwaitingReview || j.AutoPublishEligible || j.ReviewedBy != "" || j.MachineReview != reviewHold ||
				!strings.Contains(j.MachineReviewReason, tc.problem) || len(env.ft.updateStatuses) != 0 {
				t.Fatalf("应留给人核对：%s %+v", j.Stage, j.opsRecord)
			}
			if tc.problem == "样本财经" && !strings.Contains(j.MachineReviewReason, "示例周刊") ||
				tc.name == "同时缺责任编辑" && !strings.Contains(j.MachineReviewReason, "本站还没配自动转载的责任编辑，请审核人确认并署名") {
				t.Fatal(j.MachineReviewReason)
			}
			cardRaw := cardJSON(t, buildReviewBatchCard([]publishJob{j}))
			if summary := newPublishSyncJobSummary(j); summary.MachineReview != reviewHold || summary.MachineReviewReason != j.MachineReviewReason ||
				!strings.Contains(cardRaw, j.MachineReviewReason) || strings.Contains(cardRaw, "等人看：") {
				t.Fatal("卡片和回执应展示同一个原因且不带等人看前缀")
			}
			if tc.name == "AI 读出出处" {
				env.ft.forbidPublish = false
				if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), j.ID, publishReviewApprove, "ou_reviewer", publishReviewCardVersion(j)); err != nil {
					t.Fatal(err)
				}
				if got := mustJob(t, env, j.ID); got.Stage != publishStagePublished || got.ReviewedByName != "张三" || got.AutoPublished ||
					!strings.Contains(env.ft.lastPut.Content, "责任编辑：张三") {
					t.Fatal("出处待核实的稿仍可由审核人确认并署名")
				}
			}
		})
	}
}

func TestOpsReprintSourceBeforeRelease(t *testing.T) {
	opsEnv(t)
	env := opsReprintEnv(t, riskcheck.LevelPass)
	{
		site := foodTalksSiteMain
		t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
		t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "测试编辑")
		now := env.pipeline.now()
		stamp := now.UTC().Format(time.RFC3339)
		j, _, err := env.store.createSeeded("example", "https://example.com/news", func(cur *publishJob) {
			cur.Flow, cur.FoodTalksSite, cur.SourceName = publishFlowAutoReprint, site, "示例报"
			cur.RiskLevel, cur.Stage, cur.ContentSource = riskcheck.LevelPass, publishStageEnriching, publishContentWebFetch
			cur.CreatedAt = stamp
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := env.pipeline.stageEnrich(context.Background(), j); err != nil {
			t.Fatal(err)
		}
		j = mustJob(t, env, j.ID)
		cfg := reprintOpsLine.policy()
		if !j.ReprintSourceChecked || reprintReviewEvidence(j, cfg).grade(now).MachineReview != reviewPass {
			t.Fatal("本站同号稿件已核实出处，应该通过")
		}
		j.AISource = "示例报｜地方版"
		if reprintReviewEvidence(j, cfg).grade(now).MachineReview != reviewHold {
			t.Fatal("两个号不能只比标点前的部分")
		}
		j.AutoIntake, j.AutoPublishEligible, j.MachineReview = true, true, reviewPass
		j.ReviewedBy, j.ReviewedByName, j.ReviewCardMsgID = publishAutoPublishActor, cfg.editor, "om_example"
		j.AutoApprovedAt, j.ReviewedAt = stamp, stamp
		if why := env.pipeline.reprintReleaseProblem(j); !strings.Contains(why, j.AISource) {
			t.Fatalf("公开前没复查出处：%s", why)
		}
		j.AISource = ""
		if why := env.pipeline.reprintReleaseProblem(j); why != "" {
			t.Fatalf("已核对的同号稿被挡：%s", why)
		}
		j.ReprintSourceChecked = false
		if why := env.pipeline.reprintReleaseProblem(j); !strings.Contains(why, "出处") {
			t.Fatalf("公开前漏了未核实的出处：%s", why)
		}
		j.Flow = ""
		if reprintSourceProblem(j) != "" {
			t.Fatal("普通文章不查这条")
		}
	}
}

func TestOpsReprintSourceReset(t *testing.T) {
	for _, action := range []string{"重排", "重抓", "换正文", "规则兜底", "已发稿重新同步"} {
		t.Run(action, func(t *testing.T) {
			opsEnv(t)
			t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "测试编辑")
			env := opsReprintEnv(t, riskcheck.LevelPass)
			j := opsSubmitReprint(t, env)
			if !j.ReprintSourceChecked || j.Stage != publishStageAwaitingReview {
				t.Fatal("测试稿没有记下出处确认")
			}
			var err error
			ctx := context.Background()
			switch action {
			case "重排", "重抓":
				env.pipeline.spawn = func(func()) {} // 只看重排开始时落盘的状态，先不跑新一轮预填。
				if action == "重排" {
					j, err = env.pipeline.rerenderLatest(j.ID)
				} else {
					j, err = env.pipeline.refetchLatestWithRulePack(ctx, j.ID, "")
				}
			case "换正文":
				applyPublishContentSeed(&j, newPublishContentSeed(publishContentWebFetch, "新稿", "示例报", "", testPublishBlocksJSON, ""))
			case "规则兜底":
				env.pipeline.enrich = nil
				j, err = env.store.Update(j.ID, func(j *publishJob) { j.Stage = publishStageEnriching; j.FailedStage = ""; j.Error = "" })
				if err == nil {
					err = env.pipeline.stageEnrich(ctx, j)
					j = mustJob(t, env, j.ID)
				}
			case "已发稿重新同步":
				env.ft.forbidPublish = false
				if _, err := env.pipeline.reviewWithRiskVersion(ctx, j.ID, publishReviewApprove, "ou_reviewer", ""); err != nil {
					t.Fatal(err)
				}
				j = mustJob(t, env, j.ID)
				seedSourceResyncLiveNews(t, env, j, "")
				// 取已记过站上正文指纹的稿。站上的稿子多了责任编辑，和排版时的正文不同。
				j, err = env.store.Update(j.ID, func(cur *publishJob) {
					cur.SiteContentHash = publishRenderOutputHash(env.ft.lastPut.Content)
				})
				if err != nil {
					t.Fatal(err)
				}
				j, err = env.pipeline.requestSourceResync(j.ID, "ou_reviewer", publishUpdateLatestCardVersion(j))
				if j.SourceResyncState != publishSourceResyncSucceeded {
					t.Fatalf("重新同步失败：%v %s", err, j.SourceResyncError)
				}
			}
			if err != nil || j.ReprintSourceChecked {
				t.Fatalf("不能沿用上次核实的出处：%v，标记 %v", err, j.ReprintSourceChecked)
			}
		})
	}
}

func opsSubmitReprint(t *testing.T, env *publishTestEnv) publishJob {
	t.Helper()
	rec := doPublishServiceReq(newPublishTestMux(t, env), http.MethodPost, "/api/publish/site-sync", fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("建单失败 %s", rec.Body.String())
	}
	j, err := env.store.ByID(decodeSiteSyncJob(t, rec.Body.Bytes()).ID)
	if err != nil {
		t.Fatal(err)
	}
	return j
}

func TestOpsFlashAutomaticToFakeProduction(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_AUTO_PUBLISH_PRODUCTION", "1")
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
		out, handled := env.p.cardAction(cardEvent{actor: "ou_reviewer", chat: "oc_flash_test", value: v, form: map[string]any{opsReasonField(j.ID): reason}}, opsCardAllowed)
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
func TestOpsReprintAutomaticToFakeProduction(t *testing.T) {
	opsEnv(t)
	t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
	t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "FBIF 媒体部")
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.ft.forbidPublish = false
	j := opsSubmitReprint(t, env)
	if !j.AutoPublished || j.Stage != publishStagePublished || j.ReviewedBy != publishAutoPublishActor || j.ReviewedByName != "FBIF 媒体部" || len(j.History) != 1 || j.History[0].By != publishAutoPublishActor || !strings.Contains(env.ft.lastPut.Content, "责任编辑：FBIF 媒体部") {
		t.Fatalf("自动转载失败 %s %s %+v reviewed=%s risk=%s eligible=%v attempts=%d sent=%s card=%s", j.Stage, j.Error, j.opsRecord, j.ReviewedBy, j.RiskLevel, j.AutoPublishEligible, j.NotificationAttempts, j.NotificationSentAt, j.ReviewCardMsgID)
	}
	card, _ := json.Marshal(buildReviewBatchCard([]publishJob{j}))
	if !strings.Contains(string(card), "已自动发布") || !strings.Contains(string(card), "打开官网文章") || strings.Contains(string(card), "下线原因") {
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
	off, _ := env.store.ByID(j.ID)
	if off.Stage != publishStageOffline || off.UnpublishReason != "other" || off.UnpublishedBy != "ou_reviewer" || off.UnpublishedAt == "" {
		t.Fatalf("转载下线失败 %s %s %+v", off.Stage, off.Error, off.opsRecord)
	}
	assertOpsSummary(t, newPublishSyncJobSummary(off), true, "other")
}
func TestOpsReprintUnpublishWithoutDeadline(t *testing.T) {
	for _, age := range []time.Duration{9 * time.Hour, 31 * 24 * time.Hour} {
		t.Run(age.String(), func(t *testing.T) {
			opsEnv(t)
			t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
			t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "FBIF 媒体部")
			env := opsReprintEnv(t, riskcheck.LevelPass)
			env.ft.forbidPublish = false
			j := opsSubmitReprint(t, env)
			if !j.AutoPublished || !j.UnpublishPolicySet || j.UnpublishWindowHours != -1 || j.UnpublishWindowUntil != "" {
				t.Fatalf("自动发布时误设了下线期限：%d %s", j.UnpublishWindowHours, j.UnpublishWindowUntil)
			}
			// 按真实卡片版本操作，模拟在原卡保留多天后再点下线。
			j = agePublishedJob(t, env, j.ID, age)
			for _, card := range []map[string]any{buildReviewBatchCard([]publishJob{j}), buildReviewDoneCard(j)} {
				body := cardJSON(t, card)
				for _, want := range []string{"已自动发布", "打开官网文章"} {
					if !strings.Contains(body, want) {
						t.Fatalf("卡片缺少 %s：%s", want, body)
					}
				}
				for _, wrong := range []string{"可下线至", "窗口", "未开启", "请选择下线原因", `"action":"unpublish"`} {
					if strings.Contains(body, wrong) {
						t.Fatalf("自动稿纯状态卡片仍写了 %s", wrong)
					}
				}
			}
			summary := newPublishSyncJobSummary(j)
			if summary.UnpublishWindowHours != -1 || summary.UnpublishWindowUntil != "" || len(summary.AvailableActions) != 1 || summary.AvailableActions[0] != "unpublish" {
				t.Fatalf("自动稿回执没保留下线操作：%+v", summary)
			}
			raw := lifecycleCardActionValue(feishuCardActionUnpublish, j.ID, publishLifecycleCardVersion(j))
			click := func(reason string) reviewCardOutcome {
				return env.pipeline.routeCardAction(context.Background(), cardEvent{actor: "ou_reviewer", chat: "oc_flash_test", value: raw, form: map[string]any{opsReasonField(j.ID): reason}})
			}
			for _, bad := range []string{"", "invalid"} {
				if out := click(bad); out.toastType != "error" || !strings.Contains(out.toastContent, "请选择下线原因") || len(env.ft.updateStatuses) != 1 {
					t.Fatalf("没选有效原因就受理：%+v", out)
				}
			}
			if out := click("fact_error"); out.toastType != "success" {
				t.Fatalf("有效下线被拒绝：%+v", out)
			}
			off, err := env.store.ByID(j.ID)
			if err != nil || off.Stage != publishStageOffline || off.UnpublishReason != "fact_error" || off.UnpublishedBy != "ou_reviewer" || off.UnpublishedAt == "" || len(env.ft.updateStatuses) != 2 || env.ft.updateStatuses[1] != foodtalks.PublishStatusOffline {
				t.Fatalf("实际下线或审计不对：%v %s %+v %v", err, off.Stage, off.opsRecord, env.ft.updateStatuses)
			}
		})
	}
}

func agePublishedJob(t *testing.T, env *publishTestEnv, id int64, age time.Duration) publishJob {
	t.Helper()
	published := time.Now().UTC().Add(-age)
	job, err := env.store.Update(id, func(j *publishJob) {
		j.PublishedAt = published.Format(time.RFC3339)
		j.UnpublishWindowUntil = publishWindowUntil(published, j.UnpublishWindowHours)
	})
	if err != nil || job.Stage != publishStagePublished {
		t.Fatalf("模拟旧稿失败：%v %s %s", err, job.Stage, job.Error)
	}
	return job
}

func TestOpsHumanReprintAndArticleStillExpire(t *testing.T) {
	for _, kind := range []string{"人工转载", "普通文章"} {
		t.Run(kind, func(t *testing.T) {
			opsEnv(t)
			var env *publishTestEnv
			var j publishJob
			if kind == "人工转载" {
				env = opsReprintEnv(t, riskcheck.LevelPass)
				j = opsSubmitReprint(t, env)
			} else {
				env = newPublishTestEnv(t)
				var err error
				j, _, err = env.pipeline.submit(testPublishSourceURL)
				if err != nil {
					t.Fatal(err)
				}
			}
			env.ft.forbidPublish = false
			if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), j.ID, publishReviewApprove, "ou_reviewer", ""); err != nil {
				t.Fatal(err)
			}
			j = agePublishedJob(t, env, j.ID, 9*time.Hour)
			if j.AutoPublished || j.UnpublishWindowHours != 8 || !j.UnpublishPolicySet || j.UnpublishWindowUntil == "" {
				t.Fatal("人工通过稿的下线时限变了")
			}
			raw := cardJSON(t, buildReviewDoneCard(j))
			if kind == "人工转载" {
				if strings.Contains(raw, "小时内可下线") || strings.Contains(raw, `"action":"unpublish"`) {
					t.Fatal("已过期转载仍显示下线时限或按钮")
				}
			} else if !strings.Contains(raw, "下线窗口已结束") {
				t.Fatal("普通文章缺少过期说明")
			}
			if action, _ := reviewBatchActionButton(j); action != nil {
				t.Fatal("已过期的稿还在显示下线按钮")
			}
			if _, err := env.pipeline.requestUnpublish(j.ID, "ou_reviewer", publishLifecycleCardVersion(j), "other"); err == nil || !strings.Contains(err.Error(), "超过下线窗口") || len(env.ft.updateStatuses) != 1 {
				t.Fatalf("过期后仍能下线：%v %v", err, env.ft.updateStatuses)
			}
			if len(newPublishSyncJobSummary(j).AvailableActions) != 0 {
				t.Fatal("过期回执仍可操作")
			}
			j.UnpublishWindowHours = -1
			if publishUnpublishWindowOpen(j, time.Now()) {
				t.Fatal("只有自动发出的转载才允许不限时")
			}
		})
	}
}

func TestOpsMissingEnvironmentKeepsHumanReview(t *testing.T) {
	opsEnv(t)
	for _, line := range []string{opsFlash, opsReprint} {
		{
			cfg := opsLineNamed(line).info().policy()
			if cfg.enabled || cfg.editor != "" || cfg.limit != 15 {
				t.Fatal(cfg)
			}
		}
	}
	env := newFlashTestEnv(t)
	j := opsSubmitFlash(t, env, flashStageAwaitingReview)
	j0 := j
	j0.opsRecord = opsRecord{}
	if j.AutoIntake || len(env.site.created) != 0 || j.ReviewedBy != "" || feishucard.Fingerprint(env.p.card(j)) != feishucard.Fingerprint(env.p.card(j0)) {
		t.Fatal("开关关着改变了快讯")
	}
	penv := opsReprintEnv(t, riskcheck.LevelPass)
	p := opsSubmitReprint(t, penv)
	p0 := p
	p0.opsRecord = opsRecord{}
	if p.Stage != publishStageAwaitingReview || p.AutoIntake || p.AutoPublishEligible || p.ReviewedBy != "" || feishucard.Fingerprint(buildReviewBatchCard([]publishJob{p})) != feishucard.Fingerprint(buildReviewBatchCard([]publishJob{p0})) {
		t.Fatal("开关关着改变了转载")
	}
}
func TestOpsReviewAndConfiguration(t *testing.T) {
	opsEnv(t)
	for _, bad := range []string{" 1", "1 ", "true", "yes", "0", "garbage"} {
		t.Setenv("FLASH_AUTO_PUBLISH_PRODUCTION", bad)
		if flashOpsLine.policy().enabled {
			t.Fatal("开关误开")
		}
	}
	for _, line := range []string{opsFlash, opsReprint} {
		key := strings.ToUpper(line)
		t.Setenv(key+"_AUTO_PUBLISH_TEST", "1")
		t.Setenv(key+"_AUTO_DAILY_LIMIT", "9")
		if c := opsLineNamed(line).info().policy(); c.enabled || c.limit != 9 {
			t.Fatal(c)
		}
		t.Setenv(key+"_AUTO_PUBLISH_PRODUCTION", "1")
		if !opsLineNamed(line).info().policy().enabled {
			t.Fatal(line)
		}
	}
	t.Setenv("REPRINT_AUTO_EDITOR_TEST", "不可用")
	if reprintOpsLine.policy().editor != "" {
		t.Fatal("借用了测试署名")
	}
	t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "正式编辑")
	if reprintOpsLine.policy().editor != "正式编辑" {
		t.Fatal("署名串站")
	}
	now := time.Now().UTC().Truncate(time.Second)
	for _, tc := range []struct {
		grade string
		mod   func(*reviewEvidence)
	}{
		{reviewPass, func(e *reviewEvidence) {}}, {reviewHold, func(e *reviewEvidence) { e.created = now.Add(-24*time.Hour - time.Second).Format(time.RFC3339) }},
		{reviewHold, func(e *reviewEvidence) { e.created = "bad" }}, {reviewHold, func(e *reviewEvidence) { e.created = now.Add(time.Second).Format(time.RFC3339) }},
		{reviewHold, func(e *reviewEvidence) { e.retried = true }}, {reviewHold, func(e *reviewEvidence) { e.risk = riskcheck.LevelWarning }},
		{reviewHold, func(e *reviewEvidence) { e.risk = "" }}, {reviewBlock, func(e *reviewEvidence) { e.risk = riskcheck.LevelBlock }},
		{reviewHold, func(e *reviewEvidence) { e.first = false }}, {reviewHold, func(e *reviewEvidence) { e.lookupErr = errors.New("down") }},
		{reviewBlock, func(e *reviewEvidence) { e.duplicate = siteMatch{"同一事件", "https://example.com/1"} }},
	} {
		ev := reviewEvidence{first: true, risk: riskcheck.LevelPass, created: now.Add(-24 * time.Hour).Format(time.RFC3339)}
		tc.mod(&ev)
		got := ev.grade(now)
		if got.MachineReview != tc.grade || got.MachineReviewReason == "" {
			t.Fatalf("%+v %+v", ev, got)
		}
	}
}

func opsTestRisk(level string) riskcheck.Assessment {
	r := riskcheck.Assessment{Level: level, Headline: "检查完成"}
	if level != riskcheck.LevelPass {
		r.Items = []riskcheck.Item{{Level: level, Category: riskcheck.CategoryCompliance, Evidence: "证据", Reason: "有风险"}}
	}
	return r
}

func TestStagePublicizeStopsCleanlyWhenReprintGateHolds(t *testing.T) {
	opsEnv(t)
	t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "测试编辑")
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.ft.forbidPublish = true
	now := env.pipeline.now().UTC().Format(time.RFC3339)

	// Case 1: checkReprintRelease stops with err == nil (e.g. lookup fails) even when
	// FoodTalksNewsID > 0; stagePublicize must return nil immediately rather than falling
	// through to claimSiteIntent and returning errPublicizeOutcomeUncertain.
	j := opsSubmitReprint(t, env)
	if len(env.ft.updateStatuses) != 0 {
		t.Fatalf("unexpected UpdateNews during submit: %v", env.ft.updateStatuses)
	}
	j, err := env.store.Update(j.ID, func(cur *publishJob) {
		cur.Stage = publishStagePublicizing
		cur.FoodTalksNewsID = 778899
		cur.StagingTarget = "production"
		cur.ReviewAction = publishReviewApprove
		cur.ReviewedBy = "ou_reviewer"
		cur.ReviewedByName = "张三"
		cur.ReviewedAt = now
		cur.ApprovedRiskVersion = publishReviewCardVersion(*cur)
		cur.PublicizeIntentKey = ""
	})
	if err != nil {
		t.Fatal(err)
	}
	env.ft.searchAuthFail = true
	if err := env.pipeline.stagePublicize(context.Background(), j); err != nil {
		t.Fatalf("checkReprintRelease stop with nil error must short-circuit cleanly, got err: %v", err)
	}
	got := mustJob(t, env, j.ID)
	if got.Stage != publishStageAwaitingReview || len(env.ft.updateStatuses) != 0 {
		t.Fatalf("expected job returned to awaiting_review without UpdateNews, got stage=%s updates=%v", got.Stage, env.ft.updateStatuses)
	}

	// Case 2: autoReprint release problem inside checkPublicizeGates (after beforePublicize)
	// calls returnReprint (err == nil) and must return stop == true with nil error.
	t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
	env.ft.searchAuthFail = false
	j, err = env.store.Update(j.ID, func(cur *publishJob) {
		cur.Stage = publishStagePublicizing
		cur.FoodTalksNewsID = 778899
		cur.StagingTarget = "production"
		cur.AutoIntake = true
		cur.AutoPublishEligible = true
		cur.MachineReview = reviewPass
		cur.ReprintSourceChecked = false
		cur.ReviewAction = publishReviewApprove
		cur.ReviewedBy = publishAutoPublishActor
		cur.ReviewedByName = "测试编辑"
		cur.ReviewedAt = now
		cur.AutoApprovedAt = now
		cur.ReviewCardMsgID = "om_test"
		cur.ApprovedRiskVersion = publishReviewCardVersion(*cur)
		cur.PublicizeIntentKey = ""
	})
	if err != nil {
		t.Fatal(err)
	}
	ft, err := env.pipeline.siteAPI(j)
	if err != nil {
		t.Fatal(err)
	}
	stop, err := env.pipeline.checkPublicizeGates(context.Background(), ft, j, true)
	if !stop || err != nil {
		t.Fatalf("autoReprint reprintReleaseProblem must return (stop=true, err=nil), got stop=%v err=%v", stop, err)
	}
	got = mustJob(t, env, j.ID)
	if got.Stage != publishStageAwaitingReview || len(env.ft.updateStatuses) != 0 {
		t.Fatalf("expected autoReprint returned to awaiting_review without UpdateNews, got stage=%s updates=%v", got.Stage, env.ft.updateStatuses)
	}
}
