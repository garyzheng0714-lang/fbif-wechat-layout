package wechat

import (
	"html"
	"regexp"
	"strings"
)

// 公众号的提示页：链接不全或两个链接粘成一串时的「参数错误」、文章被删、违规不让看。
// 这种页没有正文那一格（js_content），只有一行 weui-msg__title；抓正文时整页兜底会把这行字
// 当成正文排出来，网页上能复制进公众号后台，发布流水线也会照它发（真用检查 2026-12-10：
// 同一个链接粘了两遍，预览正文只剩「参数错误」，复制键还亮着）。认出来就直接报错，不重试（重试还是这页）。
var reWeChatMessageTitle = regexp.MustCompile(`(?is)<div[^>]+class="weui-msg__title[^"]*"[^>]*>\s*([^<]+?)\s*</div>`)

type weChatMessagePageError struct{ Message string }

func (e *weChatMessagePageError) Error() string {
	hint := "看看链接对不对、文章还在不在"
	if e.Message == "参数错误" {
		hint = "看看链接是不是不全，或者粘了两遍"
	}
	return "公众号打不开这个链接，页面上只写着：" + e.Message + "。" + hint
}

// weChatMessagePage 只认公众号文章链接回来的页面；有正文那一格的就是正常文章。
func weChatMessagePage(articleURL, raw string) *weChatMessagePageError {
	if !isSafeWeChatArticleURL(articleURL) || strings.Contains(raw, `id="js_content"`) {
		return nil
	}
	m := reWeChatMessageTitle.FindStringSubmatch(raw)
	if m == nil {
		return nil
	}
	return &weChatMessagePageError{Message: html.UnescapeString(strings.TrimSpace(m[1]))}
}
