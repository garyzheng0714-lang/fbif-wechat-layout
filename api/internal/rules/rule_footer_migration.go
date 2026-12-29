package rules

import (
	"crypto/sha256"
	"fmt"
	"log"
	"reflect"
	"sort"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func needsProjectFooter(rule ruleDefinition) bool {
	return rule.BaselineID == foodTalksSiteDefaultRulePresetID && (!rule.SiteFooterMigrated || (rule.ID == foodTalksSiteDefaultRulePresetID && rule.BuiltinVersion < 23))
}

// 候选部署只在内存中验证，允许写入后才把迁移标记与内容一起原子保存。
func needsSiteFooterMigration(doc ruleStoreDocumentV2) bool {
	for _, r := range doc.Rules {
		if r.MigrationRequired {
			continue
		}
		if r.ID == foodTalksSiteDefaultRulePresetID && r.BuiltinVersion < 25 ||
			r.ID == foodTalksSeriesSiteDefaultRulePresetID && r.BuiltinVersion < 18 ||
			r.ID == foodTalksMpDefaultRulePresetID && r.BuiltinVersion < 19 {
			return true
		}
		if ruleChannelForBaseline(r.BaselineID) != "ft" {
			continue
		}
		if needsProjectFooter(r) {
			return true
		}
		for _, v := range r.Versions {
			mods, _ := v.Config["modules"].(map[string]any)
			bb, _ := mods["bottom_blocks"].(map[string]any)
			if mods["fbif_footer"] != nil || bb["blocks"] != nil {
				return true
			}
		}
	}
	return false
}

// 只改新修订中仍和出厂值相同的那一行或词表，并按升级前版本限定执行范围，避免新版本升级时回填运营在上一版已删掉的旧项。
func upgradeSubmissionFooter(id string, prevVersion int, v *rulePresetVersion) {
	switch id {
	case foodTalksSiteDefaultRulePresetID:
		if prevVersion < 24 {
			mods, _ := v.Config["modules"].(map[string]any)
			bb, _ := mods["bottom_blocks"].(map[string]any)
			presets, _ := bb["presets"].([]any)
			for _, p := range presets {
				preset, _ := p.(map[string]any)
				if preset["id"] != "fbif-original" && preset["id"] != "repost-simple" {
					continue
				}
				blocks, _ := preset["blocks"].(map[string]any)
				block, _ := blocks["biz_coop"].(map[string]any)
				fields, _ := block["fields"].(map[string]any)
				lines, _ := fields["html_lines"].([]any)
				if len(lines) == 0 {
					continue
				}
				line, _ := lines[0].(string)
				if fmt.Sprintf("%x", sha256.Sum256([]byte(line))) == "21d58dd965b3ae1d3a63e4caf89ebc8a95944dcdeb3328e169059e3f0b7261f4" {
					lines[0] = siteSubmissionHTML
				}
			}
			lists, _ := v.Behavior["lists"].(map[string]any)
			old := []any{"视频号推荐内容", "视频号推荐", "往期推荐", "更多精彩内容", "推荐阅读", "往期好文", "每日热文推荐"}
			if reflect.DeepEqual(lists["repost_recommendations"], old) {
				lists["repost_recommendations"] = append(old, "更多精彩文章")
			}
		}
		if prevVersion < 25 {
			upgradeSiteCreditPatterns(v)
		}
	case foodTalksSeriesSiteDefaultRulePresetID:
		if prevVersion < 18 {
			upgradeSiteCreditPatterns(v)
		}
	case foodTalksMpDefaultRulePresetID:
		if prevVersion < 19 {
			params, _ := v.Behavior["params"].(map[string]any)
			pattern, _ := params["site_footer_start_regex"].(map[string]any)
			if pattern["default"] == `^(提示\s*[：:]\s*$|[*＊]\s*资讯投稿与商务合作|资讯投稿\s*欢迎点击提交，商务合作请查看|加入微信群\s*$|关注公众号\s*$|点击获取更多全球食品资讯)` {
				pattern["default"] = siteSubmissionPattern
			}
		}
	}
}

const (
	legacyTailCreditRegexV24   = `^(?:来源|出处|作者|编辑|编审|责编|主编|总编辑|新媒体编辑|中文编辑|英文来源|美编|视觉|新视觉|创意|出品|策划|监制|撰文|撰稿|排版|设计|校对|审校|审核|选题|翻译|编译|采访|文)(?:\s*[/／、]\s*(?:来源|出处|作者|编辑|编审|责编|主编|总编辑|新媒体编辑|中文编辑|英文来源|美编|视觉|新视觉|创意|出品|策划|监制|撰文|撰稿|排版|设计|校对|审校|审核|选题|翻译|编译|采访|文))?\s*[：:｜|]\s*\S`
	legacyCaptionLeadRegexV24  = `(?i)^(图|图注|图片|上图|下图|表|资料来源|数据来源|图片来源|来源|制图|截图|拍摄|摄影|注|作者|编辑|编审|责编|主编|美编|出品|策划|撰文|撰稿|排版|设计|校对|审校|选题|Source|Photo|Image|Credit)\s*[：:]`
	legacyRepostSourceRegexV24 = `^来源[：:]\s*(.+)$`
)

func upgradeSiteCreditPatterns(v *rulePresetVersion) {
	params, _ := v.Behavior["params"].(map[string]any)
	if tail, _ := params["tail_credit_regex"].(map[string]any); tail != nil && tail["default"] == legacyTailCreditRegexV24 {
		tail["default"] = tailCreditRegexDefault
	}
	if capLead, _ := params["caption_lead_regex"].(map[string]any); capLead != nil && capLead["default"] == legacyCaptionLeadRegexV24 {
		capLead["default"] = siteCaptionLeadRegexDefault
	}
	if repostSrc, _ := params["repost_source_regex"].(map[string]any); repostSrc != nil && repostSrc["default"] == legacyRepostSourceRegexV24 {
		repostSrc["default"] = siteRepostSourceRegexDefault
	}
}

// 旧出厂模块的完整指纹（ruleConfigHash(module, nil)）。固定在升级前的版本，
// 不能用今天的默认文案反推历史种子，改过一行 HTML、顺序或开关都算定制。
const (
	legacySiteBlocksV22   = "sha256:7e4e3f554a4e3d9e448a5faba1053177f19f63f1242033b2792ea65440656fd2"
	legacySiteFooterV22   = "sha256:041737e5e3957d4b0d713769e1ba48eeeda09aebacb20e19b1aa08e2ecca3776"
	legacySeriesFooterV16 = "sha256:8b11d021747aa0d0e1e0ec53ed073743b21bbe0f0ba1b0459e5ca8aea2b16128"
)

func activeRuleRevision(accounts map[string]ruleAccount, id string, version int) bool {
	for _, account := range accounts {
		if account.ActiveRuleID == id && account.ActiveRuleVersion == version {
			return true
		}
	}
	return false
}

func hasStoredLayout(bb map[string]any) bool {
	presets, _ := bb["presets"].([]any)
	blocks, _ := bb["blocks"].(map[string]any)
	if len(presets) == 1 {
		p, _ := presets[0].(map[string]any)
		fields, _ := p["blocks"].(map[string]any)
		order, _ := p["order"].([]any)
		if p["id"] == "default" && len(blocks) == 0 {
			return (len(fields) != 0 || len(order) != 0) && ruleConfigHash(bb, nil) != legacySiteBlocksV22
		}
	}
	return len(presets) > 0 || len(blocks) > 0
}

func archiveConflictingFooter(v *rulePresetVersion, ruleID string) {
	mods, _ := v.Config["modules"].(map[string]any)
	old, _ := mods["fbif_footer"].(map[string]any)
	bb, _ := mods["bottom_blocks"].(map[string]any)
	if len(old) > 0 && hasStoredLayout(bb) {
		switch ruleConfigHash(old, nil) {
		case legacySiteFooterV22, legacySeriesFooterV16:
			return
		}
		v.ArchivedFooter = old
		log.Printf("规则 %q 修订 %d 同时有两份拖尾，保留生效的 bottom_blocks，旧内容归档到 archived_footer", ruleID, v.Version)
	}
}

// 读旧文件时在合并后的副本上转换。不能按预设名猜测是否有定制。
func mergeStoredBottomBlocks(mods, src map[string]any) {
	old, _ := src["fbif_footer"].(map[string]any)
	delete(mods, "fbif_footer")
	bb, _ := src["bottom_blocks"].(map[string]any)
	if len(old) > 0 && !hasStoredLayout(bb) {
		mods["bottom_blocks"] = bottomBlocksFromFooterModule(old)
		return
	}
	if bb == nil {
		return
	}
	if _, ok := bb["presets"]; ok {
		return
	}
	blocks, ok := bb["blocks"].(map[string]any)
	if !ok && len(bb) > 0 && bb["enabled"] != false {
		return
	}
	if len(blocks) == 0 {
		mods["bottom_blocks"] = emptyBottomBlocksModule()
		return
	}
	order, _ := bb["order"].([]any)
	if len(order) == 0 {
		ids := make([]string, 0, len(blocks))
		for id := range blocks {
			ids = append(ids, id)
		}
		sort.Strings(ids)
		for _, id := range ids {
			order = append(order, id)
		}
	}
	mods["bottom_blocks"] = map[string]any{"schema_version": 2, "enabled": bb["enabled"] != false, "active_preset_id": "default", "presets": []any{
		map[string]any{"id": "default", "name": "默认拖尾", "tip_mode": "always", "blocks": blocks, "order": order},
	}}
}

func mergeIdenticalSitePresets(bb map[string]any) {
	presets, _ := bb["presets"].([]any)
	var orig, repost map[string]any
	var index int
	for i, raw := range presets {
		p, _ := raw.(map[string]any)
		switch p["id"] {
		case "fbif-original":
			orig = p
		case "repost-default":
			repost = p
			index = i
		}
	}
	if orig == nil || repost == nil {
		return
	}
	if orig["tip_mode"] == nil && repost["tip_mode"] == "always" || repost["tip_mode"] == nil && orig["tip_mode"] == "always" {
		orig["tip_mode"] = "always"
		repost["tip_mode"] = "always"
	}
	for _, key := range []string{"blocks", "order", "tip_mode", "match_sources"} {
		if !reflect.DeepEqual(orig[key], repost[key]) {
			return
		}
	}
	orig["name"] = "常规拖尾"
	delete(orig, "match_repost")
	if bb["active_preset_id"] == "repost-default" {
		bb["active_preset_id"] = "fbif-original"
	}
	bb["presets"] = append(presets[:index], presets[index+1:]...)
}

// 仅在首次加载旧规则时补项目素材和方案。正常保存过的规则有独立标记，删除后不会再次补入。
func upgradeSiteFooter(config, raw map[string]any) {
	mods := config["modules"].(map[string]any)
	src, _ := raw["modules"].(map[string]any)
	old, _ := src["fbif_footer"].(map[string]any)
	layout, _ := src["bottom_blocks"].(map[string]any)
	if !hasStoredLayout(layout) && (ruleConfigHash(old, nil) == legacySiteFooterV22 || len(old) == 0 && ruleConfigHash(layout, nil) == legacySiteBlocksV22) {
		mods["bottom_blocks"] = defaultFoodTalksSiteBottomBlocksModule()
	}
	lib, _ := mods["asset_library"].(map[string]any)
	if lib == nil {
		lib = map[string]any{"schema_version": 1}
		mods["asset_library"] = lib
	}
	assets, _ := lib["assets"].([]any)
	seen := map[string]bool{}
	for _, raw := range assets {
		a, _ := raw.(map[string]any)
		if id, ok := a["id"].(string); ok {
			seen[id] = true
		}
	}
	for _, raw := range projectFooterAssets() {
		a := raw.(map[string]any)
		if !seen[a["id"].(string)] {
			assets = append(assets, a)
		}
	}
	lib["assets"] = assets
	bb, _ := mods["bottom_blocks"].(map[string]any)
	if bb == nil {
		return
	}
	mergeIdenticalSitePresets(bb)
	presets, _ := bb["presets"].([]any)
	var project map[string]any
	for _, raw := range defaultFoodTalksSiteBottomBlocksModule()["presets"].([]any) {
		p := raw.(map[string]any)
		if p["id"] == "project-article" {
			project = p
			break
		}
	}
	projectSource := foodtalks.NormalizeSourceName(project["match_sources"].([]any)[0].(string))
	for _, raw := range presets {
		p, _ := raw.(map[string]any)
		if p["id"] == project["id"] {
			return
		}
		sources, _ := p["match_sources"].([]any)
		for _, source := range sources {
			if foodtalks.NormalizeSourceName(fmt.Sprint(source)) == projectSource {
				// 已有定制来源匹配优先，新增方案仍可手选。
				delete(project, "match_sources")
			}
		}
	}
	// 运营精简过素材库时只补两张二维码，新增方案的标志直接用原图。
	if !seen["ft_footer_logo"] {
		block := project["blocks"].(map[string]any)["logo"].(map[string]any)
		lines := block["fields"].(map[string]any)["html_lines"].([]any)
		lines[0] = strings.ReplaceAll(lines[0].(string), assetRefID("ft_footer_logo"), ftFooterLogo)
	}
	if len(presets) == 0 {
		bb["active_preset_id"] = project["id"]
	}
	bb["presets"] = append(presets, project)
}

func validateMigratedFooters(doc ruleStoreDocumentV2) error {
	for _, rule := range doc.Rules {
		if rule.MigrationRequired || ruleChannelForBaseline(rule.BaselineID) != "ft" {
			continue
		}
		latest := latestRuleVersion(rule).Version
		for _, v := range rule.Versions {
			mods, _ := v.Config["modules"].(map[string]any)
			if err := validateRuleConfig(v.Config); err != nil {
				return fmt.Errorf("规则 %s 修订 %d 拖尾迁移失败: %w", rule.ID, v.Version, err)
			}
			if v.Version != latest && !activeRuleRevision(doc.Accounts, rule.ID, v.Version) {
				continue
			}
			if err := validateBottomBlockReferences(rule.BaselineID, mods); err != nil {
				return fmt.Errorf("规则 %s 修订 %d: %w", rule.ID, v.Version, err)
			}
		}
	}
	return nil
}
