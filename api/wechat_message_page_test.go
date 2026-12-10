package main

import (
	"errors"
	"net/http"
	"strings"
	"testing"
)

// 公众号提示页的样子（2026-12-10 实抓：同一个链接粘成两遍去请求，回的就是这页）。
const weChatParamErrorPage = `<html><head><title></title></head><body>
<div class="weui-msg">
  <div class="weui-msg__icon-area"><i class="weui-icon-warn weui-icon_msg"></i></div>
  <div class="weui-msg__text-area">
    <div class="weui-msg__title warn">参数错误</div>
  </div>
</div></body></html>`

func stubWeChatPage(t *testing.T, body string) *articlePageRoundTripper {
	t.Helper()
	rt := &articlePageRoundTripper{body: []byte(body)}
	prev := articleFetchHTTPClient
	articleFetchHTTPClient = &http.Client{Transport: rt}
	t.Cleanup(func() { articleFetchHTTPClient = prev })
	return rt
}

// 回归（真用检查 2026-12-10）：粘两遍的链接，预览正文只剩「参数错误」还能复制进公众号后台。
func TestWeChatMessagePageIsAnErrorNotAnArticle(t *testing.T) {
	const glued = "https://mp.weixin.qq.com/s/US1JYCoxRt-3WRgchINBDQhttps://mp.weixin.qq.com/s/US1JYCoxRt-3WRgchINBDQ"
	rt := stubWeChatPage(t, weChatParamErrorPage)
	direct, err := fetchDirectBlocksWithOptions(glued, defaultArticleBlockOptions())
	var stub *weChatMessagePageError
	if !errors.As(err, &stub) || stub.Message != "参数错误" || len(direct.Blocks) != 0 {
		t.Fatalf("err=%v blocks=%d, want 参数错误 提示页报错、不出正文", err, len(direct.Blocks))
	}
	if got := rt.calls.Load(); got != 1 {
		t.Fatalf("calls=%d, 提示页重试还是提示页，不该重试", got)
	}

	rec := postFetchArticle(t, glued)
	if rec.Code != 422 || !strings.Contains(rec.Body.String(), "参数错误") || !strings.Contains(rec.Body.String(), "粘了两遍") {
		t.Fatalf("status=%d body=%s, want 422 说清链接不全或粘了两遍", rec.Code, rec.Body.String())
	}

	// 发布流水线照它发不出去：抓取直接失败
	if _, err := fetchSiteArticleWithContext(t.Context(), nil, glued); err == nil || !strings.Contains(err.Error(), "参数错误") {
		t.Fatalf("pipeline err=%v, want 提示页不进发布", err)
	}
}

func TestWeChatMessagePageOnlyMatchesWeChatPagesWithoutBody(t *testing.T) {
	withBody := strings.Replace(weChatParamErrorPage, "</body>", `<div class="rich_media_content" id="js_content"><p>正文</p></div></body>`, 1)
	if got := weChatMessagePage("https://mp.weixin.qq.com/s/abc", withBody); got != nil {
		t.Fatalf("有正文的公众号文章被当成提示页：%v", got)
	}
	if got := weChatMessagePage("https://example.com/news/1", weChatParamErrorPage); got != nil {
		t.Fatalf("别的网站用了同样的样式也被当成公众号提示页：%v", got)
	}
	deleted := strings.Replace(weChatParamErrorPage, "参数错误", "该内容已被发布者删除", 1)
	if got := weChatMessagePage("https://mp.weixin.qq.com/s/abc", deleted); got == nil || !strings.Contains(got.Error(), "文章还在不在") {
		t.Fatalf("被删文章的提示页没认出来：%v", got)
	}
}
