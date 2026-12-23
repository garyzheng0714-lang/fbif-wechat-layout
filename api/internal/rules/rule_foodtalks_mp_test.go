package rules

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// 「FoodTalks食品资讯」公众号账号（rule_foodtalks_mp.go，2026-10-27）。

func TestFoodTalksMpAccountRegistered(t *testing.T) {
	meta, ok := accountMetaByID(foodTalksMpRuleAccountID)
	if !ok || meta.Channel != "mp" || meta.TemplateID != "foodtalks-series" || meta.AccountName != "FoodTalks食品资讯" || meta.DefaultPresetID != foodTalksMpDefaultRulePresetID {
		t.Fatalf("catalog entry = %+v", meta)
	}
	def, ok := defaultRuleDefinitions("")[foodTalksMpDefaultRulePresetID]
	if !ok {
		t.Fatal("没有 foodtalks-mp-default 内置规则")
	}
	preset := rulePreset{ID: def.ID, Name: def.Name, Description: def.Description, BaselineID: def.ID, Config: def.Versions[0].Config, Behavior: def.Versions[0].Behavior}
	if err := validateRulePresetPayload(preset); err != nil {
		t.Fatalf("内置规则过不了规则后台的校验（存不回去）：%v", err)
	}
	// 什么是系列不动：没有排网站稿开关。
	series := defaultFoodTalksSeriesRuleBehavior()["params"].(map[string]any)
	if _, ok := series["site_article_layout"]; ok {
		t.Fatal("什么是系列不应打开 site_article_layout")
	}
}

func TestFoodTalksMpFooterAndSectionsResolveToFiles(t *testing.T) {
	cfg := defaultFoodTalksMpRuleConfig()
	mods := cfg["modules"].(map[string]any)
	if cfg["h1_font_size"] != "18" {
		t.Fatalf("一级标题字号 = %v，成品是 18px", cfg["h1_font_size"])
	}
	assets := map[string]map[string]any{}
	for _, raw := range mods["asset_library"].(map[string]any)["assets"].([]any) {
		a := raw.(map[string]any)
		assets[a["id"].(string)] = a
	}
	fileExists := func(url string) {
		t.Helper()
		if !strings.HasPrefix(url, "/assets/") {
			t.Fatalf("素材不是站内图：%s", url)
		}
		if _, err := os.Stat(filepath.Join("..", "..", "..", "public", url)); err != nil {
			t.Fatalf("素材文件不存在：%s", url)
		}
	}
	for i := 1; i <= foodTalksMpSectionCount; i++ {
		fileExists(mods["ft_series_materials"].(map[string]any)["sections"].(map[string]any)[fmt.Sprint(i)].(string))
	}
	preset := mods["bottom_blocks"].(map[string]any)["presets"].([]any)[0].(map[string]any)
	blocks := preset["blocks"].(map[string]any)
	for _, id := range preset["order"].([]any) {
		block := blocks[id.(string)].(map[string]any)
		if block["type"] != "image" {
			continue
		}
		ref := block["fields"].(map[string]any)["image"].(string)
		asset := assets[strings.TrimSuffix(strings.TrimPrefix(ref, "{{asset#"), "}}")]
		if asset == nil || asset["scope"] != foodTalksMpRuleAccountID {
			t.Fatalf("页脚 %s 引用的素材 %s 在本账号素材库里找不到", id, ref)
		}
		fileExists(asset["url"].(string))
	}
	groups := 0
	for id, a := range assets {
		if strings.HasPrefix(id, "ft_mp_group_") {
			groups++
			fileExists(a["url"].(string))
		}
	}
	if groups != 19 { // 食品资讯群（线上助手）+ 什么是系列 18 张品类群码
		t.Fatalf("群二维码 %d 张，want 19", groups)
	}
}

// 前端离线降级常量（foodtalks-series-defaults.js SITE_ARTICLE_*）须与这里的默认一字不差：
// 它从生成文件 rule-defaults.gen.js 的 FOODTALKS_MP_BEHAVIOR 取（生成文件逐字节等于 Go，
// TestGeneratedRuleDefaultsMatchesCommittedFile），不再自己写一份；取值相等由 tests/rule-defaults-gen.test.mjs 核。
func TestFoodTalksMpBehaviorMatchesFrontendDefaults(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "..", "public", "js", "foodtalks-series-defaults.js"))
	if err != nil {
		t.Fatal(err)
	}
	js := string(raw)
	if !strings.Contains(js, "FOODTALKS_MP_BEHAVIOR") || !strings.Contains(js, "from './rule-defaults.gen.js'") {
		t.Fatal("foodtalks-series-defaults.js 须从 rule-defaults.gen.js 的 FOODTALKS_MP_BEHAVIOR 取 SITE_ARTICLE_*")
	}
	generated := renderRuleDefaultsJS()
	beh := defaultFoodTalksMpRuleBehavior()
	params := beh["params"].(map[string]any)
	for _, key := range []string{"credit_line_regex", "site_byline_regex", "site_footer_start_regex", "site_tip_source_regex", "own_source_regex"} {
		def := params[key].(map[string]any)["default"].(string)
		if !strings.Contains(js, "'"+key+"'") {
			t.Errorf("前端兜底没取 %s", key)
		}
		if strings.Contains(js, strings.ReplaceAll(def, `\`, `\\`)) {
			t.Errorf("前端又手写了一份 %s", key)
		}
		if want, _ := marshalJSONNoEscape(def); !strings.Contains(generated, string(want)) {
			t.Errorf("生成文件缺 %s", key)
		}
	}
	templates := beh["templates"].(map[string]any)
	for _, key := range []string{"source_credit", "repost_tip", "original_tip", "contact_tip"} {
		if !strings.Contains(js, "'"+key+"'") {
			t.Errorf("前端兜底没取 %s", key)
		}
		if want, _ := marshalJSONNoEscape(templates[key]); !strings.Contains(generated, string(want)) {
			t.Errorf("生成文件缺 %s", key)
		}
	}
}

// 前端排版测试（tests/foodtalks-mp.test.mjs）照服务端给这个账号的默认规则（合并基线后的 config + behavior）排样稿，
// 规则取内置规则快照 testdata/rule-presets/foodtalks-mp-default.json（TestBuiltinRulePresetSnapshots 守版本号）。
// 合并基线后若与快照不同，样稿就不是照服务端规则排的，须另存一份合并后的规则给它。
func TestFoodTalksMpRulesFixture(t *testing.T) {
	snapshot := readRulePresetSnapshot(t, foodTalksMpDefaultRulePresetID)
	merged := map[string]any{
		"config":   jsonValue(t, mergeRuleDefaults(foodTalksMpDefaultRulePresetID, defaultFoodTalksMpRuleConfig())),
		"behavior": jsonValue(t, mergeRuleBehavior(foodTalksMpDefaultRulePresetID, defaultFoodTalksMpRuleBehavior())),
	}
	want := map[string]any{"config": jsonValue(t, snapshot.Config), "behavior": jsonValue(t, snapshot.Behavior)}
	if !reflect.DeepEqual(merged, want) {
		t.Fatal("FoodTalks食品资讯公众号合并基线后的默认规则与内置规则快照不同，tests/foodtalks-mp.test.mjs 不能再直接读快照")
	}
}
