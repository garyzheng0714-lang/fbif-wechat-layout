package main

import (
	"encoding/json"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestReprintCardIdentifiesDestinationAndNewsID(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "card-test-key")
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	for _, tc := range []struct{ site, label, admin, other string }{
		{foodTalksSiteTest, "测试站", "https://admin-we-test.foodtalks.cn/", "https://admin-we.foodtalks.cn/"},
		{foodTalksSiteMain, "正式站", "https://admin-we.foodtalks.cn/", "https://admin-we-test.foodtalks.cn/"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			j := reviewCardTestJob(publishStageAwaitingReview)
			j.Flow, j.FoodTalksSite, j.FoodTalksNewsID = publishFlowAutoReprint, tc.site, 7318
			j.ArticleURL = publishJobFrontURL(j) + "/news/7318"
			for _, stage := range []string{publishStageAwaitingReview, publishStagePublished, publishStageOffline, publishStageRejected} {
				j.Stage = stage
				cards := []map[string]any{buildReviewBatchCard([]publishJob{j}), buildReviewCardForCurrentState(j)}
				for _, card := range cards {
					raw := cardJSON(t, card)
					for _, want := range []string{"FoodTalks " + tc.label + "自动转载", "资讯编号 7318", tc.admin, "#72"} {
						if !strings.Contains(raw, want) {
							t.Errorf("%s 缺 %s", stage, want)
						}
					}
					if strings.Contains(raw, tc.other) || strings.Contains(raw, "FBIF文章多平台自动同步") {
						t.Errorf("%s 串站或误称多平台同步", stage)
					}
					if stage == publishStagePublished && !strings.Contains(raw, j.ArticleURL) {
						t.Error("已发布缺访问链接")
					}
					if stage == publishStageAwaitingReview && !strings.Contains(raw, "点标题预览") {
						t.Error("未指明预览入口")
					}
				}
			}
			for _, v := range []struct{ stage, level string }{
				{publishStageAwaitingReview, riskcheck.LevelPass}, {publishStageAwaitingReview, riskcheck.LevelBlock},
				{publishStageOffline, riskcheck.LevelPass}, {publishStagePublished, riskcheck.LevelPass},
			} {
				j.Stage, j.RiskLevel = v.stage, v.level
				j.AutoPublished, j.UnpublishPolicySet, j.UnpublishWindowHours = true, true, autoReprintUnpublishHours
				btn, _ := reviewBatchActionButton(j)
				if btn == nil || !strings.Contains(cardJSON(t, btn["confirm"].(map[string]any)), tc.label) {
					t.Errorf("%s 的 %s 确认缺站点", v.stage, v.level)
				}
			}
		})
	}
}
func TestReprintCardNoMisleadingStationOrEmptyID(t *testing.T) {
	j := reviewCardTestJob(publishStageAwaitingReview)
	j.Flow, j.FoodTalksSite, j.AutoIntake = publishFlowAutoReprint, foodTalksSiteMain, false
	raw := cardJSON(t, buildReviewBatchCard([]publishJob{j}))
	if strings.Contains(raw, "资讯编号 0") || strings.Contains(raw, "admin-we-") {
		t.Error("未建草稿不该有管理入口")
	}
	if !strings.Contains(raw, "不改变发布状态") {
		t.Error("选稿反馈与发布操作没有区分")
	}
	j.Flow, j.FoodTalksSite, j.AutoIntake = "", foodTalksSiteMain, false
	raw = cardJSON(t, buildReviewBatchCard([]publishJob{j}))
	if strings.Contains(raw, "资讯编号") || strings.Contains(raw, "admin-we") || !strings.Contains(raw, reviewBatchCardTitle) {
		t.Error("影响普通文章卡")
	}
}

func TestReprintRejectRequiresExplanation(t *testing.T) {
	opsEnv(t)
	e := opsReprintEnv(t, riskcheck.LevelWarning)
	j := opsSubmitReprint(t, e)
	ver := publishReviewCardVersion(j)
	for _, code := range []string{"", "other", "duplicate"} {
		out := e.pipeline.handleReviewDecisionCardAction(t.Context(), j, "ou_editor", reviewCardActionValue{Action: feishuCardActionReject, ReviewVersion: ver, Reason: code})
		if out.toastType != "error" || !strings.Contains(out.toastContent, "具体") || !strings.Contains(cardJSON(t, out.card), "ops_reject_note_") {
			t.Fatal("旧卡缺少具体原因应退回并刷新表单", out.toastType)
		}
		cur, _ := e.store.ByID(j.ID)
		if cur.Stage != publishStageAwaitingReview {
			t.Fatal("未填具体原因却已驳回")
		}
	}
}

func TestReprintRejectFormWritesDetailedReceipt(t *testing.T) {
	opsEnv(t)
	e := opsReprintEnv(t, riskcheck.LevelWarning)
	j := opsSubmitReprint(t, e)
	value, _ := json.Marshal(map[string]any{"action": feishuCardActionReject, "job_id": j.ID, "review_version": publishReviewCardVersion(j)})
	ev := cardEvent{actor: "ou_reviewer", chat: "oc_flash_test", value: value, form: map[string]any{opsReasonField(j.ID): "duplicate"}}
	for _, invalid := range []string{"  ", "不合适。", "其他", "内容重复", strings.Repeat("图", 301)} {
		ev.form[reprintNoteField(j.ID)] = invalid
		out := e.pipeline.routeCardAction(t.Context(), ev)
		if out.toastType != "error" || mustJob(t, e, j.ID).Stage != publishStageAwaitingReview {
			t.Fatalf("应退回 %q", invalid)
		}
	}
	note := "午间已发同一篇财报 <at id=all>"
	ev.form[reprintNoteField(j.ID)] = "  " + note + " "
	out := e.pipeline.routeCardAction(t.Context(), ev)
	cur := mustJob(t, e, j.ID)
	if out.toastType != "success" || cur.Stage != publishStageRejected || cur.RejectReason != "duplicate" || cur.RejectNote != note {
		t.Fatal(out.toastType, out.toastContent, cur.RejectNote)
	}
	raw := cardJSON(t, out.card)
	if !strings.Contains(raw, "午间已发同一篇财报") || strings.Contains(raw, "<at id=all>") {
		t.Fatal("原因没有作为安全文本展示")
	}
	b, _ := json.Marshal(newPublishSyncJobSummary(cur))
	var status struct {
		Note string `json:"reject_note"`
	}
	if json.Unmarshal(b, &status) != nil || status.Note != note {
		t.Fatal("未回传具体原因")
	}
}
