package wechat

import (
	"testing"
)

func TestWechatHeadCreditsStayTextNotCaptionOrHeading(t *testing.T) {
	t.Run("斜线出品撰文编辑紧跟头图和灰色导语不被吞成图注", func(t *testing.T) {
		raw := `<div id="js_content">
			<section style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_jpg/hero/640?wx_fmt=jpeg" data-w="1920" data-ratio="0.6666"></section>
			<section style="background-color:rgb(246,246,246);padding:10px;"><p><span style="font-size:14px;color:rgb(136,136,136);">规模的神话还在继续，但规模的红利正在退潮。</span></p></section>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><span style="font-size:14px;">全文约13000字，阅读需约20分钟</span></p>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><strong><span style="font-size:14px;">出品</span></strong><span style="font-size:14px;">/联商专栏</span></p>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><strong><span style="font-size:14px;">撰文</span></strong><span style="font-size:14px;">/赵辉</span></p>
			<p style="font-size:12px;color:rgb(104,119,119);text-align:right;"><strong><span style="font-size:14px;">编辑</span></strong><span style="font-size:14px;">/蔡建桢</span></p>
			<p>2026年走到尾声，零食零售这一年的故事可以用一句话概括：规模的神话还在继续，但规模的红利正在退潮。</p>
			<p>年初鸣鸣很忙敲响港交所的锣，行业总门店数冲到七万家上下。</p>
		</div>`
		blocks := ArticleBlocks(raw, DefaultBlockOptions())
		got := map[string]string{}
		for _, b := range blocks {
			got[b.PlainText()] = b.K
		}
		for _, line := range []string{"出品/联商专栏", "撰文/赵辉", "编辑/蔡建桢"} {
			if got[line] != "txt" {
				t.Errorf("%q 应保留为正文块 txt 供署名识别，实际分类为 %q", line, got[line])
			}
		}
	})

	t.Run("汉字竖线作者紧跟头图不被吞成图注", func(t *testing.T) {
		raw := `<div id="js_content">
			<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/mmbiz_png/hero2/640?wx_fmt=png" data-w="1080" data-ratio="0.56"></p>
			<p style="font-size:12px;color:rgb(136,136,136);text-align:center;">来源丨创新零售社</p>
			<p style="font-size:12px;color:rgb(136,136,136);text-align:center;">作者丨田曾庆</p>
			<p>零售这行，供应商从来都是乙方，但这家区域商超把供应商当客待。</p>
			<p>现款进货，分文杂费不收，还把供应商写进了经营宗旨。</p>
		</div>`
		blocks := ArticleBlocks(raw, DefaultBlockOptions())
		got := map[string]string{}
		for _, b := range blocks {
			got[b.PlainText()] = b.K
		}
		if got["作者丨田曾庆"] != "txt" {
			t.Errorf("作者丨田曾庆 应为 txt，实际 %q", got["作者丨田曾庆"])
		}
	})

	t.Run("横幅图后的加粗竖线署名与来源不误判成章节标题", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			raw   string
			lines []string
		}{
			{
				name: "零售氪星球横幅后文与出品",
				raw: `<div id="js_content">
					<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/mmbiz_jpg/banner/640?wx_fmt=jpeg" data-w="1280" data-ratio="0.299"></p>
					<p><strong>文｜Nicole</strong></p>
					<p><strong>出品｜零售氪星球</strong></p>
					<p>回到一个15年没开新店的城市，沃尔玛一出手是六店连开。</p>
					<p>12月24日，新一代门店在北京顺义开业。</p>
				</div>`,
				lines: []string{"文｜Nicole", "出品｜零售氪星球"},
			},
			{
				name: "食品板横幅后来源",
				raw: `<div id="js_content">
					<p style="text-align:center;"><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/banner2/640?wx_fmt=png" data-w="1080" data-ratio="0.2"></p>
					<p><strong>来源｜食品板（ID：tyjspb)</strong></p>
					<p>近两年，新鲜零食成为增速最快的业态之一。</p>
					<p>头部平台门店数快速增长，单店客单价显著高于量贩零食。</p>
				</div>`,
				lines: []string{"来源｜食品板（ID：tyjspb)"},
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				blocks := ArticleBlocks(tc.raw, DefaultBlockOptions())
				got := map[string]string{}
				for _, b := range blocks {
					got[b.PlainText()] = b.K
				}
				for _, line := range tc.lines {
					if got[line] != "txt" {
						t.Errorf("%q 应保留为 txt（不能升成标题 h 或图注 cap），实际 %q", line, got[line])
					}
				}
			})
		}
	})
}
