package riskcheck

import (
	"fmt"
	"strings"
	"testing"
)

func TestRiskHeadlineBlockAfterConfirmedWarning(t *testing.T) {
	for _, tc := range []struct {
		name              string
		confirmedWarnings int
		last              Item
		want              string
	}{
		{
			name:              "confirmed",
			confirmedWarnings: 9,
			last: Item{
				Category: CategoryNumber, Level: LevelBlock, Certainty: CertaintyConfirmed,
				Evidence: "合计十件，其中甲六件、乙七件", Reason: "合计与分项不符",
			},
			want: "判定为阻断级。数字与口径：合计与分项不符",
		},
		{
			name:              "deferred",
			confirmedWarnings: 10,
			last: Item{
				Category: CategoryDataSource, Level: LevelBlock, Certainty: CertaintyUnverified,
				Evidence: "数据仅标注为某机构统计", Reason: "来源报告尚待核实",
			},
			want: "判定为阻断级。名称与身份：第01组名称不一致",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := Assessment{Level: LevelPass, Headline: "判定为阻断级，末项须处理。"}
			var source strings.Builder
			for i := 1; i <= 15; i++ {
				certainty := CertaintyUnverified
				if i <= tc.confirmedWarnings {
					certainty = CertaintyConfirmed
				}
				item := Item{
					Category: CategoryNaming, Level: LevelWarning, Certainty: certainty,
					Evidence: fmt.Sprintf("第%02d组前后分别署名甲和乙", i),
					Reason:   fmt.Sprintf("第%02d组名称不一致", i),
				}
				a.Items = append(a.Items, item)
				source.WriteString(item.Evidence + "\n")
			}
			a.Items = append(a.Items, tc.last)
			source.WriteString(tc.last.Evidence)
			a = OrFallback(a, nil)
			items, downgraded := GroundEvidence(a.Items, source.String())
			a.Items = MergeComplianceItems(items)
			confirmed, deferred := SplitItems(a.Items)
			if downgraded != 0 || a.Level != LevelBlock || AllowsManualApprove(a.Level) || len(confirmed) != 10 || len(deferred) != 6 {
				t.Fatalf("level=%s downgraded=%d confirmed=%d deferred=%d", a.Level, downgraded, len(confirmed), len(deferred))
			}
			if got := HeadlineOrFallback(a); got != tc.want {
				t.Errorf("headline = %q, want %q", got, tc.want)
			}
			if last := a.Items[15]; last.Level != LevelBlock || last.Certainty != tc.last.Certainty {
				t.Errorf("last item changed: %+v", last)
			}
		})
	}
}

func TestRiskHeadlineFollowsStructuredAssessment(t *testing.T) {
	const clean = "已通过，没有问题。"
	const evidence = "合计十件，其中甲六件、乙七件"
	const reason = "分项之和与总数不符"
	a := OrFallback(Assessment{Level: LevelPass, Headline: clean, Items: []Item{{
		Category: CategoryNumber, Level: LevelBlock, Certainty: CertaintyConfirmed,
		Evidence: evidence, Reason: reason,
	}}}, nil)
	items, downgraded := GroundEvidence(a.Items, evidence)
	a.Items = MergeComplianceItems(items)
	if downgraded != 0 || a.Level != LevelBlock || AllowsManualApprove(a.Level) || len(a.Items) != 1 || !ItemConfirmed(a.Items[0]) {
		t.Fatalf("unexpected decision: %+v", a)
	}
	if h := HeadlineOrFallback(a); !strings.Contains(h, reason) || strings.Contains(h, clean) {
		t.Errorf("confirmed block headline = %q", h)
	}
	if s := FormatText(a); strings.Contains(s, clean) || !strings.Contains(s, evidence) || !strings.Contains(s, "阻断") {
		t.Errorf("inconsistent text = %q", s)
	}
	// 合规条目合并后只能进完整报告，但其中一条仍然足以阻断。
	b := OrFallback(Assessment{Level: LevelPass, Headline: clean, Items: []Item{
		{Category: CategoryDataSource, Level: LevelWarning, Certainty: CertaintyConfirmed, Evidence: "来源", Reason: "核对出处"},
		{Category: CategoryEfficacy, Level: LevelBlock, Certainty: CertaintyConfirmed, Evidence: "功效", Reason: "核对表述"},
	}}, nil)
	b.Items = MergeComplianceItems(b.Items)
	if b.Level != LevelBlock || len(b.Items) != 1 || ItemConfirmed(b.Items[0]) || b.Items[0].Level != LevelBlock {
		t.Fatalf("unexpected merged assessment: %+v", b)
	}
	if h := HeadlineOrFallback(b); !strings.Contains(h, "阻断") || strings.Contains(h, clean) {
		t.Errorf("deferred block headline = %q", h)
	}
	failed := Fallback("", nil)
	failed.Headline = clean
	if h := HeadlineOrFallback(failed); !strings.Contains(h, "未完成") {
		t.Errorf("system failure headline = %q", h)
	}
	a.Level = LevelWarning
	a.Items[0].Level = LevelWarning
	if h := HeadlineOrFallback(a); !strings.Contains(h, reason) {
		t.Errorf("confirmed warning headline = %q", h)
	}
	a.Items[0].Certainty = CertaintyUnverified
	a.Headline = "请核对原始数据。"
	if h := HeadlineOrFallback(a); h != a.Headline {
		t.Errorf("deferred warning headline = %q", h)
	}
	if h := HeadlineOrFallback(Assessment{Level: LevelPass, Headline: clean}); h != clean {
		t.Errorf("pass headline = %q", h)
	}
}
