package riskcheck

import (
	"strings"
	"testing"
)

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
