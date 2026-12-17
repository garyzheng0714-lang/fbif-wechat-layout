package main

// card_golden_test.go — 每条线的审核卡样子录成样卡（testdata/cards/<名字>.json）：文章、转载、快讯、投稿、抽查清单。
// 卡片代码整理时样子一个字节都不能变；真要改卡片样子，看过确认后用 GOLDEN_UPDATE=1 go test -run TestReviewCardsGolden 重写。

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const cardGoldenDir = "testdata/cards"

func cardGoldenRisk() riskcheck.Assessment {
	r := riskcheck.Assessment{Level: riskcheck.LevelWarning, Headline: "有几处数字和原文对不上"}
	for i := 1; i <= 5; i++ {
		r.Items = append(r.Items, riskcheck.Item{Category: riskcheck.CategoryNumber, Level: riskcheck.LevelWarning, Certainty: riskcheck.CertaintyConfirmed,
			Evidence: "原句第 " + itoa(int64(i)) + " 处", Reason: "第 " + itoa(int64(i)) + " 个数字写错"})
	}
	for i := 1; i <= 8; i++ {
		r.Items = append(r.Items, riskcheck.Item{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning,
			Evidence: "存疑句 " + itoa(int64(i)), Reason: "第 " + itoa(int64(i)) + " 条数据来源没写"})
	}
	return r
}

func cardGoldenArticle(id int64, stage string) publishJob {
	risk := cardGoldenRisk()
	return publishJob{
		ID: id, Stage: stage, CreatedAt: "2026-12-14T01:00:00Z", UpdatedAt: "2026-12-14T02:00:00Z",
		Title:      "首年销量破亿，冲进沃尔玛前五！这个女性能量饮料，靠青汁粉走红了",
		SourceName: "FBIF食品饮料创新", Author: "FBIF食品饮料创新", SourceDeclaredOriginal: true,
		Summary:    "靠青汁粉走红的女性能量饮料，凭什么首年销售额破亿冲进沃尔玛前五？",
		Tags:       []string{"能量饮料", "女性消费"},
		SourceURL:  "https://mp.weixin.qq.com/s?__biz=MzA5&mid=1&idx=1&sn=abc",
		ArticleURL: "https://www.foodtalks.cn/news/7318",
		RiskLevel:  risk.Level, RiskHeadline: risk.Headline, RiskItems: risk.Items, RiskNotes: "补充一句",
		ContentHash: "hash-1", ContentVersion: 1,
		PublishedAt:               "2026-12-14T03:00:00Z",
		publishJobReviewCardCover: publishJobReviewCardCover{ReviewCoverImgKey: "img_v3_cover_key"},
		publishJobPublication:     publishJobPublication{UnpublishPolicySet: true, UnpublishWindowHours: 8, UnpublishWindowUntil: "2099-01-01T00:00:00Z"},
		publishJobReview:          publishJobReview{ReviewedBy: "ou_reviewer", ReviewedAt: "2026-12-14T02:30:00Z"},
	}
}

func cardGoldenReprint(id int64, stage string) publishJob {
	j := cardGoldenArticle(id, stage)
	j.Flow, j.FoodTalksSite, j.AutoIntake = publishFlowAutoReprint, foodTalksSiteMain, false
	j.SourceDeclaredOriginal = false
	j.SourceName = "某某食品公众号"
	j.ArticleURL = "https://www.foodtalks.cn/news/88"
	j.FoodTalksNewsID = 88
	if stage == publishStageAwaitingReview {
		j.FoodTalksNewsID = 0
		j.ArticleURL = ""
	}
	j.ReviewDeliveryChatIDs = []string{"oc_ops"}
	j.machineReview = machineReview{reviewHold, "风险检查没有通过，请核对卡片上的提示"}
	return j
}

func cardGoldenFlash(stage string) flashJob {
	risk := cardGoldenRisk()
	j := flashJob{
		ID: 41, FoodTalksSite: foodTalksMain.name, Stage: stage, Version: 1, CreatedAt: "2026-12-14T01:00:00Z",
		Draft: &flashDraft{
			Title: "某品牌推出新品", Body: []string{"第一段正文。", "第二段正文。"},
			Source: flashDraftSource{Name: "某媒体", Title: "原文标题", URL: "https://example.com/a", PublishedAt: "2026-12-14"},
			Hints:  []string{"价格要核实"},
		},
		Checks:     &flashChecks{Version: 1, Risk: risk, Unsupported: []string{"销量说法"}, Avoid: []string{"首创"}, CheckedAt: "2026-12-14T01:10:00Z"},
		ReviewedBy: "ou_reviewer", FlashURL: "https://www.foodtalks.cn/flash/9", FlashID: 9,
	}
	if stage == flashStageAwaitingReview {
		j.FlashID = 0
		j.FlashURL = ""
		j.ReviewedBy = ""
	}
	return j
}

func cardGoldenContrib(stage string) contribJob {
	risk := cardGoldenRisk()
	return contribJob{
		ID: 7, Stage: stage, Version: 2, CardBatch: 3,
		Member: contribMember{Company: "某食品公司", Name: "张三"},
		Content: contribContent{
			Title: "某公司发布年度报告", Subtype: "industry_trend", Summary: "报告摘要一句话。",
			SourceName: "另一家媒体", Author: "李四", CoverImageID: "c1",
		},
		CardCover:  contribCardCover{Key: "img_cover", App: "cli_x", SHA256: "abc"},
		Risk:       &risk,
		Duplicate:  &siteMatch{Kind: siteMatchSameTitle, Link: "https://www.foodtalks.cn/news/1"},
		Returns:    []contribReturn{{Version: 1, Reason: "图片太糊"}},
		ReviewedBy: "ou_reviewer", Reason: "数据没有出处", ArticleURL: "https://www.foodtalks.cn/news/55",
	}
}

func cardGoldenCases() map[string]any {
	cases := map[string]any{}

	pending := cardGoldenArticle(101, publishStageAwaitingReview)
	published := cardGoldenArticle(102, publishStagePublished)
	reprintPending := cardGoldenReprint(103, publishStageAwaitingReview)
	reprintAuto := cardGoldenReprint(104, publishStagePublished)
	reprintAuto.AutoPublished, reprintAuto.PausedAt = true, "2026-12-14T05:00:00Z"
	reprintOffline := cardGoldenReprint(105, publishStageOffline)
	reprintOffline.AutoPublished, reprintOffline.UnpublishReason = true, "fact_error"
	cases["article-batch"] = buildReviewBatchCard([]publishJob{pending, published})
	cases["article-pending"] = buildReviewPendingCard(pending, pending.ReviewCoverImgKey)
	cases["article-done"] = buildReviewDoneCard(published)
	cases["reprint-batch"] = buildReviewBatchCard([]publishJob{reprintPending, reprintAuto, reprintOffline})

	flashAwaiting := cardGoldenFlash(flashStageAwaitingReview)
	cases["flash-awaiting"] = buildFlashCard(flashAwaiting, time.Time{}, "FoodTalks")
	few := cardGoldenFlash(flashStageAwaitingReview)
	few.Checks.Risk.Items = few.Checks.Risk.Items[:2]
	cases["flash-awaiting-few-risks"] = buildFlashCard(few, time.Time{}, "FoodTalks")
	cases["flash-edit"] = buildFlashEditCard(flashAwaiting, "FoodTalks")
	flashPublished := cardGoldenFlash(flashStagePublished)
	flashPublished.AutoPublished, flashPublished.PausedAt = true, "2026-12-14T05:00:00Z"
	cases["flash-published-auto"] = buildFlashCard(flashPublished, time.Time{}, "FoodTalks")
	flashManual := cardGoldenFlash(flashStagePublished)
	flashManual.AutoIntake = false
	cases["flash-published"] = buildFlashCard(flashManual, time.Time{}, "FoodTalks")
	flashOffline := cardGoldenFlash(flashStageOffline)
	flashOffline.UnpublishReason = "duplicate"
	cases["flash-offline"] = buildFlashCard(flashOffline, time.Time{}, "FoodTalks")
	flashFailed := cardGoldenFlash(flashStageFailed)
	flashFailed.AutoIntake, flashFailed.Error = false, "FoodTalks 回 500"
	cases["flash-failed"] = buildFlashCard(flashFailed, time.Time{}, "FoodTalks")
	flashCleanup := cardGoldenFlash(flashStageRejected)
	flashCleanup.ReviewedBy = publishStaleCleanupActor
	cases["flash-rejected-cleanup"] = buildFlashCard(flashCleanup, time.Time{}, "FoodTalks")

	preview := "https://layout.example/preview/contrib/test/7?v=2&t=sig"
	cases["contrib-awaiting"] = buildContribCard(cardGoldenContrib(contribStageAwaitingReview), contribLineTest, preview)
	cases["contrib-published-prod"] = buildContribCard(cardGoldenContrib(contribStagePublished), contribLineProd, preview)
	cases["contrib-returned"] = buildContribCard(cardGoldenContrib(contribStageReturned), contribLineTest, preview)
	cases["contrib-publishing"] = buildContribCard(cardGoldenContrib(contribStagePublishing), contribLineTest, preview)
	cases["contrib-void"] = buildContribVoidCard(cardGoldenContrib(contribStageAwaitingReview), contribLineTest)
	flashContrib := cardGoldenContrib(contribStageAwaitingReview)
	flashContrib.Content.Kind, flashContrib.Content.Subtype = contribKindFlash, "new_product"
	cases["contrib-flash-awaiting"] = buildContribCard(flashContrib, contribLineTest, preview)

	batch := spotcheckBatch{Slot: time.Date(2026, 12, 14, 10, 0, 0, 0, beijing.Zone), Items: []spotcheckItem{
		{Line: opsFlash, ID: 41, Title: "快讯一", Link: "https://www.foodtalks.cn/flash/9", Version: "1"},
		{Line: opsFlash, ID: 42, Title: "快讯二", Link: "https://www.foodtalks.cn/flash/10", Version: "1"},
		{Line: opsReprint, ID: 104, Title: "转载一", Link: "https://www.foodtalks.cn/news/88", Version: "review-v3:104:aa"},
	}}
	var spotcheck map[string]any
	_ = json.Unmarshal([]byte(batch.card()), &spotcheck)
	cases["ops-spotcheck"] = spotcheck
	return cases
}

func TestReviewCardsGolden(t *testing.T) {
	t.Setenv("FOODTALKS_AUTO_OPS_CHAT_ID", "oc_ops")
	update := os.Getenv("GOLDEN_UPDATE") != ""
	for name, card := range cardGoldenCases() {
		t.Run(name, func(t *testing.T) {
			got, err := json.MarshalIndent(card, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			got = append(got, '\n')
			path := filepath.Join(cardGoldenDir, name+".json")
			if update {
				if err := os.MkdirAll(cardGoldenDir, 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, got, 0o644); err != nil {
					t.Fatal(err)
				}
				return
			}
			want, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("没有样卡 %s：GOLDEN_UPDATE=1 go test -run TestReviewCardsGolden 生成后看过再提交", path)
			}
			if !bytes.Equal(want, got) {
				t.Errorf("%s 的卡片样子变了（%s）；看过确认后用 GOLDEN_UPDATE=1 重写。第一处不同：\n%s", name, path, firstDiffLine(string(want), string(got)))
			}
		})
	}
}

func firstDiffLine(want, got string) string {
	w, g := strings.Split(want, "\n"), strings.Split(got, "\n")
	for i := 0; i < len(w) || i < len(g); i++ {
		var a, b string
		if i < len(w) {
			a = w[i]
		}
		if i < len(g) {
			b = g[i]
		}
		if a != b {
			return "第 " + itoa(int64(i+1)) + " 行\n原来：" + a + "\n现在：" + b
		}
	}
	return ""
}

func opsCardSamples() map[string]map[string]any {
	cards := map[string]map[string]any{}
	now := time.Date(2026, 12, 17, 2, 0, 0, 0, time.UTC)
	for _, stage := range []string{publishStageAwaitingReview, publishStagePublicizing, publishStagePublished, publishStageRejected, publishStageOffline, publishStageFailed, publishStageReconciliationRequired} {
		j := cardGoldenReprint(103, stage)
		j.ContentFrozenVersion = j.ContentVersion
		j.ReviewAction = publishReviewApprove
		j.ApprovedRiskVersion = publishReviewCardVersion(j)
		j.ProofreadReminder.Findings = []publishProofreadFinding{{Wrong: "每公升升", Correct: "每公升", Evidence: "每公升升的成本下降了。"}}
		if stage != publishStagePublished && stage != publishStageOffline {
			j.ArticleURL = ""
			j.FoodTalksNewsID = 0
			j.PublishedAt = ""
		}
		switch stage {
		case publishStageRejected:
			j.RejectReason, j.RejectNote = "duplicate", "同一件事昨天已报道。"
		case publishStageFailed:
			j.FailedStage, j.Error = publishStagePublicizing, "FoodTalks 退回：封面尺寸不合规"
		}
		state := j.reprintCardState()
		cards["reprint-"+string(state)] = buildReprintCard(j, state)
		switch state {
		case opsAwaiting:
			cards["reprint-reject-form"] = buildReprintCard(j, opsRejectForm)
			j.RiskLevel = riskcheck.LevelBlock
			cards["reprint-blocked"] = buildReprintCard(j, state)
		case opsRejected:
			j.ReviewedBy = publishStaleCleanupActor
			j.History = []opsAction{{Action: publishReviewReject, By: publishStaleCleanupActor, Reason: "满 30 小时无人处理，系统已关闭"}}
			cards["reprint-closed"] = buildReprintCard(j, j.reprintCardState())
		case opsFailed:
			j.FoodTalksNewsID = 88
			cards["reprint-failed-after-create"] = buildReprintCard(j, state)
		}
	}
	for _, stage := range []string{flashStageAwaitingReview, flashStageChecking, flashStagePublishing, flashStagePublished, flashStageOffline, flashStageFailed, flashStageRejected, flashStageSkipped} {
		f := cardGoldenFlash(stage)
		f.PublishedAt = now.Format(time.RFC3339)
		if stage != flashStagePublished && stage != flashStageOffline {
			f.FlashID = 0
			f.FlashURL = ""
			f.PublishedAt = ""
		}
		f.UnpublishReason = "duplicate"
		f.Error = "封面校验未通过"
		f.SkipReason = "网站已有同一件事的报道"
		if stage == flashStageChecking {
			f.PublishAfterCheck = "ou_editor"
		}
		render := func(state opsCardState) map[string]any { return renderFlashCard(f, state, now, "FoodTalks", "小王") }
		state := f.flashCardState()
		key := "flash-" + string(state)
		if stage == flashStageChecking {
			key = "flash-checking"
		}
		if stage == flashStageSkipped {
			key = "flash-skipped"
		}
		cards[key] = render(state)
		switch stage {
		case flashStageAwaitingReview:
			cards["flash-reject-form"] = render(opsRejectForm)
			cards["flash-editing"] = render(opsEditing)
		case flashStageRejected:
			f.ReviewedBy = publishStaleCleanupActor
			cards["flash-closed"] = render(f.flashCardState())
		case flashStageFailed:
			f.PublishAttempts = 1
			cards["flash-reconciliation"] = render(f.flashCardState())
		}
	}
	return cards
}

func TestOpsCardsAllStates(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "sample-only-preview-secret")
	for name, card := range opsCardSamples() {
		t.Run(name, func(t *testing.T) {
			raw := cardJSON(t, card)
			if count := feishucard.ElementCount(card); count > feishucard.ElementLimit {
				t.Fatalf("组件超限 %d", count)
			}
			assertCardFormsValidAndUnique(t, card)
			for _, blocked := range []string{"<at ", `\u003cat `, `"tag":"at"`, "测试站", "已暂停自动发布", "ou_reviewer", "ou_editor"} {
				if strings.Contains(raw, blocked) {
					t.Error("不应出现", blocked)
				}
			}
			if strings.HasPrefix(name, "reprint-") {
				for _, required := range []string{"img_v3_cover_key", "能量饮料", "凭什么", "风险核查", "每公升"} {
					if !strings.Contains(raw, required) {
						t.Error("缺少", required)
					}
				}
				if name != "reprint-published" && !strings.Contains(raw, publishPreviewURL(103)) {
					t.Error("缺少签名预览")
				}
			}
			var need []string
			switch name {
			case "reprint-awaiting", "reprint-reject-form":
				need = []string{"ops_form_103", "ops_reason_103", "ops_reject_note_103", "ops_submit_103", `"action":"reject"`, `"action":"approve"`, `"max_length":300`, "review_version", "ops_feedback_form_reprint_103", "opinion_reprint_103", "note_reprint_103", "ops_feedback_submit_reprint_103", "ops_feedback", "ops_basis"}
			case "reprint-blocked":
				need = []string{"force_approve"}
			case "reprint-published":
				need = []string{`"action":"unpublish"`, "lifecycle_version", "confirm", "https://www.foodtalks.cn/news/88"}
			case "reprint-failed", "reprint-failed-after-create":
				need = []string{`"action":"retry"`, "封面尺寸不合规"}
			case "flash-failed":
				need = []string{"flash_retry"}
			case "flash-checking":
				need = []string{"小王", "改好了"}
			case "flash-published":
				need = []string{"flash_unpublish", "https://www.foodtalks.cn/flash/9"}
			case "reprint-reconciliation", "flash-reconciliation":
				if strings.Contains(raw, "retry") {
					t.Error("待核对不应出重试")
				}
			}
			for _, want := range need {
				if !strings.Contains(raw, want) {
					t.Error("缺少", want)
				}
			}
		})
	}
	j := cardGoldenReprint(103, publishStagePublished)
	j.RiskLevel, j.RiskItems, j.RiskHeadline = riskcheck.LevelPass, nil, ""
	j.UnpublishWindowUntil = "2020-01-01T00:00:00Z"
	if raw := cardJSON(t, buildReviewCardForCurrentState(j)); strings.Contains(raw, "风险核查") || strings.Contains(raw, `"action":"unpublish"`) {
		t.Fatal("空风险栏或过期下线按钮")
	}
	f := cardGoldenFlash(flashStagePublished)
	f.PublishedAt = "2020-01-01T00:00:00Z"
	if strings.Contains(cardJSON(t, buildFlashCard(f, time.Now(), f.siteName())), "flash_unpublish") {
		t.Fatal("快讯下线窗口已过")
	}
}
