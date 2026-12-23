package rules

// rule_defaults_emit.go — 网页要用的内置规则默认值只由 Go 写：生成 public/js/rule-defaults.gen.js
// （`npm run gen:rule-defaults`），网页离线兜底和规则后台的取值范围、默认值从这份生成文件取，
// 启动期逐字节比对（generated_artifacts.go）。真相仍是 /api/rules（红线 3）。
// 网页里还和 Go 不一样的几份手写默认（素材库、公众号行为规则、Mote 作者默认方案、规则表单字段）没换，
// 差别逐条记在 testdata/rule-defaults-drift.json，两边测试各自核对。

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const ruleDefaultsJSRelPath = "js/rule-defaults.gen.js"

// jsOrderedObject 按给定顺序输出的对象：JS 侧要按这个顺序列给人看（如系列群二维码选择器）。
type jsOrderedObject struct {
	keys   []string
	values map[string]any
}

func (o jsOrderedObject) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, key := range o.keys {
		if i > 0 {
			b.WriteByte(',')
		}
		k, err := marshalJSONNoEscape(key)
		if err != nil {
			return nil, err
		}
		v, err := marshalJSONNoEscape(o.values[key])
		if err != nil {
			return nil, err
		}
		b.Write(k)
		b.WriteByte(':')
		b.Write(v)
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

func marshalJSONNoEscape(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// jsLiteral 把 Go 默认值写成 JS 字面量（JSON 子集，两格缩进，HTML 不转义）。
func jsLiteral(v any) string {
	raw, err := marshalJSONNoEscape(v)
	if err != nil {
		panic(fmt.Sprintf("规则默认值无法写成 JS：%v", err))
	}
	var out bytes.Buffer
	if err := json.Indent(&out, raw, "", "  "); err != nil {
		panic(fmt.Sprintf("规则默认值无法缩进：%v", err))
	}
	return out.String()
}

func withoutModules(cfg map[string]any) map[string]any {
	out := cloneRuleMap(cfg)
	delete(out, "modules")
	return out
}

// seriesMaterialsJS 和 defaultFtSeriesMaterialsModule 同值；群二维码、名片按 ftSeriesGroups/ftSeriesCardNames 的顺序列。
func seriesMaterialsJS() jsOrderedObject {
	materials := defaultFtSeriesMaterialsModule()
	groups := jsOrderedObject{values: materials["groups"].(map[string]any)}
	for _, g := range ftSeriesGroups {
		groups.keys = append(groups.keys, g.label)
	}
	cards := jsOrderedObject{values: materials["cards"].(map[string]any)}
	cards.keys = append(cards.keys, ftSeriesCardNames...)
	return jsOrderedObject{
		keys: []string{"sections", "groups", "cards", "author_card_aliases", "footer_default"},
		values: map[string]any{
			"sections":            materials["sections"], // 键是数字，JS 对象自己按数值排
			"groups":              groups,
			"cards":               cards,
			"author_card_aliases": materials["author_card_aliases"],
			"footer_default":      materials["footer_default"],
		},
	}
}

// orderedLike 按 keys 的顺序输出 m；两边键不一致就 panic（生成即失败，测试兜住）。
func orderedLike(m map[string]any, keys []string) jsOrderedObject {
	if len(m) != len(keys) {
		panic(fmt.Sprintf("规则默认值键数不符：%d vs %v", len(m), keys))
	}
	for _, key := range keys {
		if _, ok := m[key]; !ok {
			panic("规则默认值缺键：" + key)
		}
	}
	return jsOrderedObject{keys: keys, values: m}
}

// siteImageWidthKeys 网站图宽按网页原来的顺序列（离线兜底会存进浏览器本地）。
var siteImageWidthKeys = []string{"width", "portrait_px", "landscape_px", "qr_px", "qr_max_natural_px", "long_px", "long_min_ratio", "portrait_min_px"}

func siteImageWidthJS(config map[string]any) jsOrderedObject {
	return orderedLike(config["image"].(map[string]any), siteImageWidthKeys)
}

// siteOfflineFallbackKeys 网站规则读不到时，网页离线兜底带上的规则字段（其余走公众号通用参数表）。
var siteOfflineFallbackKeys = []string{
	"tip_title_color", "tip_body_color", "author_font_size", "tip_font_size", "image",
	"text_color", "muted_color", "footer_note_color", "table_border_color",
}

// siteOfflineFallback 每个 FoodTalks 账号的离线兜底：从它的内置规则里取 siteOfflineFallbackKeys 和网站变体；
// 页脚、目录、作者默认方案离线一律关（读不到规则就不出页脚）。
func siteOfflineFallback() jsOrderedObject {
	defs := defaultRuleDefinitions("")
	out := jsOrderedObject{values: map[string]any{}}
	for _, account := range accountCatalog() {
		if account.TemplateID != "foodtalks-site" {
			continue
		}
		version := defs[account.DefaultPresetID].Versions[0]
		config := jsOrderedObject{values: map[string]any{}}
		for _, key := range siteOfflineFallbackKeys {
			if value, ok := version.Config[key]; ok {
				if key == "image" {
					value = siteImageWidthJS(version.Config)
				}
				config.keys = append(config.keys, key)
				config.values[key] = value
			}
		}
		behavior := map[string]any{}
		if params, _ := version.Behavior["params"].(map[string]any); params != nil {
			if variant, ok := params["site_variant"].(map[string]any); ok {
				behavior["params"] = map[string]any{"site_variant": orderedLike(variant, []string{"type", "default"})}
			}
		}
		out.keys = append(out.keys, account.ID)
		out.values[account.ID] = map[string]any{"config": config, "behavior": behavior}
	}
	return out
}

func ruleFieldLimitsJS() map[string]any {
	out := map[string]any{}
	for key, field := range ruleNumberFields {
		out[key] = map[string]any{"min": field.min, "max": field.max}
	}
	return out
}

// renderRuleDefaultsJS 生成 public/js/rule-defaults.gen.js 的完整内容。
func renderRuleDefaultsJS() string {
	siteRule := defaultRuleDefinitions("")[foodTalksSiteDefaultRulePresetID].Versions[0]
	entries := []struct {
		name, note string
		value      any
	}{
		{"FOODTALKS_SITE_ACCOUNT_ID", "FoodTalks 编辑页认不出账号时回落的网站账号（红线 21）", foodTalksSiteRuleAccountID},
		{"RULE_FIELD_LIMITS", "公共数字参数的取值范围（服务端保存时按它校验）", ruleFieldLimitsJS()},
		{"FBIF_CONFIG", "FBIF 公众号内置规则的扁平参数（不含模块）", withoutModules(defaultRuleConfig())},
		{"MORE_ARTICLES_DEFAULT_CARDS", "更多文章默认卡片", defaultMoreArticleCards()},
		{"FOODTALKS_SERIES_SITE_ACCOUNT_ID", "FoodTalks 什么是系列版式账号", foodTalksSeriesSiteRuleAccountID},
		{"SITE_PROJECT_ASSETS", "FoodTalks 项目二维码", projectFooterAssets()},
		{"SITE_BOTTOM_BLOCKS", "FoodTalks 常规版式底部拖尾多方案默认", defaultFoodTalksSiteBottomBlocksModule()},
		{"SITE_BEHAVIOR", "FoodTalks 网站内置行为规则", defaultFoodTalksSiteRuleBehavior()},
		{"SITE_IMAGE_WIDTH", "FoodTalks 网站图宽", siteImageWidthJS(siteRule.Config)},
		{"SITE_RULE_FALLBACK", "FoodTalks 各账号规则读不到时的离线兜底", siteOfflineFallback()},
		{"SERIES_CONFIG", "什么是系列公众号内置参数（不含模块）", withoutModules(defaultFoodTalksSeriesRuleConfig())},
		{"SERIES_BEHAVIOR", "什么是系列公众号内置行为规则", defaultFoodTalksSeriesRuleBehavior()},
		{"SERIES_MATERIALS", "什么是系列素材（序号图、群二维码、名片、尾部默认组合）", seriesMaterialsJS()},
		{"FOODTALKS_MP_BEHAVIOR", "FoodTalks食品资讯公众号内置行为规则", defaultFoodTalksMpRuleBehavior()},
		{"BODY_FALLBACK_FONTS", "正文字体栈里跟在规则字体后面的回退字体", ruleBodyFallbackFonts},
		{"STRUCTURED_RULE_MODULES", "规则里整块往返、不进参数表的结构化模块", structuredRuleModuleNames()},
	}
	var b strings.Builder
	b.WriteString("// rule-defaults.gen.js — 内置规则默认值。\n")
	b.WriteString("// 【生成文件】由 `go run . -emit-rule-defaults`（npm run gen:rule-defaults）从 api/rule_*.go 生成，请勿手改。\n")
	b.WriteString("// 真相是服务端 /api/rules；这里只给离线兜底、规则后台默认和考卷用，启动期一致性校验兜底。\n")
	for _, e := range entries {
		b.WriteString("\n// " + e.note + "\n")
		b.WriteString("export const " + e.name + " = " + jsLiteral(e.value) + ";\n")
	}
	return b.String()
}

// validateRuleDefaultsConsistency：committed 的 rule-defaults.gen.js 必须与 Go 默认值生成结果逐字节一致。
func validateRuleDefaultsConsistency(publicDir string) error {
	path := filepath.Join(publicDir, filepath.FromSlash(ruleDefaultsJSRelPath))
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("warn: 无法读取 %s 做规则默认值一致性校验（跳过）: %w", path, err)
	}
	if string(raw) != renderRuleDefaultsJS() {
		return fmt.Errorf("rule-defaults.gen.js 与 Go 内置规则默认值不一致（改了 api/rule_*.go 后请跑 `npm run gen:rule-defaults`；该文件是生成文件，勿手改）")
	}
	return nil
}
