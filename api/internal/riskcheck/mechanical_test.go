package riskcheck

import (
	"strings"
	"testing"
)

func TestMechanicalCandidates(t *testing.T) {
	const second = "这两者之间的的差距可是云泥之别"
	for _, tc := range []struct {
		title, body, existing string
		want                  int
	}{
		{"", second, "", 1}, {"标题里的的错误", "", "", 1},
		{"", "刚才吃了了饭。现在在在家。重回重回课堂。烤肉烤肉店。", "", 4},
		{"", "我的的想法。" + second, "", 2},
		{"", "看价格之间的的差距很大。" + second, "看价格之间的的差距很大。", 1},
		{"", "看价格之间的的差距很大。" + second, "", 2},
		{"", "前句。 的的差距很大！  后句", "的的差距很大", 0},
		{"", "的的确确、不了了之、和和美美、哔哩哔哩、一个一个、哈哈哈哈、ABAB、1212", "", 0},
		{"", "甲的的确实不错。" + strings.Repeat("长", 80) + "之间的的差距" + strings.Repeat("远", 80), "", 2},
		{"", "甲的的货。乙的的货。丙的的货。丁的的货。戊的的货。己的的货。庚的的货。辛的的货。壬的的货。", "", 8},
		// 同句两处相同叠字：分别给出只含当前命中的局部窗口；初检仅覆一处时仍保留另一处。
		{"", "今天的的销量和昨天的的销量差不多。", "", 2},
		{"", "今天的的销量和昨天的的销量差不多。", "今天的的销量", 1},
		{"", "今天的的销量和昨天的的销量差不多。", "今天的的销量和昨天的的销量差不多。", 1},
		// 长句部分重叠（初检截前半含命中，预扫截窗互不包含）：按命中位置判已覆盖，不重复送审。
		{"", strings.Repeat("甲", 40) + "之间的的差距" + strings.Repeat("乙", 40), strings.Repeat("甲", 30) + "之间的的差距", 0},
	} {
		got := MechanicalCandidates(tc.title, tc.body, []Item{{Evidence: tc.existing}})
		if len(got) != tc.want {
			t.Errorf("%s (existing=%q): %d want %d: %+v", tc.body, tc.existing, len(got), tc.want, got)
		}
		for _, it := range got {
			if it.Evidence == "" || !strings.Contains(tc.title+"\n"+tc.body, it.Evidence) || len([]rune(it.Evidence)) > 60 {
				t.Errorf("bad evidence %q", it.Evidence)
			}
		}
	}

	// 同句两处相同叠字的窗口必须各含一处，避免复核与前端替换撞到同一处。
	twin := MechanicalCandidates("", "今天的的销量和昨天的的销量差不多。", nil)
	if len(twin) != 2 || strings.Count(twin[0].Evidence, "的的") != 1 || strings.Count(twin[1].Evidence, "的的") != 1 || twin[0].Evidence == twin[1].Evidence {
		t.Fatalf("same-sentence double hit should produce distinct single-hit windows: %+v", twin)
	}

	// 初检引用整句但 reason 明确指向「昨天的的销量」：预扫只补第一处「今天的的销量」，且初检证据也能收紧到第二处。
	prior := []Item{{Evidence: "今天的的销量和昨天的的销量差不多。", Reason: "「昨天的的销量」多了一个「的」"}}
	onlyFirst := MechanicalCandidates("", "今天的的销量和昨天的的销量差不多。", prior)
	if len(onlyFirst) != 1 || !strings.Contains(onlyFirst[0].Evidence, "今天的的销量") || strings.Count(onlyFirst[0].Evidence, "的的") != 1 {
		t.Fatalf("expected mechanical to supplement only first hit, got %+v", onlyFirst)
	}
	narrowed := NarrowEvidenceForWrong(prior[0].Evidence, prior[0].Reason, "的的")
	if !strings.Contains(narrowed, "昨天的的销量") || strings.Count(narrowed, "的的") != 1 {
		t.Fatalf("expected narrowed evidence around second hit, got %q", narrowed)
	}
}
