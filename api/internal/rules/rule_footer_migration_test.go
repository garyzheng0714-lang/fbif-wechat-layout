package rules

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestLegacySiteFooterSortDisableAndMerge(t *testing.T) {
	f := sampleLegacyFBIFFooter()
	delete(f, "segment_order")
	f["segments"].(map[string]any)["tip"] = false
	f["active_preset_id"] = "none"
	original := f["presets"].([]any)[0].(map[string]any)
	other := cloneRuleMap(original)
	other["id"] = "repost-default"
	f["presets"] = []any{original, other}
	bb := bottomBlocksFromFooterModule(f)
	if err := validateBottomBlocksModule(bb); err != nil {
		t.Fatal(err)
	}
	p := bb["presets"].([]any)[0].(map[string]any)
	if bb["enabled"] != false || len(bb["presets"].([]any)) != 1 || p["name"] != "常规拖尾" || p["match_repost"] != nil || !reflect.DeepEqual(p["order"], []any{"biz_coop", "follow_account", "join_group", "logo", "more_info"}) {
		t.Fatalf("unexpected migration: %v", bb)
	}
	f["active_preset_id"] = "repost-default"
	if got := bottomBlocksFromFooterModule(f)["active_preset_id"]; got != "fbif-original" {
		t.Fatal(got)
	}
	other["segments"].(map[string]any)["tip"] = false
	bb = bottomBlocksFromFooterModule(f)
	if len(bb["presets"].([]any)) != 2 || bb["presets"].([]any)[1].(map[string]any)["tip_mode"] != "never" || bb["active_preset_id"] != "repost-default" {
		t.Fatalf("lost different repost: %v", bb)
	}
	if err := validateBottomBlocksModule(bb); err != nil {
		t.Fatal(err)
	}
	empty := bottomBlocksFromFooterModule(map[string]any{"enabled": true})
	if empty["enabled"] != false || validateBottomBlocksModule(empty) != nil {
		t.Fatalf("invalid empty: %v", empty)
	}
}

func TestLegacyBottomBlocksVersionsAndConflict(t *testing.T) {
	block := map[string]any{"type": "text", "enabled": true, "fields": map[string]any{"content": "运营定制"}}
	for _, version := range []int{1, 2} {
		layout := map[string]any{"id": "default", "name": "定制", "order": []any{"custom"}, "blocks": map[string]any{"custom": block}}
		bb := map[string]any{"schema_version": version, "enabled": true, "active_preset_id": "default", "presets": []any{layout}}
		if version == 1 {
			bb = map[string]any{"enabled": true, "schema_version": 1, "order": layout["order"], "blocks": layout["blocks"]}
		}
		f := sampleLegacyFBIFFooter()
		rule := ruleDefinition{ID: "custom-ft", BaselineID: foodTalksSiteDefaultRulePresetID, Versions: []rulePresetVersion{{Version: 1, Config: map[string]any{"modules": map[string]any{"bottom_blocks": bb, "fbif_footer": f}}}}}
		doc := normalizeRuleStoreDocument(ruleStoreDocumentV2{SchemaVersion: currentRuleStoreSchemaVersion, Rules: map[string]ruleDefinition{rule.ID: rule}})
		v := latestRuleVersion(doc.Rules[rule.ID])
		mods := v.Config["modules"].(map[string]any)
		migrated := mods["bottom_blocks"].(map[string]any)
		if err := validateMigratedFooters(doc); err != nil {
			t.Fatal(err)
		}
		if mods["fbif_footer"] != nil || !reflect.DeepEqual(v.ArchivedFooter, f) || migrated["active_preset_id"] != "default" || !reflect.DeepEqual(bbActiveBlocks(t, migrated)["custom"], block) {
			t.Fatalf("v%d lost customization", version)
		}
	}
}

// 旧服务读到很早的内置规则时会在内存里升级一版，直到有人保存才写盘。
// 线上曾一直用 v22 / v16，文件却都是 v13，第 2 版修订已经发给了编辑器。
func TestSiteFooterUpgradeFromUnpersistedBuiltin(t *testing.T) {
	doc := ruleStoreDocumentV2{SchemaVersion: 2, Rules: map[string]ruleDefinition{}, Accounts: map[string]ruleAccount{}}
	sites := map[string]string{
		foodTalksSiteRuleAccountID:       foodTalksSiteDefaultRulePresetID,
		foodTalksSeriesSiteRuleAccountID: foodTalksSeriesSiteDefaultRulePresetID,
	}
	for account, id := range sites {
		doc.Accounts[account] = ruleAccount{ActiveRuleID: id, ActiveRuleVersion: 1}
		doc.Rules[id] = ruleDefinition{ID: id, BuiltinVersion: 13, Versions: []rulePresetVersion{{
			Version: 1, Behavior: defaultRuleBehavior(),
			Config: map[string]any{
				"image": map[string]any{"width": 480},
				"modules": map[string]any{
					"bottom_blocks": emptyBottomBlocksModule(),
					"fbif_footer":   map[string]any{"enabled": false},
				},
			},
		}}}
	}
	got := normalizeRuleStoreDocument(doc)
	want := normalizeRuleStoreDocument(defaultRuleStoreDocumentV2())
	for account, id := range sites {
		rule := got.Rules[id]
		current := latestRuleVersion(rule)
		defaults := latestRuleVersion(want.Rules[id])
		if ruleConfigHash(current.Config, current.Behavior) != ruleConfigHash(defaults.Config, defaults.Behavior) {
			t.Errorf("%s 把早已失效的配置重新设为了默认", account)
		}
		if err := validateRulePresetPayload(rulePreset{ID: id, Config: current.Config, Behavior: current.Behavior}); err != nil {
			t.Errorf("%s 升级后无法保存: %v", account, err)
		}
		if current.Version <= 2 || got.Accounts[account].ActiveRuleVersion != current.Version || got.Accounts[account].Revision <= 1 {
			t.Errorf("%s 旧页面的修订仍可覆盖新规则", account)
		}
		if rule.Versions[0].Config["image"].(map[string]any)["width"] != 480 {
			t.Errorf("%s 未保留历史配置", account)
		}
	}
}

func TestSiteRuleMigrationFileRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "rules.json")
	doc := defaultRuleStoreDocumentV2()
	rule := doc.Rules[foodTalksSiteDefaultRulePresetID]
	rule.BuiltinVersion = 22
	rule.SiteFooterMigrated = false
	v := latestRuleVersion(rule)
	v.Config["unpublish_window_hours"] = "53"
	v.Config["image"].(map[string]any)["landscape_px"] = 750
	mods := v.Config["modules"].(map[string]any)
	mods["bottom_blocks"] = emptyBottomBlocksModule()
	mods["fbif_footer"] = sampleLegacyFBIFFooter()
	lib := defaultAssetLibraryModule()
	custom := assetLibraryImage("ft_footer_fbif_expo_qr", "qr_account", "已替换", "/assets/custom.jpg", "ft-series", 321, 0, "二维码")
	lib["assets"] = append(lib["assets"].([]any), custom)
	mods["asset_library"] = lib
	doc.Rules[rule.ID] = rule
	originals := map[string]int{defaultRulePresetID: 21, foodTalksMpDefaultRulePresetID: 19, wowFoodDefaultRulePresetID: 16, foodTalksDefaultRulePresetID: 16}
	for id, n := range originals {
		r := doc.Rules[id]
		if r.BuiltinVersion != n {
			t.Fatalf("unrelated version %s: %d", id, r.BuiltinVersion)
		}
		r.Versions[0].Config["unpublish_window_hours"] = "51"
		doc.Rules[id] = r
	}
	data, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, data, 0600); err != nil {
		t.Fatal(err)
	}
	paused := true
	store := newRulePresetStore(path)
	store.writesPaused = func() bool { return paused }
	if _, err := store.readStoreLocked(); err != nil {
		t.Fatal(err)
	}
	if raw, err := os.ReadFile(path); err != nil || string(raw) != string(data) {
		t.Fatal("paused deployment wrote rules")
	}
	paused = false
	got, err := store.readStoreLocked()
	if err != nil {
		t.Fatal(err)
	}
	persisted, err := os.ReadFile(path)
	if err != nil || !strings.Contains(string(persisted), "site_footer_migrated") {
		t.Fatal("migration marker missing")
	}
	upgraded := got.Rules[rule.ID]
	if !upgraded.SiteFooterMigrated || upgraded.BuiltinVersion != currentBuiltinRuleVersion || latestRuleVersion(upgraded).Version != 2 {
		t.Fatalf("wrong upgrade version")
	}
	for id, n := range originals {
		r := got.Rules[id]
		if r.BuiltinVersion != n || len(r.Versions) != 1 || r.Versions[0].Config["unpublish_window_hours"] != "51" {
			t.Fatal("unrelated rule changed", id)
		}
	}
	active, err := store.activeForAccount(foodTalksSiteRuleAccountID)
	if err != nil {
		t.Fatal(err)
	}
	if active.Config["unpublish_window_hours"] != "53" || active.Config["image"].(map[string]any)["landscape_px"] != float64(750) {
		t.Fatal("settings lost")
	}
	mods = active.Config["modules"].(map[string]any)
	bb := mods["bottom_blocks"].(map[string]any)
	presets := bb["presets"].([]any)
	if len(presets) != 3 || presets[2].(map[string]any)["id"] != "project-article" || !reflect.DeepEqual(bbActiveBlocks(t, bb)["biz_coop"].(map[string]any)["fields"].(map[string]any)["html_lines"], []any{"<p>商务</p>"}) {
		t.Fatal("presets lost")
	}
	assets := mods["asset_library"].(map[string]any)["assets"].([]any)
	if len(assets) != len(lib["assets"].([]any))+1 || assets[len(assets)-2].(map[string]any)["url"] != "/assets/custom.jpg" || assets[len(assets)-1].(map[string]any)["id"] != "ft_footer_fbif_mp_qr" {
		t.Fatal("asset overwrite")
	}
	if err := validateRulePresetPayload(active); err != nil {
		t.Fatal(err)
	}
	bb["presets"] = presets[:2]
	mods["asset_library"].(map[string]any)["assets"] = assets[:len(assets)-1]
	if _, err = store.upsertAtRevision(active, active.Version); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		reloaded, err := newRulePresetStore(path).readStoreLocked()
		if err != nil {
			t.Fatal(err)
		}
		r := reloaded.Rules[rule.ID]
		if !r.SiteFooterMigrated || len(r.Versions) != 3 {
			t.Fatal("upgrade repeated")
		}
		m := latestRuleVersion(r).Config["modules"].(map[string]any)
		if len(m["bottom_blocks"].(map[string]any)["presets"].([]any)) != 2 || len(m["asset_library"].(map[string]any)["assets"].([]any)) != len(assets)-1 {
			t.Fatal("deleted preset or asset returned")
		}
	}
}

func TestSiteFooterSafetyAndAssetScope(t *testing.T) {
	for _, url := range []string{"{{asset#x\" onerror=\"alert(1)}}", "{{asset#id}}javascript:alert(1)", "{{asset#-id}}", "javascript:x", "data:image/svg+xml;base64,AA=="} {
		if isSafeBlockImageValue(url) {
			t.Errorf("unsafe %s", url)
		}
	}
	for _, url := range []string{"{{asset#id}}", "{{asset:qr_group}}", "https://example.org/a", "/api/image", "data:image/png;base64,AA=="} {
		if !isSafeBlockImageValue(url) {
			t.Errorf("valid %s", url)
		}
	}
	bt, _ := blockTypeByName("titled_image")
	for _, c := range []string{"", "#abc", "#012345", "#12345678", "rgb(1, 2, 255)", "rgba(1, 2, 3, .4)"} {
		if err := validateBottomBlocksField("test", bt, "title_color", c); err != nil {
			t.Error(c, err)
		}
	}
	for _, c := range []string{"red", "#abc;display:none", "rgba(1,2,3,2)", "rgb(256,1,2)"} {
		if err := validateBottomBlocksField("test", bt, "title_color", c); err == nil {
			t.Error(c)
		}
	}
	cfg := defaultFoodTalksSiteRuleConfig()
	mods := cfg["modules"].(map[string]any)
	bb := mods["bottom_blocks"].(map[string]any)
	p := bb["presets"].([]any)[0].(map[string]any)
	p["match_sources"] = []any{" fbif 食品　创新展 "}
	if validateBottomBlocksModule(bb) == nil {
		t.Fatal("duplicate normalized source")
	}
	delete(p, "match_sources")
	p["match_repost"] = "repost"
	if err := validateBottomBlocksModule(bb); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []any{"", true, "repost", nil} {
		p["tip_mode"] = bad
		if validateBottomBlocksModule(bb) == nil {
			t.Fatal("invalid tip_mode", bad)
		}
	}
	delete(p, "tip_mode")
	p["show_tip"] = true
	if validateBottomBlocksModule(bb) == nil {
		t.Fatal("retired field")
	}
	delete(p, "show_tip")
	payload := rulePreset{BaselineID: foodTalksSiteDefaultRulePresetID, Config: cfg}
	assets := mods["asset_library"].(map[string]any)["assets"].([]any)
	qr := assets[len(assets)-1].(map[string]any)
	qr["scope"] = "ft-series"
	if err := validateRulePresetPayload(payload); err != nil {
		t.Fatal(err)
	}
	qr["scope"] = "fbif"
	err := validateRulePresetPayload(payload)
	if err == nil || !strings.Contains(err.Error(), "project-article") || !strings.Contains(err.Error(), "follow_fbif_mp") || !strings.Contains(err.Error(), "ft_footer_fbif_mp_qr") {
		t.Fatalf("missing scoped asset: %v", err)
	}
	project := bb["presets"].([]any)[1].(map[string]any)
	project["blocks"].(map[string]any)["follow_fbif_mp"].(map[string]any)["enabled"] = false
	if err := validateRulePresetPayload(payload); err != nil {
		t.Fatal(err)
	}
	bb["enabled"] = false
	payload.BaselineID = defaultRulePresetID
	if err := validateRulePresetPayload(payload); err == nil || !strings.Contains(err.Error(), "不适用于 mp") {
		t.Fatalf("channel: %v", err)
	}
	if err := validateBottomBlockReferences(foodTalksSiteDefaultRulePresetID, map[string]any{"bottom_blocks": defaultMpBottomBlocksModuleV2(), "asset_library": defaultAssetLibraryModule()}); err == nil {
		t.Fatal("mp blocks accepted")
	}
}

// 直接读取升级前的完整出厂快照，不能用新版默认值拼出所谓的旧配置。
func siteRuleV22(t *testing.T) ruleDefinition {
	t.Helper()
	raw, err := os.ReadFile("../../testdata/ft-default-v22.json")
	if err != nil {
		t.Fatal(err)
	}
	var s rulePresetSnapshot
	if err := json.Unmarshal(raw, &s); err != nil || s.BuiltinVersion != 22 {
		t.Fatalf("v22 快照无效: %v", err)
	}
	return ruleDefinition{ID: foodTalksSiteDefaultRulePresetID, Name: "常规资讯", BaselineID: foodTalksSiteDefaultRulePresetID,
		BuiltinVersion: s.BuiltinVersion, Versions: []rulePresetVersion{{Version: 7, Config: s.Config, Behavior: s.Behavior}}}
}

func siteStoreWithRule(t *testing.T, rule ruleDefinition, active int) *rulePresetStore {
	t.Helper()
	doc := defaultRuleStoreDocumentV2()
	doc.Rules[rule.ID] = rule
	doc.Accounts[foodTalksSiteRuleAccountID] = ruleAccount{ActiveRuleID: rule.ID, ActiveRuleVersion: active}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "rules.json")
	if err = os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	return newRulePresetStore(path)
}

func TestSiteFooterV22Upgrade(t *testing.T) {
	for _, tc := range []struct {
		name           string
		custom, cloned bool
	}{
		{"出厂", false, false}, {"运营改稿", true, false}, {"自建", false, true}, {"自建并改稿", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rule := siteRuleV22(t)
			if tc.cloned {
				rule.ID, rule.BuiltinVersion = "cloned-v22", 0
			}
			if tc.custom {
				f := rule.Versions[0].Config["modules"].(map[string]any)["fbif_footer"].(map[string]any)
				f["segments"].(map[string]any)["biz_coop"].(map[string]any)["html_lines"].([]any)[0] = "<p>运营专用</p>"
				f["active_preset_id"] = "repost-simple"
			}
			store := siteStoreWithRule(t, rule, 7)
			doc, err := store.readStoreLocked()
			if err != nil {
				t.Fatal(err)
			}
			got := doc.Rules[rule.ID]
			for _, v := range got.Versions {
				if v.ArchivedFooter != nil || v.Config["modules"].(map[string]any)["fbif_footer"] != nil {
					t.Errorf("修订 %d 误归档或仍在使用旧页脚", v.Version)
				}
			}
			current := latestRuleVersion(got)
			mods := current.Config["modules"].(map[string]any)
			bb := mods["bottom_blocks"].(map[string]any)
			byID := map[string]map[string]any{}
			var retained []any
			for _, raw := range bb["presets"].([]any) {
				p := raw.(map[string]any)
				id := p["id"].(string)
				byID[id] = p
				if id != "project-article" {
					retained = append(retained, p)
				}
			}
			for _, id := range []string{"fbif-original", "project-article", "repost-simple"} {
				if byID[id] == nil {
					t.Fatalf("缺方案 %s", id)
				}
				for k, raw := range byID[id]["blocks"].(map[string]any) {
					block := raw.(map[string]any)
					if k != "more_info" && block["frontend_editable"] != true {
						t.Errorf("%s.%s 不能换图", id, k)
					}
				}
			}
			if tc.custom {
				if bb["active_preset_id"] != "repost-simple" || byID["tip-only"] == nil || bbBlock(t, bb, "biz_coop")["fields"].(map[string]any)["html_lines"].([]any)[0] != "<p>运营专用</p>" {
					t.Error("丢失定制内容、旧方案或选择")
				}
			} else if ruleConfigHash(bb, nil) != ruleConfigHash(defaultFoodTalksSiteBottomBlocksModule(), nil) {
				t.Error("未使用新版标准三套方案")
			}
			if !tc.cloned {
				before := got.Versions[0].Config
				if current.Version != 8 || got.BuiltinVersion != currentBuiltinRuleVersion || !strings.Contains(strings.Join(ruleChangedPaths(got, 7), ","), "config.modules.bottom_blocks") {
					t.Error("内置升级未产生真实差异")
				}
				if raw, _ := json.Marshal(before); strings.Contains(string(raw), "project-article") || strings.Contains(string(raw), "ft_footer_fbif_expo_qr") {
					t.Error("历史修订被补进了新拖尾或素材")
				}
				hash := ruleConfigHash(before, nil)
				mods["asset_library"].(map[string]any)["assets"].([]any)[0].(map[string]any)["label"] = "新素材"
				bbBlock(t, bb, "logo")["enabled"] = false
				current.Config["image"].(map[string]any)["width"] = 780
				if ruleConfigHash(before, nil) != hash {
					t.Error("修订间共享嵌套配置")
				}
			}
			active, err := store.activeForAccount(foodTalksSiteRuleAccountID)
			if err != nil || active.Version != current.Version || !got.SiteFooterMigrated {
				t.Fatalf("迁移未生效或重复升级: %v", err)
			}
			fresh := active.Config["modules"].(map[string]any)
			for _, id := range []string{"ft_footer_fbif_mp_qr", "ft_footer_fbif_expo_qr"} {
				raw, _ := json.Marshal(fresh["asset_library"])
				if strings.Count(string(raw), id) != 1 {
					t.Errorf("素材 %s 缺失或重复", id)
				}
			}
			fresh["bottom_blocks"].(map[string]any)["presets"] = retained
			if _, err := store.upsertAtRevision(active, active.Version); err != nil {
				t.Fatal(err)
			}
			for range 2 {
				reloaded, err := newRulePresetStore(store.path).activeForAccount(foodTalksSiteRuleAccountID)
				raw, _ := json.Marshal(reloaded.Config)
				if err != nil || reloaded.Version != current.Version+1 || strings.Contains(string(raw), "project-article") {
					t.Fatalf("删除后方案复活或重复升级: %v", err)
				}
			}
		})
	}
}

func TestSiteFooterV22OnlyArchiveIndependentEdits(t *testing.T) {
	for _, custom := range []bool{false, true} {
		rule := siteRuleV22(t)
		mods := rule.Versions[0].Config["modules"].(map[string]any)
		bbBlock(t, mods["bottom_blocks"].(map[string]any), "logo")["enabled"] = false
		if custom {
			mods["fbif_footer"].(map[string]any)["enabled"] = false
		}
		doc := normalizeRuleStoreDocument(builtinVersionStoreDoc(rule))
		v := latestRuleVersion(doc.Rules[rule.ID])
		bb := v.Config["modules"].(map[string]any)["bottom_blocks"].(map[string]any)
		if bbBlock(t, bb, "logo")["enabled"] != false || (v.ArchivedFooter != nil) != custom {
			t.Errorf("未保留布局或错误归档，旧页脚有定制=%t", custom)
		}
	}
}

func TestSiteFooterMissingHistoricalAsset(t *testing.T) {
	rule := siteRuleV22(t)
	current := rule.Versions[0]
	current.Config = cloneRuleMap(current.Config)
	current.Version++
	rule.Versions = append(rule.Versions, current)
	rule.Versions[0].Config["modules"].(map[string]any)["asset_library"].(map[string]any)["assets"] = []any{}
	store := siteStoreWithRule(t, rule, 8)
	for _, isPaused := range []bool{true, false} {
		store.writesPaused = func() bool { return isPaused }
		if _, err := store.list(); err != nil {
			t.Fatalf("历史缺图锁住后台: %v", err)
		}
	}
	active, err := store.activeForAccount(foodTalksSiteRuleAccountID)
	if err != nil {
		t.Fatal(err)
	}
	active.Config["modules"].(map[string]any)["asset_library"].(map[string]any)["assets"] = []any{}
	if _, err := store.upsertAtRevision(active, active.Version); err == nil || !strings.Contains(err.Error(), "ft_footer_") {
		t.Fatalf("新修订缺图必须拦截: %v", err)
	}
	doc, err := store.readStoreLocked()
	if err != nil {
		t.Fatal(err)
	}
	doc.Accounts[foodTalksSiteRuleAccountID] = ruleAccount{ActiveRuleID: rule.ID, ActiveRuleVersion: 7}
	if err := validateMigratedFooters(doc); err == nil {
		t.Fatal("正在生效的旧修订缺图必须拦截")
	}
}

func TestSiteSubmissionUpgradePreservesEditsAndHistory(t *testing.T) {
	doc := defaultRuleStoreDocumentV2()
	site := doc.Rules[foodTalksSiteDefaultRulePresetID]
	site.BuiltinVersion = 23
	v := latestRuleVersion(site)
	v.Config["unpublish_window_hours"] = "71"
	list := v.Behavior["lists"].(map[string]any)
	list["repost_recommendations"] = []any{"编辑专用"}
	presets := func(v rulePresetVersion) []any {
		return v.Config["modules"].(map[string]any)["bottom_blocks"].(map[string]any)["presets"].([]any)
	}
	fields := func(p any) map[string]any {
		return p.(map[string]any)["blocks"].(map[string]any)["biz_coop"].(map[string]any)["fields"].(map[string]any)
	}
	stock := fields(presets(v)[0])["html_lines"].([]any)
	old := strings.Replace(stock[0].(string), "*<a ", "<a ", 1)
	stock[0], stock[1] = old, "<p>运营名片</p>"
	fields(presets(v)[2])["html_lines"] = []any{"<p>手写资讯投稿</p>"}
	doc.Rules[site.ID] = site
	mp := doc.Rules[foodTalksMpDefaultRulePresetID]
	mp.BuiltinVersion = 18
	latestRuleVersion(mp).Behavior["params"].(map[string]any)["site_footer_start_regex"].(map[string]any)["default"] = "运营自定义"
	doc.Rules[mp.ID] = mp
	if !needsSiteFooterMigration(doc) {
		t.Error("已迁移 v23 仍需持久化这次修正")
	}
	upgraded := normalizeRuleStoreDocument(doc)
	got := upgraded.Rules[site.ID]
	now := latestRuleVersion(got)
	line := fields(presets(now)[0])["html_lines"].([]any)
	if got.BuiltinVersion != currentBuiltinRuleVersion || now.Version != v.Version+1 || !strings.Contains(line[0].(string), "*<a ") || line[1] != "<p>运营名片</p>" ||
		now.Config["unpublish_window_hours"] != "71" || fields(presets(now)[2])["html_lines"].([]any)[0] != "<p>手写资讯投稿</p>" ||
		!reflect.DeepEqual(now.Behavior["lists"].(map[string]any)["repost_recommendations"], []any{"编辑专用"}) {
		t.Fatal("只更新旧出厂投稿行，不重置运营文案、素材或其他设置")
	}
	if fields(presets(got.Versions[0])[0])["html_lines"].([]any)[0] != old {
		t.Fatal("历史修订被改写")
	}
	if latestRuleVersion(upgraded.Rules[mp.ID]).Behavior["params"].(map[string]any)["site_footer_start_regex"].(map[string]any)["default"] != "运营自定义" {
		t.Fatal("公众号自定义截尾规则被覆盖")
	}
	if needsSiteFooterMigration(upgraded) || latestRuleVersion(normalizeRuleStoreDocument(upgraded).Rules[site.ID]).Version != now.Version {
		t.Fatal("重复迁移")
	}
}

func TestSiteCreditPatternsV25UpgradePreservesCustomization(t *testing.T) {
	doc := defaultRuleStoreDocumentV2()
	site := doc.Rules[foodTalksSiteDefaultRulePresetID]
	site.BuiltinVersion = 24
	sv := latestRuleVersion(site)
	sp := sv.Behavior["params"].(map[string]any)
	sp["tail_credit_regex"].(map[string]any)["default"] = legacyTailCreditRegexV24
	sp["caption_lead_regex"].(map[string]any)["default"] = legacyCaptionLeadRegexV24
	sp["repost_source_regex"].(map[string]any)["default"] = legacyRepostSourceRegexV24
	// 运营在 v24 刻意去掉了投稿行星号和“更多精彩文章”：v24→v25 升级绝不能重跑 v24 迁移把它们补回。
	presets := sv.Config["modules"].(map[string]any)["bottom_blocks"].(map[string]any)["presets"].([]any)
	stockLines := presets[0].(map[string]any)["blocks"].(map[string]any)["biz_coop"].(map[string]any)["fields"].(map[string]any)["html_lines"].([]any)
	noStarLine := strings.Replace(stockLines[0].(string), "*<a ", "<a ", 1)
	stockLines[0] = noStarLine
	sv.Behavior["lists"].(map[string]any)["repost_recommendations"] = []any{"视频号推荐内容", "视频号推荐", "往期推荐", "更多精彩内容", "推荐阅读", "往期好文", "每日热文推荐"}
	doc.Rules[site.ID] = site

	series := doc.Rules[foodTalksSeriesSiteDefaultRulePresetID]
	series.BuiltinVersion = 17
	rv := latestRuleVersion(series)
	rp := rv.Behavior["params"].(map[string]any)
	rp["tail_credit_regex"].(map[string]any)["default"] = "^运营自定义署名："
	rp["caption_lead_regex"].(map[string]any)["default"] = legacyCaptionLeadRegexV24
	doc.Rules[series.ID] = series

	if !needsSiteFooterMigration(doc) {
		t.Fatal("v24/v17 需触发内置正则升级")
	}
	upgraded := normalizeRuleStoreDocument(doc)
	gotSiteVer := latestRuleVersion(upgraded.Rules[site.ID])
	gotSite := gotSiteVer.Behavior["params"].(map[string]any)
	if gotSite["tail_credit_regex"].(map[string]any)["default"] != tailCreditRegexDefault ||
		gotSite["caption_lead_regex"].(map[string]any)["default"] != siteCaptionLeadRegexDefault ||
		gotSite["repost_source_regex"].(map[string]any)["default"] != siteRepostSourceRegexDefault {
		t.Fatalf("未修改的旧出厂署名正则未升级: %+v", gotSite)
	}
	gotPresets := gotSiteVer.Config["modules"].(map[string]any)["bottom_blocks"].(map[string]any)["presets"].([]any)
	gotLine0 := gotPresets[0].(map[string]any)["blocks"].(map[string]any)["biz_coop"].(map[string]any)["fields"].(map[string]any)["html_lines"].([]any)[0]
	if gotLine0 != noStarLine {
		t.Fatalf("v24→v25 不得重跑 v24 投稿行迁移覆盖运营删掉的星号: %v", gotLine0)
	}
	gotRecs := gotSiteVer.Behavior["lists"].(map[string]any)["repost_recommendations"].([]any)
	for _, r := range gotRecs {
		if r == "更多精彩文章" {
			t.Fatalf("v24→v25 不得补回运营在 v24 删掉的“更多精彩文章”: %v", gotRecs)
		}
	}
	gotSeries := latestRuleVersion(upgraded.Rules[series.ID]).Behavior["params"].(map[string]any)
	if gotSeries["tail_credit_regex"].(map[string]any)["default"] != "^运营自定义署名：" {
		t.Fatalf("运营自定义的 tail_credit_regex 不得被覆盖: %v", gotSeries["tail_credit_regex"])
	}
	if gotSeries["caption_lead_regex"].(map[string]any)["default"] != siteCaptionLeadRegexDefault {
		t.Fatalf("系列默认未修改的 caption_lead_regex 应升级: %v", gotSeries["caption_lead_regex"])
	}
	if needsSiteFooterMigration(upgraded) {
		t.Fatal("升级后不应重复迁移")
	}
}
