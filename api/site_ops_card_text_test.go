package main

import (
	"fmt"
	"html"
	"slices"
	"strings"
	"testing"
)

// 只看卡上能读到的文字，避免把回调、字段名或链接外的其他数据误当成卡面。
func opsCardBodyText(card map[string]any) string {
	var parts []string
	walkCardNodes(card["body"], func(m map[string]any) {
		if s, ok := m["content"].(string); ok {
			parts = append(parts, opsDecodedText(m["tag"], s))
		}
	})
	return strings.Join(parts, "\n")
}

// 飞书只在这两种富文本节点里解一层实体。稿件自己写的 &lt; 解码后仍应是 &lt;。
func opsDecodedText(tag any, text string) string {
	if tag == "markdown" || tag == "lark_md" {
		return html.UnescapeString(text)
	}
	return text
}

func TestOpsCardNumericEntities(t *testing.T) {
	const encoded = "独家 | 可口可乐&#42;新品&#42;&#91;首发&#93; R&#38;D &#60;b&#62;尖&#60;/b&#62; a&#95;b&#95;c &#126;&#126;波&#126;&#126; &#58;DONE&#58; C&#58;&#92;path &#38;lt; &#96;码&#96; &#92;&#42; (US) $5 A+B !"
	// 从实际节点取出模板前后缀之间的外部文字，分别检查出卡源码和解码后的全文。
	check := func(card map[string]any, tag, before, after string) {
		t.Helper()
		var fragments []string
		walkCardNodes(card["body"], func(m map[string]any) {
			s, ok := m["content"].(string)
			if !ok || m["tag"] != tag {
				return
			}
			_, field, ok := strings.Cut(s, before)
			if !ok {
				return
			}
			if after != "" {
				field, _, ok = strings.Cut(field, after)
			}
			if ok {
				fragments = append(fragments, field)
			}
		})
		if !slices.Contains(fragments, encoded) {
			t.Errorf("%s %q 的转义不符，实际 %q", tag, before, fragments)
		}
		if !slices.ContainsFunc(fragments, func(s string) bool { return html.UnescapeString(s) == opsExampleSymbols }) {
			t.Errorf("%s %q 解码后与原文不一致", tag, before)
		}
	}

	j, f := opsSpecialExamples()
	reprint := buildReprintCard(j, opsAwaiting)
	flash := buildFlashCard(f, opsExampleNow(), f.siteName())
	for _, card := range []map[string]any{reprint, flash} {
		check(card, "lark_md", "**", "**")
		check(card, "markdown", "来源引文 ", "")
	}
	check(reprint, "markdown", "<font color='red'>", "</font>")
	check(reprint, "markdown", "原文：", "</font>")
	check(reprint, "markdown", "**请核对 ", "**")
	check(reprint, "markdown", "产品名 ", "<br>")
	check(reprint, "markdown", "原句：“", "”")
	check(flash, "markdown", "**要核实**　", "")
	check(flash, "markdown", "**对原文没对上**　<font color='red'>", "</font>")
	check(flash, "markdown", "**不推荐说法**　<font color='red'>", "</font>")
	check(flash, "lark_md", "请核对 ", "\n")
	check(flash, "lark_md", "产品名 ", "\n")
	j = opsExampleReprint(publishStageRejected)
	check(renderReprintCard(j, opsRejected, opsExampleNow(), opsExampleSymbols), "markdown", "<font color='grey'>", "选了不发")
}

func TestOpsCardPlainTextUnescaped(t *testing.T) {
	j, f := opsSpecialExamples()
	for caption, card := range map[string]map[string]any{
		"待审转载": buildReprintCard(j, opsAwaiting),
		"待审快讯": buildFlashCard(f, opsExampleNow(), f.siteName()),
	} {
		if card["config"].(map[string]any)["summary"].(map[string]any)["content"] != caption+"："+opsExampleSymbols {
			t.Errorf("%s 消息摘要被转义", caption)
		}
		found := false
		walkCardNodes(card["body"], func(m map[string]any) {
			if m["tag"] == "plain_text" && m["content"] == opsExampleSymbols {
				found = true
			}
		})
		if !found {
			t.Errorf("%s 摘要或正文应是原文", caption)
		}
	}
	f.Draft.Body = append(f.Draft.Body, "第二段 *保留* &#42;")
	fields := map[string]any{}
	walkCardNodes(buildFlashEditCard(f, f.siteName()), func(m map[string]any) {
		if m["tag"] == "input" {
			fields[m["name"].(string)] = m["default_value"]
		}
	})
	if fields["flash_title"] != opsExampleSymbols || fields["flash_body"] != strings.Join(f.Draft.Body, "\n") {
		t.Errorf("修改框默认值改变了原文 %v", fields)
	}
}

func TestOpsCardMultilineAndAtInjection(t *testing.T) {
	const raw = "首行\r\n# 标题\n- 列表\n+ 另一条\r1. 编号\n> 引用\u2028# 标题\u2029- 列表\n</font><br><at id=all></at> &#42;"
	escaped := opsText(raw)
	if strings.ContainsAny(escaped, "<>\r\n\u2028\u2029") || html.UnescapeString(escaped) != raw {
		t.Fatalf("外部文字不能换行拆标签或改动原文 %q", escaped)
	}
	j, f := opsSpecialExamples()
	j.Title, j.ProofreadReminder.Findings[0].Wrong = raw, raw
	f.Draft.Title, f.Checks.Unsupported = raw, []string{"「" + raw + "」：请核实"}
	for _, card := range []map[string]any{buildReprintCard(j, opsAwaiting), buildFlashCard(f, opsExampleNow(), f.siteName())} {
		var title, quote bool
		walkCardNodes(card["body"], func(m map[string]any) {
			if m["tag"] == "at" {
				t.Error("外部文字生成了艾特组件")
			}
			s, ok := m["content"].(string)
			if !ok || (m["tag"] != "markdown" && m["tag"] != "lark_md") {
				return
			}
			if strings.Contains(s, "<at ") || strings.Contains(s, "</at>") {
				t.Error("外部文字生成了艾特标签")
			}
			title = title || s == "**"+escaped+"**"
			quote = quote || strings.Contains(s, "<font color='red'>"+escaped+"</font>")
		})
		if !title || !quote {
			t.Error("标题与校对引文应原样留在各自的格式内")
		}
	}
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
	held := buildReprintCard(j, opsAwaiting)
	check(held, j.MachineReviewReason)
	if strings.Contains(opsCardBodyText(held), "等人看：") {
		t.Error("待审转载卡不应再加无意义的等人看前缀")
	}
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
		if !strings.Contains(s, j.MachineReviewReason) || strings.Contains(s, "等人看：") || !strings.Contains(s, want) || strings.Count(s, "453709") != 1 {
			t.Errorf("应同时保留其他原因和复核提示且去掉等人看前缀 %q", want)
		}
		f := opsExampleFlash(flashStageAwaitingReview)
		f.machineReview = machineReview{reviewHold, m.reason()}
		if !strings.Contains(opsCardBodyText(buildFlashCard(f, opsExampleNow(), f.siteName())), want) {
			t.Errorf("快讯复核提示应为 %q", want)
		}
	}
}

func TestOpsCardGeneratedReadErrors(t *testing.T) {
	for _, tc := range []struct {
		id        int64
		raw, want string
	}{
		{453702, "建好了 453702，读回没成：快讯已创建，读回失败", "稿子可能已经在官网上，还没确认到。"},
		{453702, "建好了 453702，读回没成：读回超时", "稿子可能已经在官网上，还没确认到。连接官网超时。"},
		{453702, "快讯读回编号不符", "稿子可能已经在官网上，还没确认到。官网返回的快讯与待核对的稿件不符。"},
		{453702, "建好了 453702，读回没成：连接超时", "稿子可能已经在官网上，还没确认到。连接超时。"},
		{453702, "建好了 453702，读回没成：FoodTalks 接口不可达（GET /news/admin/short/news/453702）: 连接失败", "稿子可能已经在官网上，还没确认到。无法连接官网。"},
		{453702, "FoodTalks 快讯 453702 读回不是公开状态（发布 0、下架 1）", "稿子已经传到官网，但还没公开。请联系管理员处理，处理好后点下面重新核对。"},
		{453702, "建好了 453702，读回没成：FoodTalks 快讯 453702 的详情响应超过 16 MiB：outbound response too large", "稿子可能已经在官网上，还没确认到。官网返回的快讯内容太大。"},
		// 查重在建稿之前，失败时还没有官网编号。
		{0, "FoodTalks 查重没完成：资讯 453701 读回编号不符", "FoodTalks 查重没完成：官网返回的资讯与待核对的稿件不符。"},
		{0, "FoodTalks 查重没完成：快讯 453702 读回编号不符", "FoodTalks 查重没完成：官网返回的快讯与待核对的稿件不符。"},
		{0, "FoodTalks 查重没完成：FoodTalks 资讯 453701 的详情响应超过 16 MiB：outbound response too large", "FoodTalks 查重没完成：官网返回的资讯内容太大，没能核对。"},
		{0, "FoodTalks 查重没完成：FoodTalks 快讯 453702 的详情响应超过 16 MiB：outbound response too large", "FoodTalks 查重没完成：官网返回的快讯内容太大，没能核对。"},
		{0, "快讯任务 #453702 不存在", "找不到这条快讯任务。"},
		{0, "FoodTalks 接口不可达（PUT /news/admin/short/news/banned）: Put \"https://example.invalid/news/admin/short/news/banned?bannedStatus=1&id=453702\": 连接失败", "无法连接官网。"},
	} {
		f := opsExampleFlash(flashStageFailed)
		f.FlashID, f.Error = tc.id, tc.raw
		s := opsCardBodyText(buildFlashCard(f, opsExampleNow(), f.siteName()))
		// 官网编号只允许出现在标题和链接行的目标地址中。
		s = strings.ReplaceAll(s, f.flashURL(f.FlashID), "")
		if !slices.Contains(strings.Split(s, "\n"), tc.want) || strings.Contains(s, "读回") || strings.Contains(s, "已创建") || strings.Contains(s, "45370") {
			t.Errorf("%q 应完整显示 %q，实际 %s", tc.raw, tc.want, s)
		}
	}
}

func TestReprintUpdateReadErrors(t *testing.T) {
	for _, tc := range []struct{ raw, want string }{
		{"FoodTalks 接口不可达（GET /news/admin/news/453701）: 连接失败", "无法连接官网。"},
		{"FoodTalks 资讯 453701 的详情响应超过 16 MiB：outbound response too large", "官网返回的资讯内容太大，没能核对。"},
	} {
		j := opsExampleReprint(publishStagePublished)
		j.SourceResyncState = publishSourceResyncFailed
		j.SourceResyncError = "更新前读取 FoodTalks 现稿失败，未覆盖: " + tc.raw
		s := opsCardBodyText(buildReviewCardForCurrentState(j))
		want := "<font color='red'>FoodTalks 没更新上：更新前读取 FoodTalks 现稿失败，未覆盖：" + tc.want + "</font>"
		if !slices.Contains(strings.Split(s, "\n"), want) || strings.Contains(s, "读回") || strings.Contains(s, "453701") {
			t.Errorf("转载更新提示应为 %q，实际 %s", want, s)
		}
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
		confirm := "文章会从 FoodTalks 正式站前台下线。"
		if automatic {
			confirm = "文章会从 FoodTalks 正式站前台下线，所选原因会记在任务里。"
		}
		for _, want := range []string{confirm, "用公众号最新正文更新 FoodTalks 正式站上的这篇文章"} {
			if !strings.Contains(s, want) {
				t.Errorf("缺少 %q", want)
			}
		}
	}
	j.Flow, j.AutoPublished, j.UnpublishWindowHours = "", false, defaultPublishUnpublishWindowHours
	button, _ := reviewBatchActionButtonAt(j, opsExampleNow())
	if !strings.Contains(cardJSON(t, button), "文章会从 FoodTalks 前台下线，在规则窗口内可重新发布。") {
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
