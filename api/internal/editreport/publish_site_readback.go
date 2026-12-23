package editreport

// publish_site_readback.go — Go 读回 FoodTalks 渲染器排出来的正文时认的句式和样式，只写在这里：补链接（repair-links）
// 改文末声明、手改周报给段落分种类都用它。句式取规则默认值（defaultFoodTalksSiteRuleBehavior 的 templates，
// 网页从 rule-defaults.gen.js 读同一份），样式照渲染器写的内联样式。
//
// api/testdata/site-readback.json 是渲染器真排出来的样稿：tests/site-readback.test.mjs 现排一遍逐字比，
// TestSiteReadbackParsesRendererOutput 用这里的认法去读。渲染器改了这几处，先看 Go 还认不认，再用 GOLDEN_UPDATE=1 重写样稿。
// 规则后台改过这几句的，Go 照旧只认默认句式（现状）。

import (
	"regexp"
	"strings"

	"fbif-wechat-layout/api/internal/rules"
)

func siteTipTemplate(key string) string {
	templates, _ := rules.DefaultFoodTalksSiteBehavior()["templates"].(map[string]any)
	s, _ := templates[key].(string)
	return s
}

// siteTipStance 文末声明里固定的那句（site_tip_suffix 里）。
const siteTipStance = "不代表FoodTalks立场"

var (
	// siteTipOwnPrefix 自家原创稿文末声明的开头，后面跟《标题》或包着标题的链接。
	siteTipOwnPrefix = siteTipTemplate("site_tip_prefix_fbif")
	// siteTipRepostPrefix 转载稿说不出原作者时文末声明的开头（#294）。
	siteTipRepostPrefix = siteTipTemplate("site_tip_prefix_repost")

	ownRepostNoticeRe = regexp.MustCompile(regexp.QuoteMeta(siteTipOwnPrefix) + `(?:<a\b|《)`)
	// repostNoticeTitleRe 文末声明「*本文为{来源}原创《标题》」，《》可能已包在链接里。
	repostNoticeTitleRe = regexp.MustCompile(`(\*本文为([^<《*]{1,60}?)原创)(?:<a\b[^>]*>)?《([^》<]{1,200})》(?:</a>)?`)
	// editReportRepostNoticeRE 手改周报认文末声明（纯文字）。
	editReportRepostNoticeRE = regexp.MustCompile(`^\*?本文为.{1,60}原创《|` + regexp.QuoteMeta(siteTipStance))
)

// siteTipSourcePrefix 转载稿文末声明的开头（渲染器 buildSiteFooterTipElem 的 `*本文为${source}原创`）。
func siteTipSourcePrefix(source string) string { return "*本文为" + source + "原创" }

// 渲染器给图注、署名、注释写的小号灰字（去空白、小写后比）：图注 12px #888888 居中，开头署名 14px #888888。
var (
	siteNoteFontSizes = []string{"font-size:12px", "font-size:13px", "font-size:14px"}
	siteNoteGrays     = []string{"#888", "#999", "rgb(136,136,136)", "rgb(153,153,153)"}
)

func styleHasAny(styles string, values []string) bool {
	for _, v := range values {
		if strings.Contains(styles, v) {
			return true
		}
	}
	return false
}
