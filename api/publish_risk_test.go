package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

// prompt 仍须覆盖合规四项（它们没有消失，只是合并成一条不再逐条提醒），
// 同时不得丢掉「只做提示、不拥有发布决策权」这条边界。
func TestPublishRiskPromptStillCoversComplianceFamily(t *testing.T) {
	prompt := publishRiskSystemPrompt()
	for _, want := range []string{"转载授权", "广告法", "竞品", "数据来源", "只做提示", "合并成最多一条"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("风险提示词缺 %q", want)
		}
	}
}

func TestPublishRiskPromptChecksPriceAndListConsistency(t *testing.T) {
	prompt := publishRiskSystemPrompt()
	for _, want := range []string{"同价", "同一层级", "分类可能重叠"} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("稿内数字核对缺少 %q", want)
		}
	}
}

func TestPublishRiskStagePersistsAssessmentWithoutChangingContent(t *testing.T) {
	env := newPublishTestEnv(t)
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{
			Level: riskcheck.LevelBlock,
			Items: []riskcheck.Item{{
				Category: riskcheck.CategoryEfficacy,
				Level:    riskcheck.LevelBlock,
				Evidence: "三天改善肠胃",
				Reason:   "食品功效承诺缺少证据",
			}},
			Notes: "必须人工处理",
		}, nil
	}
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("风险检查后应正常待审，实际 stage=%q error=%q", got.Stage, got.Error)
	}
	if got.RiskLevel != riskcheck.LevelBlock || len(got.RiskItems) != 1 || got.RiskNotes != "必须人工处理" {
		t.Fatalf("风险结果未完整持久化：level=%q items=%+v notes=%q", got.RiskLevel, got.RiskItems, got.RiskNotes)
	}
	wantHTML := `<p>正文</p><img src="https://oss.example.com/a.jpg"><img src="https://oss.example.com/b.jpg">`
	if got.ContentHTML != wantHTML {
		t.Fatalf("风险审核不得改正文\nwant=%s\n got=%s", wantHTML, got.ContentHTML)
	}
}

func TestPublishRiskFailureFallsBackToWarningAndPersistsRaw(t *testing.T) {
	env := newPublishTestEnv(t)
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Raw: "模型坏输出"}, errors.New("invalid JSON")
	}
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview || got.RiskLevel != riskcheck.LevelWarning {
		t.Fatalf("模型失败必须降级 warning 且继续待审，实际 stage=%q risk=%q", got.Stage, got.RiskLevel)
	}
	if !strings.Contains(got.RiskRaw, "模型坏输出") || len(got.RiskItems) == 0 {
		t.Fatalf("fallback 证据未持久化：raw=%q items=%+v", got.RiskRaw, got.RiskItems)
	}
}

func TestPublishRiskBlockCannotApproveAndCardHasNoApproveAction(t *testing.T) {
	env := newPublishTestEnv(t)
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{
			Level: riskcheck.LevelBlock,
			Items: []riskcheck.Item{{
				Category: riskcheck.CategoryRepublication,
				Level:    riskcheck.LevelBlock,
				Evidence: "转载自某媒体",
				Reason:   "未确认转载授权",
			}},
			Notes: "禁止一键发布",
		}, nil
	}
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "admin", ""); err == nil || !strings.Contains(err.Error(), "风险") {
		t.Fatalf("block 风险 approve 必须被核心状态机拒绝，实际 err=%v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("拒绝 approve 后仍应待审，实际 %q", got.Stage)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("block 风险不得触发公开 PUT，实际 %d", updateN)
	}
	if len(env.notified) != 1 || !strings.Contains(env.notified[0], "风险审核：阻断") || !strings.Contains(env.notified[0], "转载授权") {
		t.Fatalf("纯文本降级通知必须带风险结论与证据，实际 %v", env.notified)
	}
	raw, err := json.Marshal(buildReviewPendingCard(got, ""))
	if err != nil {
		t.Fatalf("marshal card: %v", err)
	}
	card := string(raw)
	for _, want := range []string{"检查结论", "阻断", "转载授权", "转载自某媒体", "未确认转载授权", "禁止一键发布"} {
		if !strings.Contains(card, want) {
			t.Fatalf("block 卡片缺少 %q：%s", want, card)
		}
	}
	if strings.Contains(card, `"action":"approve"`) || strings.Contains(card, "通过并发布") {
		t.Fatalf("block 卡片不得提供 approve 按钮：%s", card)
	}
	if !strings.Contains(card, `"action":"reject"`) || !strings.Contains(card, "预览效果") {
		t.Fatalf("block 卡片仍应保留驳回与预览：%s", card)
	}
}

func TestPublishMissingRiskAssessmentCannotApprove(t *testing.T) {
	for _, level := range []string{"", "future_level"} {
		t.Run("level="+level, func(t *testing.T) {
			env := newPublishTestEnv(t)
			job, _, err := env.store.createSeeded("site:missing-risk:"+level, testPublishSourceURL, nil)
			if err != nil {
				t.Fatalf("create: %v", err)
			}
			_, err = env.store.Update(job.ID, func(j *publishJob) {
				j.Stage = publishStageAwaitingReview
				j.FoodTalksNewsID = 7240
				j.Title = "历史待审任务"
				j.ContentHTML = "<p>正文</p>"
				j.CoverURL = "https://oss.example.com/a.jpg"
				j.RiskLevel = level
			})
			if err != nil {
				t.Fatalf("seed: %v", err)
			}
			if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "admin", ""); err == nil || !strings.Contains(err.Error(), "风险") {
				t.Fatalf("缺失/未知风险结论必须 fail-closed，实际 err=%v", err)
			}
			got, _ := env.store.ByID(job.ID)
			card, _ := json.Marshal(buildReviewPendingCard(got, ""))
			if strings.Contains(string(card), `"action":"approve"`) {
				t.Fatalf("缺失/未知风险卡片不得提供 approve：%s", card)
			}
			if _, updateN := env.ft.counts(); updateN != 0 {
				t.Fatalf("缺失/未知风险结论不得公开，实际 PUT=%d", updateN)
			}
		})
	}
}

func TestPublishStartupBackfillsRiskForLegacyStages(t *testing.T) {
	for _, stage := range []string{publishStageStaging, publishStageAwaitingReview} {
		t.Run(stage, func(t *testing.T) {
			env := newPublishTestEnv(t)
			t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_legacy_reviewer")
			env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
				return riskcheck.Assessment{Level: riskcheck.LevelPass, Notes: "历史任务补检"}, nil
			}
			job, _, err := env.store.createSeeded("site:legacy-risk:"+stage, testPublishSourceURL, nil)
			if err != nil {
				t.Fatalf("create: %v", err)
			}
			_, err = env.store.Update(job.ID, func(j *publishJob) {
				j.Stage = stage
				j.Title = "历史任务"
				j.SourceName = "测试公众号"
				j.ContentHTML = "<p>正文</p>"
				j.CoverURL = "https://oss.example.com/a.jpg"
				if stage == publishStageAwaitingReview {
					j.FoodTalksNewsID = 7240
				}
			})
			if err != nil {
				t.Fatalf("seed: %v", err)
			}
			env.pipeline.recoverJobs()
			got, _ := env.store.ByID(job.ID)
			if got.Stage != publishStageAwaitingReview || got.RiskLevel != riskcheck.LevelPass || got.RiskNotes != "历史任务补检" {
				t.Fatalf("历史 %s 应先补风险再待审，实际 stage=%q risk=%q notes=%q", stage, got.Stage, got.RiskLevel, got.RiskNotes)
			}
			if _, updateN := env.ft.counts(); updateN != 0 {
				t.Fatalf("历史补检只写风险，不应 PUT 草稿或公开：%v", env.ft.updateStatuses)
			}
			if len(env.notified) != 1 || !strings.Contains(env.notified[0], "风险审核：通过") {
				t.Fatalf("补检完成应发恰一条带风险结论的新通知，实际 %v", env.notified)
			}
			if stage == publishStageAwaitingReview {
				oldValue := json.RawMessage(`{"action":"approve","job_id":1}`)
				out := env.pipeline.routeCardAction(context.Background(), cardEvent{actor: "ou_legacy_reviewer", value: oldValue})
				if out.toastType != "error" || !strings.Contains(out.toastContent, "过期") {
					t.Fatalf("补检前旧卡必须失效，实际 %+v", out)
				}
			}
		})
	}
}

// 喂给模型的输入必须带日期、分隔标记和全文，缺一个都对应一类已知误报/漏报。
func TestRiskUserInputCarriesDateFullBodyAndFence(t *testing.T) {
	now := time.Date(2026, 8, 8, 12, 0, 0, 0, time.UTC)
	short := publishJob{Title: "标题", ContentHTML: "<p>短正文</p>"}
	body := riskcheck.BodyText(short.ContentHTML)
	msg := riskcheck.UserInput(short.Title, body, now)
	if !strings.Contains(msg, "2026年8月8日") {
		t.Fatalf("必须告知当前日期，否则模型会拿过时知识纠正正确的新事实：%s", msg)
	}
	if !strings.Contains(msg, "<正文开始>") || !strings.Contains(msg, "<正文结束>") {
		t.Fatalf("正文必须有分隔标记（注入防线）：%s", msg)
	}
	if body != "短正文" {
		t.Fatalf("返回的正文应是模型实际看到的那份，实际 %q", body)
	}

	// 线上最长稿 3.8 万字（#321 世界茶叶简史）；原先只送前 8000 字，后半篇的错从没查过。
	tail := "文末这句里有错别字腌采"
	long := publishJob{Title: "标题", ContentHTML: "<p>" + strings.Repeat("正", 40000) + "</p><p>" + tail + "</p>"}
	longBody := riskcheck.BodyText(long.ContentHTML)
	longMsg := riskcheck.UserInput(long.Title, longBody, now)
	if !strings.Contains(longBody, tail) || !strings.Contains(longMsg, tail) {
		t.Fatal("长稿必须全文送给模型，最后一段也要在")
	}
	if strings.Contains(longMsg, "截断") {
		t.Fatalf("正文不截断，不该提截断：%s", longMsg[:200])
	}
}
