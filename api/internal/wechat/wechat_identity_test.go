package wechat

import (
	"strings"
	"testing"
)

func TestGroupArticleIdentity(t *testing.T) {
	const short = "https://mp.weixin.qq.com/s/ab-C_3"
	const canonical = "https://mp.weixin.qq.com/s?__biz=ABC%3D%3D&idx=1&mid=123&sn=abc"
	const declarations = `<script>
var biz = 'ABC==' || "";
var sn = 'abc' || "" || "";
var mid = '123' || "" || "";
var idx = "1" || "" || "";
</script>`
	const raw = `<html><head><meta property="og:title" content="一篇文章">
<meta property="og:url" content="` + short + `">
<script>var nickname = htmlDecode("示例号"); var item_show_type = "0";</script></head>
<body><div id="js_content"><p>这是正文，var mid = "456"。</p>
<a href="https://mp.weixin.qq.com/s?__biz=OTHER&amp;mid=9&amp;idx=2">另一篇</a></div>` + declarations + `</body></html>`
	parse := func(s string) wechatPage { return parseWechatPage(s, wechatPageOptions{URL: short}) }
	for _, input := range []string{short, canonical} {
		page := parse(raw)
		if got := page.CanonicalURL(input, input); !page.ArticlePage() || got != canonical {
			t.Errorf("文章识别 %t，原文地址 %s", page.ArticlePage(), got)
		}
	}
	for _, s := range []string{
		strings.Replace(raw, `type = "0"`, `type = "8"`, 1),
		strings.Replace(raw, `type = "0"`, `type = "9"`, 1),
		strings.Replace(raw, `id="js_content"`, `id="js_image_desc"`, 1),
		raw[:strings.Index(raw, "<p>")] + `<img src="a"></div></body></html>`,
	} {
		if parse(s).ArticlePage() {
			t.Error("把非文章识别成了群发稿")
		}
	}
	for _, s := range []string{
		strings.Replace(raw, short, short+"other", 1),
		strings.Replace(raw, declarations, "", 1),
		raw + strings.Replace(declarations, "123", "234", 1),
	} {
		if got := parse(s).CanonicalURL(short, short); strings.Contains(got, "mid=") {
			t.Error("无可靠身份却接受了长链", got)
		}
	}
}
