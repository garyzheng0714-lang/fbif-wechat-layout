package main

import (
	"bytes"
	"encoding/json"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/rules"
	"fbif-wechat-layout/api/internal/wechat"
)

// TestWechatHTMLToFoodTalksCreditSeam 守住 Go 抓块 → JSON → JS FoodTalks 排版整条链路的衔接。
// 联商网（出品/撰文/编辑）、新经销（作者丨）、零售氪星球/食品板（横幅后加粗竖线署名）和
// 中国企业家杂志（文｜作者 NBSP 编辑｜编辑 + 加粗图片来源｜）都曾因 Go/JS 分隔符口径分裂而穿透单测。
func TestWechatHTMLToFoodTalksCreditSeam(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node unavailable")
	}
	store := rules.NewStore(filepath.Join(t.TempDir(), "rules.json"), nil)
	active, err := store.ActiveForAccount(sitePublishRulePackID)
	if err != nil {
		t.Fatalf("load default ft-default rule: %v", err)
	}
	ftConfig := map[string]any{}
	for k, v := range active.Config {
		ftConfig[k] = v
	}
	ftConfig["behavior"] = active.Behavior

	renderSeam := func(t *testing.T, title, sourceName, rawHTML string) (string, string) {
		t.Helper()
		blocks := wechat.ArticleBlocks(rawHTML, wechat.DefaultBlockOptions())
		blocksJSON, err := json.Marshal(blocks)
		if err != nil {
			t.Fatal(err)
		}
		original, provSource, _ := publishArticleProvenance(publishJob{
			SourceName: sourceName,
			BlocksJSON: string(blocksJSON),
		})
		payload, err := json.Marshal(map[string]any{
			"data": map[string]any{
				"title":       title,
				"source_name": sourceName,
				"blocks":      blocks,
				"provenance": map[string]any{
					"original": original,
					"source":   provSource,
				},
			},
			"config": ftConfig,
		})
		if err != nil {
			t.Fatal(err)
		}
		script := `
			import fs from 'node:fs';
			import foodtalksSiteTemplate from './public/js/templates/foodtalks-site.js';
			const input = JSON.parse(fs.readFileSync(0, 'utf8'));
			const res = foodtalksSiteTemplate.processBlocks(input.data, {
				isRepost: true,
				context: { engineConfig: input.config },
			});
			process.stdout.write(JSON.stringify({ html: (res.lines || []).join('\n'), author: res.articleMeta?.author || '' }));
		`
		cmd := exec.Command("node", "--input-type=module", "-e", script)
		cmd.Dir = ".."
		cmd.Stdin = bytes.NewReader(payload)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("node render failed: %v\n%s", err, out)
		}
		var res struct {
			HTML   string `json:"html"`
			Author string `json:"author"`
		}
		if err := json.Unmarshal(out, &res); err != nil {
			t.Fatalf("decode node output: %v\n%s", err, out)
		}
		return res.HTML, res.Author
	}

	t.Run("联商网头图与灰色导语后斜线出品撰文编辑", func(t *testing.T) {
		raw := `<div id="js_content">
			<section style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/hero/640?wx_fmt=jpeg" data-w="1920" data-ratio="0.6666"></section>
			<section style="background-color:rgb(246,246,246);padding:10px;"><p><span style="font-size:14px;color:rgb(136,136,136);">规模的神话还在继续，但规模的红利正在退潮。</span></p></section>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><span style="font-size:14px;">全文约13000字，阅读需约20分钟</span></p>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><strong><span style="font-size:14px;">出品</span></strong><span style="font-size:14px;">/联商专栏</span></p>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><strong><span style="font-size:14px;">撰文</span></strong><span style="font-size:14px;">/赵辉</span></p>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><strong><span style="font-size:14px;">编辑</span></strong><span style="font-size:14px;">/蔡建桢</span></p>
			<p>2026年走到尾声，零食零售这一年的故事可以用一句话概括。</p>
			<p>年初鸣鸣很忙敲响港交所的锣，行业总门店数冲到七万家上下。</p>
		</div>`
		html, author := renderSeam(t, "2026零食赛道“很忙”", "联商网", raw)
		wantHead := "本文为联商网原创，作者：赵辉，编辑：蔡建桢，转载请联系出处。"
		if !strings.Contains(html, wantHead) {
			t.Errorf("开头署名缺少作者和编辑，期望含 %q，实际开头：\n%s", wantHead, html[:min(400, len(html))])
		}
		if author != "赵辉" {
			t.Errorf("后台作者期望赵辉，实际 %q", author)
		}
		for _, leaked := range []string{"出品/联商专栏", "撰文/赵辉", "编辑/蔡建桢"} {
			if strings.Contains(html, leaked) {
				t.Errorf("开头署名 %q 不应残留在正文或图注里", leaked)
			}
		}
	})

	t.Run("新经销头图后汉字竖线作者", func(t *testing.T) {
		raw := `<div id="js_content">
			<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/mmbiz_png/hero2/640?wx_fmt=png" data-w="1080" data-ratio="0.56"></p>
			<p style="font-size:12px;color:rgb(136,136,136);text-align:center;">来源丨创新零售社</p>
			<p style="font-size:12px;color:rgb(136,136,136);text-align:center;">作者丨田曾庆</p>
			<p>零售这行，供应商从来都是乙方，但这家区域商超把供应商当客待。</p>
			<p>现款进货，分文杂费不收，还把供应商写进了经营宗旨。</p>
		</div>`
		html, author := renderSeam(t, "信誉楼把供应商当客待", "新经销", raw)
		if !strings.Contains(html, "作者：田曾庆") || author != "田曾庆" {
			t.Errorf("汉字竖线作者未提取到文首，author=%q，html head:\n%s", author, html[:min(350, len(html))])
		}
	})

	t.Run("零售氪星球横幅后加粗竖线文与出品不升h2", func(t *testing.T) {
		raw := `<div id="js_content">
			<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/mmbiz_jpg/banner/640?wx_fmt=jpeg" data-w="1280" data-ratio="0.299"></p>
			<p><strong>文｜Nicole</strong></p>
			<p><strong>出品｜零售氪星球</strong></p>
			<p>回到一个15年没开新店的城市，沃尔玛一出手是六店连开。</p>
			<p>12月24日，新一代门店在北京顺义开业。</p>
		</div>`
		html, author := renderSeam(t, "沃尔玛加码北京", "零售氪星球", raw)
		if !strings.Contains(html, "本文为零售氪星球原创，作者：Nicole，转载请联系出处。") || author != "Nicole" {
			t.Errorf("零售氪星球署名不对，author=%q，html head:\n%s", author, html[:min(350, len(html))])
		}
		if strings.Contains(html, "<h2") && strings.Contains(html, "出品｜零售氪星球") {
			t.Errorf("出品行被渲染成 h2：%s", html[:min(500, len(html))])
		}
	})

	t.Run("中国企业家杂志同行文与编辑拆分且加粗图片来源不升h2", func(t *testing.T) {
		raw := `<div id="js_content">
			<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/hero/640?wx_fmt=png" data-w="1080" data-ratio="0.56"></p>
			<p><strong>文｜秦胜南&nbsp;编辑｜唐峥</strong></p>
			<p><strong>图片来源｜企业供图</strong></p>
			<p>12月26日，2027年贵州茅台酒全国渠道商会举行。</p>
			<p>一场大会，回望2026市场改革实践，擘画茅台2027新局。</p>
		</div>`
		html, author := renderSeam(t, "茅台2027改革", "中国企业家杂志", raw)
		wantHead := "本文为中国企业家杂志原创，作者：秦胜南，编辑：唐峥，转载请联系出处。"
		if !strings.Contains(html, wantHead) || author != "秦胜南" {
			t.Errorf("同行文｜与编辑｜未拆分，author=%q，html head:\n%s", author, html[:min(350, len(html))])
		}
		if strings.Contains(html, "<h2") && strings.Contains(html, "图片来源｜企业供图") {
			t.Errorf("加粗图片来源｜被渲染成 h2：%s", html[:min(500, len(html))])
		}
		if !strings.Contains(html, "<figcaption>") || !strings.Contains(html, "图片来源｜企业供图</span") {
			t.Errorf("开头图片来源｜应归属头图 <figcaption>（红线 16），实际：\n%s", html[:min(700, len(html))])
		}
	})

	t.Run("头图后斜线合行署名接图片来源仍归属头图figcaption", func(t *testing.T) {
		raw := `<div id="js_content">
			<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/hero2/640?wx_fmt=png" data-w="1080" data-ratio="0.56"></p>
			<p>撰文/赵辉，编辑/蔡建桢</p>
			<p>图片来源｜企业供图</p>
			<p>2026年零售渠道的变化正在加速。</p>
			<p>行业进入新一轮效率竞争。</p>
		</div>`
		html, author := renderSeam(t, "零食赛道新局", "联商网", raw)
		wantHead := "本文为联商网原创，作者：赵辉，编辑：蔡建桢，转载请联系出处。"
		if !strings.Contains(html, wantHead) || author != "赵辉" {
			t.Errorf("斜线合行署名未提取，author=%q，html head:\n%s", author, html[:min(400, len(html))])
		}
		if !strings.Contains(html, "<figcaption>") || !strings.Contains(html, "图片来源｜企业供图</span") {
			t.Errorf("合行署名后的图片来源｜应归属头图 <figcaption>（红线 16），实际：\n%s", html[:min(700, len(html))])
		}
	})

	t.Run("Go真实出处判定传入FoodTalks模板：数据出处与斜线章节标题不覆盖文章来源，竖线带ID合行对齐", func(t *testing.T) {
		for _, tc := range []struct {
			name, bodyHTML, wantSource, wantNot string
		}{
			{"报告数据出处", `<p>来源：英敏特报告《跨界饮料 – 中国》</p><p>正文第一段。</p>`, "本文为新经销原创", "英敏特报告"},
			{"书名号数据出处", `<p>来源：《中国食品工业年鉴》</p><p>正文第一段。</p>`, "本文为新经销原创", "本文为中国食品工业年鉴原创"},
			{"斜线章节标题", `<p>前言第一段。</p><h2>来源／产地与品质</h2><p>正文内容。</p>`, "本文为新经销原创", "本文为产地与品质原创"},
		} {
			raw := `<div id="js_content">` + tc.bodyHTML + `</div>`
			html, _ := renderSeam(t, "测试标题", "新经销", raw)
			if !strings.Contains(html, tc.wantSource) || strings.Contains(html, tc.wantNot) {
				t.Errorf("%s 出处被覆盖：%s", tc.name, html[:min(600, len(html))])
			}
			if tc.name == "斜线章节标题" && (!strings.Contains(html, "<h2") || !strings.Contains(html, "来源／产地与品质")) {
				t.Errorf("斜线章节标题被误删或降级：%s", html[:min(600, len(html))])
			}
		}
		rawID := `<div id="js_content"><p>来源丨创新零售社（ID：xinlingshoushe1），作者：林尚</p><p>正文第一段。</p></div>`
		htmlID, authorID := renderSeam(t, "渠道观察", "新经销", rawID)
		if !strings.Contains(htmlID, "本文为创新零售社原创，作者：林尚，转载请联系出处。") || authorID != "林尚" {
			t.Errorf("竖线带ID合行未对齐，author=%q，html:\n%s", authorID, htmlID[:min(500, len(htmlID))])
		}
		// 明确转载声明（如「本文转载自微信公众号：飞瓜数据」「转载自：《中国企业家》」）仅 Go 判定能识别，
		// 必须通过 data.provenance 透传到 FoodTalks 模板并压过转发号 source_name「新经销」。
		for _, tc := range []struct{ decl, want string }{
			{`<p>本文转载自微信公众号：飞瓜数据</p>`, "本文为飞瓜数据原创"},
			{`<h2>本文转载自微信公众号：飞瓜数据</h2>`, "本文为飞瓜数据原创"},
			{`<p>本文来源：飞瓜数据</p>`, "本文为飞瓜数据原创"},
			{`<p>文章来源：《中国企业家》</p>`, "本文为中国企业家原创"},
			{`<p>转载自：《中国企业家》</p>`, "本文为中国企业家原创"},
		} {
			raw := `<div id="js_content">` + tc.decl + `<p>正文第一段。</p></div>`
			html, _ := renderSeam(t, "明确转载声明", "新经销", raw)
			if !strings.Contains(html, tc.want) || strings.Contains(html, "本文为新经销原创") {
				t.Errorf("明确转载声明 %s 未经 data.provenance 生效：\n%s", tc.decl, html[:min(600, len(html))])
			}
		}
	})
}
