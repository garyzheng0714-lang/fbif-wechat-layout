package main

// rules_wiring.go — 将 api/internal/rules 装配进主服务，并向尚未迁出主包的调用方提供薄引用。

import (
	"net/http"

	"fbif-wechat-layout/api/internal/rules"
)

type (
	accountMeta     = rules.AccountMeta
	rulePresetStore = rules.Store
)

const (
	foodTalksSiteRuleAccountID             = rules.FoodTalksSiteAccountID
	foodTalksSiteDefaultRulePresetID       = rules.FoodTalksSiteDefaultPresetID
	foodTalksSeriesSiteRuleAccountID       = rules.FoodTalksSeriesSiteAccountID
	foodTalksSeriesSiteDefaultRulePresetID = rules.FoodTalksSeriesSiteDefaultPresetID
	ruleDefaultsJSRelPath                  = rules.RuleDefaultsJSRelPath
	projectExpoHeading                     = rules.ProjectExpoHeading
	projectMPHeading                       = rules.ProjectMPHeading
	ftFooterLogo                           = rules.FTFooterLogo
)

func newRulePresetStore(path string) *rulePresetStore {
	return rules.NewStore(path, publishWorkersPaused)
}

func registerRulePresetHandlers(mux *http.ServeMux, store *rulePresetStore, authServices ...*authService) {
	var auth *authService
	if len(authServices) > 0 {
		auth = authServices[0]
	}
	rules.RegisterHandlers(mux, store, rules.RouteOptions{
		AdminGuard: func(next http.HandlerFunc) http.HandlerFunc {
			return withRuleAdmin(auth, next)
		},
		WritesActive: requireDeploymentWritesActive,
	})
}

func accountMetaByID(id string) (accountMeta, bool) { return rules.AccountMetaByID(id) }
func catalogOrderIDs() []string                     { return rules.CatalogOrderIDs() }
func validateAccountPresetLinkage() error           { return rules.ValidateAccountPresetLinkage() }
func renderRegistryJS() string                      { return rules.RenderRegistryJS() }
func validateRegistryConsistency(publicDir string) error {
	return rules.ValidateRegistryConsistency(publicDir)
}
func renderBlockRegistryJS() string { return rules.RenderBlockRegistryJS() }
func validateBlockRegistryConsistency(publicDir string) error {
	return rules.ValidateBlockRegistryConsistency(publicDir)
}
func renderRuleDefaultsJS() string { return rules.RenderRuleDefaultsJS() }
func validateRuleDefaultsConsistency(publicDir string) error {
	return rules.ValidateRuleDefaultsConsistency(publicDir)
}
func isSafeWeChatArticleURL(raw string) bool { return rules.IsSafeWeChatArticleURL(raw) }
func isRuleBehaviorRegexKey(key string) bool { return rules.IsBehaviorRegexKey(key) }
func validateBrowserSafeRegex(path, src string, max int) error {
	return rules.ValidateBrowserSafeRegex(path, src, max)
}
func validateFooterHTML(raw string) error     { return rules.ValidateFooterHTML(raw) }
func validateRuleBehaviorLists(raw any) error { return rules.ValidateBehaviorLists(raw) }
