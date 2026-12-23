package rules

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

func validateFtSeriesMaterialsModule(raw any) error {
	m, ok := raw.(map[string]any)
	if !ok {
		return fmt.Errorf("ft_series_materials module must be an object")
	}
	allowed := map[string]bool{"sections": true, "groups": true, "cards": true, "author_card_aliases": true, "footer_default": true}
	for k := range m {
		if !allowed[k] {
			return fmt.Errorf("unknown ft_series_materials field: %s", k)
		}
	}
	checkURLMap := func(key string) error {
		v, ok := m[key]
		if !ok {
			return nil
		}
		mm, ok := v.(map[string]any)
		if !ok {
			return fmt.Errorf("ft_series_materials %s must be an object", key)
		}
		for ik, iv := range mm {
			s, ok := iv.(string)
			if !ok {
				return fmt.Errorf("ft_series_materials %s.%s must be a string URL", key, ik)
			}
			if s != "" && !isSafeRuleBehaviorURL(s) {
				return fmt.Errorf("ft_series_materials %s.%s must be a site path or HTTPS URL", key, ik)
			}
		}
		return nil
	}
	for _, key := range []string{"sections", "groups", "cards"} {
		if err := checkURLMap(key); err != nil {
			return err
		}
	}
	if v, ok := m["author_card_aliases"]; ok {
		aliases, ok := v.(map[string]any)
		if !ok {
			return fmt.Errorf("ft_series_materials author_card_aliases must be an object")
		}
		for k, iv := range aliases {
			s, ok := iv.(string)
			if !ok {
				return fmt.Errorf("ft_series_materials author_card_aliases.%s must be a string", k)
			}
			if len(k) > 80 || len(s) > 80 {
				return fmt.Errorf("ft_series_materials author_card_aliases.%s too long", k)
			}
		}
	}
	if v, ok := m["footer_default"]; ok {
		fd, ok := v.(map[string]any)
		if !ok {
			return fmt.Errorf("ft_series_materials footer_default must be an object")
		}
		fdAllowed := map[string]bool{"author_card": true, "group": true, "bd_card": true}
		for k := range fd {
			if !fdAllowed[k] {
				return fmt.Errorf("unknown ft_series_materials footer_default field: %s", k)
			}
		}
	}
	return nil
}

// validateArticleFooterDefaultsModule 校验文章元信息驱动的底部默认：
//
//	{
//	  schema_version:1, enabled?:bool,
//	  author_aliases:{ group_id:[]string },
//	  profiles:[{
//	    id,name, match:{author_alias_group},
//	    block_visibility:{block_id:bool},
//	    artifact_visibility?:{artifact_id:bool},
//	    subheading_size?:"16"（二级标题字号，只填数字）
//	  }]
//	}
//
// 这里只允许“作者等于别名组”这一类条件。复杂条件继续留在 behavior 的受限动作系统之外，
// 避免 footer 默认变成难审计的规则引擎。
func validateArticleFooterDefaultsModule(raw any) error {
	m, ok := raw.(map[string]any)
	if !ok {
		return fmt.Errorf("article_footer_defaults module must be an object")
	}
	allowed := map[string]bool{"schema_version": true, "enabled": true, "author_aliases": true, "profiles": true}
	for k := range m {
		if !allowed[k] {
			return fmt.Errorf("unknown article_footer_defaults field: %s", k)
		}
	}
	if v, ok := m["schema_version"]; ok {
		n, err := ruleValueAsFloat(v)
		if err != nil || n != 1 {
			return fmt.Errorf("article_footer_defaults requires schema_version 1")
		}
	}
	if v, ok := m["enabled"]; ok {
		if _, ok := v.(bool); !ok {
			return fmt.Errorf("article_footer_defaults enabled must be boolean")
		}
	}
	aliasIDs := map[string]bool{}
	if rawAliases, ok := m["author_aliases"]; ok {
		aliases, ok := rawAliases.(map[string]any)
		if !ok {
			return fmt.Errorf("article_footer_defaults author_aliases must be an object")
		}
		if len(aliases) > 500 {
			return fmt.Errorf("article_footer_defaults has too many author alias groups")
		}
		for groupID, rawList := range aliases {
			if !assetLibraryID.MatchString(groupID) {
				return fmt.Errorf("article_footer_defaults author alias group %q is invalid", groupID)
			}
			aliasIDs[groupID] = true
			list, ok := rawList.([]any)
			if !ok {
				return fmt.Errorf("article_footer_defaults author_aliases.%s must be an array", groupID)
			}
			if len(list) > 40 {
				return fmt.Errorf("article_footer_defaults author_aliases.%s has too many entries", groupID)
			}
			for i, item := range list {
				s, ok := item.(string)
				if !ok {
					return fmt.Errorf("article_footer_defaults author_aliases.%s[%d] must be a string", groupID, i)
				}
				if strings.TrimSpace(s) == "" || len([]rune(s)) > 80 {
					return fmt.Errorf("article_footer_defaults author_aliases.%s[%d] is invalid", groupID, i)
				}
				if behaviorUnsafeTemplate.MatchString(s) {
					return fmt.Errorf("article_footer_defaults author_aliases.%s[%d] contains unsafe text", groupID, i)
				}
			}
		}
	}
	rawProfiles, ok := m["profiles"]
	if !ok {
		return nil
	}
	profiles, ok := rawProfiles.([]any)
	if !ok {
		return fmt.Errorf("article_footer_defaults profiles must be an array")
	}
	if len(profiles) > 500 {
		return fmt.Errorf("article_footer_defaults has too many profiles")
	}
	seenProfiles := map[string]bool{}
	for i, rawProfile := range profiles {
		profile, ok := rawProfile.(map[string]any)
		if !ok {
			return fmt.Errorf("article_footer_defaults profiles[%d] must be an object", i)
		}
		allowedProfile := map[string]bool{"id": true, "name": true, "match": true, "block_visibility": true, "artifact_visibility": true, "subheading_size": true}
		for k := range profile {
			if !allowedProfile[k] {
				return fmt.Errorf("article_footer_defaults profiles[%d] has unknown field: %s", i, k)
			}
		}
		id, _ := profile["id"].(string)
		id = strings.TrimSpace(id)
		if id == "" || !assetLibraryID.MatchString(id) {
			return fmt.Errorf("article_footer_defaults profiles[%d].id is invalid", i)
		}
		if seenProfiles[id] {
			return fmt.Errorf("article_footer_defaults has duplicate profile id: %s", id)
		}
		seenProfiles[id] = true
		if rawName, ok := profile["name"]; ok {
			name, ok := rawName.(string)
			if !ok {
				return fmt.Errorf("article_footer_defaults profiles[%d].name must be string", i)
			}
			if len([]rune(name)) > 80 {
				return fmt.Errorf("article_footer_defaults profiles[%d].name too long", i)
			}
		}
		match, ok := profile["match"].(map[string]any)
		if !ok {
			return fmt.Errorf("article_footer_defaults profiles[%d].match must be an object", i)
		}
		for k := range match {
			if k != "author_alias_group" {
				return fmt.Errorf("article_footer_defaults profiles[%d].match has unknown field: %s", i, k)
			}
		}
		groupID, ok := match["author_alias_group"].(string)
		groupID = strings.TrimSpace(groupID)
		if !ok || groupID == "" || !assetLibraryID.MatchString(groupID) {
			return fmt.Errorf("article_footer_defaults profiles[%d].match.author_alias_group is invalid", i)
		}
		if !aliasIDs[groupID] {
			return fmt.Errorf("article_footer_defaults profile %q references unknown author alias group: %s", id, groupID)
		}
		visibility, ok := profile["block_visibility"].(map[string]any)
		if !ok {
			return fmt.Errorf("article_footer_defaults profiles[%d].block_visibility must be an object", i)
		}
		if len(visibility) > 100 {
			return fmt.Errorf("article_footer_defaults profiles[%d].block_visibility has too many entries", i)
		}
		for blockID, rawEnabled := range visibility {
			if !assetLibraryID.MatchString(blockID) {
				return fmt.Errorf("article_footer_defaults profiles[%d].block_visibility block id %q is invalid", i, blockID)
			}
			if _, ok := rawEnabled.(bool); !ok {
				return fmt.Errorf("article_footer_defaults profiles[%d].block_visibility.%s must be boolean", i, blockID)
			}
		}
		if rawSize, ok := profile["subheading_size"]; ok {
			n, err := ruleValueAsFloat(rawSize)
			if err != nil || n < 12 || n > 32 {
				return fmt.Errorf("article_footer_defaults profiles[%d].subheading_size must be a number between 12 and 32", i)
			}
		}
		if rawArtifactVisibility, ok := profile["artifact_visibility"]; ok {
			artifactVisibility, ok := rawArtifactVisibility.(map[string]any)
			if !ok {
				return fmt.Errorf("article_footer_defaults profiles[%d].artifact_visibility must be an object", i)
			}
			if len(artifactVisibility) > 100 {
				return fmt.Errorf("article_footer_defaults profiles[%d].artifact_visibility has too many entries", i)
			}
			for artifactID, rawEnabled := range artifactVisibility {
				if !assetLibraryID.MatchString(artifactID) {
					return fmt.Errorf("article_footer_defaults profiles[%d].artifact_visibility artifact id %q is invalid", i, artifactID)
				}
				if _, ok := rawEnabled.(bool); !ok {
					return fmt.Errorf("article_footer_defaults profiles[%d].artifact_visibility.%s must be boolean", i, artifactID)
				}
			}
		}
	}
	return nil
}

// validateRuleBehaviorLists 校验 behavior.lists（网站识别词表/标记列表，红线下放）。
//
//	{ wechat_trailer_markers?:[]string, wechat_tip_signatures?:[]string,
//	  image_caption_keywords?:[]string, title_keywords?:[]string, ... }
//
// 缺省（nil）允许。每个 list 值必须为字符串数组；做 XSS 防护与长度上限；
// 名含 marker/signature/regex/pattern 的项额外做 RE2 可编译校验
// （客户端用 new RegExp 编译，开头 (?i) 由客户端适配为 i flag）。
func validateRuleBehaviorLists(raw any) error {
	if raw == nil {
		return nil
	}
	lists, ok := raw.(map[string]any)
	if !ok {
		return fmt.Errorf("behavior lists must be an object")
	}
	for key, value := range lists {
		items, ok := value.([]any)
		if !ok {
			return fmt.Errorf("behavior list %q must be an array", key)
		}
		if len(items) > 200 {
			return fmt.Errorf("behavior list %q has too many items", key)
		}
		isRegex := isRuleBehaviorRegexKey(key)
		for index, item := range items {
			s, ok := item.(string)
			if !ok {
				return fmt.Errorf("behavior list %q items must be strings", key)
			}
			if key == "repost_quote_pairs" && len([]rune(strings.TrimSpace(s))) != 2 {
				return fmt.Errorf("导语引号每行填一对，请检查第 %d 行", index+1)
			}
			if len([]rune(s)) > 300 {
				return fmt.Errorf("behavior list %q item too long", key)
			}
			if behaviorUnsafeTemplate.MatchString(s) {
				return fmt.Errorf("behavior list %q item contains unsafe HTML", key)
			}
			if isRegex {
				path := fmt.Sprintf("behavior.lists.%s[%d]", key, index)
				if err := validateBrowserSafeRegex(path, s, 300); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func validateMoreArticlesDefaultCards(value any) error {
	cards, ok := value.([]any)
	if !ok {
		return fmt.Errorf("more_articles_default_cards must be an array")
	}
	for i, rawCard := range cards {
		card, ok := rawCard.(map[string]any)
		if !ok {
			return fmt.Errorf("more_articles_default_cards[%d] must be an object", i)
		}
		if err := validateMoreArticleCardString(card, "href", i, isSafeWeChatArticleURL); err != nil {
			return err
		}
		if err := validateMoreArticleCardString(card, "imgurl", i, isSafeImageURL); err != nil {
			return err
		}
		if title, ok := card["title"]; ok {
			if _, ok := title.(string); !ok {
				return fmt.Errorf("more_articles_default_cards[%d].title must be a string", i)
			}
		}
		if rawImages, ok := card["image_urls"]; ok {
			images, ok := rawImages.([]any)
			if !ok {
				return fmt.Errorf("more_articles_default_cards[%d].image_urls must be an array", i)
			}
			for imageIndex, rawImage := range images {
				image, ok := rawImage.(string)
				if !ok {
					return fmt.Errorf("more_articles_default_cards[%d].image_urls[%d] must be a string", i, imageIndex)
				}
				image = strings.TrimSpace(image)
				if image != "" && !isSafeImageURL(image) {
					return fmt.Errorf("more_articles_default_cards[%d].image_urls[%d] must be a safe image URL", i, imageIndex)
				}
			}
		}
	}
	return nil
}

func validateMoreArticleCardString(card map[string]any, key string, index int, valid func(string) bool) error {
	rawValue, ok := card[key]
	if !ok {
		return nil
	}
	value, ok := rawValue.(string)
	if !ok {
		return fmt.Errorf("more_articles_default_cards[%d].%s must be a string", index, key)
	}
	value = strings.TrimSpace(value)
	if value == "" {
		return nil
	}
	if !valid(value) {
		return fmt.Errorf("more_articles_default_cards[%d].%s is invalid", index, key)
	}
	return nil
}

func isSafeWeChatArticleURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if host != "mp.weixin.qq.com" && host != "weixin.qq.com" {
		return false
	}
	return u.Path == "/s" || strings.HasPrefix(u.Path, "/s/")
}

func isSafeImageURL(raw string) bool {
	value := strings.TrimSpace(raw)
	u, err := url.Parse(value)
	if err != nil {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		return u.Hostname() != ""
	case "":
		return strings.HasPrefix(value, "//") && u.Hostname() != ""
	case "data":
		data := u.Opaque
		comma := strings.Index(data, ",")
		return strings.HasPrefix(strings.ToLower(data), "image/") && comma > len("image/") && comma < len(data)-1
	default:
		return false
	}
}

func ruleValueAsFloat(value any) (float64, error) {
	var n float64
	var err error
	switch v := value.(type) {
	case float64:
		n = v
	case float32:
		n = float64(v)
	case int:
		n = float64(v)
	case int64:
		n = float64(v)
	case json.Number:
		n, err = v.Float64()
	case string:
		n, err = strconv.ParseFloat(strings.TrimSpace(v), 64)
	default:
		return 0, fmt.Errorf("not a number")
	}
	if err != nil {
		return 0, err
	}
	if math.IsNaN(n) || math.IsInf(n, 0) {
		return 0, fmt.Errorf("not a finite number")
	}
	return n, nil
}

var blockAssetReference = regexp.MustCompile(`(?i)\{\{asset([#:])([a-z0-9][a-z0-9_-]{0,63})\}\}`)

func validateBottomBlockReferences(baselineID string, mods map[string]any) error {
	bb, _ := mods["bottom_blocks"].(map[string]any)
	presets, _ := bb["presets"].([]any)
	channel := ruleChannelForBaseline(baselineID)
	var scope string
	for _, m := range accountCatalog() {
		if m.DefaultPresetID == baselineID {
			scope = m.ID
			break
		}
	}
	lib, _ := mods["asset_library"].(map[string]any)
	assets, _ := lib["assets"].([]any)
	// 什么是系列公众号的素材来自系列内置库（该账号默认没有 asset_library 模块）。
	if len(assets) == 0 && baselineID == foodTalksDefaultRulePresetID {
		assets = defaultSeriesAssetLibraryAssets()
	}
	visible := map[string]bool{}
	for _, raw := range assets {
		a, _ := raw.(map[string]any)
		sc, _ := a["scope"].(string)
		url, _ := a["url"].(string)
		if strings.TrimSpace(url) == "" || !(sc == "global" || sc == scope || channel == "ft" && (sc == foodTalksSiteRuleAccountID || sc == foodTalksSeriesSiteRuleAccountID)) {
			continue
		}
		visible["#"+strings.TrimSpace(fmt.Sprint(a["id"]))] = true
		visible[":"+strings.TrimSpace(fmt.Sprint(a["usage"]))] = true
	}
	for _, raw := range presets {
		p, _ := raw.(map[string]any)
		blocks, _ := p["blocks"].(map[string]any)
		for id, rawBlock := range blocks {
			b, _ := rawBlock.(map[string]any)
			typ := strings.TrimSpace(fmt.Sprint(b["type"]))
			bt, ok := blockTypeByName(typ)
			if !ok || !slices.Contains(bt.Channels, channel) {
				return fmt.Errorf("bottom_blocks 方案 %v 区块 %s 的类型 %s 不适用于 %s", p["id"], id, typ, channel)
			}
			if bb["enabled"] == false || b["enabled"] == false {
				continue
			}
			fields, _ := b["fields"].(map[string]any)
			for _, field := range bt.Fields {
				if field.Type != "image" && field.Type != "html_lines" {
					continue
				}
				for _, ref := range blockAssetReference.FindAllStringSubmatch(fmt.Sprint(fields[field.Key]), -1) {
					if !visible[ref[1]+ref[2]] {
						return fmt.Errorf("bottom_blocks 方案 %v 区块 %s 缺少可用素材 %s", p["id"], id, ref[2])
					}
				}
			}
		}
	}
	return nil
}
