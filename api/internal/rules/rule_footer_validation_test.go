package rules

import (
	"regexp"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/plaintext"
)

func anyStringSlice(raw any) []string {
	arr, _ := raw.([]any)
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// 红线 M1：FoodTalks 规则带 bottom_blocks 多方案拖尾 + 识别正则，应能通过保存校验（往返），且旧 fbif_footer 被拒绝保存、读盘自动迁移。
func TestValidateFooterLibraryAndRegex(t *testing.T) {
	cfg := defaultFoodTalksSiteRuleConfig()
	if err := validateRuleConfig(cfg); err != nil {
		t.Fatalf("默认 FoodTalks 规则 config（含 bottom_blocks 多方案）应通过校验，却报错: %v", err)
	}
	beh := defaultFoodTalksSiteRuleBehavior()
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err != nil {
		t.Fatalf("默认 FoodTalks behavior（含识别正则）应通过校验，却报错: %v", err)
	}

	modules := cfg["modules"].(map[string]any)
	if _, exists := modules["fbif_footer"]; exists {
		t.Fatalf("默认 FoodTalks 规则不应再含已退役的 fbif_footer")
	}
	bb := modules["bottom_blocks"].(map[string]any)
	presets := bb["presets"].([]any)
	var origPreset, projectPreset map[string]any
	for _, rp := range presets {
		pm := rp.(map[string]any)
		switch pm["id"] {
		case "fbif-original":
			origPreset = pm
		case "project-article":
			projectPreset = pm
		}
	}
	if origPreset == nil || projectPreset == nil {
		t.Fatalf("默认 FoodTalks bottom_blocks 应包含常规原创和项目推文方案，实际 presets=%v", presets)
	}
	origBlocks := origPreset["blocks"].(map[string]any)
	biz := strings.Join(anyStringSlice(origBlocks["biz_coop"].(map[string]any)["fields"].(map[string]any)["html_lines"]), "\n")
	group := strings.Join(anyStringSlice(origBlocks["join_group"].(map[string]any)["fields"].(map[string]any)["html_lines"]), "\n")
	if !strings.Contains(biz, assetRefID("ft_footer_bobo_card")) {
		t.Fatalf("常规原创商务合作块应输出 Bobo 二维码，实际: %s", biz)
	}
	if strings.Contains(group, "bobo-card") || strings.Contains(group, assetRefID("ft_footer_bobo_card")) || strings.Contains(group, assetRefID("ft_footer_banner")) {
		t.Fatalf("常规原创加群块只应包含群二维码，不应混入 Bobo 二维码，实际: %s", group)
	}
	projBlocks := projectPreset["blocks"].(map[string]any)
	expo := projBlocks["follow_expo"].(map[string]any)["fields"].(map[string]any)
	fbifMp := projBlocks["follow_fbif_mp"].(map[string]any)["fields"].(map[string]any)
	if expo["title"] != "关注FBIF食品创新展" || expo["image"] != assetRefID("ft_footer_fbif_expo_qr") {
		t.Fatalf("项目推文应含关注FBIF食品创新展二维码块，实际: %v", expo)
	}
	if fbifMp["title"] != "关注FBIF食品饮料创新公众号" || fbifMp["image"] != assetRefID("ft_footer_fbif_mp_qr") {
		t.Fatalf("项目推文应含关注FBIF食品饮料创新公众号二维码块，实际: %v", fbifMp)
	}
	sources := anyStringSlice(projectPreset["match_sources"])
	if len(sources) != 1 || sources[0] != "FBIF食品创新展" {
		t.Fatalf("项目推文应按明确来源 FBIF食品创新展 自动匹配，实际: %v", sources)
	}
}

func TestFoodTalksSubmissionFooter(t *testing.T) {
	modules := defaultFoodTalksSiteRuleConfig()["modules"].(map[string]any)
	preset := modules["bottom_blocks"].(map[string]any)["presets"].([]any)[0].(map[string]any)
	block := preset["blocks"].(map[string]any)["biz_coop"].(map[string]any)
	lines := anyStringSlice(block["fields"].(map[string]any)["html_lines"])
	if len(lines) != 2 || !strings.Contains(lines[1], assetRefID("ft_footer_bobo_card")) {
		t.Fatalf("商务合作块应输出投稿行和 Bobo 名片，实际为 %v", lines)
	}
	text := plaintext.HTMLToPlain(lines[0])
	if text != "*资讯投稿欢迎点击提交，商务合作请查看“FoodTalks商务合作方案”，并联系Bobo。" ||
		strings.Count(lines[0], "<a ") != 2 ||
		!strings.Contains(lines[0], `href="https://mp.foodtalks.cn/" target="_blank" rel="noopener">资讯投稿</a>`) ||
		!strings.Contains(lines[0], `href="https://www.foodtalks.cn/news/30752" target="_blank" rel="noopener">FoodTalks商务合作方案</a>`) {
		t.Errorf("投稿和商务合作应分别链接到投稿入口和原方案，实际为 %s", lines[0])
	}

	// 单篇关掉提示声明后，转成公众号稿仍须从投稿行起去掉 FoodTalks 页脚。
	params := defaultFoodTalksMpRuleBehavior()["params"].(map[string]any)
	start := regexp.MustCompile(params["site_footer_start_regex"].(map[string]any)["default"].(string))
	for _, line := range []string{text, strings.TrimPrefix(text, "*"), "＊ " + strings.TrimPrefix(text, "*"), "*资讯投稿与商务合作，请查看“FoodTalks商务合作方案”，并联系Bobo。"} {
		if !start.MatchString(line) {
			t.Errorf("未识别 FoodTalks 页脚 %q", line)
		}
	}
	if start.MatchString("资讯投稿欢迎点击提交按钮查看审核进度。") {
		t.Error("正文提到资讯投稿不能截断后文")
	}
}

func TestValidateFtSeriesSiteFooterDefaults(t *testing.T) {
	cfg := defaultFoodTalksSeriesSiteRuleConfig()
	if err := validateRuleConfig(cfg); err != nil {
		t.Fatalf("FoodTalks·什么是系列默认规则 config 应通过校验，却报错: %v", err)
	}
	beh := defaultFoodTalksSeriesSiteRuleBehavior()
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err != nil {
		t.Fatalf("FoodTalks·什么是系列默认 behavior 应通过校验，却报错: %v", err)
	}

	modules := cfg["modules"].(map[string]any)
	bb := modules["bottom_blocks"].(map[string]any)
	preset := bb["presets"].([]any)[0].(map[string]any)
	order := anyStringSlice(preset["order"])
	blocks := preset["blocks"].(map[string]any)
	linesOf := func(id string) string {
		return strings.Join(anyStringSlice(blocks[id].(map[string]any)["fields"].(map[string]any)["html_lines"]), "\n")
	}
	biz := linesOf("biz_coop")
	bd := linesOf("bd_card")
	coopTable := linesOf("coop_table")
	group := linesOf("join_group")
	follow := linesOf("follow_account")

	wantOrder := []string{"biz_coop", "bd_card", "coop_table", "join_group", "follow_account", "logo", "more_info"}
	if strings.Join(order, ",") != strings.Join(wantOrder, ",") {
		t.Fatalf("什么是系列页脚顺序应是商务合作文案→BD名片→相关合作表→后续二维码，实际: %#v", order)
	}
	if strings.Contains(biz, "相关合作") || !strings.Contains(biz, "线上名片") {
		t.Fatalf("商务合作段只应包含标题和两段文案，不能吞掉相关合作表，实际: %s", biz)
	}
	if !strings.Contains(bd, assetRefID("ftss_bd_soso")) {
		t.Fatalf("默认 BD 名片应使用 Soso 素材引用，实际: %s", bd)
	}
	if !strings.Contains(coopTable, "相关合作") || !strings.Contains(coopTable, "食品雷达") || !strings.Contains(coopTable, "更多合作，请点击") {
		t.Fatalf("相关合作表应独立成段并包含成品表格内容，实际: %s", coopTable)
	}
	if !strings.Contains(group, "加入FBIF饮料群") || !strings.Contains(group, `width="150" height="150"`) {
		t.Fatalf("加群段应是饮料群标题 + 150x150 二维码，实际: %s", group)
	}
	if strings.Contains(group, assetRefID("ftss_bd_soso")) || strings.Contains(group, assetRefID("ft_footer_bobo_card")) || strings.Contains(group, "bobo-card") {
		t.Fatalf("什么是系列加群段只应包含饮料群二维码，不能混入 BD/Bobo 名片，实际: %s", group)
	}
	if !strings.Contains(follow, "关注FoodTalks什么是系列公众号") || !strings.Contains(follow, `height="180"`) {
		t.Fatalf("关注公众号段应使用正确标题和 600x180 二维码，实际: %s", follow)
	}
}

func wrapSingleRichHTMLModule(lines ...any) map[string]any {
	return map[string]any{
		"schema_version":   float64(2),
		"enabled":          true,
		"active_preset_id": "default",
		"presets": []any{map[string]any{
			"id":    "default",
			"name":  "页脚",
			"order": []any{"biz_coop"},
			"blocks": map[string]any{
				"biz_coop": map[string]any{
					"type":    "rich_html",
					"enabled": true,
					"fields":  map[string]any{"html_lines": lines},
				},
			},
		}},
	}
}

func TestFooterModuleRejectsUnsafeHTML(t *testing.T) {
	tests := map[string]string{
		"event attr":               `<p onclick="evil()">x</p>`,
		"encoded script scheme":    `<a href="java&#x73;cript:alert(1)">x</a>`,
		"iframe srcdoc":            `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
		"object":                   `<object data="https://example.com/x"></object>`,
		"embed":                    `<embed src="https://example.com/x">`,
		"form":                     `<form action="/x"><input name="x"></form>`,
		"meta refresh":             `<meta http-equiv="refresh" content="0;url=https://example.com">`,
		"svg":                      `<svg><a href="javascript:alert(1)">x</a></svg>`,
		"image script scheme":      `<img src="JaVaScRiPt:alert(1)">`,
		"image SVG data URI":       `<img src="data:image/svg+xml,&lt;svg onload=alert(1)&gt;">`,
		"image srcset":             `<img src="https://example.com/a.png" srcset="javascript:alert(1) 2x">`,
		"style URL":                `<p style="background-color:url(https://example.com/x)">x</p>`,
		"style positioning":        `<p style="position:fixed">x</p>`,
		"CSS escape":               `<p style="color:\6a avascript">x</p>`,
		"oversized CSS width":      `<p style="width:999999px">x</p>`,
		"oversized image":          `<img src="https://example.com/a.png" width="999999">`,
		"blank target no noopener": `<a href="https://example.com" target="_blank">x</a>`,
		"HTML comment":             `<p><!-- hidden --></p>`,
	}
	for name, fragment := range tests {
		t.Run(name, func(t *testing.T) {
			err := validateBottomBlocksModule(wrapSingleRichHTMLModule(fragment))
			if err == nil {
				t.Fatalf("unsafe footer fragment should be rejected: %s", fragment)
			}
			if !strings.Contains(err.Error(), "line 0") {
				t.Fatalf("error should point to the exact footer line, got: %v", err)
			}
		})
	}
}

func TestFooterModuleAcceptsEditedContent(t *testing.T) {
	good := map[string]any{
		"schema_version":   float64(2),
		"enabled":          true,
		"active_preset_id": "podcast",
		"presets": []any{
			map[string]any{
				"id":            "podcast",
				"name":          "播客专用",
				"tip_mode":      "always",
				"match_sources": []any{"FBIF播客"},
				"order":         []any{"join_group"},
				"blocks": map[string]any{
					"join_group": map[string]any{
						"type":    "titled_image",
						"enabled": true,
						"fields": map[string]any{
							"title": "加入播客听友群",
							"image": "https://static.foodtalks.cn/image/news/new-qr.png",
							"width": float64(600),
						},
					},
				},
			},
		},
	}
	if err := validateBottomBlocksModule(good); err != nil {
		t.Fatalf("合法的编辑后多方案拖尾（新增标题配图预设+匹配来源）应通过，却报错: %v", err)
	}
	// 旧版 fbif_footer 字段已退役，新保存必须拒绝。
	if err := validateRuleConfig(map[string]any{"modules": map[string]any{"fbif_footer": map[string]any{"enabled": true}}}); err == nil {
		t.Fatal("已退役的 fbif_footer 模块不应再被新保存接受")
	}
	// 存量规则库里的 fbif_footer 经 mergeRuleDefaults 读盘后应无损迁移为多预设 bottom_blocks 并清掉 fbif_footer。
	legacy := map[string]any{
		"modules": map[string]any{
			"fbif_footer": map[string]any{
				"enabled":          true,
				"active_preset_id": "custom-p",
				"segment_order":    []any{"biz_coop", "logo"},
				"segments": map[string]any{
					"biz_coop": map[string]any{"html_lines": []any{"<p>商务</p>"}},
					"logo":     map[string]any{"html_lines": []any{`<p><img src="{{asset#ft_footer_logo}}" /></p>`}},
				},
				"presets": []any{
					map[string]any{"id": "custom-p", "name": "自建预设", "segments": map[string]any{"tip": false, "biz_coop": true, "logo": false}},
				},
			},
		},
	}
	migrated := mergeRuleDefaults(foodTalksSiteDefaultRulePresetID, legacy)
	migMods := migrated["modules"].(map[string]any)
	if _, exists := migMods["fbif_footer"]; exists {
		t.Fatal("迁移后不应残留 fbif_footer")
	}
	migPresets := migMods["bottom_blocks"].(map[string]any)["presets"].([]any)
	if len(migPresets) != 1 || migPresets[0].(map[string]any)["id"] != "custom-p" || migPresets[0].(map[string]any)["tip_mode"] != "never" {
		t.Fatalf("存量自建预设应无损迁移进 bottom_blocks，实际: %v", migPresets)
	}
}

func TestFooterModuleAcceptsControlledTableAndAssetReferences(t *testing.T) {
	good := wrapSingleRichHTMLModule(
		`<table style="border-collapse: collapse; width: 100%;"><tbody><tr><td colspan="3" style="border: 1px solid #7f7f7f; padding: 8px; text-align: center; background-color: #01396a; color: #ffffff; font-size: 16px;"><strong>合作方案</strong></td></tr></tbody></table>`,
		`<p><img class="mc-img" style="display: block; margin-left: auto; margin-right: auto; max-width: 100%; height: auto;" src="{{asset#ft_footer_logo}}" alt="FoodTalks logo" width="130" height="27" border="0"></p>`,
	)
	if err := validateBottomBlocksModule(good); err != nil {
		t.Fatalf("controlled footer table and asset reference should pass: %v", err)
	}
}

func TestFooterModuleRejectsDangerousMarkupSplitAcrossLines(t *testing.T) {
	bad := wrapSingleRichHTMLModule(
		`<img src="https://example.com/x.png"`,
		` onerror="alert(1)">`,
	)
	if err := validateBottomBlocksModule(bad); err == nil {
		t.Fatal("footer HTML must be validated again after html_lines are joined")
	}
}

func TestBottomBlocksRejectUnsafeRawHTML(t *testing.T) {
	module := map[string]any{
		"schema_version":   float64(2),
		"enabled":          true,
		"active_preset_id": "default",
		"presets": []any{map[string]any{
			"id":    "default",
			"order": []any{"unsafe"},
			"blocks": map[string]any{
				"unsafe": map[string]any{
					"type":   "rich_html",
					"fields": map[string]any{"html_lines": []any{`<img src="https://example.com/x.png" onerror="alert(1)">`}},
				},
			},
		}},
	}
	if err := validateBottomBlocksModule(module); err == nil {
		t.Fatal("bottom_blocks rich_html must use the same footer HTML policy")
	}
}

func TestBehaviorRejectsBadRegex(t *testing.T) {
	beh := map[string]any{"author_regex": "([unclosed"}
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err == nil {
		t.Fatal("非法正则应被拒绝")
	}
}

func TestBehaviorRejectsBrowserUnsafeRegex(t *testing.T) {
	tests := []struct {
		name     string
		behavior map[string]any
		path     string
	}{
		{
			name:     "nested repetition in top-level field",
			behavior: map[string]any{"author_regex": `(a+)+$`},
			path:     "behavior.author_regex",
		},
		{
			name: "ambiguous repetition in param",
			behavior: map[string]any{"params": map[string]any{
				"author_line_regex": map[string]any{"type": "string", "default": `(a|aa)+$`},
			}},
			path: "behavior.params.author_line_regex.default",
		},
		{
			name: "multiple unbounded wildcards in list",
			behavior: map[string]any{"lists": map[string]any{
				"wechat_trailer_markers": []any{`.*separator.*`},
			}},
			path: "behavior.lists.wechat_trailer_markers[0]",
		},
		{
			name: "JS-incompatible scoped flags",
			behavior: map[string]any{"params": map[string]any{
				"footer_prompt_detection_regex": map[string]any{"type": "string", "default": `(?i:unsafe)`},
			}},
			path: "behavior.params.footer_prompt_detection_regex.default",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, tc.behavior)
			if err == nil {
				t.Fatal("可能触发浏览器回溯爆炸或与 JS 不兼容的正则应被拒绝")
			}
			if !strings.Contains(err.Error(), tc.path) {
				t.Fatalf("错误应指出精确规则路径 %q，实际: %v", tc.path, err)
			}
		})
	}
}

func TestBrowserSafeRegexAllowsBoundedWildcards(t *testing.T) {
	pattern := `长按.{0,4}识别.{0,2}二维码`
	if err := validateBrowserSafeRegex("behavior.test", pattern, 300); err != nil {
		t.Fatalf("小范围、有上界的通配符是现有合法规则，不应被拒绝: %v", err)
	}
}

// 红线下放：公众号识别正则进 behavior.params（{type:string,default}），默认值应通过保存校验。
func TestValidatePublicAccountRegexParams(t *testing.T) {
	beh := defaultRuleBehavior() // 含 author_line_regex / source_line_regex / footer_prompt_* 等
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err != nil {
		t.Fatalf("公众号默认 behavior（含识别正则 params）应通过校验，却报错: %v", err)
	}
}

// 红线下放：behavior.lists（网站识别词表/标记）应能编辑后保存（往返）。
func TestBehaviorListsRoundTrip(t *testing.T) {
	beh := map[string]any{
		"lists": map[string]any{
			"wechat_trailer_markers": []any{`/\s*更多文章\s*/`, `(?i)fbifmedia`},
			"image_caption_keywords": []any{"图片来源", "Source"},
		},
	}
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err != nil {
		t.Fatalf("编辑后的 behavior.lists 应通过校验，却报错: %v", err)
	}
}

// behavior.lists 中标记/正则项若非法正则，应被拒绝（防后台误配导致整篇渲染崩）。
func TestBehaviorListsRejectsBadRegex(t *testing.T) {
	beh := map[string]any{"lists": map[string]any{"wechat_trailer_markers": []any{"([unclosed"}}}
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err == nil {
		t.Fatal("behavior.lists 中非法正则应被拒绝")
	}
}

// 红线下放：mergeRuleBehavior（下发链路）必须透传网站 lists + 扁平识别正则，
// 否则服务端配置传不到客户端，规则"后台可配"名存实亡。
func TestMergeRuleBehaviorPreservesSiteFields(t *testing.T) {
	stored := defaultFoodTalksSiteRuleBehavior()
	merged := mergeRuleBehavior(foodTalksSiteDefaultRulePresetID, stored)
	lists, ok := merged["lists"].(map[string]any)
	if !ok || lists["wechat_trailer_markers"] == nil {
		t.Fatalf("下发后应保留 behavior.lists.wechat_trailer_markers，实际 lists=%v", merged["lists"])
	}
	if merged["author_regex"] == nil || merged["ref_header_regex"] == nil {
		t.Fatalf("下发后应保留网站扁平识别正则 author_regex/ref_header_regex")
	}
	// 客户端编辑 lists 后下发也应保留覆盖值。
	edited := map[string]any{"lists": map[string]any{"title_keywords": []any{"自定义标题词"}}}
	m2 := mergeRuleBehavior(foodTalksSiteDefaultRulePresetID, edited)
	got, _ := m2["lists"].(map[string]any)
	arr, _ := got["title_keywords"].([]any)
	if len(arr) != 1 || arr[0] != "自定义标题词" {
		t.Fatalf("下发应保留编辑后的 lists.title_keywords，实际=%v", got["title_keywords"])
	}
}

// behavior.lists 中含不安全 HTML 的词条应被拒绝（XSS 防护）。
func TestBehaviorListsRejectsUnsafeHTML(t *testing.T) {
	beh := map[string]any{"lists": map[string]any{"image_caption_keywords": []any{`<script>x</script>`}}}
	if err := validateRuleBehaviorPayload(foodTalksSiteDefaultRulePresetID, beh); err == nil {
		t.Fatal("behavior.lists 中含 <script> 的词条应被拒绝")
	}
}
