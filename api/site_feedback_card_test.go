package main

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestFlashFeedbackVersionEligibility(t *testing.T) {
	base := func() flashJob {
		return flashJob{
			ID: 31, FoodTalksSite: foodTalksMain.name, Version: 2,
			Stage:     flashStageAwaitingReview,
			opsRecord: opsRecord{AutoIntake: true},
		}
	}
	cases := []struct {
		name string
		mod  func(*flashJob)
		want string
	}{
		{"正式站自动来源待审核", func(j *flashJob) {}, "2"},
		{"历史空站点按测试站待审核", func(j *flashJob) { j.FoodTalksSite = ""; j.Version = 1 }, ""},
		{"正式站自动发布", func(j *flashJob) { j.Stage = flashStagePublished; j.AutoPublished = true }, "2"},
		{"正式站人工发布也可反馈", func(j *flashJob) { j.Stage = flashStagePublished; j.AutoPublished = false }, "2"},
		{"非自动来源待审核", func(j *flashJob) { j.AutoIntake = false }, "2"},
		{"非自动来源且标已自动发布", func(j *flashJob) { j.AutoIntake = false; j.Stage = flashStagePublished; j.AutoPublished = true }, "2"},
		{"测试站待审核", func(j *flashJob) { j.FoodTalksSite = foodTalksSiteTest }, ""},
		{"测试站自动发布", func(j *flashJob) {
			j.FoodTalksSite = foodTalksSiteTest
			j.Stage = flashStagePublished
			j.AutoPublished = true
		}, ""},
		{"未知站点", func(j *flashJob) { j.FoodTalksSite = "staging" }, ""},
		{"版本号为0", func(j *flashJob) { j.Version = 0 }, ""},
		{"版本号为负", func(j *flashJob) { j.Version = -1 }, ""},
	}
	for _, stage := range []string{
		flashStageQueued, flashStageWriting, flashStageChecking, flashStagePublishing,
		flashStageUnpublishing, flashStageOffline, flashStageRejected, flashStageSkipped, flashStageFailed,
	} {
		stage := stage
		cases = append(cases, struct {
			name string
			mod  func(*flashJob)
			want string
		}{"其他状态_" + stage, func(j *flashJob) { j.Stage = stage; j.AutoPublished = true }, ""})
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			j := base()
			tc.mod(&j)
			if got := flashFeedbackVersion(j); got != tc.want {
				t.Fatalf("flashFeedbackVersion = %q, want %q (job=%+v)", got, tc.want, j)
			}
		})
	}
}

func TestReprintFeedbackVersionEligibility(t *testing.T) {
	base := func() publishJob {
		return publishJob{
			ID: 72, Flow: publishFlowAutoReprint,
			FoodTalksSite: foodTalksSiteMain, StagingTarget: foodTalksSiteMain,
			Stage: publishStageAwaitingReview, RiskLevel: riskcheck.LevelPass,
			ContentHash: "abc", ContentVersion: 1,
			opsRecord: opsRecord{AutoIntake: true},
		}
	}
	wantVer := publishReviewCardVersion(base())
	if wantVer == "" {
		t.Fatal("测试样本应有有效审核卡版本")
	}
	cases := []struct {
		name string
		mod  func(*publishJob)
		want string
	}{
		{"正式站自动转载待审核", func(j *publishJob) {}, wantVer},
		{"正式站空StagingTarget待审核", func(j *publishJob) { j.StagingTarget = "" }, wantVer},
		{"正式站自动转载风险提醒待审核", func(j *publishJob) { j.RiskLevel = riskcheck.LevelWarning }, ""},
		{"正式站自动转载已自动发布", func(j *publishJob) { j.Stage = publishStagePublished; j.AutoPublished = true }, wantVer},
		{"正式站自动转载人工发布也可反馈", func(j *publishJob) { j.Stage = publishStagePublished; j.AutoPublished = false }, wantVer},
		{"非自动来源待审核", func(j *publishJob) { j.AutoIntake = false }, wantVer},
		{"非自动来源已自动发布", func(j *publishJob) { j.AutoIntake = false; j.Stage = publishStagePublished; j.AutoPublished = true }, wantVer},
		{"普通文章不是自动转载", func(j *publishJob) { j.Flow = "" }, ""},
		{"测试站自动转载", func(j *publishJob) { j.FoodTalksSite = foodTalksSiteTest; j.StagingTarget = "" }, ""},
		{"正式站显式站点", func(j *publishJob) { j.FoodTalksSite = "production" }, ""},
		{"草稿锚点指向测试站", func(j *publishJob) { j.StagingTarget = "test" }, ""},
		{"风险未完成无版本", func(j *publishJob) { j.RiskLevel = "" }, ""},
	}
	for _, stage := range []string{
		publishStageCreated, publishStageFetching, publishStageRendering, publishStageStaging,
		publishStagePublicizing, publishStageUnpublishing, publishStageOffline,
		publishStageRepublishing, publishStageRejected, publishStageSupersededDuplicate,
		publishStageFailed, publishStageAbandoned, publishStageReconciliationRequired,
	} {
		stage := stage
		cases = append(cases, struct {
			name string
			mod  func(*publishJob)
			want string
		}{"其他状态_" + stage, func(j *publishJob) { j.Stage = stage; j.AutoPublished = true }, ""})
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			j := base()
			tc.mod(&j)
			want := tc.want
			if tc.name == "正式站自动转载风险提醒待审核" {
				want = publishReviewCardVersion(j)
			}
			if got := reprintFeedbackVersion(j); got != want {
				t.Fatalf("reprintFeedbackVersion = %q, want %q (stage=%s site=%q flow=%q)", got, want, j.Stage, j.FoodTalksSite, j.Flow)
			}
		})
	}
}

func TestSiteFeedbackCardOptionsMatchBackendSets(t *testing.T) {
	for _, line := range []string{opsFlash, opsReprint} {
		opts := siteFeedbackCardOptionsForLine(line)
		backend := siteFeedbackOpinions[line]
		if len(opts) != len(backend) {
			t.Fatalf("%s 选项数量与后端不一致：card=%d backend=%d", line, len(opts), len(backend))
		}
		seen := map[string]bool{}
		for _, opt := range opts {
			if !backend[opt.code] || seen[opt.code] || opt.label == "" {
				t.Fatalf("%s 非法或重复选项：%+v", line, opt)
			}
			seen[opt.code] = true
		}
	}
	if len(siteFeedbackMissedCardOptions) != len(siteFeedbackMissedOpinions) {
		t.Fatalf("补报选项数量与后端不一致：%d vs %d", len(siteFeedbackMissedCardOptions), len(siteFeedbackMissedOpinions))
	}
	seen := map[string]bool{}
	for _, opt := range siteFeedbackMissedCardOptions {
		if !siteFeedbackMissedOpinions[opt.code] || seen[opt.code] || opt.label == "" {
			t.Fatalf("补报非法或重复选项：%+v", opt)
		}
		seen[opt.code] = true
	}
	wantLabels := map[string]string{
		"right": "选得准", "ordinary": "不算热点", "digest": "只够简报",
		"not_flash": "不适合发快讯", "not_reprint": "不适合转载",
		"weak": "内容太水", "advert": "广告味重", "edit": "成稿要改", "other": "其他",
	}
	for _, line := range []string{opsFlash, opsReprint} {
		for _, opt := range siteFeedbackCardOptionsForLine(line) {
			if opt.label != wantLabels[opt.code] {
				t.Fatalf("%s 选项 %q 文案为 %q，期望 %q", line, opt.code, opt.label, wantLabels[opt.code])
			}
		}
	}
}

func TestFlashCardFeedbackStatesAndIsolation(t *testing.T) {
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, beijing.Zone)
	makeFlash := func(id int64, stage string, autoIntake, autoPublished bool) flashJob {
		return flashJob{
			ID: id, FoodTalksSite: foodTalksMain.name, Version: 2, Stage: stage,
			opsRecord: opsRecord{AutoIntake: autoIntake, AutoPublished: autoPublished},
			Draft: &flashDraft{
				Title:  "样本品牌推出新品",
				Body:   []string{"第一段正文。", "第二段正文。"},
				Source: flashDraftSource{Name: "样本媒体", Title: "原文标题", URL: "https://example.com/src"},
			},
			FlashID: id, FlashURL: fmt.Sprintf("https://www.foodtalks.cn/flash/%d", id),
		}
	}

	for _, tc := range []struct {
		name          string
		stage         string
		autoPublished bool
		opsFormAction string
	}{
		{"待审核自动来源快讯", flashStageAwaitingReview, false, flashCardActionReject},
		{"已自动发布快讯", flashStagePublished, true, flashCardActionUnpublish},
	} {
		t.Run(tc.name, func(t *testing.T) {
			j := makeFlash(42, tc.stage, true, tc.autoPublished)
			card := buildFlashCard(j, now, foodTalksSiteLabel(foodTalksSiteMain))
			assertCardFormsValidAndUnique(t, card)
			if n := feishucard.ElementCount(card); n > feishucard.ElementLimit {
				t.Fatalf("快讯卡元素超上限：%d", n)
			}
			forms := cardRootForms(card)
			if len(forms) != 2 {
				t.Fatalf("原卡应有独立的不发/下线表单与反馈表单，实际 %d 个：%s", len(forms), cardJSON(t, card))
			}
			var opsForm, fbForm map[string]any
			for _, f := range forms {
				switch f["name"] {
				case "ops_form_42":
					opsForm = f
				case "ops_feedback_form_flash_42":
					fbForm = f
				}
			}
			if opsForm == nil || fbForm == nil {
				t.Fatalf("未分离不发/下线表单与反馈表单：%v", forms)
			}
			if !strings.Contains(cardJSON(t, opsForm), `"action":"`+tc.opsFormAction+`"`) {
				t.Fatalf("原不发/下线表单缺少 %s：%s", tc.opsFormAction, cardJSON(t, opsForm))
			}
			assertFeedbackFormContract(t, card, fbForm, opsFlash, 42, "2", true)
		})
	}

	for _, j := range []flashJob{makeFlash(43, flashStageAwaitingReview, false, false), makeFlash(44, flashStagePublished, true, false)} {
		if !strings.Contains(cardJSON(t, buildFlashCard(j, now, "FoodTalks")), siteFeedbackActionOpinion) {
			t.Error("手动审核和发布仍可反馈")
		}
	}
	excluded := map[string]map[string]any{
		"编辑中": buildFlashEditCard(makeFlash(42, flashStageAwaitingReview, true, false), "FoodTalks"),
		"已下线": buildFlashCard(makeFlash(45, flashStageOffline, true, true), now, "FoodTalks"),
		"已拒绝": buildFlashCard(makeFlash(46, flashStageRejected, true, false), now, "FoodTalks"),
		"失败":  buildFlashCard(makeFlash(47, flashStageFailed, true, false), now, "FoodTalks"),
		"检查中": buildFlashCard(makeFlash(48, flashStageChecking, true, false), now, "FoodTalks"),
	}
	prod := makeFlash(49, flashStageAwaitingReview, true, false)
	prod.FoodTalksSite = foodTalksSiteTest
	excluded["测试站待审核"] = buildFlashCard(prod, now, "FoodTalks")
	prodAuto := makeFlash(50, flashStagePublished, true, true)
	prodAuto.FoodTalksSite = foodTalksSiteTest
	excluded["测试站自动发布"] = buildFlashCard(prodAuto, now, "FoodTalks")
	noVer := makeFlash(51, flashStageAwaitingReview, true, false)
	noVer.Version = 0
	excluded["无版本号"] = buildFlashCard(noVer, now, "FoodTalks")

	for name, card := range excluded {
		body := cardJSON(t, card)
		for _, forbidden := range []string{siteFeedbackActionOpinion, siteFeedbackActionBasis, siteFeedbackActionMissed, "ops_feedback_form_"} {
			if strings.Contains(body, forbidden) {
				t.Fatalf("%s 不应出现 %q：%s", name, forbidden, body)
			}
		}
	}

	// 极端长快讯超 200 元素时自动降级紧凑反馈（收起反馈表单，保留查看依据）。
	huge := makeFlash(52, flashStageAwaitingReview, true, false)
	for i := 0; i < 82; i++ {
		huge.Draft.Body = append(huge.Draft.Body, fmt.Sprintf("第 %d 段", i))
	}
	normal := flashCardElements(huge, opsAwaiting, now, "FoodTalks", "", huge.Draft.Title, opsLayout{})
	if feishucard.ElementCount(opsCard("快讯", huge.Draft.Title, opsAwaiting, normal)) <= feishucard.ElementLimit {
		t.Fatal("样本应先在常规态超出 200 元素以触发紧凑降级")
	}
	compactCard := buildFlashCard(huge, now, "FoodTalks")
	if n := feishucard.ElementCount(compactCard); n > feishucard.ElementLimit {
		t.Fatalf("超长快讯紧凑降级后仍超 200：%d", n)
	}
	compactBody := cardJSON(t, compactCard)
	if strings.Contains(compactBody, "ops_feedback_form_flash_52") || !strings.Contains(compactBody, `"action":"`+siteFeedbackActionBasis+`"`) {
		t.Fatalf("紧凑快讯卡应收起反馈表单并保留查看依据：%s", compactBody)
	}
}

func TestReprintCardFeedbackStatesAndProofLimit(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "feedback-card-test-secret")
	makeReprint := func(id int64, stage string, autoIntake, autoPublished bool) publishJob {
		j := reviewCardTestJob(stage)
		j.ID = id
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.StagingTarget = foodTalksSiteMain
		j.RiskLevel = riskcheck.LevelPass
		j.ContentHash = fmt.Sprintf("hash-%d", id)
		j.ContentVersion = 1
		j.AutoIntake = autoIntake
		j.AutoPublished = autoPublished
		if autoPublished {
			j.UnpublishPolicySet = true
			j.UnpublishWindowHours = autoReprintUnpublishHours
		}
		return j
	}

	// 单篇待审核（底部双行独立表单：发布理由+发布 / 不发原因+不发）& 单篇已自动发布（原卡反馈表单）。
	awaiting := makeReprint(101, publishStageAwaitingReview, true, false)
	autoPub := makeReprint(102, publishStagePublished, true, true)
	for _, tc := range []struct {
		name string
		job  publishJob
		card map[string]any
	}{
		{"批量卡待审核转载", awaiting, buildReviewBatchCard([]publishJob{awaiting})},
		{"批量卡已自动发布转载", autoPub, buildReviewBatchCard([]publishJob{autoPub})},
		{"终态卡已自动发布转载", autoPub, buildReviewDoneCard(autoPub)},
		{"单篇待审核兜底卡", awaiting, buildReviewPendingCard(awaiting, awaiting.ReviewCoverImgKey)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assertCardFormsValidAndUnique(t, tc.card)
			if n := feishucard.ElementCount(tc.card); n > feishucard.ElementLimit {
				t.Fatalf("元素超上限：%d", n)
			}
			if tc.job.Stage == publishStageAwaitingReview {
				forms := cardRootForms(tc.card)
				if len(forms) != 2 {
					t.Fatalf("待审转载卡应有独立的发布行与不发行两个根级表单，实际 %d 个：%s", len(forms), cardJSON(t, tc.card))
				}
				raw := cardJSON(t, tc.card)
				for _, want := range []string{
					fmt.Sprintf("ops_approve_form_%d", tc.job.ID),
					reprintApproveNoteField(tc.job.ID),
					fmt.Sprintf("ops_approve_submit_%d", tc.job.ID),
					fmt.Sprintf("ops_form_%d", tc.job.ID),
					reprintNoteField(tc.job.ID),
					fmt.Sprintf("ops_submit_%d", tc.job.ID),
				} {
					if !strings.Contains(raw, want) {
						t.Fatalf("待审转载卡缺少 %s：%s", want, raw)
					}
				}
				for _, forbidden := range []string{"ops_feedback_form_", siteFeedbackActionBasis, "查看依据"} {
					if strings.Contains(raw, forbidden) {
						t.Fatalf("待审转载卡不应再出现旧独立折叠或依据 %s：%s", forbidden, raw)
					}
				}
				return
			}
			var fbForm map[string]any
			wantFormName := siteFeedbackFormName(opsReprint, tc.job.ID)
			for _, f := range cardRootForms(tc.card) {
				if f["name"] == wantFormName {
					fbForm = f
				}
			}
			if fbForm == nil {
				t.Fatalf("缺少反馈表单 %s：%s", wantFormName, cardJSON(t, tc.card))
			}
			assertFeedbackFormContract(t, tc.card, fbForm, opsReprint, tc.job.ID, reprintFeedbackVersion(tc.job), true)
		})
	}

	prodReprint := makeReprint(201, publishStageAwaitingReview, true, false)
	prodReprint.FoodTalksSite, prodReprint.StagingTarget = foodTalksSiteTest, ""
	normalArticle := makeReprint(202, publishStageAwaitingReview, true, false)
	normalArticle.Flow = ""
	nonAuto := makeReprint(203, publishStageAwaitingReview, false, false)
	humanPub := makeReprint(204, publishStagePublished, true, false)
	if !strings.Contains(cardJSON(t, buildReviewBatchCard([]publishJob{nonAuto})), reprintApproveNoteField(nonAuto.ID)) {
		t.Error("手动待审转载也应保留发布理由输入框")
	}
	if !strings.Contains(cardJSON(t, buildReviewBatchCard([]publishJob{humanPub})), siteFeedbackActionOpinion) {
		t.Error("手动发布转载仍可反馈")
	}
	offline := makeReprint(205, publishStageOffline, true, true)
	rejected := makeReprint(206, publishStageRejected, true, false)
	noRisk := makeReprint(207, publishStageAwaitingReview, true, false)
	noRisk.RiskLevel = ""

	contribCard := buildContribCard(contribJob{
		ID: 1, Version: 1, Stage: contribStageAwaitingReview,
		Content: contribContent{Title: "客户投稿测试"},
		Risk:    &riskcheck.Assessment{Level: riskcheck.LevelPass},
	}, contribLine{name: "test", site: foodTalksTest}, "https://example.com/preview")

	for name, card := range map[string]map[string]any{
		"测试站转载": buildReviewBatchCard([]publishJob{prodReprint}),
		"普通文章":  buildReviewBatchCard([]publishJob{normalArticle}),
		"已下线转载": buildReviewBatchCard([]publishJob{offline}),
		"不发转载":  buildReviewBatchCard([]publishJob{rejected}),
		"风险未完成": buildReviewBatchCard([]publishJob{noRisk}),
		"客户投稿卡": contribCard,
	} {
		body := cardJSON(t, card)
		for _, forbidden := range []string{siteFeedbackActionOpinion, siteFeedbackActionBasis, siteFeedbackActionMissed, "ops_feedback_form_"} {
			if strings.Contains(body, forbidden) {
				t.Fatalf("%s 不应出现 %q：%s", name, forbidden, body)
			}
		}
	}

	// 转载一篇一卡。校对数据异常膨胀时也要留下底部两行独立表单，且待审转载卡不再带查看依据或旧折叠反馈区。
	huge := awaiting
	for i := range 200 {
		huge.ProofreadReminder.Findings = append(huge.ProofreadReminder.Findings, publishProofreadFinding{Wrong: "错", Correct: "对", Evidence: fmt.Sprintf("第 %d 条", i)})
	}
	compact := buildReviewBatchCard([]publishJob{huge})
	assertCardFormsValidAndUnique(t, compact)
	body := cardJSON(t, compact)
	if feishucard.ElementCount(compact) > feishucard.ElementLimit || len(opsTestContent(t, compact)) > 24*1024 || strings.Contains(body, reviewCardIconField) {
		t.Fatal("校对收缩后整卡不应超限或残留内部图标标记")
	}
	if strings.Contains(body, siteFeedbackActionBasis) || strings.Contains(body, "查看依据") || strings.Contains(body, "ops_feedback_form_") {
		t.Fatal("待审转载卡不应再包含查看依据或旧折叠反馈表单")
	}
	for _, want := range []string{"第 0 条", "处卡片里放不下，没有列出。", "ops_approve_note_101", "ops_reject_note_101", feishuCardActionApprove, feishuCardActionReject} {
		if !strings.Contains(body, want) {
			t.Error("紧凑卡缺少", want)
		}
	}
}

func assertFeedbackFormContract(t *testing.T, card, fbForm map[string]any, line string, jobID int64, version string, expectBasis bool) {
	t.Helper()
	// 1. 反馈表单内的 select / input / submit button 字段名、必填、字数限制和动作值。
	var opinionNode, noteNode, submitNode map[string]any
	walkCardNodes(fbForm, func(m map[string]any) {
		switch m["tag"] {
		case "select_static":
			opinionNode = m
		case "input":
			noteNode = m
		case "button":
			if m["form_action_type"] == "submit" {
				submitNode = m
			}
		}
	})
	wantOpinionName := "opinion_" + line + "_" + strconv.FormatInt(jobID, 10)
	wantNoteName := "note_" + line + "_" + strconv.FormatInt(jobID, 10)
	if opinionNode == nil || opinionNode["name"] != wantOpinionName || opinionNode["required"] != true {
		t.Fatalf("意见下拉不符合协议：%#v", opinionNode)
	}
	if noteNode == nil || noteNode["name"] != wantNoteName || noteNode["required"] != false || noteNode["max_length"] != siteFeedbackNoteMaxRunes {
		t.Fatalf("理由输入框不符合协议：%#v", noteNode)
	}
	if submitNode == nil || submitNode["name"] != siteFeedbackSubmitName(line, jobID) {
		t.Fatalf("提交按钮不符合协议：%#v", submitNode)
	}
	assertCallbackValue(t, submitNode, siteFeedbackActionOpinion, line, jobID, version)

	// 2. 查看依据按钮必须在所有 form 之外，且带同一组 action/line/job_id/version。
	if strings.Contains(cardJSON(t, fbForm), siteFeedbackActionBasis) {
		t.Fatalf("查看依据按钮不应放进反馈表单里（会被 required 拦住）：%s", cardJSON(t, fbForm))
	}
	var basisFound bool
	for _, rootEl := range card["body"].(map[string]any)["elements"].([]any) {
		m, _ := rootEl.(map[string]any)
		if m["tag"] == "form" {
			if strings.Contains(cardJSON(t, m), siteFeedbackActionBasis) {
				t.Fatalf("查看依据按钮不应出现在任何 form 内：%s", cardJSON(t, m))
			}
			continue
		}
		walkCardNodes(m, func(node map[string]any) {
			if node["tag"] == "button" && strings.Contains(cardJSON(t, node), `"action":"`+siteFeedbackActionBasis+`"`) {
				val := callbackValueMap(t, node)
				if val["line"] == line && coerceFeishuJobID(val["job_id"]) == jobID {
					assertCallbackValue(t, node, siteFeedbackActionBasis, line, jobID, version)
					basisFound = true
				}
			}
		})
	}
	if expectBasis && !basisFound {
		t.Fatalf("卡片缺少 %s #%d 的查看依据按钮：%s", line, jobID, cardJSON(t, card))
	}
	if !expectBasis && basisFound {
		t.Fatalf("卡片不应包含 %s #%d 的查看依据按钮：%s", line, jobID, cardJSON(t, card))
	}

	// 3. 核对每个选项都能通过后端 fillSiteFeedbackForm 校验。
	opts, _ := opinionNode["options"].([]any)
	if len(opts) != len(siteFeedbackOpinions[line]) {
		t.Fatalf("选项个数不对：%d", len(opts))
	}
	for _, rawOpt := range opts {
		code := fmt.Sprint(rawOpt.(map[string]any)["value"])
		req := siteFeedbackRequest{Action: siteFeedbackActionOpinion, Line: line, JobID: jobID, Version: version}
		if why := fillSiteFeedbackForm(&req, map[string]any{wantOpinionName: code, wantNoteName: "一句理由"}); why != "" {
			t.Fatalf("选项 %q 未通过后端表单校验：%s", code, why)
		}
		if req.Opinion != code || req.Note != "一句理由" {
			t.Fatalf("后端解析字段不对：%+v", req)
		}
	}
}

func assertCallbackValue(t *testing.T, button map[string]any, action, line string, jobID int64, version string) {
	t.Helper()
	val := callbackValueMap(t, button)
	if len(val) != 4 || val["action"] != action || val["line"] != line || val["version"] != version {
		t.Fatalf("回调 value 不符：%#v", val)
	}
	rawNum, ok := val["job_id"].(float64)
	if !ok || int64(rawNum) != jobID {
		t.Fatalf("job_id 应为 JSON 数字 %d，实际 %#v", jobID, val["job_id"])
	}
}

func callbackValueMap(t *testing.T, button map[string]any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(button)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Behaviors []struct {
			Type  string         `json:"type"`
			Value map[string]any `json:"value"`
		} `json:"behaviors"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, b := range decoded.Behaviors {
		if b.Type == "callback" {
			return b.Value
		}
	}
	t.Fatalf("按钮缺少 callback behavior：%s", raw)
	return nil
}

func cardRootForms(card map[string]any) []map[string]any {
	body, _ := card["body"].(map[string]any)
	elements, _ := body["elements"].([]any)
	var forms []map[string]any
	for _, el := range elements {
		if m, ok := el.(map[string]any); ok && m["tag"] == "form" {
			forms = append(forms, m)
		}
	}
	return forms
}

// assertCardFormsValidAndUnique 校验飞书 Card JSON 2.0 表单硬规则：form 只在 body 根级、不可嵌套、
// 每个 form 及表单内交互组件（select_static / input / button）都带全局唯一 name。
func assertCardFormsValidAndUnique(t *testing.T, card map[string]any) {
	t.Helper()
	body, _ := card["body"].(map[string]any)
	elements, _ := body["elements"].([]any)
	names := map[string]bool{}
	claim := func(kind, name string) {
		if strings.TrimSpace(name) == "" {
			t.Fatalf("%s 缺少 name", kind)
		}
		if names[name] {
			t.Fatalf("卡片里出现重复的 form/控件 name：%q", name)
		}
		names[name] = true
	}
	for _, el := range elements {
		root, _ := el.(map[string]any)
		if root["tag"] != "form" {
			walkCardNodes(root, func(m map[string]any) {
				if m["tag"] == "form" {
					t.Fatalf("form 只能放在卡片根级，不能被内嵌：%s", cardJSON(t, root))
				}
			})
			continue
		}
		claim("form", fmt.Sprint(root["name"]))
		submitCount := 0
		for _, child := range root["elements"].([]any) {
			walkCardNodes(child, func(m map[string]any) {
				switch m["tag"] {
				case "form":
					t.Fatalf("form 不能嵌套 form：%s", cardJSON(t, root))
				case "select_static", "input":
					name, _ := m["name"].(string)
					claim(fmt.Sprint(m["tag"]), name)
				case "button":
					name, _ := m["name"].(string)
					claim("button", name)
					if m["form_action_type"] == "submit" {
						submitCount++
					}
				}
			})
		}
		if submitCount == 0 {
			t.Fatalf("form %q 缺少 submit 按钮", root["name"])
		}
	}
}

func walkCardNodes(node any, visit func(map[string]any)) {
	switch v := node.(type) {
	case map[string]any:
		visit(v)
		for _, child := range v {
			walkCardNodes(child, visit)
		}
	case []any:
		for _, child := range v {
			walkCardNodes(child, visit)
		}
	case []map[string]any:
		for _, child := range v {
			walkCardNodes(child, visit)
		}
	}
}
