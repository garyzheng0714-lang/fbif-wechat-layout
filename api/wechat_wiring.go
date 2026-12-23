package main

// wechat_wiring.go — 将 api/internal/wechat 接入主包尚未迁移的调用方。

import (
	"fbif-wechat-layout/api/internal/rules"
	"fbif-wechat-layout/api/internal/wechat"
)

type (
	ObservedBlock          = wechat.ObservedBlock
	RoleDecision           = wechat.RoleDecision
	articleBlockOptions    = wechat.BlockOptions
	wechatPageOptions      = wechat.PageOptions
	weChatMessagePageError = wechat.MessagePageError
)

const (
	headCreditScanBlocks = wechat.HeadCreditScanBlocks
	headImageCreditLabel = wechat.HeadImageCreditLabel
)

var (
	imageSourceCreditRE = wechat.ImageSourceCreditRE()
	refSectionHeadRe    = wechat.RefSectionHeadRE()
	sectionNumberLineRe = wechat.SectionNumberLineRE()
)

func defaultArticleBlockOptions() articleBlockOptions { return wechat.DefaultBlockOptions() }
func articleBlockOptionsForAccount(store *rules.Store, accountID string) articleBlockOptions {
	return wechat.BlockOptionsForAccount(store, accountID)
}
func parseWechatPage(raw string, opts wechatPageOptions) wechat.PageResult {
	return wechat.ParsePage(raw, opts)
}
func articleBlocks(rawHTML string, opts articleBlockOptions) []Block {
	return wechat.ArticleBlocks(rawHTML, opts)
}
func articleRoleDecisions(rawHTML string, opts articleBlockOptions) []RoleDecision {
	return wechat.ArticleRoleDecisions(rawHTML, opts)
}
func extractArticleBlocks(rawHTML string) (string, []Block, string) {
	return wechat.ExtractArticleBlocks(rawHTML)
}
func extractJsContent(rawHTML string) string          { return wechat.ExtractJsContent(rawHTML) }
func extractArticleImageURLs(rawHTML string) []string { return wechat.ExtractArticleImageURLs(rawHTML) }
func extractArticleMeta(raw string) (string, string)  { return wechat.ExtractArticleMeta(raw) }
func extractWechatArticleMeta(rawHTML string) (string, string, string) {
	return wechat.ExtractWechatArticleMeta(rawHTML)
}
func extractMeta(htmlStr, key string) string         { return wechat.ExtractMeta(htmlStr, key) }
func extractWechatSquareCover(htmlStr string) string { return wechat.ExtractWechatSquareCover(htmlStr) }
func extractArticleDigest(htmlStr string) string     { return wechat.ExtractArticleDigest(htmlStr) }
func extractWeChatCaptchaTargetURL(htmlStr string) string {
	return wechat.ExtractWeChatCaptchaTargetURL(htmlStr)
}
func wechatDeclaredOriginal(htmlStr string) bool          { return wechat.WechatDeclaredOriginal(htmlStr) }
func wechatRepostSource(htmlStr string) (string, string)  { return wechat.WechatRepostSource(htmlStr) }
func readPageMetaTags(htmlStr string) wechat.PageMetaTags { return wechat.ReadPageMetaTags(htmlStr) }
func weChatMetaFallbackURL(reqURL, finalURL, raw string) string {
	return wechat.WeChatMetaFallbackURL(reqURL, finalURL, raw)
}
func weChatMessagePage(rawHTML, pageURL string) *weChatMessagePageError {
	return wechat.MessagePage(rawHTML, pageURL)
}
func blockFromRoleDecision(obs ObservedBlock, role string) Block {
	return wechat.BlockFromRoleDecision(obs, role)
}
func blocksCaptionAssociationAsArticleCredit(text string) bool {
	return wechat.BlocksCaptionAssociationAsArticleCredit(text)
}
func isCenteredLargeHeadingObservation(obs ObservedBlock) bool {
	return wechat.IsCenteredLargeHeadingObservation(obs)
}
func isHeadCreditLine(line string) bool           { return wechat.IsHeadCreditLine(line) }
func isImageSourceLine(line string) bool          { return wechat.IsImageSourceLine(line) }
func isPrefaceMetadataLine(line string) bool      { return wechat.IsPrefaceMetadataLine(line) }
func isSiteSecondaryHeadingText(text string) bool { return wechat.IsSiteSecondaryHeadingText(text) }
func keepSourceTightness(decisions []RoleDecision) {
	wechat.KeepSourceTightness(decisions)
}
