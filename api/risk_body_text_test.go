package main

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 网站表格照 table-renderer 的样子写（td 上 align、style、表头 strong，合并格子 colspan/rowspan 写在最前）。
const riskSampleHTML = `<h2 style="x">一、地区</h2><p>正文一段，<a href="https://example.com/a?b=1&amp;c=2" target="_blank">原文链接</a>，` +
	`<a href="https://example.com/same">https://example.com/same</a>，<a href="#top">回顶部</a>，<a href="https://www.foodtalks.cn/news/1">站内</a>。</p>` +
	`<p><img src="https://example.com/1.png"></p><p>图注</p>` +
	`<table border="1" cellpadding="8" style="x"><tbody>` +
	`<tr><td rowspan="2" align="center" style="x"><strong>地区</strong></td><td colspan="2" align="center" style="x"><strong>2024 年</strong></td></tr>` +
	`<tr><td align="center" style="x"><strong>营收</strong></td><td align="center" style="x"><strong>利润</strong></td></tr>` +
	`<tr><td rowspan="2" align="center" style="x">欧洲</td><td align="center" style="x">80</td><td align="center" style="x">8</td></tr>` +
	`<tr><td align="center" style="x">60</td><td align="center" style="x">6</td></tr>` +
	`<tr><td colspan="2" rowspan="2" align="center" style="x">合计<br>（两年）</td><td align="center" style="x">14</td></tr>` +
	`<tr><td align="center" style="x">15</td></tr>` +
	`<tr><td colspan="2" align="center" style="x"><br></td><td align="center" style="x"><a href="https://example.com/n">来源</a></td></tr>` +
	`</tbody></table><ul><li>一项</li><li>二项</li></ul><p>表后<br>一段</p><script>x()</script>`

// 交给风险检查的正文照读者看到的摊开：表格分格、合并格子带上（2026-12-03 投稿测试线 19 号被报「缺少地区名」）、
// 外站链接带网址（同日被报「原文链接没有地址」），站内的不带；原先按标签删字，同一行的格子挤成一串。
func TestRiskBodyTextSpreadsTablesAndLinks(t *testing.T) {
	want := strings.Join([]string{
		"一、地区",
		"正文一段，原文链接（https://example.com/a?b=1&c=2），https://example.com/same，回顶部，站内。",
		"图注",
		"地区 | 2024 年（跨 2 列）",
		"地区 | 营收 | 利润",
		"欧洲 | 80 | 8",
		"欧洲 | 60 | 6",
		"合计 （两年）（跨 2 列） | 14",
		"合计 （两年）（跨 2 列） | 15",
		"| 来源（https://example.com/n）",
		"一项",
		"二项",
		"表后",
		"一段",
	}, "\n")
	if got := riskcheck.BodyText(riskSampleHTML); got != want {
		t.Fatalf("送审正文\n%s\n应为\n%s", got, want)
	}
	if old := plaintext.HTMLToPlain(riskSampleHTML); !strings.Contains(old, "欧洲808") {
		t.Fatalf("旧写法本来就把格子挤成一串，这条测试要守的就是它：%q", old)
	}
}

// 没有表格和链接的稿，送审正文和原先一字不差。
func TestRiskBodyTextPlainArticleUnchanged(t *testing.T) {
	for _, h := range []string{
		"<p>第一段</p><p>第二段</p>",
		`<section><p style="a">一 <strong>加粗</strong> 段</p></section><h3>标题</h3><blockquote><p>引用</p></blockquote><p>A&amp;B &lt;x&gt;</p>`,
		"<p>甲<br/>乙</p><figure><img src=x><figcaption>图注</figcaption></figure><div>尾</div>",
	} {
		if got, want := riskcheck.BodyText(h), plaintext.HTMLToPlain(h); got != want {
			t.Fatalf("%s\n新 %q\n旧 %q", h, got, want)
		}
	}
}

// 文章线、投稿线送风险检查的都是 riskcheck.BodyText：文章线经 aiAssessPublishRisk，投稿线拿排好的成品。
func TestRiskBodyTextUsedByBothLines(t *testing.T) {
	got := newAIStub(t, func() (int, string) { return http.StatusOK, "{}" })
	_, _ = aiAssessPublishRisk(context.Background(), publishJob{Title: "标题", ContentHTML: riskSampleHTML})
	var msg string
	for _, in := range got.Input {
		for _, c := range in.Content {
			msg += c.Text
		}
	}
	if !strings.Contains(msg, riskcheck.BodyText(riskSampleHTML)) || !strings.Contains(msg, "欧洲 | 60 | 6") {
		t.Fatalf("文章线送审正文不是 riskBodyText：%q", msg)
	}

	env := newContribTestEnv(t)
	env.p.render = func(context.Context, contribContent, contribMember, contribImageRef) (publishRenderResult, error) {
		return publishRenderResult{HTML: riskSampleHTML, OutputHash: publishRenderOutputHash(riskSampleHTML)}, nil
	}
	var seen string
	env.p.risk = func(_ context.Context, _, text, _ string) (riskcheck.Assessment, error) {
		seen = text
		return riskcheck.Assessment{Level: riskcheck.LevelPass}, nil
	}
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if seen != riskcheck.BodyText(riskSampleHTML) {
		t.Fatalf("投稿线送审正文应是排好的成品摊开：%q", seen)
	}
}
