package rules

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// testdata/rule-defaults-drift.json 记 Go 内置默认值和网页手写默认还不一样的地方（用户裁定先不统一）。
// 这里核每条的 go 值仍是 Go 今天的值；网页那边的值由 tests/rule-defaults-drift.test.mjs 核。
type ruleDefaultsDriftExam struct {
	Items []struct {
		ID    string `json:"id"`
		View  string `json:"view"`
		Diffs []struct {
			Path []any `json:"path"`
			Go   any   `json:"go"`
			JS   any   `json:"js"`
		} `json:"diffs"`
	} `json:"items"`
}

func loadRuleDefaultsDriftExam(t *testing.T) ruleDefaultsDriftExam {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", "testdata", "rule-defaults-drift.json"))
	if err != nil {
		t.Fatal(err)
	}
	var exam ruleDefaultsDriftExam
	if err := json.Unmarshal(raw, &exam); err != nil {
		t.Fatal(err)
	}
	return exam
}

func jsonValue(t *testing.T, v any) any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// driftValueAt 按路径取值；路径上缺了就是 nil（考卷里记 null）。
func driftValueAt(v any, path []any) any {
	for _, step := range path {
		switch key := step.(type) {
		case string:
			m, ok := v.(map[string]any)
			if !ok {
				return nil
			}
			v = m[key]
		case float64:
			list, ok := v.([]any)
			if !ok || int(key) >= len(list) {
				return nil
			}
			v = list[int(key)]
		default:
			return nil
		}
	}
	return v
}

func ruleDefaultsDriftGoView(t *testing.T, id string) any {
	t.Helper()
	fbif := defaultRuleDefinitions("")[defaultRulePresetID].Versions[0]
	modules := fbif.Config["modules"].(map[string]any)
	switch id {
	case "asset_library":
		lib := jsonValue(t, modules["asset_library"]).(map[string]any)
		ids := []any{}
		byID := map[string]any{}
		for _, item := range lib["assets"].([]any) {
			asset := item.(map[string]any)
			ids = append(ids, asset["id"])
			byID[asset["id"].(string)] = asset
		}
		return map[string]any{"schema_version": lib["schema_version"], "asset_ids": ids, "assets_by_id": byID}
	case "fbif_behavior":
		return jsonValue(t, fbif.Behavior)
	case "article_footer_defaults":
		return jsonValue(t, modules["article_footer_defaults"])
	case "rule_form":
		fields := map[string]any{}
		for _, module := range ruleModuleTable() {
			if module.flat() {
				fields[module.name] = module.fields
			}
		}
		defaults := withoutModules(fbif.Config)
		delete(defaults, "more_articles_default_cards")
		return jsonValue(t, map[string]any{"module_fields": fields, "defaults": defaults, "limits": ruleFieldLimitsJS()})
	}
	t.Fatalf("考卷里有 Go 认不出的条目：%s", id)
	return nil
}

func TestRuleDefaultsDriftExamGoSide(t *testing.T) {
	exam := loadRuleDefaultsDriftExam(t)
	if len(exam.Items) == 0 {
		t.Fatal("考卷是空的")
	}
	for _, item := range exam.Items {
		view := ruleDefaultsDriftGoView(t, item.ID)
		for _, d := range item.Diffs {
			if got := driftValueAt(view, d.Path); !reflect.DeepEqual(got, d.Go) {
				t.Errorf("%s %v：Go 今天是 %v，考卷记的是 %v（Go 改了默认值就改考卷这一条；和网页一样了就删掉）", item.ID, d.Path, got, d.Go)
			}
			if reflect.DeepEqual(d.Go, d.JS) {
				t.Errorf("%s %v：两边一样了，删掉这一条", item.ID, d.Path)
			}
		}
	}
}
