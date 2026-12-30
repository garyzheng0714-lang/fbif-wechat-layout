package rules

import (
	"errors"
	"path/filepath"
	"testing"
)

func TestRecreatedPresetRejectsPriorEditsAfterReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "presets.json")
	const id = "violet"
	// 每一步重新打开文件，防止仅靠内存中的版本上限通过。
	open := func() *rulePresetStore { return newRulePresetStore(path) }
	preset := func(name string) rulePreset {
		return rulePreset{ID: id, Name: name, BaselineID: defaultRulePresetID,
			Config: defaultRuleConfig(), Behavior: defaultRuleBehavior()}
	}
	lookup := func(doc rulePresetDocument) rulePreset {
		t.Helper()
		for _, p := range doc.Presets {
			if p.ID == id {
				return p
			}
		}
		t.Fatalf("missing preset %q", id)
		return rulePreset{}
	}
	save := func(name string, base int) int {
		t.Helper()
		doc, err := open().upsertAtRevision(preset(name), base)
		if err != nil {
			t.Fatal(err)
		}
		saved := lookup(doc)
		if saved.Name != name || saved.Version <= 0 {
			t.Fatalf("unexpected saved preset %q v%d", saved.Name, saved.Version)
		}
		return saved.Version
	}
	stale := func(base, current int) {
		t.Helper()
		_, err := open().upsertAtRevision(preset("过期编辑"), base)
		var conflict *ruleRevisionConflictError
		if !errors.As(err, &conflict) || conflict.RuleID != id || conflict.ExpectedRevision != base || conflict.CurrentRevision != current {
			t.Errorf("stale base %d at revision %d: expected conflict, got %v", base, current, err)
		}
	}
	first := save("旧规则", 0)
	last := save("旧规则修订", first)
	if _, err := open().delete(id); err != nil {
		t.Fatal(err)
	}
	stale(last, 0)
	recreated := save("新规则", 0)
	if recreated <= last {
		t.Errorf("recreated version %d reused old range through %d", recreated, last)
	}
	stale(first, recreated)
	stale(last, recreated)
	doc, err := open().list()
	if err != nil {
		t.Fatal(err)
	}
	got := lookup(doc)
	if got.Name != "新规则" || got.Version != recreated {
		t.Fatalf("stale write changed replacement to %q v%d", got.Name, got.Version)
	}
	if next := save("新规则修订", recreated); next != recreated+1 {
		t.Fatalf("fresh edit advanced from %d to %d", recreated, next)
	}
}
