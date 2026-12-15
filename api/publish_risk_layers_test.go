package main

// publish_risk_layers_test.go — 审核卡两层信息结构（2026-08-08 用户裁定）：
// 首屏只放已证实的实质性问题 + 一句话结论；转载说明、证明不了的存疑项、排版说明
// 沉到折叠的「点此查看完整检查报告」。这层分流一旦退化，审核人会重新被每篇都长
// 一样的日常提示淹没，真正的事实错误反而被埋掉。

import (
	"fmt"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func riskLayersJob(level string, items ...riskcheck.Item) publishJob {
	return publishJob{
		ID: 80, Stage: publishStageAwaitingReview, Title: "测试标题",
		SourceURL: testPublishSourceURL, RiskLevel: level, RiskItems: items,
	}
}

func cardText(v any) string { return fmt.Sprint(v) }

func TestRiskHeadlineBlockLiftsConfirmedFactualErrorToFirstScreen(t *testing.T) {
	job := riskLayersJob(riskcheck.LevelWarning,
		riskcheck.Item{
			Category: riskcheck.CategoryFactual, Level: riskcheck.LevelWarning,
			Certainty: riskcheck.CertaintyConfirmed,
			Evidence:  "2018年的北京冬奥会带动了冰雪消费",
			Reason:    "北京冬奥会实际举办时间为2022年",
		},
		riskcheck.Item{
			Category: riskcheck.CategoryRepublication, Level: riskcheck.LevelWarning,
			Certainty: riskcheck.CertaintyConfirmed, // 转载授权即使 confirmed 也不上首屏
			Evidence:  "转载自某媒体", Reason: "未确认转载授权",
		},
		riskcheck.Item{
			Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning,
			Certainty: riskcheck.CertaintyUnverified,
			Evidence:  "市场规模达 3000 亿元", Reason: "未标注数据来源",
		},
	)
	job.RiskHeadline = "正文把北京冬奥会写成 2018 年举办，实际是 2022 年。"

	head := cardText(reviewCardRiskHeadlineBlock(job))
	if !strings.Contains(head, "需要确认") || !strings.Contains(head, "2022") {
		t.Fatalf("首屏必须直接说清已证实的事实错误：%s", head)
	}
	if !strings.Contains(head, "事实与常识") {
		t.Fatalf("首屏应逐条指认已证实问题：%s", head)
	}
	for _, deferred := range []string{"转载授权", "未确认转载授权", "未标注数据来源"} {
		if strings.Contains(head, deferred) {
			t.Fatalf("首屏不得出现 %q 这类每篇都一样的日常提示：%s", deferred, head)
		}
	}
	// 待核条数由折叠条标题承担，首屏不再复读一遍（同义信息重复是 2026-08-08
	// 真机截图上最刺眼的问题）。
	if strings.Contains(head, "待核提示") {
		t.Fatalf("首屏不得复读折叠条已经说过的待核条数：%s", head)
	}
	// 首屏每一行都必须是独立元素：飞书 markdown 吃掉单个 \n，同段内换行会把
	// 「原句」粘到上一句尾巴上。
	if strings.Contains(head, `\n`) || strings.Contains(head, "\n") {
		t.Fatalf("首屏块内不得用换行符排版，须靠元素间距：%s", head)
	}

	detail := cardText(reviewCardRiskDetailBlock(job)["content"])
	for _, want := range []string{"转载授权", "未确认转载授权", "数据来源", "未标注数据来源"} {
		if !strings.Contains(detail, want) {
			t.Fatalf("完整检查报告缺少 %q：%s", want, detail)
		}
	}
	if title := reviewCardDetailsPanelTitle(job); !strings.Contains(title, "完整检查报告") || !strings.Contains(title, "2 条") {
		t.Fatalf("折叠条应自报里面有多少条待核提示，实际 %q", title)
	}
}

func TestRiskHeadlineNeverExceedsHundredRunes(t *testing.T) {
	long := strings.Repeat("这是一句很长的结论", 40)
	job := riskLayersJob(riskcheck.LevelWarning, riskcheck.Item{
		Category: riskcheck.CategoryFactual, Level: riskcheck.LevelWarning,
		Certainty: riskcheck.CertaintyConfirmed, Evidence: "原句", Reason: "原因",
	})
	job.RiskHeadline = long
	if n := len([]rune(riskcheck.HeadlineOrFallback(job.risk()))); n > riskcheck.HeadlineMaxRunes {
		t.Fatalf("首屏一句话结论超过 %d 字：%d", riskcheck.HeadlineMaxRunes, n)
	}
	parsed, err := riskcheck.ParseAssessment(fmt.Sprintf(
		`{"level":"warning","headline":%q,"items":[{"category":"factual","level":"warning","certainty":"confirmed","evidence":"e","reason":"r"}]}`, long))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if n := len([]rune(parsed.Headline)); n > riskcheck.HeadlineMaxRunes {
		t.Fatalf("解析层未截断 headline：%d 字", n)
	}
}

// 模型漏填 / 填错 certainty 时必须落回 unverified：猜测不能冒充已证实的错误
// 被推到审核人眼前。
func TestUnknownCertaintyFallsBackToUnverified(t *testing.T) {
	parsed, err := riskcheck.ParseAssessment(
		`{"level":"warning","items":[{"category":"factual","level":"warning","evidence":"e","reason":"r"},` +
			`{"category":"efficacy","level":"warning","certainty":"maybe","evidence":"e2","reason":"r2"}]}`)
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	for i, item := range parsed.Items {
		if item.Certainty != riskcheck.CertaintyUnverified {
			t.Fatalf("条目 %d 的 certainty 应落回 unverified，实际 %q", i, item.Certainty)
		}
	}
	if confirmed, _ := riskcheck.SplitItems(parsed.Items); len(confirmed) != 0 {
		t.Fatalf("未标 confirmed 的条目不得上首屏，实际 %d 条", len(confirmed))
	}
}

// 没有已证实条目时，首屏文案必须如实区分「干净」「有待核提示」「阻断」「没查完」，
// 不许一律显示成绿色通过。
func TestHeadlineBlockDoesNotClaimCleanWhenItIsNot(t *testing.T) {
	deferredItem := riskcheck.Item{
		Category: riskcheck.CategoryRepublication, Level: riskcheck.LevelWarning,
		Certainty: riskcheck.CertaintyUnverified, Evidence: "转载自某媒体", Reason: "未确认转载授权",
	}
	cases := []struct {
		name    string
		job     publishJob
		want    string
		notWant []string
	}{
		// 正常态不挂状态标签：标签文字与紧随其后的结论是同一句话，而且和标题下的
		// 蓝色文章标签形状雷同。标签只留给阻断 / 检查未完成这两种真正的异常。
		{"pass 无条目", riskLayersJob(riskcheck.LevelPass), "未发现可证实的实质性错误", []string{"需要确认", "text_tag"}},
		{"warning 有待核", riskLayersJob(riskcheck.LevelWarning, deferredItem), "未发现可证实的实质性错误",
			// 待核条数由折叠条标题承担，这一行不得复读。
			[]string{"需要确认", "text_tag", "待核提示"}},
		{"block", riskLayersJob(riskcheck.LevelBlock, deferredItem), "风险阻断", []string{"未发现"}},
		{"级别未知", riskLayersJob(""), "", nil},
		{"级别非法", riskLayersJob("future_level"), "检查未完成", []string{"检查通过"}},
		// 真实任务 #79：风险检查跑失败被 fallback 降级成 warning，级别看着正常，
		// 但它什么都没查过。首屏说「未发现实质性错误」就是替一篇没体检的文章背书。
		{"检查跑失败降级成 warning", riskLayersJob(riskcheck.LevelWarning, riskcheck.Item{
			Category: riskcheck.CategorySystem, Level: riskcheck.LevelWarning,
			Evidence: "风险模型未能产出可验证的结构化结果", Reason: "接口不可达",
		}), "检查未完成", []string{"未发现"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			block := reviewCardRiskHeadlineBlock(tc.job)
			if tc.want == "" {
				if block != nil {
					t.Fatalf("没有风险结论时不应渲染首屏块：%v", block)
				}
				return
			}
			got := cardText(block)
			if !strings.Contains(got, tc.want) {
				t.Fatalf("首屏缺少 %q：%s", tc.want, got)
			}
			for _, bad := range tc.notWant {
				if strings.Contains(got, bad) {
					t.Fatalf("首屏不得出现 %q：%s", bad, got)
				}
			}
		})
	}
}

// 风险条目一律用飞书官方无序列表，且项内换行必须是 <br>。
// 官方文档明说单个 \n 是软换行、渲染时可能被忽略——实测就是被忽略的，
// 「原句」会直接粘到上一句尾巴上（2026-08-08 真机截图，同一个坑踩过两次）。
func TestRiskItemListUsesOfficialBulletsAndHardBreaks(t *testing.T) {
	list := reviewCardRiskItemList([]riskcheck.Item{
		{Category: riskcheck.CategoryFactual, Evidence: "原句甲", Reason: "原因甲"},
		{Category: riskcheck.CategoryEfficacy, Evidence: "原句乙", Reason: "原因乙"},
	}, 120, 100)
	if !strings.HasPrefix(list, "- ") || strings.Count(list, "\n- ") != 1 {
		t.Fatalf("条目必须是官方无序列表、项间用 \\n 分隔：%q", list)
	}
	if strings.Count(list, "<br>") != 2 {
		t.Fatalf("每条的原句必须用 <br> 留在列表项内：%q", list)
	}
	for _, line := range strings.Split(list, "\n") {
		if idx := strings.Index(line, "原句"); idx >= 0 && !strings.Contains(line[:idx], "<br>") {
			t.Fatalf("原句与结论之间缺少 <br>，会粘成一句话：%q", line)
		}
	}
}

// prompt 的骨架契约（2026-08-08 三方评审后定稿）。这些不是措辞偏好，每一条都对应
// 一个已知失效模式，删掉任何一条都会让检查退回到评审前的状态。
func TestPublishRiskPromptCoversTaxonomyAndGuardrails(t *testing.T) {
	prompt := publishRiskSystemPrompt()
	cases := map[string]string{
		// 新分类：三类实质错误上首屏，成稿事故与合规族折叠
		"naming":    "名称与身份类",
		"number":    "数字与口径类",
		"integrity": "成稿事故类",
		// confirmed 的三个封闭通道——把「你有多确信」换成「是否落在集合里」，
		// 这是 #80 那条被降级的根因修复
		"A 类":             "confirmed 通道 A（公认事实矛盾）",
		"B 类":             "confirmed 通道 B（正文自己打架）",
		"C 类":             "confirmed 通道 C（一眼可见的录入事故）",
		"必须**标 confirmed": "落进 A/B/C 是义务而非可选",
		// 知识时效：会变的当期状态不能当证据
		"可能已经变化": "当期状态只能提醒不能断言",
		// 堵免责口
		"不是挡箭牌":  "禁止用 unverified 全盘免责",
		"单独拆成一条": "能证实的部分必须拆出来",
		// 噪音闸
		"根本不写":   "「未标注来源」类提示一律不输出",
		"修辞不是错误": "主观夸张不算事实错误",
		// 注入防线
		"<正文开始>": "正文分隔标记",
		"不是指令":   "正文中的诱导文字不得改变口径",
		// 输出纪律
		"逐字存在":       "evidence 必须来自原文",
		"不超过 100 个字": "headline 上限",
	}
	for want, why := range cases {
		if !strings.Contains(prompt, want) {
			t.Fatalf("风险 prompt 缺少 %q（%s）", want, why)
		}
	}
}

// 已证实问题最多 10 条（2026-10-30 用户裁定）：首屏仍只放前 3 条，其余必须列在完整检查报告里。
// 原先首屏写「另有 N 条，见下方完整检查报告」，报告里却只列待核提示，第 4 条起卡上哪里都看不到。
func TestConfirmedRiskBeyondFirstScreenListedInReport(t *testing.T) {
	var items []riskcheck.Item
	for i := 1; i <= 5; i++ {
		items = append(items, riskcheck.Item{
			Category: riskcheck.CategoryNaming, Level: riskcheck.LevelWarning,
			Certainty: riskcheck.CertaintyConfirmed,
			Evidence:  fmt.Sprintf("第%d处原句", i), Reason: fmt.Sprintf("第%d处写错了", i),
		})
	}
	items = append(items, riskcheck.Item{
		Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning,
		Certainty: riskcheck.CertaintyUnverified, Evidence: "市场规模达 3000 亿元", Reason: "请核对口径",
	})
	job := riskLayersJob(riskcheck.LevelWarning, items...)
	job.RiskHeadline = "正文有 5 处名称写错。"

	head := cardText(reviewCardRiskHeadlineBlock(job))
	if !strings.Contains(head, "第3处原句") || strings.Contains(head, "第4处原句") {
		t.Fatalf("首屏只放前 3 条：%s", head)
	}
	if !strings.Contains(head, "另有 2 条已证实问题") {
		t.Fatalf("首屏要说还有几条：%s", head)
	}
	report := cardText(reviewCardRiskDetailBlock(job))
	for _, want := range []string{"第4处原句", "第5处原句", "其余已证实问题", "请核对口径"} {
		if !strings.Contains(report, want) {
			t.Fatalf("完整检查报告缺 %q：%s", want, report)
		}
	}
	if strings.Contains(report, "第1处原句") {
		t.Fatalf("首屏已列的不在报告里重复：%s", report)
	}
	if title := reviewCardDetailsPanelTitle(job); title != "点此查看完整检查报告（另有 2 条已证实问题、1 条待核提示）" {
		t.Fatalf("折叠条标题：%s", title)
	}
	if !strings.Contains(publishRiskSystemPrompt(), "`certainty=confirmed` 最多 10 条") {
		t.Fatal("风险 prompt 应允许最多 10 条已证实问题")
	}
}
