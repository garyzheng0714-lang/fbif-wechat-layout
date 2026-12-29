package rules

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/plaintext"
)

func (s *rulePresetStore) readStoreLocked() (ruleStoreDocumentV2, error) {
	fi, statErr := os.Stat(s.path)
	if statErr != nil {
		s.cachedDoc = nil
		s.cachedStat = nil
		if os.IsNotExist(statErr) {
			return defaultRuleStoreDocumentV2(), nil
		}
		return defaultRuleStoreDocumentV2(), statErr
	}
	if s.cachedDoc != nil && s.cachedStat != nil &&
		os.SameFile(s.cachedStat, fi) && s.cachedStat.Size() == fi.Size() && s.cachedStat.ModTime().Equal(fi.ModTime()) {
		return cloneRuleStoreDocument(*s.cachedDoc), nil
	}
	f, err := os.Open(s.path)
	if err != nil {
		s.cachedDoc = nil
		s.cachedStat = nil
		if os.IsNotExist(err) {
			return defaultRuleStoreDocumentV2(), nil
		}
		return defaultRuleStoreDocumentV2(), err
	}
	readStat, readStatErr := f.Stat()
	b, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil {
		return defaultRuleStoreDocumentV2(), err
	}
	if readStatErr == nil {
		fi = readStat
	}

	var doc ruleStoreDocumentV2
	if err := json.Unmarshal(b, &doc); err != nil {
		return defaultRuleStoreDocumentV2(), err
	}
	if doc.SchemaVersion >= 2 || len(doc.Accounts) > 0 || len(doc.Rules) > 0 {
		if doc.SchemaVersion > currentRuleStoreSchemaVersion {
			return defaultRuleStoreDocumentV2(), fmt.Errorf("规则库 schema_version=%d 高于当前支持版本 %d", doc.SchemaVersion, currentRuleStoreSchemaVersion)
		}
		if doc.SchemaVersion < currentRuleStoreSchemaVersion {
			migrateLegacyRuleBaselines(&doc)
		}
		if err := validateRuleStoreBaselines(doc); err != nil {
			return defaultRuleStoreDocumentV2(), err
		}
		migrateFooter := needsSiteFooterMigration(doc)
		normalized := normalizeRuleStoreDocument(doc)
		if migrateFooter {
			if s.writesPaused != nil && s.writesPaused() {
				return normalized, validateMigratedFooters(normalized)
			}
			if err := s.writeStoreLocked(normalized); err != nil {
				return ruleStoreDocumentV2{}, err
			}
			return normalized, nil
		}
		cached := cloneRuleStoreDocument(normalized)
		s.cachedDoc = &cached
		s.cachedStat = fi
		return normalized, nil
	}

	var legacy rulePresetDocument
	if err := json.Unmarshal(b, &legacy); err != nil {
		return defaultRuleStoreDocumentV2(), err
	}
	normalized := legacyDocumentToStore(legacy)
	return normalized, validateMigratedFooters(normalized)
}

func (s *rulePresetStore) readLocked() (rulePresetDocument, error) {
	doc, err := s.readStoreLocked()
	if err != nil {
		return rulePresetDocument{}, err
	}
	return legacyDocumentFromNormalizedStore(doc), nil
}

func normalizeRuleDocument(doc rulePresetDocument) rulePresetDocument {
	if len(doc.Presets) == 0 {
		return defaultRuleDocument()
	}
	now := time.Now().UTC().Format(time.RFC3339)
	seen := make(map[string]bool)
	out := make([]rulePreset, 0, len(doc.Presets)+1)
	hasDefault := false
	for _, p := range doc.Presets {
		p.ID = sanitizeRulePresetID(p.ID)
		if p.ID == "" || seen[p.ID] {
			continue
		}
		if p.Name == "" {
			p.Name = "未命名规则"
		}
		p.BaselineID = legacyCompatibleBaselineID(p.ID, p.BaselineID)
		p.Config = mergeRuleDefaults(p.BaselineID, p.Config)
		p.Behavior = mergeRuleBehavior(p.BaselineID, p.Behavior)
		if p.UpdatedAt == "" {
			p.UpdatedAt = now
		}
		seen[p.ID] = true
		if p.ID == defaultRulePresetID {
			hasDefault = true
		}
		out = append(out, p)
	}
	if !hasDefault {
		d := defaultRuleDocument().Presets[0]
		out = append([]rulePreset{d}, out...)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].ID == defaultRulePresetID {
			return true
		}
		if out[j].ID == defaultRulePresetID {
			return false
		}
		return out[i].Name < out[j].Name
	})
	doc.Presets = out
	doc.ActiveID = sanitizeRulePresetID(doc.ActiveID)
	if doc.ActiveID == "" || !seenRulePreset(out, doc.ActiveID) {
		doc.ActiveID = defaultRulePresetID
	}
	if doc.UpdatedAt == "" {
		doc.UpdatedAt = now
	}
	return doc
}

func legacyDocumentToStore(doc rulePresetDocument) ruleStoreDocumentV2 {
	doc = normalizeRuleDocument(doc)
	now := time.Now().UTC().Format(time.RFC3339)
	out := ruleStoreDocumentV2{
		SchemaVersion: 2,
		Accounts:      defaultRuleAccounts(now),
		Rules:         make(map[string]ruleDefinition, len(doc.Presets)),
		UpdatedAt:     doc.UpdatedAt,
	}
	if out.UpdatedAt == "" {
		out.UpdatedAt = now
	}
	fbifAccount := out.Accounts[defaultRuleAccountID]
	fbifAccount.ActiveRuleID = doc.ActiveID
	fbifAccount.UpdatedAt = doc.UpdatedAt
	if fbifAccount.UpdatedAt == "" {
		fbifAccount.UpdatedAt = now
	}
	out.Accounts[defaultRuleAccountID] = fbifAccount
	for _, p := range doc.Presets {
		updatedAt := p.UpdatedAt
		if updatedAt == "" {
			updatedAt = now
		}
		out.Rules[p.ID] = ruleDefinition{
			ID:          p.ID,
			Name:        p.Name,
			Description: p.Description,
			BaselineID:  p.BaselineID,
			Versions: []rulePresetVersion{{
				Version:   1,
				Config:    mergeRuleDefaults(p.BaselineID, p.Config),
				Behavior:  mergeRuleBehavior(p.BaselineID, p.Behavior),
				CreatedAt: updatedAt,
			}},
			UpdatedAt: updatedAt,
		}
	}
	return normalizeRuleStoreDocument(out)
}

func normalizeRuleStoreDocument(doc ruleStoreDocumentV2) ruleStoreDocumentV2 {
	now := time.Now().UTC().Format(time.RFC3339)
	if doc.SchemaVersion < currentRuleStoreSchemaVersion {
		migrateLegacyRuleBaselines(&doc)
	}
	if doc.Rules == nil {
		doc.Rules = map[string]ruleDefinition{}
	}
	normalizedRules := make(map[string]ruleDefinition, len(doc.Rules)+1)
	for id, rule := range doc.Rules {
		rule.ID = sanitizeRulePresetID(plaintext.FirstNonEmpty(rule.ID, id))
		if rule.ID == "" {
			continue
		}
		if rule.Name == "" {
			rule.Name = "未命名规则"
		}
		rule.BaselineID = sanitizeRulePresetID(rule.BaselineID)
		if len(rule.Versions) == 0 {
			rule.Versions = []rulePresetVersion{{
				Version:   1,
				Config:    map[string]any{},
				Behavior:  map[string]any{},
				CreatedAt: now,
			}}
		}
		seenVersions := map[int]bool{}
		versions := make([]rulePresetVersion, 0, len(rule.Versions))
		nextVersion := 1
		for _, version := range rule.Versions {
			if version.Version <= 0 || seenVersions[version.Version] {
				for seenVersions[nextVersion] {
					nextVersion++
				}
				version.Version = nextVersion
			}
			seenVersions[version.Version] = true
			if version.CreatedAt == "" {
				version.CreatedAt = now
			}
			versions = append(versions, version)
		}
		sort.SliceStable(versions, func(i, j int) bool {
			return versions[i].Version < versions[j].Version
		})
		if len(versions) > maxRulePresetVersions {
			versions = versions[len(versions)-maxRulePresetVersions:]
		}
		rule.Versions = versions
		if rule.UpdatedAt == "" {
			rule.UpdatedAt = latestRuleVersion(rule).CreatedAt
		}
		normalizedRules[rule.ID] = rule
	}
	builtinRevisionSteps := map[string]int{}
	previousBuiltinVersions := map[string]int{}
	for _, id := range builtinRulePresetIDs {
		existing, ok := normalizedRules[id]
		if !ok {
			if def, found := defaultRuleDefinitionByID(id, now); found {
				normalizedRules[id] = def
			}
			continue
		}
		// 内置默认 preset 的代码版本领先持久化 → 用代码默认覆盖（修复历史持久化旧数据，
		// 并让后续对内置默认的代码更新能落地已部署环境）。只覆盖 defaultRuleDefinitions 里
		// 的固定 id；用户自建 preset 的 id 不在其中，永不被波及。下方 accounts
		// 循环会把正在使用该内置规则的绑定推进到新版本，并递增绑定修订。
		if existing.BuiltinVersion < builtinVersionForDefaultRule(id) {
			def, found := defaultRuleDefinitionByID(id, now)
			if !found {
				continue
			}
			// 旧实现直接用代码默认的 version=1 替换整条规则，会产生
			// 1 → 1 的 ABA：部署前打开的管理页仍可以 base_revision=1
			// 覆盖部署后新默认。内置升级现在作为新的单调版本追加，
			// 并保留有界历史，以便 409 返回真实字段 diff。
			steps := 1
			prevVersion := existing.BuiltinVersion
			// 只有上一版仍在生效的内置规则才原样迁移运营定制。更旧的内置规则
			// 早已被旧服务在内存中替换，不能让磁盘上的旧开关、图宽和识别规则复活。
			switch {
			case id == foodTalksSiteDefaultRulePresetID && def.BuiltinVersion == 25 && existing.BuiltinVersion >= 22,
				id == foodTalksSeriesSiteDefaultRulePresetID && def.BuiltinVersion == 18 && existing.BuiltinVersion >= 16,
				id == foodTalksMpDefaultRulePresetID && def.BuiltinVersion == 19 && existing.BuiltinVersion == 18:
				if id == foodTalksSiteDefaultRulePresetID && existing.BuiltinVersion == 22 {
					existing.SiteFooterMigrated = false
				}
				existing.BuiltinVersion = def.BuiltinVersion
				def = existing
			case id == foodTalksSiteDefaultRulePresetID || id == foodTalksSeriesSiteDefaultRulePresetID:
				// 旧页面已经拿到内存升级后的修订号，规则和账号绑定都要跳过它。
				steps++
			}
			upgradeVersion := latestRuleVersion(def)
			upgradeVersion.Config = cloneRuleMap(upgradeVersion.Config)
			upgradeVersion.Behavior = cloneRuleMap(upgradeVersion.Behavior)
			upgradeVersion.Version = latestRuleVersion(existing).Version + steps
			upgradeVersion.CreatedAt = now
			def.Versions = append(append([]rulePresetVersion{}, existing.Versions...), upgradeVersion)
			if len(def.Versions) > maxRulePresetVersions {
				def.Versions = def.Versions[len(def.Versions)-maxRulePresetVersions:]
			}
			def.UpdatedAt = now
			normalizedRules[id] = def
			builtinRevisionSteps[id] = steps
			previousBuiltinVersions[id] = prevVersion
		}
	}
	// 先拆出独立的新修订，再转换旧格式。历史只换存储格式，新增方案和素材只给当前修订。
	for id, rule := range normalizedRules {
		// 旧规则基线存在歧义时不能先用占位 baseline 展开。
		if rule.MigrationRequired {
			continue
		}
		for i := range rule.Versions {
			v := &rule.Versions[i]
			archiveConflictingFooter(v, id)
			raw := v.Config
			v.Config = mergeRuleDefaults(rule.BaselineID, raw)
			if needsProjectFooter(rule) && (i == len(rule.Versions)-1 || builtinRevisionSteps[id] == 0 && activeRuleRevision(doc.Accounts, id, v.Version)) {
				upgradeSiteFooter(v.Config, raw)
			}
			v.Behavior = mergeRuleBehavior(rule.BaselineID, v.Behavior)
			if builtinRevisionSteps[id] > 0 && i == len(rule.Versions)-1 {
				upgradeSubmissionFooter(id, previousBuiltinVersions[id], v)
			}
		}
		if rule.BaselineID == foodTalksSiteDefaultRulePresetID {
			rule.SiteFooterMigrated = true
		}
		normalizedRules[id] = rule
	}
	doc.SchemaVersion = currentRuleStoreSchemaVersion
	doc.Rules = normalizedRules
	if doc.Accounts == nil {
		doc.Accounts = map[string]ruleAccount{}
	}
	for accountID, defaultAccount := range defaultRuleAccounts(now) {
		account := doc.Accounts[accountID]
		previousActiveID := account.ActiveRuleID
		previousActiveVersion := account.ActiveRuleVersion
		if account.Name == "" {
			account.Name = defaultAccount.Name
		}
		account.ActiveRuleID = sanitizeRulePresetID(account.ActiveRuleID)
		if account.ActiveRuleID == "" || doc.Rules[account.ActiveRuleID].ID == "" {
			account.ActiveRuleID = defaultAccount.ActiveRuleID
		}
		steps := builtinRevisionSteps[account.ActiveRuleID]
		if steps > 0 || !ruleHasVersion(doc.Rules[account.ActiveRuleID], account.ActiveRuleVersion) {
			account.ActiveRuleVersion = latestRuleVersion(doc.Rules[account.ActiveRuleID]).Version
		}
		if account.Revision <= 0 {
			account.Revision = 1
		} else if account.ActiveRuleID != previousActiveID || account.ActiveRuleVersion != previousActiveVersion {
			// 启动期内置规则升级/失效引用校正也是一次绑定状态变化。
			// 递增修订号，防止部署前打开的旧页面覆盖新状态。
			account.Revision++
		}
		if steps > 1 {
			account.Revision += steps - 1
		}
		if account.UpdatedAt == "" {
			account.UpdatedAt = now
		}
		doc.Accounts[accountID] = account
	}
	if doc.UpdatedAt == "" {
		doc.UpdatedAt = now
	}
	return doc
}

func accountBindingsFromStore(doc ruleStoreDocumentV2) []ruleAccountBinding {
	// 展示顺序读 accountCatalog（单一真相源），不再写死切片（消灭 D4）。
	order := catalogOrderIDs()
	for id := range doc.Accounts {
		found := false
		for _, known := range order {
			if id == known {
				found = true
				break
			}
		}
		if !found {
			order = append(order, id)
		}
	}
	out := make([]ruleAccountBinding, 0, len(order))
	for _, id := range order {
		account, ok := doc.Accounts[id]
		if !ok {
			continue
		}
		out = append(out, ruleAccountBinding{
			ID:             id,
			Name:           account.Name,
			ActiveID:       account.ActiveRuleID,
			ActiveRevision: account.Revision,
			UpdatedAt:      account.UpdatedAt,
		})
	}
	return out
}

func legacyDocumentFromStore(doc ruleStoreDocumentV2) rulePresetDocument {
	return legacyDocumentFromNormalizedStore(normalizeRuleStoreDocument(doc))
}

func legacyDocumentFromNormalizedStore(doc ruleStoreDocumentV2) rulePresetDocument {
	account := doc.Accounts[defaultRuleAccountID]
	ids := make([]string, 0, len(doc.Rules))
	for id := range doc.Rules {
		ids = append(ids, id)
	}
	sort.SliceStable(ids, func(i, j int) bool {
		if ids[i] == defaultRulePresetID {
			return true
		}
		if ids[j] == defaultRulePresetID {
			return false
		}
		return doc.Rules[ids[i]].Name < doc.Rules[ids[j]].Name
	})
	presets := make([]rulePreset, 0, len(ids))
	for _, id := range ids {
		rule := doc.Rules[id]
		version := latestRuleVersion(rule)
		if id == account.ActiveRuleID {
			version = ruleVersionOrLatest(rule, account.ActiveRuleVersion)
		}
		config := mergeRuleDefaults(rule.BaselineID, version.Config)
		behavior := mergeRuleBehavior(rule.BaselineID, version.Behavior)
		if rule.MigrationRequired {
			// 后台确认基线前只能看到历史原始 overrides，不得把
			// 占位 baseline 的默认值烘进下一版。
			config = cloneRuleMap(version.Config)
			behavior = cloneRuleMap(version.Behavior)
		}
		presets = append(presets, rulePreset{
			ID:                rule.ID,
			Name:              rule.Name,
			Description:       rule.Description,
			Version:           version.Version,
			Channel:           ruleChannelForBaseline(rule.BaselineID),
			RuleFamily:        ruleFamilyForBaseline(rule.BaselineID),
			BaselineID:        rule.BaselineID,
			MigrationRequired: rule.MigrationRequired,
			MigrationNote:     rule.MigrationNote,
			Config:            config,
			Behavior:          behavior,
			UpdatedAt:         rule.UpdatedAt,
		})
	}
	return rulePresetDocument{
		ActiveID:  account.ActiveRuleID,
		Presets:   presets,
		Accounts:  accountBindingsFromStore(doc),
		UpdatedAt: doc.UpdatedAt,
	}
}

// legacyCompatibleBaselineID 只用于 schema v1/v2 迁移：内置规则的基线是自身，
// 历史自建规则明确标记为 default（它们过去已经按 FBIF 合并）。
// 这是一次性数据迁移，不是新规则的猜测路径。
func legacyCompatibleBaselineID(ruleID, baselineID string) string {
	baselineID = sanitizeRulePresetID(baselineID)
	if baselineID != "" {
		return baselineID
	}
	ruleID = sanitizeRulePresetID(ruleID)
	if isProtectedDefaultPreset(ruleID) {
		return ruleID
	}
	return defaultRulePresetID
}

func ruleChannelForBaseline(baselineID string) string {
	baselineID = sanitizeRulePresetID(baselineID)
	channel := ""
	for _, meta := range accountCatalog() {
		if sanitizeRulePresetID(meta.DefaultPresetID) != baselineID {
			continue
		}
		if channel != "" && channel != meta.Channel {
			return ""
		}
		channel = meta.Channel
	}
	return channel
}

func ruleFamilyForBaseline(baselineID string) string {
	baselineID = sanitizeRulePresetID(baselineID)
	family := ""
	for _, meta := range accountCatalog() {
		if sanitizeRulePresetID(meta.DefaultPresetID) != baselineID {
			continue
		}
		if family != "" && family != meta.TemplateID {
			return ""
		}
		family = meta.TemplateID
	}
	return family
}

func validateRuleBindingFamily(accountID string, rule ruleDefinition) error {
	meta, ok := accountMetaByID(sanitizeRuleAccountID(accountID))
	if !ok {
		return fmt.Errorf("未知规则账号 account_id=%q", accountID)
	}
	ruleFamily := ruleFamilyForBaseline(rule.BaselineID)
	if ruleFamily == "" {
		return fmt.Errorf("规则 %q 的 baseline_id=%q 没有已登记规则族", rule.ID, rule.BaselineID)
	}
	if ruleFamily != meta.TemplateID {
		return fmt.Errorf("规则 %q 属于 %s 规则族，不能绑定到 %s 规则族账号 %q", rule.ID, ruleFamily, meta.TemplateID, meta.ID)
	}
	return nil
}

func legacyBaselineFromAccountBindings(doc ruleStoreDocumentV2, ruleID string) (string, bool, string) {
	candidates := make([]string, 0, 2)
	seen := map[string]bool{}
	// 按 accountCatalog 声明顺序推导，不依赖 Go map 的随机迭代顺序。
	for _, meta := range accountCatalog() {
		account, ok := doc.Accounts[meta.ID]
		if !ok || sanitizeRulePresetID(account.ActiveRuleID) != ruleID {
			continue
		}
		baselineID := sanitizeRulePresetID(meta.DefaultPresetID)
		if !seen[baselineID] {
			seen[baselineID] = true
			candidates = append(candidates, baselineID)
		}
	}
	if len(candidates) == 1 {
		return candidates[0], false, ""
	}
	if len(candidates) == 0 {
		return defaultRulePresetID, true, "历史规则未绑定账号，无法推断 baseline_id；请在规则后台选择基线并保存"
	}
	return candidates[0], true, fmt.Sprintf("历史规则同时来自多个账号基线（%s），无法推断唯一 baseline_id；请拆分绑定或确认基线并保存", strings.Join(candidates, "、"))
}

func migrateLegacyRuleBaselines(doc *ruleStoreDocumentV2) {
	if doc == nil {
		return
	}
	// schema v3 已把 baseline_id 定为必填契约。v3 → v4 只增加账号
	// 绑定修订号，不能把损坏的 v3 文档重新当成可推断的旧库。
	if doc.SchemaVersion < 3 {
		for id, rule := range doc.Rules {
			ruleID := sanitizeRulePresetID(plaintext.FirstNonEmpty(rule.ID, id))
			baselineID := sanitizeRulePresetID(rule.BaselineID)
			if baselineID == "" {
				if isProtectedDefaultPreset(ruleID) {
					baselineID = ruleID
				} else {
					var migrationRequired bool
					var migrationNote string
					baselineID, migrationRequired, migrationNote = legacyBaselineFromAccountBindings(*doc, ruleID)
					rule.MigrationRequired = migrationRequired
					rule.MigrationNote = migrationNote
				}
			}
			rule.BaselineID = baselineID
			doc.Rules[id] = rule
		}
	}
	doc.SchemaVersion = currentRuleStoreSchemaVersion
}

func validateRuleBaselineID(baselineID string) error {
	baselineID = sanitizeRulePresetID(baselineID)
	if baselineID == "" {
		return fmt.Errorf("请选择规则基线（baseline_id）")
	}
	if _, ok := loadDefaultRuleTemplates()[baselineID]; !ok {
		return fmt.Errorf("未知规则基线 baseline_id=%q；只能继承已登记的账号默认规则", baselineID)
	}
	return nil
}

func validateRuleStoreBaselines(doc ruleStoreDocumentV2) error {
	for key, rule := range doc.Rules {
		ruleID := sanitizeRulePresetID(plaintext.FirstNonEmpty(rule.ID, key))
		if err := validateRuleBaselineID(rule.BaselineID); err != nil {
			return fmt.Errorf("规则 %q 的基线无效：%w", ruleID, err)
		}
		if isProtectedDefaultPreset(ruleID) && sanitizeRulePresetID(rule.BaselineID) != ruleID {
			return fmt.Errorf("内置规则 %q 的 baseline_id 必须指向自身", ruleID)
		}
	}
	for accountID, account := range doc.Accounts {
		if _, ok := accountMetaByID(accountID); !ok {
			return fmt.Errorf("未知规则账号 account_id=%q", accountID)
		}
		ruleID := sanitizeRulePresetID(account.ActiveRuleID)
		if ruleID == "" {
			continue
		}
		rule, ok := doc.Rules[ruleID]
		if !ok || rule.ID == "" {
			continue
		}
		if rule.MigrationRequired {
			// 旧库的现有绑定允许继续读取，activeForAccount 会按各账号
			// 自己的受控基线合并；新绑定由 setActiveForAccount 明确拒绝。
			continue
		}
		if err := validateRuleBindingFamily(accountID, rule); err != nil {
			return err
		}
	}
	return nil
}
