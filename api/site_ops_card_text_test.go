package main

import (
	"fmt"
	"strings"
	"testing"
)

// 只看卡上能读到的文字，避免把回调、字段名或链接外的其他数据误当成卡面。
func opsCardBodyText(card map[string]any) string {
	var parts []string
	walkCardNodes(card["body"], func(m map[string]any) {
		if s, ok := m["content"].(string); ok {
			parts = append(parts, s)
		}
	})
	return strings.Join(parts, "\n")
}

func TestOpsCardTextKeepsManuscriptAndReview(t *testing.T) {
	const title = "元气森林拿下无糖茶 #1，东方树叶紧随其后"
	const summary = "蒙牛今年任务 300 亿元，较去年上调一成"
	const flashTitle = "雀巢完成年度减碳任务2025 目标"
	const source = "OM_ZERO"
	const body = "＃3 农夫山泉  https://www.foodtalks.cn/news/56789"
	const note = "排名 #2 还是排名 #3，请问 OM_ZERO。"
	const headline = "需要核对 #1 和 OM_ZERO"
	const evidence = "证据是任务 300 亿元，排名 #2"
	const reason = "理由是 OM_ZERO 排名 #3"
	check := func(card map[string]any, want ...string) {
		t.Helper()
		s := opsCardBodyText(card)
		for _, w := range want {
			if !strings.Contains(s, w) {
				t.Errorf("卡上原话缺失或变了 %q", w)
			}
		}
	}
	checkSummary := func(card map[string]any, want string) {
		t.Helper()
		got := card["config"].(map[string]any)["summary"].(map[string]any)["content"]
		if got != want {
			t.Errorf("消息摘要 %v，应为 %q", got, want)
		}
	}
	risk := cardGoldenRisk()
	risk.Headline = headline
	risk.Items[0].Reason, risk.Items[0].Evidence = reason, evidence
	risk.Items[4].Reason, risk.Items[4].Evidence = "", "折叠证据 "+body
	j := opsExampleReprint(publishStageAwaitingReview)
	j.Title, j.Summary, j.SourceName = title, summary, source
	j.RiskLevel, j.RiskHeadline, j.RiskItems = risk.Level, risk.Headline, risk.Items
	j.ProofreadReminder.Findings = []publishProofreadFinding{{Wrong: "排名 #2", Correct: "排名 #3", Evidence: "原句出处 " + body}}
	card := buildReprintCard(j, opsAwaiting)
	check(card, title, summary, source, headline, reason, evidence, "折叠证据 "+body, "原句出处 "+body, "排名 #2</font> → **排名 #3**")
	checkSummary(card, "待审转载："+title)
	check(card, "\n"+source+"\n")
	j.machineReview, j.AutoIntake = machineReview{reviewHold, "来稿公众号是 OM_ZERO，原文写任务 300 亿元"}, true
	check(buildReprintCard(j, opsAwaiting), "等人看："+j.MachineReviewReason)
	j.Stage, j.RejectNote = publishStageRejected, note
	check(buildReviewCardForCurrentState(j), note)
	j = opsExampleReprint(publishStageFailed)
	j.Error = "FoodTalks 退回：" + note
	check(buildReviewCardForCurrentState(j), "官网没收下："+note)
	j = opsExampleReprint(publishStagePublished)
	j.SourceResyncState, j.SourceResyncError = publishSourceResyncFailed, "FoodTalks 退回："+body
	check(buildReviewCardForCurrentState(j), "FoodTalks 退回："+body)
	f := opsExampleFlash(flashStageAwaitingReview)
	f.Draft.Title, f.Draft.Source.Name, f.Draft.Body = flashTitle, source, []string{body}
	f.Draft.Hints = []string{"要核实 " + note}
	f.Checks.Unsupported, f.Checks.Avoid = []string{"「原话 #1」：" + summary}, []string{"「产品 OM_ZERO」（规范的改法：排名 #3）"}
	f.Checks.Risk = risk
	card = buildFlashCard(f, opsExampleNow(), f.siteName())
	check(card, flashTitle, body, source, "要核实 "+note, "原话 #1", summary, "产品 OM_ZERO", "排名 #3", headline, reason, "折叠证据 "+body)
	checkSummary(card, "待审快讯："+flashTitle)
	check(card, source+"　2026-12-17")
	f.Checks.Unsupported = []string{"「「排名 #2」」：正文提到 OM_ZERO"}
	check(buildFlashCard(f, opsExampleNow(), f.siteName()), "「排名 #2」", "正文提到 OM_ZERO")
	f.Stage, f.SkipReason = flashStageSkipped, "模型认为 "+summary
	check(buildFlashCard(f, opsExampleNow(), f.siteName()), f.SkipReason)
	f.Stage, f.Error = flashStageFailed, "FoodTalks 退回："+note
	check(buildFlashCard(f, opsExampleNow(), f.siteName()), f.Error)
}

func TestOpsCardGeneratedDuplicates(t *testing.T) {
	p := newReprintTestEnv(t).pipeline
	fp := newFlashTestEnv(t)
	cp := newContribTestEnvOn(t, contribLineProd)
	p.flash, p.contrib = fp.p, contribLines{cp.p}
	news := opsExampleReprint(publishStageAwaitingReview)
	news.ID, news.Title = 453701, "资讯原题"
	flash := opsExampleFlash(flashStageAwaitingReview)
	flash.ID, flash.Draft.Title = 453702, "快讯原题"
	entry := cardGoldenContrib(contribStageAwaitingReview)
	entry.ID, entry.Content.Title = 453703, "投稿原题"
	if err := p.store.WriteLocked(publishJobDocument{Jobs: []publishJob{news}}); err != nil {
		t.Fatal(err)
	}
	if err := fp.p.store.WriteLocked(flashJobDocument{Jobs: []flashJob{flash}}); err != nil {
		t.Fatal(err)
	}
	if err := cp.p.store.WriteLocked(contribJobDocument{Jobs: []contribJob{entry}}); err != nil {
		t.Fatal(err)
	}
	q := siteCandidate{}
	q.addSource(flash.Draft.Source.URL)
	for _, tc := range []struct {
		q             siteCandidate
		id            int64
		line, message string
	}{
		{siteCandidate{title: news.Title}, news.ID, "资讯", "还有一篇待发资讯用了相同标题"},
		{q, flash.ID, "快讯", "还有一条待发快讯用了同一篇原文"},
		{siteCandidate{title: entry.Content.Title}, entry.ID, "投稿", "还有一篇待发投稿用了相同标题"},
	} {
		t.Run(tc.line, func(t *testing.T) {
			var matches reprintMatches
			if err := p.matchPendingOps(tc.q, 999999, &matches); err != nil {
				t.Fatal(err)
			}
			m := matches.best
			if m.Link != fmt.Sprintf("待发%s任务 #%d", tc.line, tc.id) {
				t.Fatalf("待发原话不符 %+v", m)
			}
			reason := m.reason()
			j := opsExampleReprint(publishStageAwaitingReview)
			j.CrossDuplicate, j.AutoIntake = &m, true
			j.machineReview = machineReview{reviewHold, reason}
			f := opsExampleFlash(flashStageAwaitingReview)
			f.machineReview = j.machineReview
			check := func(card map[string]any, want string) {
				t.Helper()
				s := opsCardBodyText(card)
				if strings.Contains(s, itoa(tc.id)) || strings.Count(s, m.Kind.label()) != 1 || !strings.Contains("\n"+s+"\n", "\n"+want+"\n") {
					t.Errorf("须只说一次 %q，实际为 %s", want, s)
				}
			}
			want := tc.message + "，请核实后再决定。"
			check(buildReviewCardForCurrentState(j), want)
			check(buildFlashCard(f, opsExampleNow(), f.siteName()), want)
			f.Stage, f.SkipReason, f.DuplicateOf = flashStageSkipped, reason, m.Link
			check(buildFlashCard(f, opsExampleNow(), f.siteName()), "不写："+tc.message+"。")
			if m.reason() != reason || j.MachineReviewReason != reason || f.SkipReason != reason {
				t.Fatal("出卡改动了原始原因")
			}
		})
	}
	// 跑真正的同事件判断，不能修改保存在任务里的带号原因。
	first, second := flashTestSource("first"), flashTestSource("second")
	first.Event.ID, second.Event.ID = "同一事件", "同一事件"
	fp.src["second"] = second
	flash.EventID = first.Event.ID
	next := flashJob{ID: 453704, Stage: flashStageWriting, ArticleID: "second", FoodTalksSite: flash.FoodTalksSite}
	if err := fp.p.store.WriteLocked(flashJobDocument{Jobs: []flashJob{flash, next}}); err != nil {
		t.Fatal(err)
	}
	if err := fp.p.stepWrite(next); err != nil {
		t.Fatal(err)
	}
	got, err := fp.p.store.ByID(next.ID)
	if err != nil || got.SkipReason != "同一件事已经有快讯任务 #453702" {
		t.Fatalf("原始跳过原因 %q %v", got.SkipReason, err)
	}
	s := opsCardBodyText(fp.p.card(got))
	if strings.Contains(s, "453702") || !strings.Contains(s, "不写：同一件事已经有一条快讯在处理。") {
		t.Error(s)
	}
}

func TestOpsCardPublishedDuplicateAndIndependentHold(t *testing.T) {
	for _, tc := range []struct {
		flash bool
		kind  siteMatchKind
		want  string
	}{
		{true, siteMatchSameEvent, "还有一条已发布的快讯报道了同一事件，请核实后再决定。"},
		{false, siteMatchSameBody, "还有一篇已发布的资讯用了相同正文，请核实后再决定。"},
		{false, siteMatchSuspect, "这篇稿件与一篇已发布的资讯正文相似，须人工复核。"},
		{true, siteMatchSupplement, "还有一条已发布的快讯，系统判断为同事件，须人工核实是否有实质增量。"},
	} {
		m := siteMatch{Kind: tc.kind, Link: siteRef{Flash: tc.flash, ID: 453709}.opsLink()}
		j := opsExampleReprint(publishStageAwaitingReview)
		j.AutoIntake, j.CrossDuplicate = true, &m
		j.machineReview = machineReview{reviewHold, "还要确认 OM_ZERO 的授权"}
		s := opsCardBodyText(buildReviewCardForCurrentState(j))
		want := tc.want + "　[查看原稿](" + m.Link + ")"
		if !strings.Contains(s, "等人看："+j.MachineReviewReason) || !strings.Contains(s, want) || strings.Count(s, "453709") != 1 {
			t.Errorf("应同时保留其他原因和复核提示 %q", want)
		}
		f := opsExampleFlash(flashStageAwaitingReview)
		f.machineReview = machineReview{reviewHold, m.reason()}
		if !strings.Contains(opsCardBodyText(buildFlashCard(f, opsExampleNow(), f.siteName())), want) {
			t.Errorf("快讯复核提示应为 %q", want)
		}
	}
}

func TestOpsCardGeneratedReadErrors(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"建好了 453702，读回没成：连接超时", "快讯已创建，未能读回确认：连接超时"},
		{"FoodTalks 快讯 453702 读回不是公开状态（发布 0、下架 1）", "官网读回的快讯还没有公开，请核对发布和下架状态。"},
		{"FoodTalks 查重没完成：资讯 453701 读回编号不符", "FoodTalks 查重没完成：官网返回的资讯与待核对的稿件不符。"},
		{"FoodTalks 查重没完成：快讯 453702 读回编号不符", "FoodTalks 查重没完成：官网返回的快讯与待核对的稿件不符。"},
		{"快讯任务 #453702 不存在", "找不到这条快讯任务。"},
		{"FoodTalks 接口不可达（PUT /news/admin/short/news/banned）: Put \"https://example.invalid/news/admin/short/news/banned?bannedStatus=1&id=453702\": 连接失败", "无法连接官网。"},
		{"建好了 453702，读回没成：FoodTalks 快讯 453702 的详情响应超过 2 MiB：读取中断", "快讯已创建，未能读回确认：官网返回的快讯详情过大，未能读回。"},
	} {
		f := opsExampleFlash(flashStageFailed)
		f.FlashID, f.Error = 453702, tc.raw
		s := opsCardBodyText(buildFlashCard(f, opsExampleNow(), f.siteName()))
		if !strings.Contains(s, tc.want) || strings.Contains(s, "45370") {
			t.Errorf("%q 应显示 %q", tc.raw, tc.want)
		}
	}
	j := opsExampleReprint(publishStagePublished)
	j.SourceResyncState = publishSourceResyncFailed
	j.SourceResyncError = "更新前读取 FoodTalks 现稿失败，未覆盖: FoodTalks 接口不可达（GET /news/admin/news/453701）: 连接失败"
	s := opsCardBodyText(buildReviewCardForCurrentState(j))
	if !strings.Contains(s, "更新前读取 FoodTalks 现稿失败，未覆盖：无法连接官网。") || strings.Contains(s, "453701") {
		t.Error("更新报错应保留原因，不展示请求路径")
	}
}

func TestOpsCardConfirmationSpacing(t *testing.T) {
	j := opsExampleReprint(publishStagePublished)
	for _, automatic := range []bool{false, true} {
		j.AutoPublished = automatic
		if automatic {
			j.UnpublishWindowHours = autoReprintUnpublishHours
		}
		s := opsCardBodyText(renderReprintCard(j, opsCardPublished, opsExampleNow(), ""))
		for _, want := range []string{"文章会从 FoodTalks 正式站前台下线", "用公众号最新正文更新 FoodTalks 正式站上的这篇文章"} {
			if !strings.Contains(s, want) {
				t.Errorf("缺少 %q", want)
			}
		}
	}
	j.Flow, j.AutoPublished, j.UnpublishWindowHours = "", false, defaultPublishUnpublishWindowHours
	button, _ := reviewBatchActionButtonAt(j, opsExampleNow())
	if !strings.Contains(cardJSON(t, button), "文章会从 FoodTalks 前台下线") {
		t.Fatal("普通文章中英文之间的空格应保留")
	}
}

func TestOpsCardMissingNames(t *testing.T) {
	for stage, want := range map[string]string{
		publishStagePublicizing: "正在发到 FoodTalks", publishStagePublished: "2026-12-17 17:02 已发布，8 小时内可下线", publishStageRejected: "2026-12-17 17:04 已不发",
		publishStageOffline: "2026-12-17 17:18 已下线", publishStageUnpublishing: "正在下线", publishStageRepublishing: "正在重新发布到 FoodTalks", publishStageFailed: "2026-12-17 17:03 已提交发布请求",
	} {
		j := opsExampleReprint(stage)
		j.ReviewedByName = ""
		s := opsCardBodyText(renderReprintCard(j, j.reprintCardState(), opsExampleNow(), ""))
		if strings.Contains(s, "点了") || strings.Contains(s, "选了") || !strings.Contains(s, want) {
			t.Errorf("转载 %s 应显示 %q", stage, want)
		}
	}
	for stage, want := range map[string]string{
		flashStagePublishing: "正在发到 FoodTalks", flashStagePublished: "2026-12-17 17:02 已发布，8 小时内可下线", flashStageRejected: "2026-12-17 17:04 已不发",
		flashStageOffline: "2026-12-17 17:18 已下线", flashStageUnpublishing: "正在下线", flashStageFailed: "2026-12-17 17:03 已提交发布请求",
	} {
		f := opsExampleFlash(stage)
		s := opsCardBodyText(buildFlashCard(f, opsExampleNow(), f.siteName()))
		if strings.Contains(s, "点了") || strings.Contains(s, "选了") || !strings.Contains(s, want) {
			t.Errorf("快讯 %s 应显示 %q", stage, want)
		}
	}
	for _, sample := range opsExamplesWithNames(t, false) {
		walkCardNodes(sample.card["body"], func(m map[string]any) {
			if s, ok := m["content"].(string); ok && (strings.HasPrefix(s, " ") || strings.Contains(s, "点了") || strings.Contains(s, "选了不发")) {
				t.Errorf("%s 缺姓名时应换成完整说明 %q", sample.file, s)
			}
		})
	}
}

// 即使后续规则不再提供重新发布按钮，也要能只显示下线说明。
func TestOpsCardMissingRepublishButton(t *testing.T) {
	j := opsExampleReprint(publishStageOffline)
	j.Stage = publishStageRejected
	rows := appendReprintStatus(nil, j, opsOffline, opsExampleNow(), "")
	if len(rows) != 1 || !strings.Contains(fmt.Sprint(rows[0]), "已下线") || strings.Contains(fmt.Sprint(rows[0]), "button") {
		t.Fatalf("应只保留下线说明 %v", rows)
	}
}
