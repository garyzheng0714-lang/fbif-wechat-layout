// Package wechat 解析微信公众号页面 HTML 与元信息，产出中立正文块（blocks.Block）、图注、小标题、紧贴段距与横滑图结构。
package wechat

import (
	"regexp"
	"strconv"
	"strings"

	"fbif-wechat-layout/api/internal/blocks"
	"fbif-wechat-layout/api/internal/httpx"
	"fbif-wechat-layout/api/internal/rules"
)

type (
	Block           = blocks.Block
	Run             = blocks.Run
	TableCell       = blocks.TableCell
	inlineStyleDecl = blocks.InlineStyleDecl

	BlockOptions     = articleBlockOptions
	PageOptions      = wechatPageOptions
	PageResult       = wechatPage
	PageMetaTags     = pageMetaTags
	MessagePageError = weChatMessagePageError
)

const (
	tailCreditRegexDefault = rules.TailCreditRegexDefault
	HeadCreditScanBlocks   = headCreditScanBlocks
	HeadImageCreditLabel   = headImageCreditLabel
)

func inlineStyleDecls(style string) []inlineStyleDecl { return blocks.ParseInlineStyle(style) }
func isHTTPURL(raw string) bool                       { return httpx.IsHTTPURL(raw) }
func isSafeWeChatArticleURL(raw string) bool          { return rules.IsSafeWeChatArticleURL(raw) }

func DefaultBlockOptions() BlockOptions { return defaultArticleBlockOptions() }
func BlockOptionsForAccount(store *rules.Store, accountID string) BlockOptions {
	opts := defaultArticleBlockOptions()
	if store == nil {
		return opts
	}
	preset, err := store.ActiveForAccount(accountID)
	if err != nil {
		return opts
	}
	params, _ := preset.Behavior["params"].(map[string]any)
	opts.CaptionMaxChars = behaviorParamInt(params, "image_caption_max_chars", opts.CaptionMaxChars)
	opts.CaptionCenterMaxChars = behaviorParamInt(params, "image_caption_center_max_chars", opts.CaptionCenterMaxChars)
	opts.CaptionStrongMaxChars = behaviorParamInt(params, "image_caption_strong_max_chars", opts.CaptionStrongMaxChars)
	return normalizeArticleBlockOptions(opts)
}

func behaviorParamInt(params map[string]any, key string, fallback int) int {
	spec, _ := params[key].(map[string]any)
	if spec == nil {
		return fallback
	}
	raw, ok := spec["default"]
	if !ok || raw == nil {
		return fallback
	}
	switch v := raw.(type) {
	case float64:
		return int(v)
	case int:
		return v
	case string:
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
			return n
		}
	default:
		return fallback
	}
	return fallback
}

func ParsePage(raw string, opts PageOptions) PageResult {
	return parseWechatPage(raw, opts)
}
func ArticleBlocks(rawHTML string, opts BlockOptions) []Block {
	return articleBlocks(rawHTML, opts)
}
func ArticleRoleDecisions(rawHTML string, opts BlockOptions) []RoleDecision {
	return articleRoleDecisions(rawHTML, opts)
}
func ExtractArticleBlocks(rawHTML string) (string, []Block, string) {
	return extractArticleBlocks(rawHTML)
}
func ExtractJsContent(rawHTML string) string { return extractJsContent(rawHTML) }
func ExtractArticleImageURLs(rawHTML string) []string {
	return extractArticleImageURLs(rawHTML)
}
func ExtractArticleMeta(raw string) (string, string) {
	return extractArticleMeta(raw)
}
func ExtractWechatArticleMeta(rawHTML string) (nickname, byline, sourceURL string) {
	return extractWechatArticleMeta(rawHTML)
}
func ExtractMeta(htmlStr, key string) string         { return extractMeta(htmlStr, key) }
func ExtractWechatSquareCover(htmlStr string) string { return extractWechatSquareCover(htmlStr) }
func ExtractArticleDigest(htmlStr string) string     { return extractArticleDigest(htmlStr) }
func ExtractWeChatCaptchaTargetURL(htmlStr string) string {
	return extractWeChatCaptchaTargetURL(htmlStr)
}
func WechatDeclaredOriginal(htmlStr string) bool         { return wechatDeclaredOriginal(htmlStr) }
func WechatRepostSource(htmlStr string) (string, string) { return wechatRepostSource(htmlStr) }
func ReadPageMetaTags(htmlStr string) PageMetaTags       { return readPageMetaTags(htmlStr) }
func WeChatMetaFallbackURL(reqURL, finalURL, raw string) string {
	return weChatMetaFallbackURL(reqURL, finalURL, raw)
}
func MessagePage(rawHTML, pageURL string) *MessagePageError {
	return weChatMessagePage(rawHTML, pageURL)
}

func (p PageMetaTags) CardTitle() string      { return p.cardTitle() }
func (p PageMetaTags) ConverterTitle() string { return p.converterTitle() }
func (p PageMetaTags) Digest() string         { return p.digest() }
func (p PageMetaTags) Cover() string          { return p.cover() }
func (p PageMetaTags) FirstImageURL() string  { return p.firstImageURL() }
func (p PageMetaTags) SourceURL(requestURL, finalURL string) string {
	return p.sourceURL(requestURL, finalURL)
}
func (p PageMetaTags) Get(property string) string { return p.get(property) }

// 跨模块考卷（twin_exam_test.go）引用的判定与常量入口。
func BlockFromRoleDecision(obs ObservedBlock, role string) Block {
	return blockFromRoleDecision(obs, role)
}
func BlocksCaptionAssociationAsArticleCredit(text string) bool {
	return blocksCaptionAssociationAsArticleCredit(text)
}
func IsCenteredLargeHeadingObservation(obs ObservedBlock) bool {
	return isCenteredLargeHeadingObservation(obs)
}
func IsHeadCreditLine(line string) bool            { return isHeadCreditLine(line) }
func IsImageSourceLine(line string) bool           { return isImageSourceLine(line) }
func IsPrefaceMetadataLine(line string) bool       { return isPrefaceMetadataLine(line) }
func IsSiteSecondaryHeadingText(text string) bool  { return isSiteSecondaryHeadingText(text) }
func KeepSourceTightness(decisions []RoleDecision) { keepSourceTightness(decisions) }
func ImageSourceCreditRE() *regexp.Regexp          { return imageSourceCreditRE }
func RefSectionHeadRE() *regexp.Regexp             { return refSectionHeadRe }
func SectionNumberLineRE() *regexp.Regexp          { return sectionNumberLineRe }
