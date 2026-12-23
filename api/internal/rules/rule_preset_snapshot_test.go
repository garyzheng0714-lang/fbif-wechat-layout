package rules

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// 内置规则快照：每条内置规则一份 testdata/rule-presets/<规则编号>.json（版本号 + config + behavior）。
// 改了默认值却没升版本，已部署的规则库永远拿不到新默认（normalizeRuleStoreDocument 只认版本号），
// 所以内容一变就要求先升 builtinVersionForDefaultRule 对应的常量，再 GOLDEN_UPDATE=1 重写快照。

const rulePresetSnapshotDir = "../../testdata/rule-presets"

type rulePresetSnapshot struct {
	BuiltinVersion int            `json:"builtin_version"`
	Config         map[string]any `json:"config"`
	Behavior       map[string]any `json:"behavior"`
}

func rulePresetSnapshotPath(id string) string {
	return filepath.Join(rulePresetSnapshotDir, id+".json")
}

func marshalRulePresetSnapshot(t *testing.T, s rulePresetSnapshot) []byte {
	t.Helper()
	raw, err := marshalJSONNoEscape(s)
	if err != nil {
		t.Fatal(err)
	}
	return []byte(jsLiteral(json.RawMessage(raw)) + "\n")
}

func readRulePresetSnapshot(t *testing.T, id string) rulePresetSnapshot {
	t.Helper()
	raw, err := os.ReadFile(rulePresetSnapshotPath(id))
	if err != nil {
		t.Fatalf("没有内置规则快照 %s：GOLDEN_UPDATE=1 go test -run TestBuiltinRulePresetSnapshots 生成后看过再提交", rulePresetSnapshotPath(id))
	}
	var s rulePresetSnapshot
	if err := json.Unmarshal(raw, &s); err != nil {
		t.Fatalf("%s 读不了：%v", rulePresetSnapshotPath(id), err)
	}
	return s
}

func TestBuiltinRulePresetSnapshots(t *testing.T) {
	update := os.Getenv("GOLDEN_UPDATE") != ""
	defs := defaultRuleDefinitions("")
	for id, def := range defs {
		got := marshalRulePresetSnapshot(t, rulePresetSnapshot{
			BuiltinVersion: def.BuiltinVersion,
			Config:         def.Versions[0].Config,
			Behavior:       def.Versions[0].Behavior,
		})
		path := rulePresetSnapshotPath(id)
		want, err := os.ReadFile(path)
		if err == nil && string(want) == string(got) {
			continue
		}
		if err == nil {
			var old rulePresetSnapshot
			if json.Unmarshal(want, &old) == nil && old.BuiltinVersion == def.BuiltinVersion {
				t.Errorf("内置规则 %s 变了但版本还是 %d：先把 builtinVersionForDefaultRule 里它的版本常量 +1，再 GOLDEN_UPDATE=1 重写 %s", id, def.BuiltinVersion, path)
				continue
			}
		}
		if update {
			if err := os.WriteFile(path, got, 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		t.Errorf("内置规则 %s 的快照 %s 没刷新：看过确认后 GOLDEN_UPDATE=1 go test -run TestBuiltinRulePresetSnapshots 重写", id, path)
	}
	entries, err := os.ReadDir(rulePresetSnapshotDir)
	if err != nil {
		t.Fatal(err)
	}
	var stale []string
	for _, entry := range entries {
		id := strings.TrimSuffix(entry.Name(), ".json")
		if _, ok := defs[id]; !ok {
			stale = append(stale, entry.Name())
		}
	}
	sort.Strings(stale)
	if len(stale) > 0 {
		t.Errorf("%s 里有不是内置规则的快照：%v", rulePresetSnapshotDir, stale)
	}
}
