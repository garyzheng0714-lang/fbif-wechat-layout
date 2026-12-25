package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestOpsUnpublishFailureAndLiveLinks(t *testing.T) {
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	const uncertain = "下线没成功，稿子可能还在官网上。"
	const contact = "请联系管理员处理。"
	check := func(card map[string]any, line, link, url, failed string, retry bool) {
		t.Helper()
		raw, text := cardJSON(t, card), opsCardBodyText(card)
		summary := card["config"].(map[string]any)["summary"].(map[string]any)["content"].(string)
		if !strings.HasPrefix(summary, line+"下线没成功：") || !strings.Contains(text, failed) ||
			strings.Contains(text, contact) == retry || strings.Count(text, url) != 2 ||
			!strings.Contains(text, link) || strings.Contains(text, "去排版工具查看") {
			t.Fatalf("下线失败状态或链接不对 %s %s", summary, text)
		}
		buttons := strings.Count(raw, `"tag":"button"`)
		if retry {
			if buttons != 1 || !strings.Contains(raw, "重试下线") || !strings.Contains(raw, `"action":"flash_retry","flash_id":41,"version":1`) {
				t.Fatalf("人工快讯应只允许重试下线 %s", raw)
			}
		} else if buttons != 0 {
			t.Fatalf("不可重试时仍有按钮 %s", raw)
		}
	}
	for _, stage := range []string{publishStageUnpublishing, publishStageUnpublishingUpdating} {
		j := opsExampleReprint(stage)
		j.Stage, j.FailedStage, j.Error = publishStageFailed, stage, "FoodTalks 退回：下线失败"
		warning := "下线没成功，稿子还在官网上。"
		if stage == publishStageUnpublishingUpdating {
			warning = uncertain
		}
		check(buildReviewCardForCurrentState(j), "转载", "打开官网文章", j.ArticleURL, warning, false)
	}
	f := opsExampleFlash(flashStageUnpublishing)
	f.Stage, f.FailedStage = flashStageFailed, flashStageUnpublishing
	for _, auto := range []bool{false, true} {
		f.AutoPublished = auto
		check(buildFlashCard(f, opsExampleNow(), f.siteName()), "快讯", "打开官网快讯", f.FlashURL, uncertain, !auto)
	}
	for _, stage := range []string{publishStageUnpublishReconciliationRequired, publishStageRepublishReconciliationRequired, publishStageRepublishing} {
		j := opsExampleReprint(stage)
		if stage == publishStageRepublishing {
			j.Stage, j.FailedStage = publishStageFailed, stage
		}
		public := stage == publishStageUnpublishReconciliationRequired
		j.ArticleURL = ""
		text := opsCardBodyText(buildReviewCardForCurrentState(j))
		if strings.Contains(text, "打开官网文章") != public || strings.Contains(text, "去排版工具查看") == public {
			t.Errorf("%s 链接与发布记录不符 %s", stage, text)
		}
	}
}

func TestFlashRejectAfterCreation(t *testing.T) {
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "true")
	t.Setenv("FOODTALKS_AUTO_OPS_CHAT_ID", "oc_ops")
	p := newFlashTestEnv(t).p
	pipe := &publishPipeline{flash: p}
	for i, tc := range []struct {
		stage, failed string
		id            int64
	}{
		{flashStageFailed, flashStageUnpublishing, 902},
		{flashStageFailed, flashStagePublishing, 902},
		{flashStageFailed, flashStageChecking, 902},
		{flashStageFailed, flashStagePublishing, 0},
		{flashStageAwaitingReview, "", 0},
		{flashStageChecking, "", 0},
	} {
		j, _, err := p.store.create(fmt.Sprint(i), "", "")
		if err != nil {
			t.Fatal(err)
		}
		j, err = p.store.Update(j.ID, func(f *flashJob) {
			f.Stage, f.FailedStage, f.FlashID, f.Version = tc.stage, tc.failed, tc.id, 1
			f.CardChatID = "oc_ops"
			f.Draft = &flashDraft{Title: "待核对"}
			f.Error = "建好了 902，读回没成：连接超时"
		})
		if err != nil {
			t.Fatal(err)
		}
		value, _ := json.Marshal(flashCardActionValue{Action: flashCardActionReject, FlashID: j.ID, Version: j.Version})
		out, feedback := pipe.cardClick(t.Context(), cardEvent{actor: "ou_reviewer", chat: "oc_ops", value: value})
		got, err := p.store.ByID(j.ID)
		if feedback || err != nil || out.replyCard() == nil {
			t.Fatalf("未处理旧卡 %v", err)
		}
		if tc.id == 0 {
			if out.toastType != "success" || got.Stage != flashStageRejected {
				t.Errorf("不发被误拦 %+v %s", tc, out.toastContent)
			}
			continue
		}
		raw := cardJSON(t, out.replyCard())
		if raw != cardJSON(t, p.card(got)) {
			t.Error("旧卡回调没有返回最新状态的卡")
		}
		if out.toastType != "error" || out.toastContent != "这条快讯已经传到官网，不能选不发，请核对官网状态" || got.Stage != j.Stage || got.ReviewedBy != j.ReviewedBy ||
			strings.Contains(raw, flashCardActionReject) {
			t.Errorf("旧卡不能将已建稿记为不发 %+v %s", tc, out.toastContent)
		}
		if tc.failed == flashStagePublishing {
			if !strings.Contains(raw, "稿子可能已经在官网上，还没确认到。") || !strings.Contains(raw, "重新核对") || strings.Count(raw, "https://www.foodtalks.cn/flash/902") != 2 ||
				!strings.Contains(raw, "打开官网快讯") || strings.Count(raw, `"tag":"button"`) != 1 {
				t.Error("建好后未能确认只应允许重新核对，保留两个官网入口")
			}
			j.Error = "FoodTalks 快讯 902 读回不是公开状态（发布 0、下架 1）"
			assertFlashNotPublicCard(t, p.card(j), true)
		}
	}
}

func TestOpsFailureInstructionsMatchButtons(t *testing.T) {
	for _, retry := range []bool{true, false} {
		for _, reason := range []string{"姓名", "凭证", "来源", "核对未完成", "官网稿件读取失败", "FoodTalks 退回：不合规"} {
			j := opsExampleReprint(publishStageFailed)
			j.Error, j.WaitingFoodTalksCredential = reason, reason == "凭证"
			if reason == "官网稿件读取失败" {
				j.FoodTalksNewsID = 7659
			}
			if !retry {
				j.ApprovedRiskVersion = ""
			}
			card := buildReviewCardForCurrentState(j)
			raw, text := cardJSON(t, card), opsCardBodyText(card)
			// 自动转载纯状态卡不挂重试按钮，因此无论后端是否可重试，卡面都不得出现“点下面重试”提示或 retry 按钮。
			if strings.Contains(raw, `"action":"retry"`) || strings.Contains(text, "重试") ||
				strings.Contains(text, "隐藏稿") || strings.Contains(text, "编号") {
				t.Errorf("%s 可重试=%v，%s", reason, retry, text)
			}
			if j.FoodTalksNewsID > 0 {
				if !strings.Contains(text, "没发成，稿子已经传到官网但还没公开，请联系管理员处理。") {
					t.Error(text)
				}
			}
		}
	}
}

func TestOpsRiskZeroHeadline(t *testing.T) {
	const old = "判定为阻断级，0 条提示需人工处理后再决定。"
	const fixed = "判定为阻断级，需人工处理后再决定。"
	if riskcheck.HeadlineOrFallback(riskcheck.Assessment{Level: riskcheck.LevelBlock}) != old {
		t.Fatal("共用风险兜底不能改")
	}
	for _, headline := range []string{"", old, "原话：" + old, "判定为阻断级，10 条提示需人工处理后再决定。"} {
		want := headline
		if headline == "" || headline == old {
			want = fixed
		}
		j := opsExampleReprint(publishStageAwaitingReview)
		j.RiskLevel, j.RiskHeadline = riskcheck.LevelBlock, headline
		reprintWant := headline
		if headline == "" || (strings.HasPrefix(headline, "判定为阻断级，") && strings.HasSuffix(headline, "需人工处理后再决定。")) {
			reprintWant = "未返回具体阻断原因"
		}
		if text := opsCardBodyText(buildReviewCardForCurrentState(j)); !strings.Contains(text, reprintWant) {
			t.Error(text)
		}
		f := opsExampleFlash(flashStageAwaitingReview)
		f.Checks.Risk = riskcheck.Assessment{Level: riskcheck.LevelBlock, Headline: headline}
		if headline != "" && !strings.Contains(opsCardBodyText(buildFlashCard(f, opsExampleNow(), f.siteName())), want) {
			t.Errorf("快讯结论被改写 %q", headline)
		}
	}
}

func TestOpsMissingTitle(t *testing.T) {
	j := opsExampleReprint(publishStageFetching)
	j.Title, j.SourceName, j.Summary, j.ReviewedBy, j.PublicationActor = "", "", "", "", ""
	f := flashJob{Stage: flashStageQueued, FoodTalksSite: foodTalksMain.name}
	for want, card := range map[string]map[string]any{"转载准备中": buildReviewCardForCurrentState(j), "快讯写稿中": buildFlashCard(f, opsExampleNow(), f.siteName())} {
		raw := cardJSON(t, card)
		if strings.Contains(raw, "heading-3") || !strings.Contains(raw, `"summary":{"content":"`+want+`"}`) || opsCardBodyText(card) == "" || strings.Contains(raw, `"tag":"hr"`) {
			t.Error(raw)
		}
	}
}

func TestFlashReviewDisabledButton(t *testing.T) {
	for _, auto := range []bool{true, false} {
		f := opsExampleFlash(flashStageAwaitingReview)
		f.AutoIntake = auto
		for _, checks := range []*flashChecks{nil, {Version: 0}} {
			f.Checks = checks
			card := buildFlashCard(f, opsExampleNow(), f.siteName())
			raw := cardJSON(t, card)
			t.Run(fmt.Sprintf("检查未完成-自动来稿%v-%v", auto, checks != nil), func(t *testing.T) {
				found := false
				walkCardNodes(card, func(m map[string]any) {
					if m["tag"] == "button" && m["text"].(map[string]any)["content"] == "检查未完成" {
						found = true
						if m["disabled"] != true || m["behaviors"] != nil || m["confirm"] != nil {
							t.Error("置灰按钮不应有动作")
						}
					}
				})
				if !found || strings.Contains(raw, flashCardActionApprove) || strings.Contains(raw, flashCardActionForceApprove) || !strings.Contains(raw, flashCardActionReject) ||
					strings.Contains(raw, "ops_reason_") != auto {
					t.Errorf("自动来稿=%v，检查=%+v，发布位不对", auto, checks)
				}
			})
		}
		f.Checks = &flashChecks{Version: 1, Risk: riskcheck.Assessment{Level: riskcheck.LevelBlock}}
		card := buildFlashCard(f, opsExampleNow(), f.siteName())
		raw := cardJSON(t, card)
		t.Run(fmt.Sprintf("强制发布-自动来稿%v", auto), func(t *testing.T) {
			found := false
			walkCardNodes(card, func(m map[string]any) {
				if m["tag"] == "button" && m["text"].(map[string]any)["content"] == "强制发布" {
					found = true
					if m["type"] != "danger" || m["confirm"] == nil || m["behaviors"] == nil {
						t.Errorf("高风险强制发布按钮须为 danger 且带确认弹窗: %+v", m)
					}
				}
			})
			if !found || strings.Contains(raw, `"`+flashCardActionApprove+`"`) || !strings.Contains(raw, flashCardActionForceApprove) || !strings.Contains(raw, "后果由你自行承担") || !strings.Contains(raw, flashCardActionReject) ||
				strings.Contains(raw, "ops_reason_") != auto {
				t.Errorf("高风险快讯应提供带确认弹窗的强制发布路径: %s", raw)
			}
		})
	}
}

func TestOpsRepublishFailureCertainty(t *testing.T) {
	for _, known := range []bool{true, false} {
		j := opsExampleReprint(publishStageRepublishing)
		j.Stage, j.FailedStage, j.Error = publishStageFailed, publishStageRepublishing, "重新发布须重新通过转载来源和已发、待发稿核对"
		want := "重新发布没成功，稿子现在不在官网上，请联系管理员处理。"
		if !known {
			j.RepublishIntentKey = "unknown"
			want = "重新发布没成功，稿子可能还没回到官网上，请联系管理员处理。"
		}
		card := buildReviewCardForCurrentState(j)
		if !strings.Contains(cardJSON(t, card), "转载重新发布没成功") || !strings.Contains(opsCardBodyText(card), want) {
			t.Error(opsCardBodyText(card))
		}
	}
}

func TestOpsFailureBeforePublication(t *testing.T) {
	check := func(card map[string]any, title, reason string) {
		t.Helper()
		raw := cardJSON(t, card)
		if strings.Contains(raw, "没发成") || !strings.Contains(raw, `"content":"`+title+`"`) || !strings.Contains(raw, reason) {
			t.Errorf("发布前的错误应说明实际步骤 %s %s", title, opsCardBodyText(card))
		}
	}
	for _, stage := range []string{publishStageCreated, publishStageFetching, publishStageRendering, publishStageMirroring, publishStageEnriching, publishStageAssessing, publishStageAssessingReview, publishStageStaging, publishStagePublicizing} {
		j := opsExampleReprint(publishStageFailed)
		j.FailedStage, j.Error, j.ReviewedBy, j.ReviewedAt, j.ReviewAction, j.ApprovedRiskVersion = stage, "", "", "", "", ""
		check(buildReviewCardForCurrentState(j), "转载准备没成功", "准备转载稿没成功")
	}
	for _, tc := range []struct{ stage, err, title, reason string }{
		{flashStageChecking, "检查服务未响应", "快讯检查没成功", "检查没成功，可以点下面重新检查。"},
		{flashStageWriting, "取原文：超时", "快讯原稿读不到", "原稿暂时读不到，请联系管理员处理。"},
		{flashStageWriting, "模型报错", "快讯写稿没成功", "写稿没成功，请联系管理员处理。"},
		{flashStageQueued, "写稿规范读不到", "快讯写稿没成功", "写稿没成功，请联系管理员处理。"},
		{"", "", "快讯写稿没成功", "写稿没成功，请联系管理员处理。"},
	} {
		f := flashJob{FoodTalksSite: foodTalksMain.name, Stage: flashStageFailed, FailedStage: tc.stage, Error: tc.err, Version: 1}
		if tc.stage == flashStageChecking {
			f.Draft = &flashDraft{Title: "新稿"}
		}
		card := buildFlashCard(f, opsExampleNow(), f.siteName())
		check(card, tc.title, tc.reason)
		raw := cardJSON(t, card)
		if f.Draft == nil {
			if strings.Contains(raw, `"tag":"button"`) {
				t.Error("无草稿不能重试或不发")
			}
		} else if !strings.Contains(raw, "重新检查") || !strings.Contains(raw, flashCardRetry) || !strings.Contains(raw, flashCardActionReject) {
			t.Error("检查失败应允许重新检查或不发")
		}
	}
	for _, actor := range []string{"ou_reviewer", publishAutoPublishActor} {
		j, f := opsExampleReprint(publishStageFailed), opsExampleFlash(flashStageFailed)
		j.ReviewedBy, f.ReviewedBy = actor, actor
		if !strings.Contains(cardJSON(t, buildReviewCardForCurrentState(j)), "转载没发成") || !strings.Contains(cardJSON(t, buildFlashCard(f, opsExampleNow(), f.siteName())), "快讯没发成") {
			t.Error("点了发布或自动发布动手后才是没发成")
		}
	}
}

func TestFlashNoDraftFailureDelivery(t *testing.T) {
	for _, stage := range []string{"原稿读不到", "写稿没成功"} {
		t.Run(stage, func(t *testing.T) {
			env := newFlashTestEnv(t)
			if stage == "写稿没成功" {
				env.src["source"] = flashTestSource("source")
				env.ai = func(string, string) (string, error) { return "", errors.New("写稿模型超时") }
			}
			job, _, err := env.p.store.create("source", "", "")
			if err != nil {
				t.Fatal(err)
			}
			_, err = env.p.store.Update(job.ID, func(j *flashJob) { j.CreatedAt = env.p.now().Add(-48 * time.Hour).UTC().Format(time.RFC3339) })
			if err != nil {
				t.Fatal(err)
			}
			env.p.Advance(job.ID)
			got, err := env.p.store.ByID(job.ID)
			if err != nil || got.Stage != flashStageFailed || got.FailedStage != flashStageWriting || got.Draft != nil {
				t.Fatalf("未复现写稿前失败 %s %s %s %v", got.Stage, got.FailedStage, got.Error, err)
			}
			if !strings.Contains(cardJSON(t, env.p.card(got)), "快讯"+stage) {
				t.Errorf("显示错误 %s", got.Error)
			}
			if env.cards.sentCount() != 0 || len(env.cards.updated) != 0 {
				t.Error("首张卡之前失败不应下发或改卡")
			}
		})
	}
}

func TestReprintUnpublishFailureKeepsPause(t *testing.T) {
	j := opsExampleReprint(publishStageUnpublishing)
	j.Stage, j.FailedStage = publishStageFailed, publishStageUnpublishing
	j.AutoPublished, j.PausedAt = true, opsExampleOffline
	card := buildReviewCardForCurrentState(j)
	text := opsCardBodyText(card)
	for _, want := range []string{"下线没成功，稿子还在官网上。", "转载已暂停自动发布。", "恢复转载自动发布"} {
		if !strings.Contains(text, want) {
			t.Errorf("缺少 %q", want)
		}
	}
	buttons := reviewCardActionButtons(card)
	if len(buttons) != 1 {
		t.Fatalf("应只有暂停恢复入口，实际 %d 个按钮", len(buttons))
	}
	value := callbackValueMap(t, buttons[0])
	if value["action"] != opsResumeAction || value["line"] != opsReprint || value["paused_at"] != j.PausedAt || strings.Contains(text, "不发") || strings.Contains(text, "重试") {
		t.Fatalf("下线失败只应保留原暂停操作 %v", value)
	}
}

func TestFlashRejectUnknownPublishFromOldCard(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "true")
	t.Setenv("FOODTALKS_AUTO_OPS_CHAT_ID", "oc_ops")
	env := newFlashTestEnv(t)
	env.cards.chat = "oc_ops"
	env.site.flashFault = "created" // 假官网已公开，回包在途中丢失。
	// 把失败时刻推进到自动重试的期限外，直接复现最终的待核对状态。
	now := time.Now()
	env.p.now = func() time.Time {
		env.site.mu.Lock()
		defer env.site.mu.Unlock()
		if len(env.site.created) > 0 {
			return now.Add(flashGiveUpAfter + time.Hour)
		}
		return now
	}
	pipe := &publishPipeline{flash: env.p}
	env.src["old-card"] = flashTestSource("old-card")
	job, _, err := env.p.store.create("old-card", "", "")
	if err != nil {
		t.Fatal(err)
	}
	_, err = env.p.store.Update(job.ID, func(f *flashJob) { f.AutoIntake = false })
	if err != nil {
		t.Fatal(err)
	}
	env.p.Advance(job.ID)
	pending := waitFlashStage(t, env.p, job.ID, flashStageAwaitingReview)
	if env.cards.sentCount() != 1 {
		t.Fatal("缺少原待审卡")
	}
	// 用这张原卡保存的同一版发布和不发回调。
	values := map[string]json.RawMessage{}
	for _, b := range reviewCardActionButtons(env.cards.sent[0]) {
		text := b["text"].(map[string]any)["content"].(string)
		if text == "发布" || text == "不发" {
			value, err := json.Marshal(callbackValueMap(t, b))
			if err != nil {
				t.Fatal(err)
			}
			values[text] = value
		}
	}
	click := func(button string) reviewCardOutcome {
		if values[button] == nil {
			t.Fatalf("原卡缺少 %s", button)
		}
		out, _ := pipe.cardClick(t.Context(), cardEvent{actor: "ou_reviewer", chat: "oc_ops", value: values[button]})
		return out
	}
	if out := click("发布"); out.toastType != "success" {
		t.Fatal(out.toastContent)
	}
	failed := waitFlashStage(t, env.p, job.ID, flashStageFailed)
	if failed.FailedStage != flashStagePublishing || !failed.publishOutcomeUnknown() || failed.Version != pending.Version || len(env.site.flashes) != 1 || !env.site.flashes[0].Live() {
		t.Fatalf("未复现已公开但没拿到编号 %s %s %d", failed.FailedStage, failed.Error, failed.Version)
	}
	out := click("不发")
	got, err := env.p.store.ByID(job.ID)
	if err != nil || !reflect.DeepEqual(got, failed) || out.toastType != "error" || out.toastContent != "这条快讯可能已经传到官网，不能选不发，请先核对官网状态" {
		t.Fatalf("旧版不发应被拒绝且不改任务，阶段 %s，提示 %q，读任务 %v", got.Stage, out.toastContent, err)
	}
	raw := cardJSON(t, out.replyCard())
	if raw != cardJSON(t, env.p.card(failed)) || !strings.Contains(raw, "快讯待核对") || !strings.Contains(raw, `"template":"orange"`) || strings.Contains(raw, flashCardActionReject) {
		t.Fatal("应原位返回没有不发按钮的待核对卡")
	}
}

func TestFlashCheckFailureInstructions(t *testing.T) {
	j := opsExampleFlash(flashStageFailed)
	j.FailedStage, j.Error = flashStageChecking, "检查未能完成，请稍后重试。"
	for _, canRetry := range []bool{true, false} {
		want := "检查没成功，可以点下面重新检查。"
		if !canRetry {
			j.Draft = nil
			want = "检查没成功，请联系管理员处理。"
		}
		card := buildFlashCard(j, opsExampleNow(), j.siteName())
		raw := cardJSON(t, card)
		if !strings.Contains(raw, want) || strings.Contains(raw, j.Error) || strings.Contains(raw, flashCardRetry) != canRetry {
			t.Errorf("可重试=%v %s", canRetry, opsCardBodyText(card))
		}
	}
}

func TestFlashConfirmationAfterCreation(t *testing.T) {
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	for _, tc := range []struct {
		name      string
		actor     string
		published bool
		retry     bool
	}{
		{"人工批准", "ou_reviewer", false, true},
		{"系统批准尚未确认", publishAutoPublishActor, false, true},
		{"已记自动发布", publishAutoPublishActor, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := opsExampleFlash(flashStageFailed)
			j.FlashID, j.PublishAttempts, j.Error = 902, 1, "建好了 902，读回没成：连接超时"
			j.ReviewedBy, j.AutoPublished = tc.actor, tc.published
			if tc.actor == publishAutoPublishActor {
				j.opsRecord.approve(j.ReviewedAt)
			}
			card := buildFlashCard(j, opsExampleNow(), j.siteName())
			body := opsCardBodyText(card)
			header := card["header"].(map[string]any)
			icon := header["icon"].(map[string]any)
			if header["template"] != "orange" || header["title"].(map[string]any)["content"] != "快讯待核对" ||
				icon["color"] != "orange" || icon["token"] != "warning_outlined" {
				t.Error("官网还没确认时，标题和图标应为橙色待核对")
			}
			want := "稿子可能已经在官网上，还没确认到。连接超时。"
			if !tc.retry {
				want += "请联系管理员处理。"
			}
			if !strings.Contains(body, want) || strings.Contains(body, "读回") || strings.Contains(body, "已创建") ||
				strings.Count(body, "https://www.foodtalks.cn/flash/902") != 2 || !strings.Contains(body, "打开官网快讯") {
				t.Errorf("说明或官网链接不符 %s", body)
			}
			buttons := reviewCardActionButtons(card)
			if !tc.retry {
				if len(buttons) != 0 {
					t.Error("已记自动发布的任务不应有操作按钮")
				}
				return
			}
			if len(buttons) != 1 || buttons[0]["width"] != "fill" || buttons[0]["text"].(map[string]any)["content"] != "重新核对" || strings.Contains(body, "请联系管理员") {
				t.Error("尚未确认公开时只应有一个通栏的重新核对按钮，且不提示联系管理员")
			}
		})
	}
}

type flashConfirmationSite struct {
	*fakeFlashSite
	reads []int64
}

func (s *flashConfirmationSite) GetFlash(ctx context.Context, id int64) (foodtalks.Flash, error) {
	s.reads = append(s.reads, id)
	return s.fakeFlashSite.GetFlash(ctx, id)
}

func TestFlashRecheckButtonOnlyReadsRecordedID(t *testing.T) {
	recheckRecordedFlash(t, opsExampleFlash(flashStageFailed))
}

func TestFlashRecheckKeepsAutomaticPublisher(t *testing.T) {
	j := opsExampleFlash(flashStageFailed)
	j.ReviewedBy, j.PublishIntentAt = publishAutoPublishActor, j.ReviewedAt
	j.opsRecord.approve(j.ReviewedAt)
	got, updated := recheckRecordedFlash(t, j)
	assertAutomaticFlashPublisher(t, j, got, updated)
}

func assertAutomaticFlashPublisher(t *testing.T, j, got flashJob, updated map[string]any) {
	t.Helper()
	if !got.AutoPublished || got.AutoPublishedAt == "" || got.AutoPublishedAt != got.PublishedAt ||
		got.ReviewedBy != publishAutoPublishActor || got.ReviewedAt != j.ReviewedAt || got.AutoApprovedAt != j.AutoApprovedAt {
		t.Fatalf("重新核对后应保留系统批准记录并记为自动发布，批准人 %q，记录 %+v", got.ReviewedBy, got.opsRecord)
	}
	// 即使原群能查到点核对的人，也不能把他当成发布人。
	pipe := &publishPipeline{}
	pipe.opsMembers.current.Store(&opsCardMembers{chat: got.CardChatID, names: map[string]string{"ou_reviewer": "李运营"}})
	flash := &flashPipeline{now: opsExampleNow, cards: pipe.opsChatCards(got.CardChatID)}
	raw := cardJSON(t, updated)
	if !strings.Contains(raw, `"content":"快讯已发布"`) || !strings.Contains(raw, "已自动发布") ||
		strings.Contains(raw, "李运营") || strings.Contains(raw, "ou_reviewer") || raw != cardJSON(t, flash.card(got)) {
		t.Fatalf("原卡应显示已自动发布，不署核对人的姓名，实际 %s", opsCardBodyText(updated))
	}
}

func recheckRecordedFlash(t *testing.T, j flashJob) (flashJob, map[string]any) {
	t.Helper()
	opsEnv(t)
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	env := newFlashTestEnv(t)
	j.FlashID, j.PublishAttempts, j.Error = 902, 1, "建好了 902，读回没成：连接超时"
	j.CardChatID, j.CardMessageID = "oc_flash_test", "om_flash_card_1"
	if err := env.p.store.WriteLocked(flashJobDocument{NextID: j.ID + 1, Jobs: []flashJob{j}}); err != nil {
		t.Fatal(err)
	}
	env.site.flashes = []foodtalks.Flash{{ID: j.FlashID, Title: j.Draft.Title, PublishStatus: 1}}
	return clickFlashRecheck(t, env, j, flashStagePublished)
}

func clickFlashRecheck(t *testing.T, env *flashTestEnv, j flashJob, wantStage string) (flashJob, map[string]any) {
	t.Helper()
	site := &flashConfirmationSite{fakeFlashSite: env.site}
	env.p.site = func(string) (foodTalksFlashAPI, error) { return site, nil }
	updates := len(env.cards.updatedIDs)
	card := env.p.card(j)
	buttons := reviewCardActionButtons(card)
	if len(buttons) != 1 {
		t.Fatalf("应只有重新核对，实际 %d 个按钮", len(buttons))
	}
	value := callbackValueMap(t, buttons[0])
	if !reflect.DeepEqual(value, map[string]any{"action": "flash_retry", "flash_id": float64(j.ID), "version": float64(j.Version)}) {
		t.Fatalf("回调值变化 %v", value)
	}
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	pipe := &publishPipeline{flash: env.p}
	out, _ := pipe.cardClick(t.Context(), cardEvent{actor: "ou_reviewer", chat: j.CardChatID, value: raw})
	if out.toastType != "success" || out.toastContent != "正在重新核对官网状态" {
		t.Errorf("重新核对提示不符 %q", out.toastContent)
	}
	next := cardJSON(t, out.replyCard())
	if !strings.Contains(next, "正在重新核对官网状态") || strings.Contains(next, "正在重试") || strings.Contains(next, "发布中") ||
		strings.Contains(next, "正在发到") || !strings.Contains(next, "快讯检查中") || !strings.Contains(next, `"template":"blue"`) {
		t.Error("核对时应显示蓝色检查中，不称为重新发布")
	}
	before := cardJSON(t, card)
	for _, part := range []string{"打开官网快讯", "https://www.foodtalks.cn/flash/902"} {
		if strings.Count(next, part) != strings.Count(before, part) {
			t.Errorf("核对中不应改变原卡的官网入口 %q", part)
		}
	}
	got := waitFlashStage(t, env.p, j.ID, wantStage)
	_, created := site.flashSnapshot()
	if len(created) != 0 || !reflect.DeepEqual(site.reads, []int64{j.FlashID}) || got.FlashID != j.FlashID || got.PublishAttempts != j.PublishAttempts {
		t.Fatalf("重新核对应只查询原快讯，实际查询 %v，建稿 %d 次", site.reads, len(created))
	}
	t.Logf("官网查询 %v，建稿 %d 次", site.reads, len(created))
	if len(env.cards.updatedIDs) != updates+1 || env.cards.updatedIDs[updates] != j.CardMessageID || len(env.cards.sent) != 0 {
		t.Fatalf("核对后应只更新原卡，实际更新 %v，新发 %d 张", env.cards.updatedIDs, len(env.cards.sent))
	}
	return got, env.cards.updated[updates]
}

func assertFlashNotPublicCard(t *testing.T, card map[string]any, retry bool) {
	t.Helper()
	raw, body := cardJSON(t, card), opsCardBodyText(card)
	if !strings.Contains(raw, `"content":"快讯没发成"`) || !strings.Contains(raw, `"template":"red"`) ||
		strings.Contains(raw, "/flash/902") || strings.Contains(raw, "打开官网快讯") || strings.Contains(raw, flashCardActionReject) ||
		strings.Contains(body, "读回") || strings.Contains(body, "可能已经在官网") || strings.Contains(body, "重试发布") {
		t.Errorf("未公开的红卡不应有官网入口、不发或重试发布，实际 %s", body)
	}
	want := "稿子已经传到官网，但还没公开。请联系管理员处理。"
	buttons := reviewCardActionButtons(card)
	if retry {
		want = "稿子已经传到官网，但还没公开。请联系管理员处理，处理好后点下面重新核对。"
		if len(buttons) != 1 || buttons[0]["width"] != "fill" || buttons[0]["text"].(map[string]any)["content"] != "重新核对" ||
			callbackValueMap(t, buttons[0])["action"] != flashCardRetry {
			t.Error("可重试的未公开快讯只应有一个通栏的重新核对按钮")
		}
	} else if len(buttons) != 0 {
		t.Error("不能重试时不应有按钮")
	}
	if !slices.Contains(strings.Split(body, "\n"), want) {
		t.Errorf("未公开提示应完整显示 %q，实际 %s", want, body)
	}
}

func TestFlashUnpublishedNotRetryable(t *testing.T) {
	j := opsExampleFlash(flashStageFailed)
	j.FlashID, j.PublishAttempts, j.FlashURL = 902, 1, "https://www.foodtalks.cn/flash/902"
	j.Error = "FoodTalks 快讯 902 读回不是公开状态（发布 1、下架 1）"
	for _, tc := range []struct {
		name string
		edit func(*flashJob)
	}{
		{"已记自动发布", func(f *flashJob) { f.ReviewedBy, f.AutoPublished = publishAutoPublishActor, true }},
		{"无草稿", func(f *flashJob) { f.Draft = nil }},
		{"缺失败阶段", func(f *flashJob) { f.FailedStage = "" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := j
			tc.edit(&f)
			assertFlashNotPublicCard(t, buildFlashCard(f, opsExampleNow(), f.siteName()), false)
		})
	}
}

func TestFlashUnpublishedRecheck(t *testing.T) {
	for _, tc := range []struct {
		name, actor string
		public      bool
	}{
		{"人工批准后公开", "ou_publisher", true},
		{"系统批准后公开", publishAutoPublishActor, true},
		{"人工批准仍未公开", "ou_publisher", false},
		{"系统批准仍未公开", publishAutoPublishActor, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opsEnv(t)
			t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
			env := newFlashTestEnv(t)
			// 手动核对的红卡是在原来的自动重试期用完后出现的。已建稿时 restart 沿用首次发布意图。
			env.p.now = func() time.Time { return opsExampleNow().Add(flashGiveUpAfter) }
			j := opsExampleFlash(flashStagePublishing)
			j.FlashID, j.PublishAttempts, j.PublishIntentAt, j.ReviewedBy = 902, 1, j.ReviewedAt, tc.actor
			j.CardChatID, j.CardMessageID = "oc_flash_test", "om_flash_card_1"
			if tc.actor == publishAutoPublishActor {
				j.opsRecord.approve(j.ReviewedAt)
			}
			if err := env.p.store.WriteLocked(flashJobDocument{NextID: j.ID + 1, Jobs: []flashJob{j}}); err != nil {
				t.Fatal(err)
			}
			env.site.flashes = []foodtalks.Flash{{ID: j.FlashID, Title: j.Draft.Title, PublishStatus: 0}}
			env.p.Advance(j.ID)
			failed := waitFlashStage(t, env.p, j.ID, flashStageFailed)
			if failed.Error != "FoodTalks 快讯 902 读回不是公开状态（发布 0、下架 0）" || len(env.cards.updated) != 1 {
				t.Fatalf("未复现官网未公开的原卡，错误 %q，更新 %d 次", failed.Error, len(env.cards.updated))
			}
			red := env.cards.updated[0]
			assertFlashNotPublicCard(t, red, true)
			wantStage := flashStageFailed
			if tc.public {
				env.site.flashes[0].PublishStatus = 1
				wantStage = flashStagePublished
			}
			got, updated := clickFlashRecheck(t, env, failed, wantStage)
			if got.ReviewedBy != j.ReviewedBy || got.PublishIntentAt != j.PublishIntentAt {
				t.Error("核对操作改变了原批准人或发布意图")
			}
			if !tc.public {
				if got.Error != failed.Error || got.AutoPublished || cardJSON(t, updated) != cardJSON(t, red) {
					t.Error("仍未公开应原位回到同一张红卡，并保留原错误和按钮")
				}
				return
			}
			raw := cardJSON(t, updated)
			if !strings.Contains(raw, `"template":"green"`) || !strings.Contains(raw, `"content":"快讯已发布"`) ||
				strings.Count(raw, "https://www.foodtalks.cn/flash/902") != 2 || strings.Contains(raw, flashCardRetry) {
				t.Error("确认公开后才在已发布卡上给两个官网入口")
			}
			if tc.actor == publishAutoPublishActor {
				assertAutomaticFlashPublisher(t, j, got, updated)
			} else if got.AutoPublished {
				t.Error("人工批准不能记为自动发布")
			}
		})
	}
}
