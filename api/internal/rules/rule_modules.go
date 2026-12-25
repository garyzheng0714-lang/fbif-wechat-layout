package rules

// rule_modules.go — 规则里的模块一张表：扁平参数组（保存时展平进顶层参数）和整块往返的结构化模块，
// 各自怎么校验，每条内置规则带哪些模块、默认是什么。每条内置规则在这里显式列自己的模块，
// 不靠复制别的账号再清空（红线 22）。validateRuleConfigKeys、mergeRuleDefaults、内置规则的 modules
// 和生成给网页的 STRUCTURED_RULE_MODULES 都读它。

import "sync"

type ruleModule struct {
	name string
	// fields 非空 = 扁平参数组，按表里的先后展平。
	fields []string
	// validate 结构化模块的内容校验；nil = 不查内容。
	validate func(any) error
	// whenNotStored 存着的规则没有这个模块时用它，而不是基线默认。
	whenNotStored func() map[string]any
	// defaults 内置规则编号 → 默认值；没列的内置规则不带这个模块。
	defaults map[string]func() map[string]any
}

func (m ruleModule) flat() bool { return len(m.fields) > 0 }

var (
	ruleModuleTableOnce sync.Once
	cachedRuleModules   []ruleModule
	cachedRuleModuleMap map[string]ruleModule
)

func ruleModuleTable() []ruleModule {
	ruleModuleTableOnce.Do(func() {
		cachedRuleModules = buildRuleModuleTable()
		cachedRuleModuleMap = make(map[string]ruleModule, len(cachedRuleModules))
		for _, m := range cachedRuleModules {
			cachedRuleModuleMap[m.name] = m
		}
	})
	return cachedRuleModules
}

func buildRuleModuleTable() []ruleModule {
	allBuiltin := func(fn func() map[string]any, except map[string]func() map[string]any) map[string]func() map[string]any {
		out := map[string]func() map[string]any{}
		for _, id := range builtinRulePresetIDs {
			out[id] = fn
		}
		for id, other := range except {
			out[id] = other
		}
		return out
	}
	return []ruleModule{
		{name: "theme", fields: []string{"font_size", "heading_size", "line_height", "letter_spacing", "paragraph_margin_x", "paragraph_gap", "font_family", "text_color", "link_color", "muted_color", "justify_paragraphs", "tip_title_color", "tip_body_color"}},
		{name: "supporting", fields: []string{"caption_font_size", "author_font_size", "tip_font_size", "attribution_font_size", "blockquote_padding_left", "blockquote_border_width", "md_heading_max_chars", "decorative_image_max_px"}},
		{name: "more_articles", fields: []string{"more_articles_enabled", "more_articles_slots", "more_articles_default_cards", "banner_overlay_alpha", "banner_title_x", "banner_title_y", "banner_title_width", "banner_title_box_height", "banner_title_font_size", "banner_title_line_height", "banner_title_max_lines"}},
		{name: "table", fields: []string{"table_header_bg", "table_header_text_color", "table_header_bold", "table_border_color", "table_font_size", "table_cell_padding"}},
		{name: "workflow", fields: []string{"footer_enabled", "skip_upload", "unpublish_window_hours"}},
		{
			name: "mctoc",
			defaults: map[string]func() map[string]any{
				foodTalksSiteDefaultRulePresetID:       enabledMctocModule,
				foodTalksSeriesSiteDefaultRulePresetID: enabledMctocModule,
			},
		},
		{
			name:     "ft_series_materials",
			validate: validateFtSeriesMaterialsModule,
			defaults: map[string]func() map[string]any{
				foodTalksDefaultRulePresetID:   defaultFtSeriesMaterialsModule,
				foodTalksMpDefaultRulePresetID: foodTalksMpMaterialsModule,
			},
		},
		{
			name:     "asset_library",
			validate: validateAssetLibraryModule,
			defaults: allBuiltin(defaultAssetLibraryModule, map[string]func() map[string]any{
				foodTalksDefaultRulePresetID:     nil,
				foodTalksSiteDefaultRulePresetID: defaultSiteAssetLibraryModule,
			}),
		},
		{
			name:     "bottom_blocks",
			validate: validateBottomBlocksModule,
			defaults: map[string]func() map[string]any{
				defaultRulePresetID:                    defaultMpBottomBlocksModuleV2,
				wowFoodDefaultRulePresetID:             emptyBottomBlocksModule,
				foodTalksSiteDefaultRulePresetID:       defaultFoodTalksSiteBottomBlocksModule,
				foodTalksSeriesSiteDefaultRulePresetID: defaultFtSeriesSiteBottomBlocksModule,
				foodTalksDefaultRulePresetID:           defaultSeriesBottomBlocksModule,
				foodTalksMpDefaultRulePresetID:         defaultFoodTalksMpBottomBlocksModule,
			},
		},
		{
			name:          "article_footer_defaults",
			validate:      validateArticleFooterDefaultsModule,
			whenNotStored: disabledArticleFooterDefaultsModule,
			defaults:      allBuiltin(disabledArticleFooterDefaultsModule, map[string]func() map[string]any{defaultRulePresetID: defaultArticleFooterDefaultsModule}),
		},
	}
}

var builtinRulePresetIDs = []string{
	defaultRulePresetID,
	wowFoodDefaultRulePresetID,
	foodTalksSiteDefaultRulePresetID,
	foodTalksSeriesSiteDefaultRulePresetID,
	foodTalksDefaultRulePresetID,
	foodTalksMpDefaultRulePresetID,
}

func ruleModuleByName(name string) (ruleModule, bool) {
	ruleModuleTable()
	m, ok := cachedRuleModuleMap[name]
	return m, ok
}

// builtinRuleModules 一条内置规则的 modules：按表取它列了默认的模块。
func builtinRuleModules(presetID string) map[string]any {
	out := map[string]any{}
	for _, m := range ruleModuleTable() {
		if fn := m.defaults[presetID]; fn != nil {
			out[m.name] = fn()
		}
	}
	return out
}

// flatRuleModuleNames 扁平参数组按展平先后排。
func flatRuleModuleNames() []string {
	var out []string
	for _, m := range ruleModuleTable() {
		if m.flat() {
			out = append(out, m.name)
		}
	}
	return out
}

func structuredRuleModuleNames() []string {
	var out []string
	for _, m := range ruleModuleTable() {
		if !m.flat() {
			out = append(out, m.name)
		}
	}
	return out
}

func enabledMctocModule() map[string]any { return map[string]any{"enabled": true} }

// emptyBottomBlocksModule 底部无内容（不继承别的账号的底部）。
func emptyBottomBlocksModule() map[string]any {
	return map[string]any{"schema_version": 2, "enabled": false, "presets": []any{}}
}
