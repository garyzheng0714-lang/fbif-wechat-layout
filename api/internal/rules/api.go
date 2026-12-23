// Package rules 承载排版账号目录、区块目录、规则预设存储、基线校验、富文本白名单清洗与前端配置代码生成。
package rules

type (
	AccountMeta    = accountMeta
	Preset         = rulePreset
	PresetDocument = rulePresetDocument
	AccountBinding = ruleAccountBinding
	Store          = rulePresetStore
)

const (
	DefaultAccountID                   = defaultRuleAccountID
	DefaultPresetID                    = defaultRulePresetID
	FoodTalksSeriesAccountID           = foodTalksRuleAccountID
	FoodTalksSeriesDefaultPresetID     = foodTalksDefaultRulePresetID
	FoodTalksSiteAccountID             = foodTalksSiteRuleAccountID
	FoodTalksSiteDefaultPresetID       = foodTalksSiteDefaultRulePresetID
	FoodTalksSeriesSiteAccountID       = foodTalksSeriesSiteRuleAccountID
	FoodTalksSeriesSiteDefaultPresetID = foodTalksSeriesSiteDefaultRulePresetID
	WowFoodAccountID                   = wowFoodRuleAccountID
	WowFoodDefaultPresetID             = wowFoodDefaultRulePresetID
	FoodTalksMpAccountID               = foodTalksMpRuleAccountID
	FoodTalksMpDefaultPresetID         = foodTalksMpDefaultRulePresetID

	RuleDefaultsJSRelPath  = ruleDefaultsJSRelPath
	ProjectExpoHeading     = projectExpoHeading
	ProjectMPHeading       = projectMPHeading
	TailCreditRegexDefault = tailCreditRegexDefault
	FTFooterLogo           = ftFooterLogo
)

func NewStore(path string, writesPaused func() bool) *Store {
	s := newRulePresetStore(path)
	s.writesPaused = writesPaused
	return s
}

func (s *Store) Validate() error               { return s.validate() }
func (s *Store) List() (PresetDocument, error) { return s.list() }
func (s *Store) ActiveForAccount(accountID string) (Preset, error) {
	return s.activeForAccount(accountID)
}
func (s *Store) Upsert(p Preset) (PresetDocument, error) {
	return s.upsertWithExpectedRevision(p, nil)
}
func (s *Store) UpsertAtRevision(p Preset, expectedRevision int) (PresetDocument, error) {
	return s.upsertAtRevision(p, expectedRevision)
}
func (s *Store) SetActiveForAccount(accountID, id string) (PresetDocument, error) {
	return s.setActiveForAccountWithExpectedRevision(accountID, id, nil)
}
func (s *Store) SetActiveForAccountAtRevision(accountID, id string, expectedRevision int) (PresetDocument, error) {
	return s.setActiveForAccountAtRevision(accountID, id, expectedRevision)
}

func AccountMetaByID(id string) (AccountMeta, bool) { return accountMetaByID(id) }
func CatalogOrderIDs() []string                     { return catalogOrderIDs() }
func ValidateAccountPresetLinkage() error           { return validateAccountPresetLinkage() }
func RenderRegistryJS() string                      { return renderRegistryJS() }
func ValidateRegistryConsistency(publicDir string) error {
	return validateRegistryConsistency(publicDir)
}
func RenderBlockRegistryJS() string { return renderBlockRegistryJS() }
func ValidateBlockRegistryConsistency(publicDir string) error {
	return validateBlockRegistryConsistency(publicDir)
}
func RenderRuleDefaultsJS() string { return renderRuleDefaultsJS() }
func ValidateRuleDefaultsConsistency(publicDir string) error {
	return validateRuleDefaultsConsistency(publicDir)
}
func DefaultFoodTalksSiteBehavior() map[string]any { return defaultFoodTalksSiteRuleBehavior() }
func DefaultFoodTalksSiteConfig() map[string]any   { return defaultFoodTalksSiteRuleConfig() }
func IsSafeWeChatArticleURL(raw string) bool       { return isSafeWeChatArticleURL(raw) }
func IsBehaviorRegexKey(key string) bool           { return isRuleBehaviorRegexKey(key) }
func ValidateBrowserSafeRegex(path, src string, max int) error {
	return validateBrowserSafeRegex(path, src, max)
}
func ValidateFooterHTML(raw string) error { return validateFooterHTML(raw) }
func ValidateBehaviorLists(raw any) error { return validateRuleBehaviorLists(raw) }
