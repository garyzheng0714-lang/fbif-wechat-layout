package editreport

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

const (
	erNoteTmpl = `<p style="text-align: justify;"><em><span style="font-size: 14px; color: #888888;">%s</span></em></p>`
	erParaTmpl = `<p style="text-align: justify;">%s</p>`
	erImgTmpl  = `<figure class="image"><img style="display: block;" src="https://oss.example.com/wechat-layout/%s" width="600" class="mc-img"><figcaption><p style="text-align: center;"><span style="font-size: 12px; color: #888888;">%s</span></p></figcaption></figure>`
)

func editReportArticle() string {
	parts := []string{fmt.Sprintf(erNoteTmpl, "作者：余梦莹"), `<p style="text-align: justify;"><br></p>`}
	for i := 1; i <= 20; i++ {
		switch i {
		case 4:
			parts = append(parts, "<h2>由“大而全”到“小而精”</h2>", "<h2>一次纯超市业态的试验</h2>")
		case 8:
			parts = append(parts, "<h2>“酸黄瓜之于Z世代，就像牛油果之于千禧一代。”</h2>")
		case 12:
			parts = append(parts, "<h2>1、先改善第一次吃的体验</h2>")
			parts = append(parts, fmt.Sprintf(erImgTmpl, "91222e0fda98.png", "图片来源：如皋城建论坛公众号"))
		}
		parts = append(parts, fmt.Sprintf(erParaTmpl, fmt.Sprintf("第%d段正文，奥乐齐如皋首店开业，首日销售额冲到146万，这是第%d段的独有内容。", i, i)))
	}
	parts = append(parts,
		fmt.Sprintf(erParaTmpl, "英文来源：Food Processing"),
		`<p style="text-align: justify;"><strong>提示：</strong></p>`,
		fmt.Sprintf(erParaTmpl, "*本文为新零售原创《首日卖146万！奥乐齐在苏中县城卖爆了》，不代表FoodTalks立场，转载请联系出处。"),
		fmt.Sprintf(erParaTmpl, "加入微信群"),
		fmt.Sprintf(erParaTmpl, "关注公众号"),
	)
	return strings.Join(parts, "\n")
}

func mustReplace(t *testing.T, s, old, new string) string {
	t.Helper()
	if !strings.Contains(s, old) {
		t.Fatalf("样稿里没有 %q", old)
	}
	return strings.Replace(s, old, new, 1)
}

func editReportCategories(changes []editReportChange) map[string]string {
	out := map[string]string{}
	for _, c := range changes {
		if _, ok := out[c.Category]; !ok {
			out[c.Category] = c.Detail
		}
	}
	return out
}

// TestEditReportIgnoresAssemblyAndReuploads 组装层加的公司链接、目录锚点、编辑重新上传的同一张图都不算手改。
func TestEditReportIgnoresAssemblyAndReuploads(t *testing.T) {
	ours := editReportArticle()
	live := mustReplace(t, ours, "奥乐齐如皋首店开业", `<a class="mc-company-link" href="https://www.foodtalks.cn/company/aldi_china" data-id="1531">奥乐齐</a>如皋首店开业`)
	live = mustReplace(t, live, "<h2>一次纯超市业态的试验</h2>", `<h2 id="mctoc_ab12cd">一次纯超市业态的试验</h2>`)
	live = mustReplace(t, live, "91222e0fda98.png", "91222e0fda986a20c9891f0c70207438.png")
	live = strings.ReplaceAll(live, `<p style="text-align: justify;"><br></p>`, `<p style="text-align: justify;">&nbsp;</p>`)
	ours = mustReplace(t, ours, "首日销售额冲到146万，这是第3段", "<strong>首日销售额冲到146万</strong>，这是第3段")
	live = mustReplace(t, live, "首日销售额冲到146万，这是第3段", "<strong>首日销售额</strong><b>冲到146万</b>，这是第3段")
	if changes := compareEditReport(ours, live); len(changes) != 0 {
		t.Fatalf("只是组装与重传，不该算手改：%+v", changes)
	}
}

// TestEditReportClassifiesEditorChanges 编辑常见的手改各归一类，例子里带这篇自己的原文。
func TestEditReportClassifiesEditorChanges(t *testing.T) {
	ours := editReportArticle()
	cases := []struct {
		name     string
		edit     func(string) string
		category string
		detail   string
	}{
		{"开头署名扩写", func(s string) string {
			return mustReplace(t, s, "作者：余梦莹", "本文为投资界原创，作者：余梦莹，转载请联系出处。")
		}, editReportByline, "「作者：余梦莹」改成「本文为投资界原创，作者：余梦莹，转载请联系出处。」"},
		{"转载声明换原文标题", func(s string) string {
			return mustReplace(t, s, "《首日卖146万！奥乐齐在苏中县城卖爆了》", "《146万，奥乐齐在苏中县城卖爆了》")
		}, editReportRepostNotice, "《146万，奥乐齐在苏中县城卖爆了》"},
		{"引语小标题改回正文", func(s string) string {
			return mustReplace(t, s, "<h2>“酸黄瓜之于Z世代，就像牛油果之于千禧一代。”</h2>", fmt.Sprintf(erParaTmpl, "“酸黄瓜之于Z世代，就像牛油果之于千禧一代。”"))
		}, editReportHeadingDemote, "从小标题改成正文"},
		{"小标题降一级", func(s string) string {
			return mustReplace(t, s, "<h2>1、先改善第一次吃的体验</h2>", "<h3>1、先改善第一次吃的体验</h3>")
		}, editReportHeadingLevel, "「1、先改善第一次吃的体验」从标题1改成标题2"},
		{"正文升成小标题", func(s string) string {
			return mustReplace(t, s, fmt.Sprintf(erParaTmpl, "第15段正文，奥乐齐如皋首店开业，首日销售额冲到146万，这是第15段的独有内容。"),
				"<h3>第15段正文，奥乐齐如皋首店开业，首日销售额冲到146万，这是第15段的独有内容。</h3>")
		}, editReportHeadingAdd, "从正文改成小标题"},
		{"两行小标题合成一行", func(s string) string {
			return mustReplace(t, s, "<h2>由“大而全”到“小而精”</h2>\n<h2>一次纯超市业态的试验</h2>", "<h2>由“大而全”到“小而精”，一次纯超市业态的试验</h2>")
		}, editReportHeadingMerge, "合成「由“大而全”到“小而精”，一次纯超市业态的试验」"},
		{"小标题整句换掉", func(s string) string {
			return mustReplace(t, s, "<h2>1、先改善第一次吃的体验</h2>", "<h2>2、彩虹糖酸条火尖枪</h2>")
		}, editReportHeadingText, "改成「2、彩虹糖酸条火尖枪」"},
		{"文末删人员行", func(s string) string {
			return mustReplace(t, s, fmt.Sprintf(erParaTmpl, "英文来源：Food Processing")+"\n", "")
		}, editReportTailDeleted, "删了「英文来源：Food Processing」"},
		{"文末人员行改灰色小字", func(s string) string {
			return mustReplace(t, s, fmt.Sprintf(erParaTmpl, "英文来源：Food Processing"), fmt.Sprintf(erNoteTmpl, "英文来源：Food Processing"))
		}, editReportNoteSwap, "从正文改成灰色小字"},
		{"中间删一段", func(s string) string {
			return mustReplace(t, s, fmt.Sprintf(erParaTmpl, "第10段正文，奥乐齐如皋首店开业，首日销售额冲到146万，这是第10段的独有内容。")+"\n", "")
		}, editReportBodyDeleted, "删了「第10段正文"},
		{"加一段", func(s string) string {
			return mustReplace(t, s, `<p style="text-align: justify;"><strong>提示：</strong></p>`,
				fmt.Sprintf(erParaTmpl, "*更多排行榜信息请点击“全球食品饮料排行榜大全”")+`<p style="text-align: justify;"><strong>提示：</strong></p>`)
		}, editReportAdded, "加了「*更多排行榜信息请点击“全球食品饮料排行榜大全”」"},
		{"正文改错字", func(s string) string {
			return mustReplace(t, s, "第9段正文，奥乐齐如皋首店开业", "第9段正文，奥乐齐如皋首家店开业")
		}, editReportTextEdit, "首家店"},
		{"图注改成正文", func(s string) string {
			return mustReplace(t, s, `<figcaption><p style="text-align: center;"><span style="font-size: 12px; color: #888888;">图片来源：如皋城建论坛公众号</span></p></figcaption></figure>`,
				`</figure>`+fmt.Sprintf(erParaTmpl, "图片来源：如皋城建论坛公众号"))
		}, editReportCaptionSwap, "从图注改成正文"},
		{"局部加粗", func(s string) string {
			return mustReplace(t, s, "首日销售额冲到146万，这是第9段", "<strong>首日销售额冲到146万</strong>，这是第9段")
		}, editReportBold, "「首日销售额冲到146万」加了粗"},
		{"小标题改回正文顺手补了句号", func(s string) string {
			return mustReplace(t, s, "<h2>1、先改善第一次吃的体验</h2>", fmt.Sprintf(erParaTmpl, "1、先改善第一次吃的体验。"))
		}, editReportHeadingDemote, "从小标题改成正文"},
		{"换了一张图", func(s string) string {
			return mustReplace(t, s, "91222e0fda98.png", "66eeac57c4e25d46159a1a05d30b15124a75.png")
		}, editReportImageReplaced, "换了 1 张图"},
		{"删了图", func(s string) string {
			return mustReplace(t, s, `<img style="display: block;" src="https://oss.example.com/wechat-layout/91222e0fda98.png" width="600" class="mc-img">`, "")
		}, editReportImageRemoved, "删了 1 张图"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := editReportCategories(compareEditReport(ours, tc.edit(ours)))
			detail, ok := got[tc.category]
			if !ok || !strings.Contains(detail, tc.detail) {
				t.Fatalf("应归为 %s（含 %q），实际 %+v", tc.category, tc.detail, got)
			}
			if len(got) != 1 {
				t.Fatalf("一处手改只该归一类，实际 %+v", got)
			}
		})
	}
	t.Run("整篇重排", func(t *testing.T) {
		got := compareEditReport(ours, "<p>完全不同的一篇。</p><p>第二段。</p>")
		if len(got) != 1 || got[0].Category != editReportRewritten {
			t.Fatalf("对得上的不到一半应算整篇重排：%+v", got)
		}
	})
	t.Run("大半段落各改一个字不算整篇重排", func(t *testing.T) {
		live := ours
		for i := 1; i <= 16; i++ {
			live = mustReplace(t, live, fmt.Sprintf("第%d段正文，奥乐齐如皋首店开业", i), fmt.Sprintf("第%d段正文，奥乐齐如皋首家店开业", i))
		}
		got := editReportCategories(compareEditReport(ours, live))
		if _, ok := got[editReportTextEdit]; !ok || len(got) != 1 {
			t.Fatalf("改字配上对后不该算整篇重排：%+v", got)
		}
	})
	t.Run("超长稿只改首尾", func(t *testing.T) {
		var a, b []string
		for i := 0; i < 2100; i++ {
			line := fmt.Sprintf(erParaTmpl, fmt.Sprintf("超长稿第%d段，内容各不相同。", i))
			a, b = append(a, line), append(b, line)
		}
		b[0] = fmt.Sprintf(erParaTmpl, "超长稿第0段，内容各不相同！")
		b[2099] = fmt.Sprintf(erParaTmpl, "超长稿第2099段，内容各不相同！")
		got := compareEditReport(strings.Join(a, "\n"), strings.Join(b, "\n"))
		if len(got) != 2 || got[0].Category != editReportTextEdit || got[1].Category != editReportTextEdit {
			t.Fatalf("超长稿不建整张表也要对上中间段：%+v", got)
		}
	})
}

// TestEditReportListsOnlyRepeatedCategories 一类至少 3 篇才列；一篇同类多处只算一篇；例子带链接与原文。
func TestEditReportListsOnlyRepeatedCategories(t *testing.T) {
	report := publishEditReport{WeekStart: "2026-10-05", WeekEnd: "2026-10-11", Compared: 6}
	for id := int64(1); id <= 4; id++ {
		article := publishEditReportArticle{JobID: id, Title: fmt.Sprintf("第%d篇", id), URL: fmt.Sprintf("https://www.foodtalks.cn/news/%d", 60000+id)}
		article.Changes = []editReportChange{
			{Category: editReportByline, Detail: fmt.Sprintf("「作者：甲%d」改成「本文为X原创，作者：甲%d，转载请联系出处。」", id, id)},
			{Category: editReportByline, Detail: "删了「翻译：乙」"},
		}
		if id <= 2 {
			article.Changes = append(article.Changes, editReportChange{Category: editReportHeadingLevel, Detail: "「1、x」从标题1改成标题2"})
		}
		report.Articles = append(report.Articles, article)
	}
	report.Articles = append(report.Articles, publishEditReportArticle{JobID: 5, Title: "没改"})
	summarizePublishEditReport(&report)
	if report.Edited != 4 || len(report.Listed) != 1 || report.Listed[0].Key != editReportByline || report.Listed[0].Articles != 4 {
		t.Fatalf("只列开头署名（4 篇）：%+v", report)
	}
	if len(report.Listed[0].Examples) != publishEditReportMaxExamples || report.Listed[0].Examples[0].Detail != "「作者：甲1」改成「本文为X原创，作者：甲1，转载请联系出处。」" {
		t.Fatalf("每类取前 3 个例子、每篇取第一处：%+v", report.Listed[0].Examples)
	}
	body, _ := json.Marshal(buildPublishEditReportPost(report))
	text := string(body)
	for _, want := range []string{"FoodTalks 手改周报（10月5日–10月11日）", "6 篇里，编辑在后台手改了 4 篇", "1. 开头署名（4 篇）",
		`"href":"https://www.foodtalks.cn/news/60001"`, "#1《第1篇》", "还有 #4", "只改了 1–2 篇的零星情况不列"} {
		if !strings.Contains(text, want) {
			t.Fatalf("私信缺 %q：%s", want, text)
		}
	}
	if strings.Contains(text, "小标题级别") {
		t.Fatalf("只改了 2 篇的不列：%s", text)
	}

	quiet := publishEditReport{WeekStart: "2026-10-05", WeekEnd: "2026-10-11", Compared: 3,
		Articles: []publishEditReportArticle{{JobID: 1, Changes: []editReportChange{{Category: editReportTextEdit, Detail: "x"}}}}}
	summarizePublishEditReport(&quiet)
	if body, _ := json.Marshal(buildPublishEditReportPost(quiet)); !strings.Contains(string(body), "没有哪一类改了 3 篇以上，不用处理。") {
		t.Fatalf("没有要列的也要说一句：%s", body)
	}
	empty := publishEditReport{WeekStart: "2026-10-05", WeekEnd: "2026-10-11"}
	summarizePublishEditReport(&empty)
	if body, _ := json.Marshal(buildPublishEditReportPost(empty)); !strings.Contains(string(body), "上周没有流水线发到 FoodTalks 的文章。") {
		t.Fatalf("没有稿也说一句：%s", body)
	}
}
