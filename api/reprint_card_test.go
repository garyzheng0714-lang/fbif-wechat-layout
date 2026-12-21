package main

import (
	"bytes"
	"encoding/json"
	"image/color"
	"image/png"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestReprintCardLinksAndConfirmations(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "card-test-key")
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	for _, tc := range []struct{ site, label string }{{foodTalksSiteTest, "测试站"}, {foodTalksSiteMain, "正式站"}} {
		t.Run(tc.label, func(t *testing.T) {
			j := reviewCardTestJob(publishStageAwaitingReview)
			j.Flow, j.FoodTalksSite, j.FoodTalksNewsID = publishFlowAutoReprint, tc.site, 7318
			j.ArticleURL = publishJobFrontURL(j) + "/news/7318"
			for _, stage := range []string{publishStageAwaitingReview, publishStagePublished, publishStageOffline, publishStageRejected} {
				j.Stage = stage
				for _, card := range []map[string]any{buildReviewBatchCard([]publishJob{j}), buildReviewCardForCurrentState(j)} {
					raw := cardJSON(t, card)
					for _, hidden := range []string{"资讯编号", "admin-we", "#72", "FBIF文章多平台自动同步"} {
						if strings.Contains(raw, hidden) {
							t.Errorf("%s 卡面不应出现 %s", stage, hidden)
						}
					}
					if tc.site == foodTalksSiteTest {
						if strings.Contains(raw, `"tag":"button"`) {
							t.Error("旧测试站卡只读")
						}
						continue
					}
					if stage == publishStagePublished && !strings.Contains(raw, j.ArticleURL) {
						t.Error("已发布缺访问链接")
					}
					if stage == publishStageAwaitingReview && (!strings.Contains(raw, reprintEditorURL(j.ID)) || !strings.Contains(raw, "去排版工具查看")) {
						t.Error("缺少网站编辑器去排版工具查看入口")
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
	if strings.Contains(raw, "ops_approve_note_") || strings.Contains(raw, "ops_reject_note_") || strings.Contains(raw, "ops_feedback_form_") {
		t.Error("待审转载通知卡只做纯状态通知和直达排版工具，不应再带底部发布/不发表单或旧折叠反馈区")
	}
	if !strings.Contains(raw, "去排版工具查看") || !strings.Contains(raw, reprintEditorURL(j.ID)) {
		t.Error("待审转载通知卡应带去排版工具查看入口")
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
		if out.toastType != "error" || !strings.Contains(out.toastContent, "具体") || !strings.Contains(cardJSON(t, out.card), "去排版工具查看") {
			t.Fatal("旧卡缺少具体原因应退回并刷新为通知卡", out.toastType)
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

// 用卡片实际携带的地址和出卡时的那一份任务走签名及预览路由，不向官网发请求。
func reprintPreviewStatus(t *testing.T, j publishJob, target string) int {
	t.Helper()
	store := newPublishJobStore(t.TempDir() + "/jobs.json")
	if err := store.WriteLocked(publishJobDocument{NextID: j.ID + 1, Jobs: []publishJob{j}}); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	registerPublishPreviewRoute(mux, store)
	rec := getPreview(mux, target)
	if rec.Code == http.StatusOK && j.ReprintNews != nil && !strings.Contains(rec.Body.String(), j.ReprintNews.Content) {
		t.Error("预览没有展示这份成稿")
	}
	return rec.Code
}

func TestReprintPreparationFailurePreview(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "reprint-preview-test")
	for _, hasNews := range []bool{true, false} {
		j := opsExampleReprint(publishStageFetching)
		j.Stage, j.FailedStage, j.ReviewedBy, j.ReviewedAt, j.ReviewAction = publishStageFailed, publishStageFetching, "", "", ""
		if hasNews {
			j.ReprintNews = &foodtalks.News{Content: "<p>已经保存的转载成稿</p>"}
		}
		card := buildReviewCardForCurrentState(j)
		body := opsCardBodyText(card)
		target := reprintEditorURL(j.ID)
		if !strings.Contains(body, "url='"+j.SourceURL+"'>查看原文") || !strings.Contains(cardJSON(t, card), "转载准备没成功") {
			t.Fatal("准备失败应保留原文入口")
		}
		if hasNews {
			if !strings.Contains(body, "url='"+target+"'>去排版工具查看") {
				t.Errorf("已有成稿应能从卡上直达编辑器")
			}
		} else if strings.Contains(body, "去排版工具查看") || strings.Count(body, "<link ") != 1 {
			t.Errorf("没成稿时只应显示查看原文")
		}
	}
}

func reprintPreviewTargets(card map[string]any) (targets []string, mentions int) {
	link := regexp.MustCompile(`<link [^>]*url='([^']+)'[^>]*>去排版工具查看</link>`)
	walkCardNodes(card["body"], func(m map[string]any) {
		if m["tag"] == "button" {
			text, _ := m["text"].(map[string]any)
			if text["content"] != "去排版工具查看" {
				return
			}
			mentions++
			behaviors, _ := m["behaviors"].([]any)
			for _, raw := range behaviors {
				b, _ := raw.(map[string]any)
				if b["type"] == "open_url" {
					if u, _ := b["default_url"].(string); u != "" {
						targets = append(targets, u)
					}
				}
			}
			return
		}
		if s, ok := m["content"].(string); ok && (m["tag"] == "markdown" || m["tag"] == "lark_md") {
			decoded := opsDecodedText(m["tag"], s)
			mentions += strings.Count(decoded, "去排版工具查看")
			for _, item := range link.FindAllStringSubmatch(decoded, -1) {
				targets = append(targets, item[1])
			}
		}
	})
	return targets, mentions
}

func TestOpsReprintSamplePreviewRoutes(t *testing.T) {
	checked := 0
	for _, sample := range opsExamples(t) {
		if !strings.HasPrefix(sample.file, "转载-") {
			continue
		}
		if sample.reprint == nil {
			t.Fatalf("%s 未提供对应的转载任务", sample.file)
		}
		targets, mentions := reprintPreviewTargets(sample.card)
		if len(targets) != mentions {
			t.Errorf("%s 的编辑器入口没有可用的地址（找到 %d 个链接，文字出现 %d 次）", sample.file, len(targets), mentions)
		}
		want := reprintEditorURL(sample.reprint.ID)
		for _, target := range targets {
			checked++
			if target != want {
				t.Errorf("%s 的编辑器入口 %q != %q", sample.file, target, want)
			}
		}
	}
	if checked == 0 {
		t.Fatal("没有检查到编辑器链接")
	}
	t.Logf("逐张检查了 %d 个编辑器入口", checked)
}

func TestReprintAwaitingCardRedesignAndNoFiller(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "reprint-redesign-test")
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	t.Setenv("WECHAT_UPLOAD_ORIGIN", "https://fbifmp-layout.foodtalks.cn")

	base := opsExampleReprint(publishStageAwaitingReview)
	base.Title = "自有品牌2.0时代，渠道做起了品牌最核心的工作 | 零供关系⑥"
	base.Summary = "零售商正在重新学习，如何和消费者沟通。"
	base.SourceName = "Gooods好味司"
	base.SelectionBasis = "渠道自有品牌一线实操案例，与近 7 天行业热议高度契合，数据完整可核。"
	base.AutoIntake = true
	base.machineReview = machineReview{reviewHold, "风险检查没有通过，请核对卡片上的提示"}
	base.RiskLevel = riskcheck.LevelWarning
	base.RiskItems = []riskcheck.Item{
		{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning, Reason: "文中引用的零售商占比未注明统计年份"},
		{Category: riskcheck.CategoryRepublication, Level: riskcheck.LevelWarning, Reason: "请核实渠道案例配图及品牌授权"},
	}
	base.ProofreadReminder.Findings = []publishProofreadFinding{
		{Wrong: "让消费理解", Correct: "让消费者理解", Evidence: "可以让消费理解、愿意尝试"},
	}

	icons := reviewCardTestIconKeys(t)
	card := buildReprintCardWithIcons(base, opsAwaiting, icons)
	raw := cardJSON(t, card)
	bodyText := opsCardBodyText(card)

	// 1. 彩色卡头（wathet）+ 独立圆角细外框稿件卡（interactive_container）：
	//    上层左 64px 封面 + 右完整标题与摘要，hr 分隔下层左来源 + 右预览成稿/查看原文按钮。
	header := card["header"].(map[string]any)
	if header["template"] != "wathet" {
		t.Fatalf("正常待审转载卡头应为 wathet，实际 %v", header["template"])
	}
	heroCard := card["body"].(map[string]any)["elements"].([]any)[0].(map[string]any)
	if heroCard["tag"] != "interactive_container" || heroCard["has_border"] != true || heroCard["corner_radius"] != "10px" {
		t.Fatalf("稿件区应为独立圆角细外框 interactive_container：%s", cardJSON(t, heroCard))
	}
	heroItems := heroCard["elements"].([]any)
	if len(heroItems) != 3 || heroItems[1].(map[string]any)["tag"] != "hr" {
		t.Fatalf("稿件卡应依次包含图文主区、hr 分隔线、来源与阅读底栏，实际 %d 项", len(heroItems))
	}
	topRaw := cardJSON(t, heroItems[0].(map[string]any))
	if !strings.Contains(topRaw, base.Title) || !strings.Contains(topRaw, `"text_size":"reprint_title"`) || !strings.Contains(topRaw, `"size":"72px 72px"`) || !strings.Contains(topRaw, base.SourceName) {
		t.Fatalf("图文主区应完整保留标题、来源并配 72px 封面：%s", topRaw)
	}
	footerRaw := cardJSON(t, heroItems[2].(map[string]any))
	if !strings.Contains(footerRaw, "去排版工具查看") || !strings.Contains(footerRaw, `"type":"primary_filled"`) || !strings.Contains(footerRaw, "查看原文") {
		t.Fatalf("稿件卡底栏应包含主按钮去排版工具查看与次按钮查看原文：%s", footerRaw)
	}
	// 2. 去掉群卡发布/不发表单、查看依据、无意义“等人看：风险检查没有通过...”及旧独立折叠反馈、假内置图标。
	for _, forbidden := range []string{
		"查看依据", "ops_basis", "入选依据", "等人看：",
		"风险检查没有通过，请核对卡片上的提示", "完整检查报告",
		"另有待核", "<font color='orange'>校对提示</font>",
		"ops_feedback_form_", "ops_approve_form_", "ops_form_", "ops_approve_note_", "ops_reject_note_",
		"reject_open", "reject_cancel", "ops_reason_",
		`"standard_icon"`, reviewCardIconField, `"content":"　"`,
	} {
		if strings.Contains(raw, forbidden) {
			t.Errorf("待审转载通知卡不应包含 %q", forbidden)
		}
	}
	// 3. 保留核心内容、直出选稿理由、风险与校对提示，不放操作表单（0 个根级表单）。
	for _, want := range []string{
		base.Title, base.Summary, base.SourceName, "去排版工具查看", "查看原文",
		"**选稿理由**", base.SelectionBasis,
		"待核事项 · 2 条", "**校对提示**　<font color='grey'>共 1 处</font>",
		"让消费理解", "让消费者理解", "可以让消费理解、愿意尝试",
	} {
		if !strings.Contains(bodyText, want) {
			t.Errorf("待审转载通知卡缺少 %q", want)
		}
	}
	if forms := cardRootForms(card); len(forms) != 0 {
		t.Fatalf("待审转载通知卡不应再包含底部操作表单，实际 %d 个", len(forms))
	}

	countPanels := func(c map[string]any) int {
		n := 0
		walkCardNodes(c["body"], func(m map[string]any) {
			if m["tag"] == "collapsible_panel" {
				n++
			}
		})
		return n
	}
	if n := countPanels(card); n != 1 {
		t.Errorf("正常态只应保留待核 1 处轻量折叠，实际 %d 处折叠", n)
	}
	walkCardNodes(card["body"], func(m map[string]any) {
		if m["tag"] != "collapsible_panel" {
			return
		}
		h, _ := m["header"].(map[string]any)
		if m["expanded"] != false || m["border"] != nil || h["width"] != "auto_when_fold" || h["icon_position"] != "follow_text" {
			t.Errorf("次级待核折叠应采用轻量 inline 形态，不画厚重外框：%v", m)
		}
	})
	// 4. 全部图标走真正的 IconMCP custom_icon，无虚构或遗漏。
	for _, iconKey := range []string{
		"img_imcp-newspaper-blue",
		"img_imcp-book-open-muted",
		"img_imcp-external-link-default",
		"img_imcp-info-muted",
		"img_imcp-edit-orange",
		"img_imcp-chevron-down-muted",
	} {
		if !strings.Contains(raw, `"img_key":"`+iconKey+`"`) {
			t.Errorf("待审转载卡缺少 IconMCP 图标 %s", iconKey)
		}
	}
	if n := len(opsTestContent(t, card)); n > 24*1024 {
		t.Errorf("待审转载卡体积超预算：%d", n)
	}

	// 5. 无图标（未上传/离线）时不虚构 img_key，也不回退冒充 standard_icon。
	plainCard := buildReprintCardWithIcons(base, opsAwaiting, nil)
	plainRaw := cardJSON(t, plainCard)
	for _, forbidden := range []string{"custom_icon", "standard_icon", reviewCardIconField} {
		if strings.Contains(plainRaw, forbidden) {
			t.Errorf("无图标键时不应包含 %q", forbidden)
		}
	}

	// 6. 自动发布内部门禁原因一律隐藏；具体核查原因直接静态块展示且不带“等人看：”。
	for _, noise := range []string{
		"风险检查没有通过，请核对卡片上的提示",
		"自动发布已关闭，请人工确认",
		"自动发布已关闭，需要人确认",
		"建单时间不在最近 24 小时内",
		"这篇稿以前进过审核，请人工确认",
		"这篇稿补跑或重试过，请人工确认",
		"首次送卡没确认成功，请人工核对",
	} {
		j := base
		j.MachineReviewReason = noise
		if strings.Contains(opsCardBodyText(buildReprintCardWithIcons(j, opsAwaiting, icons)), noise) {
			t.Errorf("无意义内部原因不应出现在卡面：%q", noise)
		}
	}
	concrete := base
	concrete.MachineReviewReason = "来稿公众号是样本财经，出处是示例周刊，请确认能不能转载"
	concreteCard := buildReprintCardWithIcons(concrete, opsAwaiting, icons)
	if s := opsCardBodyText(concreteCard); !strings.Contains(s, concrete.MachineReviewReason) || strings.Contains(s, "等人看：") || !strings.Contains(s, "另有待核 · 2 条") {
		t.Errorf("具体核查原因应原样展示、不带等人看前缀，且有前项时保留「另有待核」：%s", s)
	}
	if !strings.Contains(cardJSON(t, concreteCard), `"img_key":"img_imcp-alert-orange"`) {
		t.Error("具体核查原因应配 IconMCP 提示图标")
	}

	// 7. opsRejectForm 状态与 opsAwaiting 统一为纯通知卡（无操作表单）。
	rejectCard := buildReprintCardWithIcons(base, opsRejectForm, icons)
	if forms := cardRootForms(rejectCard); len(forms) != 0 {
		t.Fatalf("opsRejectForm 也不应包含操作表单，实际 %d 个", len(forms))
	}

	// 8. 阻断态：红色卡头 + 选稿理由 + 风险阻断静态红块 + 待核静态灰块 + 校对静态橙块（0 折叠、0 表单）。
	blocked := base
	blocked.RiskLevel = riskcheck.LevelBlock
	blockedCard := buildReprintCardWithIcons(blocked, opsAwaiting, icons)
	blockedRaw := cardJSON(t, blockedCard)
	blockedBody := opsCardBodyText(blockedCard)
	if blockedCard["header"].(map[string]any)["template"] != "red" {
		t.Fatalf("阻断态卡头应为 red，实际 %v", blockedCard["header"])
	}
	if countPanels(blockedCard) != 0 {
		t.Fatalf("阻断态所有信息应直接静态展开（0 折叠），实际 %d 处折叠", countPanels(blockedCard))
	}
	if forms := cardRootForms(blockedCard); len(forms) != 0 {
		t.Fatalf("阻断态不应包含操作表单，实际 %d 个", len(forms))
	}
	if !strings.Contains(blockedRaw, "img_imcp-alert-circle-red") {
		t.Error("阻断态应配红色 IconMCP 图标")
	}
	for _, forbidden := range []string{"判定为阻断级", "需人工处理后再决定", "另有待核"} {
		if strings.Contains(blockedRaw, forbidden) {
			t.Errorf("阻断态不应包含空话或重复前缀 %q", forbidden)
		}
	}
	if !strings.Contains(blockedBody, "**风险阻断**") || !strings.Contains(blockedBody, "未返回具体阻断原因") {
		t.Errorf("无具体阻断项时应明示风险阻断且不造原因：%s", blockedBody)
	}
	if strings.Count(blockedBody, "文中引用的零售商占比未注明统计年份") != 1 || strings.Count(blockedBody, "请核实渠道案例配图及品牌授权") != 1 {
		t.Errorf("普通待核明细应在阻断态只列一次：%s", blockedBody)
	}
	var blockedRiskCol, blockedPendingCol map[string]any
	walkCardNodes(blockedCard["body"], func(m map[string]any) {
		if m["tag"] != "column" {
			return
		}
		switch m["background_style"] {
		case "red-50":
			blockedRiskCol = m
		case "grey-50":
			blockedPendingCol = m
		}
	})
	if blockedRiskCol == nil || strings.Contains(cardJSON(t, blockedRiskCol), "文中引用的零售商占比") {
		t.Fatalf("普通待核不应塞进风险阻断块冒充确定阻断原因：%s", cardJSON(t, blockedRiskCol))
	}
	if blockedPendingCol == nil {
		t.Fatalf("阻断态普通待核应独立静态展示：%s", blockedBody)
	}
	if got := blockedPendingCol["elements"].([]any)[0].(map[string]any)["content"]; got != "**待核事项**　<font color='grey'>2 条</font>" {
		t.Fatalf("阻断态普通待核标题不应带另有，实际 %q", got)
	}

	// 阻断态含真实阻断级条目（含合规族 unverified 阻断）+ 普通待核：阻断项进风险阻断块，普通待核独立静态展开且“另有待核 1 条”，不重复列。
	realBlocked := base
	realBlocked.RiskLevel = riskcheck.LevelBlock
	realBlocked.RiskHeadline = "正文含绝对化功效表述，须核对法规边界"
	realBlocked.RiskItems = []riskcheck.Item{
		{Category: riskcheck.CategoryEfficacy, Level: riskcheck.LevelBlock, Certainty: riskcheck.CertaintyUnverified, Reason: "宣称绝对提升免疫力，涉嫌违反广告法", Evidence: "该饮品能绝对提升消费者免疫力"},
		{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning, Reason: "文中引用的零售商占比未注明统计年份"},
	}
	realBlockedCard := buildReprintCardWithIcons(realBlocked, opsAwaiting, icons)
	realBlockedBody := opsCardBodyText(realBlockedCard)
	if countPanels(realBlockedCard) != 0 ||
		!strings.Contains(realBlockedBody, "**风险阻断**") ||
		!strings.Contains(realBlockedBody, "正文含绝对化功效表述，须核对法规边界") ||
		strings.Count(realBlockedBody, "宣称绝对提升免疫力，涉嫌违反广告法") != 1 ||
		strings.Count(realBlockedBody, "文中引用的零售商占比未注明统计年份") != 1 ||
		!strings.Contains(realBlockedBody, "**另有待核**　<font color='grey'>1 条</font>") ||
		strings.Contains(realBlockedBody, "未返回具体阻断原因") {
		t.Fatalf("真实阻断态应直出阻断项并静态展示普通待核且无重复：%s", realBlockedBody)
	}

	// 阻断态无任何条目和 headline 时不造原因、不隐去阻断。
	emptyBlocked := base
	emptyBlocked.RiskLevel, emptyBlocked.RiskHeadline, emptyBlocked.RiskItems = riskcheck.LevelBlock, "", nil
	emptyBlockedBody := opsCardBodyText(buildReprintCardWithIcons(emptyBlocked, opsAwaiting, icons))
	if !strings.Contains(emptyBlockedBody, "**风险阻断**") || !strings.Contains(emptyBlockedBody, "未返回具体阻断原因") ||
		strings.Contains(emptyBlockedBody, "判定为阻断级") || strings.Contains(emptyBlockedBody, "待核") {
		t.Fatalf("无原因阻断态不应造原因或出空计数：%s", emptyBlockedBody)
	}

	// 检查未完成态：仍为纯通知卡（无表单），保留去排版工具查看入口。
	unchecked := base
	unchecked.RiskLevel = ""
	uncheckedCard := buildReprintCardWithIcons(unchecked, opsAwaiting, icons)
	if len(cardRootForms(uncheckedCard)) != 0 || !strings.Contains(cardJSON(t, uncheckedCard), "去排版工具查看") {
		t.Error("检查未完成态也应保持纯通知卡结构")
	}

	// 无风险无校对无封面态：0 折叠！
	minimal := base
	minimal.ReviewThumbImgKey, minimal.ReviewCoverImgKey = "", ""
	minimal.RiskLevel, minimal.RiskItems, minimal.RiskHeadline = riskcheck.LevelPass, nil, ""
	minimal.ProofreadReminder.Findings = nil
	minimalCard := buildReprintCardWithIcons(minimal, opsAwaiting, icons)
	if countPanels(minimalCard) != 0 {
		t.Fatalf("无风险无校对态应为 0 折叠，实际 %d 处", countPanels(minimalCard))
	}

	if out := os.Getenv("REPRINT_AWAITING_PREVIEW_JSON"); out != "" {
		rich := base
		rich.MachineReviewReason = "来稿公众号是 Gooods好味司，出处是行业观察，请确认能不能转载"
		rich.CrossDuplicate = &siteMatch{Kind: siteMatchSuspect, Link: "https://www.foodtalks.cn/news/62813"}
		rich.RiskHeadline = "有 2 处数字和口径与公开信息对不上"
		rich.RiskItems = []riskcheck.Item{
			{Category: riskcheck.CategoryNumber, Level: riskcheck.LevelWarning, Certainty: riskcheck.CertaintyConfirmed, Reason: "文中写自有品牌占比 38%，与年报披露的 32% 不一致", Evidence: "目前自有品牌销售占比已达到 38%"},
			{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning, Certainty: riskcheck.CertaintyConfirmed, Reason: "消费者复购率提升 2.4 倍缺少调研样本与来源", Evidence: "会员复购率较去年同期提升 2.4 倍"},
			{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning, Reason: "文中引用的零售商占比未注明统计年份"},
			{Category: riskcheck.CategoryRepublication, Level: riskcheck.LevelWarning, Reason: "请核实渠道案例配图及品牌授权"},
		}
		bundle := map[string]any{
			"awaiting":       card,
			"awaiting_plain": plainCard,
			"rich_checks":    buildReprintCardWithIcons(rich, opsAwaiting, icons),
			"no_cover":       minimalCard,
			"blocked":        blockedCard,
		}
		rawBundle, err := json.MarshalIndent(bundle, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(out, append(rawBundle, '\n'), 0644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReprintAwaitingCardCallbackReusesCachedIcons(t *testing.T) {
	t.Setenv("FEISHU_APP_ID", "cli_cached_reprint")
	t.Setenv("FEISHU_APP_SECRET", "sec_cached_reprint")
	t.Setenv("FOODTALKS_AUTO_OPS_CHAT_ID", "oc_ops")

	env := newPublishTestEnv(t)
	env.pipeline.deliverySettings = newPublishDeliverySettingsStore(t.TempDir() + "/delivery.json")
	j := opsExampleReprint(publishStageAwaitingReview)
	j.ReviewDeliveryAppID = "default"
	j.ReviewDeliveryChatIDs = []string{"oc_ops"}
	notifier := env.pipeline.reviewIconNotifierForJob(j)
	if notifier == nil {
		t.Fatal("应解析出审核应用 notifier")
	}
	env.pipeline.reviewCardIconCache.keys = map[string]reviewCardIcons{
		notifier.BaseURL + "|" + notifier.AppID: reviewCardTestIconKeys(t),
	}
	// 回调只读内存缓存，不发起任何网络请求。
	card := env.pipeline.reprintCard(j, opsAwaiting)
	raw := cardJSON(t, card)
	if !strings.Contains(raw, `"img_key":"img_imcp-newspaper-blue"`) || !strings.Contains(raw, `"img_key":"img_imcp-external-link-default"`) {
		t.Fatalf("回调刷新应复用缓存中的 IconMCP 图标：%s", raw)
	}
}

// TestReprintTwoRowApproveAndRejectFeedbackIsolation 验证底部双行常显表单的真实后端闭环：
// 1. 发布行填写发布理由：先在 awaiting_review 状态以 opinion=right 送达资讯订阅（不发 other），再受理发布；
// 2. 发布行留空或仅空白：不发 site-feedback（绝不自动投票）；
// 3. 发布行超 300 字或权限/版本/阶段不合：拒收，不发布也不发反馈；
// 4. 资讯订阅故障（503）不阻塞发布，但在 toast 明确暴露发布理由未保存；
// 5. 阻断态强制发布附带发布理由：同样按 opinion=right 送达并受理强制发布；
// 6. 不发行填写具体原因：走 reject_note 落盘，绝不重复调用 site-feedback，且无视无关字段；
// 7. 不发行填无效词：回错且保留原卡（不清空编辑输入）。
func TestReprintTwoRowApproveAndRejectFeedbackIsolation(t *testing.T) {
	setup := func(t *testing.T, level string) (*publishTestEnv, *fakeSiteFeedback, publishJob) {
		t.Helper()
		opsEnv(t)
		t.Setenv(foodTalksAutoOpsChatEnv, "oc_flash_test")
		t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer")
		feed := newFakeSiteFeedback(t)
		delays := siteFeedbackRetryDelays
		siteFeedbackRetryDelays = []time.Duration{5 * time.Millisecond}
		t.Cleanup(func() { siteFeedbackRetryDelays = delays })

		e := opsReprintEnv(t, level)
		e.ft.forbidPublish = false
		j := opsSubmitReprint(t, e)
		t.Setenv(publishSyncServiceTokenEnv, feedbackTestSecret)
		t.Setenv("FOODTALKS_FEED_BASE_URL", feed.srv.URL)
		j, _, err := e.store.UpdateIf(j.ID, func(publishJob) bool { return true }, func(cur *publishJob) {
			cur.ReviewDeliveryChatIDs = []string{"oc_flash_test"}
		})
		if err != nil {
			t.Fatal(err)
		}
		return e, feed, j
	}

	click := func(p *publishPipeline, j publishJob, action, eventID string, form map[string]any) reviewCardOutcome {
		v, _ := json.Marshal(map[string]any{"action": action, "job_id": j.ID, "review_version": publishReviewCardVersion(j)})
		return p.routeCardAction(t.Context(), cardEvent{
			actor: "ou_reviewer", chat: "oc_flash_test", value: v, form: form, eventID: eventID,
		})
	}

	t.Run("发布行填理由先以right送达再受理发布", func(t *testing.T) {
		e, feed, j := setup(t, riskcheck.LevelPass)
		var stageWhenFeedbackHit string
		feed.reply = func(_ int, h feedbackHit, w http.ResponseWriter, _ *http.Request) {
			cur, _ := e.store.ByID(j.ID)
			stageWhenFeedbackHit = cur.Stage
			feed.save(h)
			w.WriteHeader(http.StatusNoContent)
		}
		out := click(e.pipeline, j, feishuCardActionApprove, "evt-approve-with-note", map[string]any{
			reprintApproveNoteField(j.ID): "  渠道转型案例扎实，数据完整  ",
		})
		if out.toastType != "success" || !strings.Contains(out.toastContent, "发布理由已保存") {
			t.Fatalf("应提示发布受理并保存理由：%+v", out)
		}
		if stageWhenFeedbackHit != publishStageAwaitingReview {
			t.Fatalf("送出选稿反馈时任务必须仍在 awaiting_review（避免 409 冲突），实际 %q", stageWhenFeedbackHit)
		}
		if feed.count() != 1 {
			t.Fatalf("应发送 1 次选稿反馈，实际 %d", feed.count())
		}
		got := feed.last().body
		if got["action"] != siteFeedbackActionOpinion || got["line"] != opsReprint || got["opinion"] != "right" || got["note"] != "渠道转型案例扎实，数据完整" || got["site"] != "production" {
			t.Fatalf("发布理由必须按正面 right 上报（不可发 other）：%v", got)
		}
		cur := mustJob(t, e, j.ID)
		if cur.Stage == publishStageAwaitingReview || cur.ReviewAction != publishReviewApprove {
			t.Fatalf("任务应已进入发布流程：%s %s", cur.Stage, cur.ReviewAction)
		}
	})

	t.Run("发布行留空不自动投票", func(t *testing.T) {
		e, feed, j := setup(t, riskcheck.LevelPass)
		out := click(e.pipeline, j, feishuCardActionApprove, "evt-approve-blank", map[string]any{
			reprintApproveNoteField(j.ID): "   \t ",
		})
		if out.toastType != "success" || strings.Contains(out.toastContent, "发布理由") {
			t.Fatalf("留空不应提示发布理由：%+v", out)
		}
		if feed.count() != 0 {
			t.Fatalf("留空绝不能自动投票，实际发了 %d 次请求", feed.count())
		}
		if cur := mustJob(t, e, j.ID); cur.ReviewAction != publishReviewApprove {
			t.Fatalf("留空应照常受理发布：%s", cur.Stage)
		}
	})

	t.Run("发布理由超300字拦截且不发布不发反馈", func(t *testing.T) {
		e, feed, j := setup(t, riskcheck.LevelPass)
		out := click(e.pipeline, j, feishuCardActionApprove, "evt-approve-long", map[string]any{
			reprintApproveNoteField(j.ID): strings.Repeat("赞", 301),
		})
		if out.toastType != "error" || !strings.Contains(out.toastContent, "300 字") || out.card != nil {
			t.Fatalf("超长发布理由应拦截且不清空卡片：%+v", out)
		}
		if feed.count() != 0 || mustJob(t, e, j.ID).Stage != publishStageAwaitingReview {
			t.Fatalf("超长理由不应发布或发反馈：hits=%d stage=%s", feed.count(), mustJob(t, e, j.ID).Stage)
		}
	})

	t.Run("反馈接口故障不阻断发布但错误可见", func(t *testing.T) {
		e, feed, j := setup(t, riskcheck.LevelPass)
		feed.reply = func(_ int, _ feedbackHit, w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		out := click(e.pipeline, j, feishuCardActionApprove, "evt-approve-503", map[string]any{
			reprintApproveNoteField(j.ID): "有独家门店数据",
		})
		if out.toastType != "success" || !strings.Contains(out.toastContent, "正在发布") || !strings.Contains(out.toastContent, "发布理由未保存") {
			t.Fatalf("反馈失败应明示未保存且照常受理发布：%+v", out)
		}
		if mustJob(t, e, j.ID).ReviewAction != publishReviewApprove {
			t.Fatal("反馈接口 503 不应阻塞正式发布")
		}
	})

	t.Run("阻断态强制发布附理由按right送达且普通approve不误发反馈", func(t *testing.T) {
		e, feed, j := setup(t, riskcheck.LevelBlock)
		// 普通 approve 应被阻断拦截，绝不发反馈。
		blockedOut := click(e.pipeline, j, feishuCardActionApprove, "evt-block-normal", map[string]any{
			reprintApproveNoteField(j.ID): "试一下普通发布",
		})
		if blockedOut.toastType != "error" || feed.count() != 0 || mustJob(t, e, j.ID).Stage != publishStageAwaitingReview {
			t.Fatalf("阻断态普通发布被拒时绝不能发反馈：%+v hits=%d", blockedOut, feed.count())
		}
		// 强制发布带理由：先送 right 再强制发布。
		forceOut := click(e.pipeline, j, feishuCardActionForceApprove, "evt-block-force", map[string]any{
			reprintApproveNoteField(j.ID): "已核实原文合规表述，可放行",
		})
		if forceOut.toastType != "success" || !strings.Contains(forceOut.toastContent, "强制发布") || !strings.Contains(forceOut.toastContent, "发布理由已保存") {
			t.Fatalf("强制发布带理由结果不对：%+v", forceOut)
		}
		if feed.count() != 1 || feed.last().body["opinion"] != "right" || feed.last().body["note"] != "已核实原文合规表述，可放行" {
			t.Fatalf("强制发布反馈内容不对：hits=%d body=%v", feed.count(), feed.last().body)
		}
	})

	t.Run("不发行只走reject_note且不重复投票", func(t *testing.T) {
		e, feed, j := setup(t, riskcheck.LevelWarning)
		// 无效不发词：报错、不刷卡（保留输入）、不改状态、不发反馈。
		bad := click(e.pipeline, j, feishuCardActionReject, "evt-reject-bad", map[string]any{
			reprintNoteField(j.ID): "不合适",
		})
		if bad.toastType != "error" || bad.card != nil || mustJob(t, e, j.ID).Stage != publishStageAwaitingReview || feed.count() != 0 {
			t.Fatalf("无效不发词应保留原卡不改状态：%+v hits=%d", bad, feed.count())
		}
		// 合法不发理由：即使表单意外带了其他键也互不混用，只落 RejectNote 且不调 site-feedback。
		ok := click(e.pipeline, j, feishuCardActionReject, "evt-reject-ok", map[string]any{
			reprintNoteField(j.ID):        "全文均为渠道软文广告，无客观数据",
			reprintApproveNoteField(j.ID): "这条发布理由不应被混用",
		})
		cur := mustJob(t, e, j.ID)
		if ok.toastType != "success" || cur.Stage != publishStageRejected || cur.RejectNote != "全文均为渠道软文广告，无客观数据" || feed.count() != 0 {
			t.Fatalf("不发行结果不对：%+v stage=%s note=%q hits=%d", ok, cur.Stage, cur.RejectNote, feed.count())
		}
	})
}

// TestReprintAwaitingIconContrast 守护待审转载卡 IconMCP 自定义位图在浅色与深色背景下的
// WCAG 对比度（默认描边按钮图标在 #ffffff 与深色按钮底 #2e3035 上均须 >= 3.0）。
func TestReprintAwaitingIconContrast(t *testing.T) {
	relLum := func(c color.RGBA) float64 {
		lin := func(v uint8) float64 {
			x := float64(v) / 255.0
			if x <= 0.04045 {
				return x / 12.92
			}
			return math.Pow((x+0.055)/1.055, 2.4)
		}
		return 0.2126*lin(c.R) + 0.7152*lin(c.G) + 0.0722*lin(c.B)
	}
	contrast := func(a, b color.RGBA) float64 {
		l1, l2 := relLum(a), relLum(b)
		if l1 < l2 {
			l1, l2 = l2, l1
		}
		return (l1 + 0.05) / (l2 + 0.05)
	}
	dominantStroke := func(t *testing.T, name string) color.RGBA {
		t.Helper()
		raw, err := reviewCardIconFS.ReadFile("cardicons/" + name)
		if err != nil {
			t.Fatalf("读取 %s 失败: %v", name, err)
		}
		img, err := png.Decode(bytes.NewReader(raw))
		if err != nil {
			t.Fatalf("解码 %s 失败: %v", name, err)
		}
		counts := map[color.RGBA]int{}
		b := img.Bounds()
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				c := color.RGBAModel.Convert(img.At(x, y)).(color.RGBA)
				if c.A >= 200 {
					counts[color.RGBA{R: c.R, G: c.G, B: c.B, A: 255}]++
				}
			}
		}
		var top color.RGBA
		best := 0
		for c, n := range counts {
			if n > best {
				top, best = c, n
			}
		}
		if best == 0 {
			t.Fatalf("%s 未找到有效不透明笔画像素", name)
		}
		return top
	}
	lightBtn := color.RGBA{R: 0xff, G: 0xff, B: 0xff, A: 255}
	darkBtn := color.RGBA{R: 0x2e, G: 0x30, B: 0x35, A: 255}
	darkCard := color.RGBA{R: 0x26, G: 0x28, B: 0x2c, A: 255}
	lightWathet := color.RGBA{R: 0xe7, G: 0xf8, B: 0xfe, A: 255}
	darkWathet := color.RGBA{R: 0x15, G: 0x28, B: 0x30, A: 255}
	lightGrey := color.RGBA{R: 0xf5, G: 0xf6, B: 0xf7, A: 255}
	lightOrange := color.RGBA{R: 0xff, G: 0xf7, B: 0xe8, A: 255}
	darkOrange := color.RGBA{R: 0x3e, G: 0x33, B: 0x27, A: 255}
	lightRed := color.RGBA{R: 0xfd, G: 0xec, B: 0xee, A: 255}
	darkRed := color.RGBA{R: 0x3b, G: 0x20, B: 0x22, A: 255}

	checks := []struct {
		file string
		bgs  []color.RGBA
	}{
		{"imcp-eye-default.png", []color.RGBA{lightBtn, darkBtn}},
		{"imcp-external-link-default.png", []color.RGBA{lightBtn, darkBtn}},
		{"imcp-x-circle-default.png", []color.RGBA{lightBtn, darkBtn}},
		{"imcp-book-open-muted.png", []color.RGBA{lightBtn, darkCard}},
		{"imcp-info-muted.png", []color.RGBA{lightBtn, lightGrey, darkCard, darkBtn}},
		{"imcp-chevron-down-muted.png", []color.RGBA{lightBtn, lightGrey, lightOrange, lightRed, darkCard, darkBtn, darkOrange, darkRed}},
		{"imcp-newspaper-blue.png", []color.RGBA{lightWathet, darkWathet, lightBtn, darkCard}},
		{"imcp-send-danger.png", []color.RGBA{lightBtn, darkBtn}},
		{"imcp-alert-circle-red.png", []color.RGBA{lightBtn, darkCard, lightRed, darkRed}},
		{"imcp-alert-orange.png", []color.RGBA{lightBtn, darkCard, lightOrange, darkOrange}},
		{"imcp-edit-orange.png", []color.RGBA{lightBtn, darkCard, lightOrange, darkOrange}},
	}
	for _, tc := range checks {
		fg := dominantStroke(t, tc.file)
		for _, bg := range tc.bgs {
			if ratio := contrast(fg, bg); ratio < 3.0 {
				t.Errorf("%s (#%02x%02x%02x) 对背景 #%02x%02x%02x 对比度仅 %.2f，须 >= 3.0",
					tc.file, fg.R, fg.G, fg.B, bg.R, bg.G, bg.B, ratio)
			}
		}
	}
}

func TestReprintIntakeSelectionBasisAndFallback(t *testing.T) {
	// 1. sanitizeSelectionBasis 清洗控制字符、折叠空白并截断到 140 字。
	rawBasis := "  高活菌新品\x00\n\t突破行业瓶颈；" + strings.Repeat("据", 160)
	cleaned := sanitizeSelectionBasis(rawBasis)
	if len([]rune(cleaned)) != selectionBasisMaxRunes || strings.ContainsAny(cleaned, "\x00\n\t") {
		t.Fatalf("selection_basis 清洗或截断不对：len=%d val=%q", len([]rune(cleaned)), cleaned)
	}

	// 2. site-sync 接收 auto_reprint 的 selection_basis；仍严格拒绝正文旁路字段。
	opsEnv(t)
	t.Setenv("PUBLISH_SYNC_SERVICE_TOKEN", "sync-basis-secret")
	env := opsReprintEnv(t, riskcheck.LevelPass)
	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, nil)

	postSync := func(payload map[string]any) *httptest.ResponseRecorder {
		body, _ := json.Marshal(payload)
		req := httptest.NewRequest(http.MethodPost, "/api/publish/site-sync", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set(publishSyncServiceHeader, "sync-basis-secret")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		return rec
	}

	// 正文旁路仍返回 400。
	bypassResp := postSync(map[string]any{
		"url":                "https://mp.weixin.qq.com/s/reprint-basis-bypass",
		"flow":               publishFlowAutoReprint,
		"selection_basis":    "行业头部品牌新品",
		"title":              "不许传标题",
		"content_kind":       "article",
		"classification":     "ordinary_confirmed",
		"classifier_version": "v1",
	})
	if bypassResp.Code != http.StatusBadRequest {
		t.Fatalf("带 title 旁路字段应返回 400，实际 %d: %s", bypassResp.Code, bypassResp.Body.String())
	}

	// 正常自动转载携带 selection_basis。
	okResp := postSync(map[string]any{
		"url":                "https://mp.weixin.qq.com/s?__biz=MzA5TEST01==&mid=2650000101&idx=1&sn=basisok01",
		"flow":               publishFlowAutoReprint,
		"selection_basis":    "  细分赛道头部新品首发，实测数据完整  ",
		"content_kind":       "article",
		"classification":     "ordinary_confirmed",
		"classifier_version": "v1",
	})
	if okResp.Code != http.StatusCreated && okResp.Code != http.StatusOK {
		t.Fatalf("auto_reprint site-sync 应成功，实际 %d: %s", okResp.Code, okResp.Body.String())
	}
	var got struct {
		Job struct {
			ID int64 `json:"id"`
		} `json:"job"`
	}
	if err := json.NewDecoder(okResp.Body).Decode(&got); err != nil || got.Job.ID <= 0 {
		t.Fatalf("响应解析失败：%v", err)
	}
	saved, err := env.store.ByID(got.Job.ID)
	if err != nil || saved.SelectionBasis != "细分赛道头部新品首发，实测数据完整" {
		t.Fatalf("SelectionBasis 未落库：got=%q err=%v", saved.SelectionBasis, err)
	}

	// 非自动转载忽略 selection_basis。
	plainResp := postSync(map[string]any{
		"url":                "https://mp.weixin.qq.com/s?__biz=MzA5TEST02==&mid=2650000102&idx=1&sn=plainok02",
		"selection_basis":    "不应存进普通稿",
		"content_kind":       "article",
		"classification":     "ordinary_confirmed",
		"classifier_version": "v1",
	})
	if plainResp.Code != http.StatusCreated && plainResp.Code != http.StatusOK {
		t.Fatalf("普通稿 site-sync 应成功，实际 %d: %s", plainResp.Code, plainResp.Body.String())
	}
	var plainGot struct {
		Job struct {
			ID int64 `json:"id"`
		} `json:"job"`
	}
	_ = json.NewDecoder(plainResp.Body).Decode(&plainGot)
	plainJob, _ := env.store.ByID(plainGot.Job.ID)
	if plainJob.SelectionBasis != "" {
		t.Fatalf("非自动转载不应存储 SelectionBasis，实际 %q", plainJob.SelectionBasis)
	}

	// 3. SelectionBasis 为空时，hydrateReprintSelectionBasis 静默兜底走一次 ops_basis 并缓存。
	feed := newFakeSiteFeedback(t)
	t.Setenv("FOODTALKS_FEED_BASE_URL", feed.srv.URL)
	t.Setenv("PUBLISH_SYNC_SERVICE_TOKEN", feedbackTestSecret)
	feed.reply = func(_ int, _ feedbackHit, w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"basis":"来自资讯订阅兜底的选稿依据"}`))
	}
	emptyBasisJob, _, err := env.store.createSeeded("reprint-basis-fallback", "https://mp.weixin.qq.com/s/reprint-basis-fallback", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.Stage = publishStageAwaitingReview
		j.AutoIntake = true
		j.Title = "兜底选稿理由测试"
		j.ReviewEnteredAt = "2026-12-21T10:00:00Z"
		j.RiskLevel = riskcheck.LevelPass
	})
	if err != nil {
		t.Fatal(err)
	}
	hydrated := env.pipeline.hydrateReprintSelectionBasis(t.Context(), emptyBasisJob)
	if hydrated.SelectionBasis != "来自资讯订阅兜底的选稿依据" {
		t.Fatalf("ops_basis 兜底失败：got=%q", hydrated.SelectionBasis)
	}
	card := buildReprintCard(hydrated, opsAwaiting)
	if !strings.Contains(opsCardBodyText(card), "来自资讯订阅兜底的选稿依据") {
		t.Fatalf("待审卡应直出兜底拿到的选稿理由：%s", opsCardBodyText(card))
	}
}
