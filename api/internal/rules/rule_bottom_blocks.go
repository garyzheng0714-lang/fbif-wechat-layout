package rules

import (
	"fmt"
	"regexp"
	"sort"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// rule_bottom_blocks.go — 底部区块模块（config.modules.bottom_blocks）的服务端默认 / 迁移 / 校验。
//
// 区块模块是「页脚库(fbif_footer)」的统一泛化：把"一段 HTML 段"升级为"带 type+字段的区块"。
// 历史页脚段无损迁移成 rich_html 区块（html_lines 原样保留），新类型(name_card 等)再叠加。
// 区块类型 schema 的单一真相在 block_type_catalog.go（blockTypeCatalog）。
//
// 边界：渲染（type→HTML）由各渠道渲染器在 P3 实现；本文件只产出/校验数据，不拼 HTML。

// bottomBlocksFromFooterModule 把存量历史页脚库模块(fbif_footer)一次性无损迁移为 v2 多预设区块模块：
//   - 每个页脚段 → 一个 rich_html 区块（html_lines 原样保留，含图片占位符的默认开放前台换图）；
//   - footer.presets[] 中每个非空预设 → bottom_blocks.presets[] 的一套方案（保留声明策略 与各块默认显隐）；
//   - 规则库加载后删除 fbif_footer，线上与后台只留统一 bottom_blocks。
func footerFlagBool(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case int:
		return x != 0
	case float64:
		return x != 0
	default:
		return false
	}
}

func legacyTipMode(flags map[string]any) string {
	if raw, ok := flags["tip"]; ok && !footerFlagBool(raw) {
		return "never"
	}
	return "always"
}

func bottomBlocksFromFooterModule(footer map[string]any) map[string]any {
	if footer == nil {
		footer = map[string]any{}
	}
	segments, _ := footer["segments"].(map[string]any)
	if segments == nil {
		segments = map[string]any{}
	}
	orderRaw, _ := footer["segment_order"].([]any)

	if len(orderRaw) == 0 {
		var ids []string
		for id := range segments {
			if id != "tip" {
				ids = append(ids, id)
			}
		}
		sort.Strings(ids)
		for _, id := range ids {
			orderRaw = append(orderRaw, id)
		}
	}
	baseOrder := []string{}
	baseLines := map[string][]any{}
	for _, raw := range orderRaw {
		id := strings.TrimSpace(fmt.Sprint(raw))
		if id == "" || id == "tip" {
			continue
		}
		if _, ok := baseLines[id]; ok {
			continue
		}
		seg, ok := segments[id]
		if !ok {
			continue
		}
		var lines []any
		switch s := seg.(type) {
		case map[string]any:
			if hl, ok := s["html_lines"].([]any); ok {
				lines = hl
			}
		case []any:
			lines = s
		}
		if lines == nil {
			lines = []any{}
		}
		baseLines[id] = lines
		baseOrder = append(baseOrder, id)
	}

	buildBlocks := func(segFlags map[string]any) ([]any, map[string]any) {
		order := make([]any, 0, len(baseOrder))
		blocks := make(map[string]any, len(baseOrder))
		for _, id := range baseOrder {
			lines := baseLines[id]
			on := true
			if segFlags != nil {
				if raw, exists := segFlags[id]; exists {
					on = footerFlagBool(raw)
				} else {
					on = false
				}
			}
			hasAsset := false
			for _, l := range lines {
				if strings.Contains(strings.ToLower(fmt.Sprint(l)), "<img") || blockAssetReference.MatchString(fmt.Sprint(l)) {
					hasAsset = true
					break
				}
			}
			lineCopy := make([]any, len(lines))
			copy(lineCopy, lines)
			blk := map[string]any{
				"type":    "rich_html",
				"enabled": on,
				"fields":  map[string]any{"html_lines": lineCopy},
			}
			if hasAsset {
				blk["frontend_editable"] = true
			}
			blocks[id] = blk
			order = append(order, id)
		}
		return order, blocks
	}

	enabled := true
	if v, ok := footer["enabled"].(bool); ok {
		enabled = v
	}

	presets := []any{}
	presetIDs := map[string]bool{}
	if rawPresets, ok := footer["presets"].([]any); ok && len(baseOrder) > 0 {
		for idx, rp := range rawPresets {
			pm, ok := rp.(map[string]any)
			if !ok {
				continue
			}
			pid := sanitizeRulePresetID(strings.TrimSpace(fmt.Sprint(pm["id"])))
			if pid == "" || pid == "none" || presetIDs[pid] {
				if pid == "none" {
					continue
				}
				pid = fmt.Sprintf("preset_%d", idx+1)
			}
			segFlags, _ := pm["segments"].(map[string]any)
			name, _ := pm["name"].(string)
			name = strings.TrimSpace(name)
			if name == "" {
				name = pid
			}
			order, blocks := buildBlocks(segFlags)
			presetIDs[pid] = true
			presets = append(presets, map[string]any{
				"id":       pid,
				"name":     name,
				"tip_mode": legacyTipMode(segFlags),
				"order":    order,
				"blocks":   blocks,
			})
		}
	}
	if len(presets) == 0 && len(baseOrder) > 0 {
		order, blocks := buildBlocks(nil)
		presetIDs["default"] = true
		presets = append(presets, map[string]any{
			"id":       "default",
			"name":     "页脚",
			"tip_mode": legacyTipMode(segments),
			"order":    order,
			"blocks":   blocks,
		})
	}
	activeID := strings.TrimSpace(fmt.Sprint(footer["active_preset_id"]))
	if activeID == "none" || len(presets) == 0 {
		enabled = false
	}
	if !presetIDs[activeID] {
		if len(presets) > 0 {
			activeID = fmt.Sprint(presets[0].(map[string]any)["id"])
		} else {
			activeID = ""
		}
	}
	out := map[string]any{
		"schema_version": 2,
		"enabled":        enabled,
		"presets":        presets,
	}
	if activeID != "" {
		out["active_preset_id"] = activeID
	}
	mergeIdenticalSitePresets(out)
	return out
}

const (
	projectExpoHeading = "关注FBIF食品创新展"
	projectMPHeading   = "关注FBIF食品饮料创新公众号"
)

const siteSubmissionHTML = `<p style="text-align: left;"><em><span style="color: #7f7f7f; font-size: 14px;">*<a style="text-decoration: underline; color: #105b89;" href="https://mp.foodtalks.cn/" target="_blank" rel="noopener">资讯投稿</a>欢迎点击提交，商务合作请查看&ldquo;<a style="text-decoration: underline; color: #105b89;" href="https://www.foodtalks.cn/news/30752" target="_blank" rel="noopener">FoodTalks商务合作方案</a>&rdquo;，并联系Bobo。</span></em></p>`

// defaultFoodTalksSiteBottomBlocksModule 返回 FoodTalks 常规版式的底部拖尾多方案默认配置（v2）：
//   - fbif-original（常规拖尾）：提示声明 + 商务合作 + 加入微信群 + 关注公众号 + 品牌标志 + 获取更多内容
//   - project-article（项目推文）：来源号为 FBIF食品创新展 时自动匹配，也可在编辑器一键选择（关注 FBIF食品创新展 + 关注 FBIF食品饮料创新公众号 + 品牌标志 + 获取更多内容）
//   - repost-simple（简版拖尾）：提示声明 + 商务合作
func defaultFoodTalksSiteBottomBlocksModule() map[string]any {
	richBlock := func(name string, on, editable bool, lines ...string) map[string]any {
		arr := make([]any, len(lines))
		for i, l := range lines {
			arr[i] = l
		}
		out := map[string]any{
			"type":         "rich_html",
			"display_name": name,
			"enabled":      on,
			"fields":       map[string]any{"html_lines": arr},
		}
		if editable {
			out["frontend_editable"] = true
		}
		return out
	}
	titledImg := func(name, title, asset string) map[string]any {
		return map[string]any{
			"type":              "titled_image",
			"display_name":      name,
			"enabled":           true,
			"frontend_editable": true,
			"fields": map[string]any{
				"title":       title,
				"title_size":  20,
				"title_color": "#01396a",
				"image":       asset,
				"width":       600,
				"note":        "",
			},
		}
	}
	standardBlocks := func(full bool) map[string]any {
		return map[string]any{
			"biz_coop": richBlock("商务合作", true, true,
				siteSubmissionHTML,
				`<p><img class="mc-img" style="display: block; margin-left: auto; margin-right: auto; max-width: 100%; height: auto;" src="`+assetRefID("ft_footer_bobo_card")+`" alt="Bobo二维码" width="600" /></p>`,
			),
			"join_group": richBlock("加入微信群", full, true,
				`<p style="color: #01396a; font-size: 20px;"><strong>加入微信群</strong></p>`,
				`<p><br /></p>`,
				`<p><img class="mc-img" style="display: block; margin-left: auto; margin-right: auto;" src="`+assetRefID("ft_footer_group_qr")+`" alt="00" width="600" height="267" /></p>`,
				`<p style="text-align: left;"><em><span style="color: #7f7f7f; font-size: 14px;">*如遇二维码失效无法加群，请联系工作人员Lemon（微信号：FBIF_Lemon）。</span></em></p>`,
			),
			"follow_account": richBlock("关注公众号", full, true,
				`<p style="color: #01396a; font-size: 20px;"><strong>关注公众号</strong></p>`,
				`<p><br /></p>`,
				`<p><img class="mc-img" style="display: block; margin-left: auto; margin-right: auto;" src="`+assetRefID("ft_footer_account_qr")+`" alt="" width="600" height="221" /></p>`,
			),
			"logo": richBlock("品牌标志", full, true,
				`<p><img style="max-width: 100%; height: 27px; width: 126px;" src="`+assetRefID("ft_footer_logo")+`" alt="FoodTalks logo" width="130" height="27" border="0" /></p>`,
			),
			"more_info": richBlock("获取更多内容", full, false,
				`<p>点击获取更多<a style="text-decoration: underline; color: #105b89;" href="https://www.foodtalks.cn/" target="_blank" rel="noopener">全球食品资讯</a></p>`,
			),
		}
	}
	standardOrder := []any{"biz_coop", "join_group", "follow_account", "logo", "more_info"}
	return map[string]any{
		"schema_version":   2,
		"enabled":          true,
		"active_preset_id": "fbif-original",
		"presets": []any{
			map[string]any{
				"id":       "fbif-original",
				"name":     "常规拖尾",
				"tip_mode": "always",
				"order":    standardOrder,
				"blocks":   standardBlocks(true),
			},
			map[string]any{
				"id":            "project-article",
				"name":          "项目推文",
				"tip_mode":      "repost_only",
				"match_sources": []any{"FBIF食品创新展"},
				"order":         []any{"follow_expo", "follow_fbif_mp", "logo", "more_info"},
				"blocks": map[string]any{
					"follow_expo":    titledImg(projectExpoHeading, projectExpoHeading, assetRefID("ft_footer_fbif_expo_qr")),
					"follow_fbif_mp": titledImg(projectMPHeading, projectMPHeading, assetRefID("ft_footer_fbif_mp_qr")),
					"logo": richBlock("品牌标志", true, true,
						`<p><img style="max-width: 100%; height: 27px; width: 126px;" src="`+assetRefID("ft_footer_logo")+`" alt="FoodTalks logo" width="130" height="27" border="0" /></p>`,
					),
					"more_info": richBlock("获取更多内容", true, false,
						`<p>点击获取更多<a style="text-decoration: underline; color: #105b89;" href="https://www.foodtalks.cn/" target="_blank" rel="noopener">全球食品资讯</a></p>`,
					),
				},
			},
			map[string]any{
				"id":       "repost-simple",
				"name":     "简版拖尾",
				"tip_mode": "always",
				"order":    standardOrder,
				"blocks":   standardBlocks(false),
			},
		},
	}
}

// defaultMpBottomBlocksModuleV2 是 FBIF 公众号底部的 v2 原子双预设版本（原创/转载各一套）：
// 把 v1 的 declaration/name_card/titled_media 重写成「文字(text)+图片(image)+间距(spacer)+推荐(more_articles)」
// 四原子，视觉复刻 footer.html。原创/转载差异仅在提示正文(tip_body)文案，由 isRepost→presetId 自动选。
// 间距复刻 footer.html：提示标题↓8、提示正文↓16(名片图上)；
// more_articles 标题间距内化进其渲染器，名片图后不放独立 spacer。
// 注意：此为 v2 样板，切换生产（BuiltinVersion）前须在公众号后台复制确认视觉 1:1（CLAUDE.md UI 协议）。
func defaultMpBottomBlocksModuleV2() map[string]any {
	textBlock := func(name, content string, bold bool, size int, color, align string) map[string]any {
		return map[string]any{
			"type": "text", "display_name": name, "enabled": true,
			"fields": map[string]any{"content": content, "bold": bold, "font_size": size, "text_color": color, "align": align},
		}
	}
	spacer := func(h int) map[string]any {
		return map[string]any{"type": "spacer", "display_name": "间距", "enabled": true, "fields": map[string]any{"height": h}}
	}
	imageBlock := func(name, asset string, width int) map[string]any {
		return map[string]any{"type": "image", "display_name": name, "enabled": true, "fields": map[string]any{"image": asset, "width": width}}
	}
	// 原创/转载共用块（除 tip_body 文案外完全一致）。图宽 661 对齐 footer.html 的满宽图（codex review #3）。
	sharedBlocks := func(tipBody map[string]any) map[string]any {
		return map[string]any{
			"tip_title":     textBlock("提示标题", "提示：", true, 17, "#544545", "left"),
			"sp1":           spacer(8),
			"tip_body":      tipBody,
			"sp2":           spacer(16),
			"byline":        imageBlock("Bobo 名片", "{{asset#fbif_bobo_card}}", 661),
			"more_articles": map[string]any{"type": "more_articles", "display_name": "更多文章", "enabled": true, "fields": map[string]any{"title": "/ 更多文章 /"}},
		}
	}
	// 顺序对齐当前 FBIF 底部契约：提示 → 名片 → 更多文章。
	// 旧 1000 案例推广块已下线，不再作为默认排版输出。
	order := []any{"tip_title", "sp1", "tip_body", "sp2", "byline", "more_articles"}
	// 原创三条（含「转载请在后台回复」，codex review #2），转载两条。
	originalBody := textBlock("提示正文", "* 本文为FBIF原创，欢迎转发朋友圈；\n* 转载请在后台回复“转载”了解规则；\n* 投稿与商务合作请在后台回复“商务合作”。", false, 15, "#888888", "left")
	repostBody := textBlock("提示正文", "* 本文为转载文章。\n* 投稿与商务合作请在后台回复“商务合作”。", false, 15, "#888888", "left")
	return map[string]any{
		"schema_version":   2,
		"enabled":          true,
		"active_preset_id": "original",
		"presets": []any{
			map[string]any{"id": "original", "name": "原创", "order": order, "blocks": sharedBlocks(originalBody)},
			map[string]any{"id": "repost", "name": "转载", "order": order, "blocks": sharedBlocks(repostBody)},
		},
	}
}

// defaultSeriesBottomBlocksModule 是 FoodTalks「什么是」系列底部默认布局（v2 单预设）：把
// 作者名片 → BD 名片 → 群二维码 3 张满宽 banner 表达成 image 区块（引用素材库 {{asset#id}}），
// 外加默认隐藏、可显隐的「更多文章」。系列与 FBIF 共用同一 bottom_blocks 结构，差异只在默认值
// （红线#2：规则是可复用资产）。系列无原创/转载之分，单预设 id=default；renderBottomFooter 传
// presetId=original 在 activeLayer 找不到时 fallback 到首个预设（default）。块间距走 image 块自带
// margin（SERIES_LAYOUT.gap，golden 20px）——v2 无 blank_line 自动空段，对齐 series-blocks-fidelity
// golden 的设计口径。系列必须显式覆盖此模块，否则经 mergeRuleDefaults 继承 FBIF 基线
// defaultMpBottomBlocksModuleV2 → 错渲 FBIF 页脚。渲染走系列专属 renderBottomFooter
// （foodtalks-series.js），满宽 100% 区别于 FBIF 661px。
func defaultSeriesBottomBlocksModule() map[string]any {
	return map[string]any{
		"schema_version":   2,
		"enabled":          true,
		"active_preset_id": "default",
		"presets": []any{
			map[string]any{
				"id":    "default",
				"name":  "系列页脚",
				"order": []any{"author_card", "bd_card", "group_qr", "more_articles"},
				"blocks": map[string]any{
					"author_card": map[string]any{
						"type":              "image",
						"display_name":      "作者名片",
						"enabled":           true,
						"frontend_editable": true,
						"fields":            map[string]any{"image": ""},
					},
					"bd_card": map[string]any{
						"type":              "image",
						"display_name":      "BD 名片",
						"enabled":           true,
						"frontend_editable": true,
						"fields":            map[string]any{"image": "{{asset#ft_series_card_eileen}}"},
					},
					"group_qr": map[string]any{
						"type":              "image",
						"display_name":      "包装群二维码",
						"enabled":           true,
						"frontend_editable": true,
						"fields":            map[string]any{"image": "{{asset#ft_series_group_packaging}}"},
					},
					"more_articles": map[string]any{
						"type":         "more_articles",
						"display_name": "推荐文章",
						"enabled":      false,
						"fields":       map[string]any{"title": "/ 更多文章 /"},
					},
				},
			},
		},
	}
}

// ─────────────────────────────────────────────────────────────────────────
// 校验

var blockAssetToken = regexp.MustCompile(`(?i)^\{\{asset(?:#|:)[a-z0-9][a-z0-9_-]{0,63}\}\}$`)
var blockBitmap = regexp.MustCompile(`(?i)^data:image/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/]+={0,2}$`)

const colorByte = `(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[0-9]{1,2})`
const colorTriplet = `\s*` + colorByte + `\s*,\s*` + colorByte + `\s*,\s*` + colorByte + `\s*`

var blockColor = regexp.MustCompile(`(?i)^(?:#[a-f0-9]{3}(?:[a-f0-9]{3}(?:[a-f0-9]{2})?)?|rgb\(` + colorTriplet + `\)|rgba\(` + colorTriplet + `,\s*(?:0|1(?:\.0+)?|0?\.[0-9]+)\s*\))?$`)

func isSafeBlockImageValue(v string) bool {
	s := strings.TrimSpace(v)
	if s == "" || blockAssetToken.MatchString(s) || blockBitmap.MatchString(s) {
		return true
	}
	if strings.HasPrefix(s, "/") {
		return (strings.HasPrefix(s, "/assets/") || strings.HasPrefix(s, "/api/")) && isSafeRuleBehaviorURL(s)
	}
	return strings.HasPrefix(strings.ToLower(s), "https://") && isSafeRuleBehaviorURL(s)
}

func validateBottomBlocksField(blockID string, bt blockType, key string, value any) error {
	var field *blockField
	for i := range bt.Fields {
		if bt.Fields[i].Key == key {
			field = &bt.Fields[i]
			break
		}
	}
	if field == nil {
		return fmt.Errorf("bottom_blocks block %q: field %q not declared for type %q", blockID, key, bt.Type)
	}
	switch field.Type {
	case "number":
		n, err := ruleValueAsFloat(value)
		if err != nil {
			return fmt.Errorf("bottom_blocks block %q field %q must be numeric", blockID, key)
		}
		if field.Min != nil && n < float64(*field.Min) {
			return fmt.Errorf("bottom_blocks block %q field %q below min", blockID, key)
		}
		if field.Max != nil && n > float64(*field.Max) {
			return fmt.Errorf("bottom_blocks block %q field %q above max", blockID, key)
		}
	case "switch":
		if _, ok := value.(bool); !ok {
			return fmt.Errorf("bottom_blocks block %q field %q must be boolean", blockID, key)
		}
	case "color":
		s := strings.TrimSpace(fmt.Sprint(value))
		if !blockColor.MatchString(s) {
			return fmt.Errorf("bottom_blocks block %q field %q invalid color", blockID, key)
		}
	case "image":
		if !isSafeBlockImageValue(fmt.Sprint(value)) {
			return fmt.Errorf("bottom_blocks block %q field %q must be empty, an asset placeholder, or a safe URL", blockID, key)
		}
	case "text", "select":
		if len([]rune(fmt.Sprint(value))) > 500 {
			return fmt.Errorf("bottom_blocks block %q field %q too long", blockID, key)
		}
	case "longText":
		if len([]rune(fmt.Sprint(value))) > 5000 {
			return fmt.Errorf("bottom_blocks block %q field %q too long", blockID, key)
		}
	case "rich_text":
		if len([]rune(fmt.Sprint(value))) > 20000 {
			return fmt.Errorf("bottom_blocks block %q field %q too long", blockID, key)
		}
		if err := validateRichTextHTML(fmt.Sprint(value)); err != nil {
			return fmt.Errorf("bottom_blocks block %q field %q: %w", blockID, key, err)
		}
	case "html_lines":
		lines, ok := value.([]any)
		if !ok {
			return fmt.Errorf("bottom_blocks block %q field %q must be an array of HTML lines", blockID, key)
		}
		if len(lines) > 200 {
			return fmt.Errorf("bottom_blocks block %q field %q has too many lines", blockID, key)
		}
		combinedLines := make([]string, 0, len(lines))
		for i, ln := range lines {
			s, ok := ln.(string)
			if !ok {
				return fmt.Errorf("bottom_blocks block %q field %q line %d must be a string", blockID, key, i)
			}
			if len([]rune(s)) > 4000 {
				return fmt.Errorf("bottom_blocks block %q field %q line %d too long", blockID, key, i)
			}
			if err := validateFooterHTML(s); err != nil {
				return fmt.Errorf("bottom_blocks block %q field %q line %d: %w", blockID, key, i, err)
			}
			combinedLines = append(combinedLines, s)
		}
		if err := validateFooterHTML(strings.Join(combinedLines, "\n")); err != nil {
			return fmt.Errorf("bottom_blocks block %q field %q: %w", blockID, key, err)
		}
	}
	return nil
}

func validateBottomBlocksBlock(id string, raw any) error {
	if !assetLibraryID.MatchString(id) {
		return fmt.Errorf("bottom_blocks block id %q is invalid", id)
	}
	block, ok := raw.(map[string]any)
	if !ok {
		return fmt.Errorf("bottom_blocks block %q must be an object", id)
	}
	allowed := map[string]bool{"type": true, "display_name": true, "enabled": true, "fields": true, "frontend_editable": true}
	for k := range block {
		if !allowed[k] {
			return fmt.Errorf("bottom_blocks block %q has unknown field: %s", id, k)
		}
	}
	typ := strings.TrimSpace(fmt.Sprint(block["type"]))
	bt, ok := blockTypeByName(typ)
	if !ok {
		return fmt.Errorf("bottom_blocks block %q has unknown type: %s", id, typ)
	}
	if v, ok := block["display_name"]; ok {
		name, ok := v.(string)
		if !ok {
			return fmt.Errorf("bottom_blocks block %q display_name must be string", id)
		}
		if len([]rune(name)) > 80 {
			return fmt.Errorf("bottom_blocks block %q display_name too long", id)
		}
	}
	if v, ok := block["enabled"]; ok {
		if _, ok := v.(bool); !ok {
			return fmt.Errorf("bottom_blocks block %q enabled must be boolean", id)
		}
	}
	// frontend_editable：块实例级「允许前端编辑此块」（缺省 false=前端只读）。按账号差异化，
	// 落服务端默认（rule_defaults.go），不进全账号一致的 catalog（红线#22）。
	if v, ok := block["frontend_editable"]; ok {
		if _, ok := v.(bool); !ok {
			return fmt.Errorf("bottom_blocks block %q frontend_editable must be boolean", id)
		}
	}
	if rawFields, ok := block["fields"]; ok && rawFields != nil {
		fields, ok := rawFields.(map[string]any)
		if !ok {
			return fmt.Errorf("bottom_blocks block %q fields must be an object", id)
		}
		for key, value := range fields {
			if err := validateBottomBlocksField(id, bt, key, value); err != nil {
				return err
			}
		}
	}
	return nil
}

// validateBlocksAndOrderMaps 校验一组 blocks(map) + order(array)——顶层(v1)与 preset 内(v2)共用。
// 块级校验复用 validateBottomBlocksBlock；order 引用必须指向 blocks 内存在且不重复的 id。
func validateBlocksAndOrderMaps(blocksRaw, orderRaw any) error {
	blocks := map[string]any{}
	if blocksRaw != nil {
		b, ok := blocksRaw.(map[string]any)
		if !ok {
			return fmt.Errorf("bottom_blocks blocks must be an object")
		}
		blocks = b
		if len(blocks) > 100 {
			return fmt.Errorf("bottom_blocks has too many blocks")
		}
		for id, bl := range blocks {
			if err := validateBottomBlocksBlock(id, bl); err != nil {
				return err
			}
		}
	}
	if orderRaw != nil {
		order, ok := orderRaw.([]any)
		if !ok {
			return fmt.Errorf("bottom_blocks order must be an array")
		}
		if len(order) > 100 {
			return fmt.Errorf("bottom_blocks order has too many entries")
		}
		seen := map[string]bool{}
		for _, raw := range order {
			id := strings.TrimSpace(fmt.Sprint(raw))
			if _, ok := blocks[id]; !ok {
				return fmt.Errorf("bottom_blocks order references unknown block: %s", id)
			}
			if seen[id] {
				return fmt.Errorf("bottom_blocks order has duplicate block: %s", id)
			}
			seen[id] = true
		}
	}
	return nil
}

// validateBottomBlocksModule 校验区块模块结构（config.modules.bottom_blocks）。
func validateBottomBlocksModule(raw any) error {
	m, ok := raw.(map[string]any)
	if !ok {
		return fmt.Errorf("bottom_blocks module must be an object")
	}
	allowed := map[string]bool{"enabled": true, "presets": true, "schema_version": true, "active_preset_id": true}
	for k := range m {
		if !allowed[k] {
			// 顶层 blocks/order/gap 是已退役的 v1 单布局格式（数据全在 presets[] 内）。
			if k == "blocks" || k == "order" || k == "gap" {
				return fmt.Errorf("bottom_blocks 顶层 %q 已退役（v1 单布局），数据须放 presets[]", k)
			}
			return fmt.Errorf("unknown bottom_blocks field: %s", k)
		}
	}
	// 统一 v2 打包：schema_version 必须为 2（v1 顶层 order/blocks 单布局已退役删除）。
	if v, ok := m["schema_version"]; !ok || ruleBehaviorNumber(v) != 2 {
		return fmt.Errorf("bottom_blocks requires schema_version 2")
	}
	moduleEnabled := true
	if v, ok := m["enabled"]; ok {
		b, isBool := v.(bool)
		if !isBool {
			return fmt.Errorf("bottom_blocks enabled must be boolean")
		}
		moduleEnabled = b
	}
	rawPresets, hasPresets := m["presets"]
	if !hasPresets || rawPresets == nil {
		if moduleEnabled {
			return fmt.Errorf("bottom_blocks schema_version 2 requires non-empty presets")
		}
		return nil // 关闭的空模块合法（如 WowFood 显式关页脚）
	}
	presets, ok := rawPresets.([]any)
	if !ok {
		return fmt.Errorf("bottom_blocks presets must be an array")
	}
	if moduleEnabled && len(presets) == 0 {
		return fmt.Errorf("bottom_blocks schema_version 2 requires non-empty presets")
	}
	if len(presets) > 50 {
		return fmt.Errorf("bottom_blocks has too many presets")
	}
	presetIDs := map[string]bool{}
	sources := map[string]string{}
	for i, rp := range presets {
		p, ok := rp.(map[string]any)
		if !ok {
			return fmt.Errorf("bottom_blocks presets[%d] must be an object", i)
		}
		pid := strings.TrimSpace(fmt.Sprint(p["id"]))
		if pid == "" || !assetLibraryID.MatchString(pid) {
			return fmt.Errorf("bottom_blocks presets[%d].id is invalid", i)
		}
		if presetIDs[pid] {
			return fmt.Errorf("bottom_blocks duplicate preset id: %s", pid)
		}
		presetIDs[pid] = true
		allowedPresetFields := map[string]bool{
			"id": true, "name": true, "order": true, "blocks": true,
			"tip_mode": true, "match_repost": true, "match_sources": true,
		}
		for k := range p {
			if !allowedPresetFields[k] {
				return fmt.Errorf("bottom_blocks presets[%d] has unknown field: %s", i, k)
			}
		}
		if rawName, ok := p["name"]; ok {
			nameStr, isStr := rawName.(string)
			if !isStr || len([]rune(nameStr)) > 80 {
				return fmt.Errorf("bottom_blocks presets[%d].name is invalid", i)
			}
		}
		if rawTip, ok := p["tip_mode"]; ok {
			if rawTip != "always" && rawTip != "never" && rawTip != "repost_only" {
				return fmt.Errorf("bottom_blocks presets[%d].tip_mode must be always, repost_only or never", i)
			}
		}
		if rawRepost, ok := p["match_repost"]; ok {
			mr, isStr := rawRepost.(string)
			if !isStr || (mr != "original" && mr != "repost") {
				return fmt.Errorf("bottom_blocks presets[%d].match_repost must be original or repost", i)
			}
		}
		if rawSources, ok := p["match_sources"]; ok {
			list, isArr := rawSources.([]any)
			if !isArr {
				return fmt.Errorf("bottom_blocks presets[%d].match_sources must be an array", i)
			}
			if len(list) > 20 {
				return fmt.Errorf("bottom_blocks presets[%d].match_sources has too many entries", i)
			}
			for si, item := range list {
				s, isStr := item.(string)
				if !isStr || strings.TrimSpace(s) == "" || len([]rune(s)) > 80 || behaviorUnsafeTemplate.MatchString(s) {
					return fmt.Errorf("bottom_blocks presets[%d].match_sources[%d] is invalid", i, si)
				}
				key := foodtalks.NormalizeSourceName(s)
				if prev, ok := sources[key]; ok {
					return fmt.Errorf("bottom_blocks match_sources 出现重复来源 %q（方案 %s 和 %s）", s, prev, pid)
				}
				sources[key] = pid
			}
		}
		// enabled 模块的预设必须有非空 blocks/order（否则渲染空底部，codex review）；
		// 关闭模块（moduleEnabled=false）豁免——反正不渲染。
		if moduleEnabled {
			if bm, _ := p["blocks"].(map[string]any); len(bm) == 0 {
				return fmt.Errorf("bottom_blocks presets[%d] requires non-empty blocks", i)
			}
			if om, _ := p["order"].([]any); len(om) == 0 {
				return fmt.Errorf("bottom_blocks presets[%d] requires non-empty order", i)
			}
		}
		if err := validateBlocksAndOrderMaps(p["blocks"], p["order"]); err != nil {
			return fmt.Errorf("bottom_blocks presets[%d]: %w", i, err)
		}
	}
	if apid, ok := m["active_preset_id"]; ok {
		s := strings.TrimSpace(fmt.Sprint(apid))
		if s != "" && !presetIDs[s] {
			return fmt.Errorf("bottom_blocks active_preset_id references unknown preset: %s", s)
		}
	}
	return nil
}
