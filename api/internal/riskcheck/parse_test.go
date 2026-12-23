package riskcheck

import (
	"errors"
	"strings"
	"testing"
)

func TestParsePublishRiskAssessmentNormalizesHighestLevel(t *testing.T) {
	raw := `{
		"level":"warning",
		"items":[
			{"category":"data_source","level":"warning","evidence":"销量增长 80%","reason":"正文未注明数据出处"},
			{"category":"efficacy","level":"block","evidence":"三天改善肠胃","reason":"食品功效承诺需要人工确认"}
		],
		"notes":"请核对原始材料"
	}`
	got, err := ParseAssessment(raw)
	if err != nil {
		t.Fatalf("parse risk: %v", err)
	}
	if got.Level != LevelBlock {
		t.Fatalf("level=%q，应按最高条目提升为 block", got.Level)
	}
	if len(got.Items) != 2 || got.Items[1].Category != CategoryEfficacy {
		t.Fatalf("items 未保真：%+v", got.Items)
	}
}

// 模型把 notes 写完一句就停、漏了结尾的引号和括号（2026-11 流水线 50 篇里 7 篇）：结论和条目是完整的，补上照常用。
func TestParsePublishRiskAssessmentClosesUnfinishedNotes(t *testing.T) {
	clean := `{"level":"pass","headline":"未发现可证实的实质性错误","items":[],"notes":"全文数字口径前后一致，建议补上具体财年区间。`
	got, err := ParseAssessment(clean)
	if err != nil {
		t.Fatalf("notes 没写完结尾应补上：%v", err)
	}
	if got.Level != LevelPass || len(got.Items) != 0 || got.Notes != "全文数字口径前后一致，建议补上具体财年区间。" {
		t.Fatalf("got = %+v", got)
	}

	withItems := "```json\n" + `{"level":"warning","headline":"另有 1 处成稿问题。","items":[{"category":"integrity","level":"warning","certainty":"confirmed","evidence":"仿佛重回重回高中生物课堂","reason":"「重回」叠字。"}],"notes":"他说\"口径一致\"，文中未发现标题与正文打架`
	got, err = ParseAssessment(withItems)
	if err != nil {
		t.Fatalf("带条目、带围栏、notes 里有转义引号也应补上：%v", err)
	}
	if got.Level != LevelWarning || len(got.Items) != 1 || got.Items[0].Evidence != "仿佛重回重回高中生物课堂" {
		t.Fatalf("got = %+v", got)
	}

	// notes 的引号写了、只漏了最后的括号；对象后面又跟了别的东西：都照常用（线上回放里各有 6 篇、1 篇）。
	for name, raw := range map[string]string{
		"只漏括号":     `{"level":"pass","headline":"未发现可证实的实质性错误","items":[],"notes":"署名与转载说明完整。"`,
		"后面多了一个对象": `{"level":"pass","headline":"未发现可证实的实质性错误","items":[],"notes":"可斟酌。"} {"status":"done"}`,
		"后面跟了一句话":  `{"level":"pass","headline":"未发现可证实的实质性错误","items":[],"notes":""}` + "\n以上是检查结果。",
	} {
		got, err := ParseAssessment(raw)
		if err != nil || got.Level != LevelPass {
			t.Fatalf("%s：got = %+v err = %v", name, got, err)
		}
	}

	// 结论本身没写完的不补：停在 headline、停在 items 里、notes 停在转义一半，都照旧算没查成。
	for name, raw := range map[string]string{
		"停在 headline":  `{"level":"pass","headline":"未发现可证实的`,
		"停在 items 里":   `{"level":"warning","headline":"有问题","items":[{"category":"number","level":"warning","evidence":"前面写 77%`,
		"items 没闭合":    `{"level":"warning","headline":"有问题","items":[{"category":"number","level":"warning","certainty":"confirmed","evidence":"甲","reason":"乙"},"notes":"丙`,
		"notes 停在转义一半": `{"level":"pass","headline":"未发现","items":[],"notes":"文中写到\`,
		"压根没有 JSON":    `模型说了一段话，没有按格式回`,
	} {
		if _, err := ParseAssessment(raw); err == nil {
			t.Fatalf("%s：不该当成查完", name)
		}
	}
}

func TestParsePublishRiskAssessmentRejectsUnknownShape(t *testing.T) {
	for _, raw := range []string{
		`{"level":"safe","items":[]}`,
		`{"level":"warning","items":[{"category":"marketing","level":"warning","evidence":"x","reason":"y"}]}`,
		`{"level":"block","items":[{"category":"efficacy","level":"pass","evidence":"x","reason":"y"}]}`,
	} {
		if _, err := ParseAssessment(raw); err == nil {
			t.Fatalf("非法风险输出应拒绝：%s", raw)
		}
	}
}

func TestFallbackPublishRiskIsWarningAndKeepsRawEvidence(t *testing.T) {
	got := Fallback("模型返回的原始片段", errors.New("invalid JSON"))
	if got.Level != LevelWarning {
		t.Fatalf("fallback level=%q，应为 warning", got.Level)
	}
	if !strings.Contains(got.Raw, "模型返回的原始片段") || !strings.Contains(got.Notes, "invalid JSON") {
		t.Fatalf("fallback 必须保留原始返回和失败原因：%+v", got)
	}
	if len(got.Items) != 1 || got.Items[0].Category != CategorySystem {
		t.Fatalf("fallback 应有系统风险条目：%+v", got.Items)
	}
}

func TestParseAssessmentItemLimit(t *testing.T) {
	const item = `{"category":"integrity","level":"warning","certainty":"confirmed","evidence":"原句","reason":"叠字"}`
	for _, n := range []int{16, 17} {
		raw := `{"level":"warning","items":[` + strings.Repeat(item+",", 9) + strings.Repeat(strings.Replace(item, "confirmed", "unverified", 1)+",", n-10) + item + `]}`
		got, err := ParseAssessment(raw)
		if n == 16 && (err != nil || len(got.Items) != 16) || n == 17 && err == nil {
			t.Fatalf("n=%d got=%d err=%v", n, len(got.Items), err)
		}
	}
}
