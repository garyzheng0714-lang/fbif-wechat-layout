package wechat

import (
	"slices"
	"testing"
)

func TestArticleBlocksKeepBodyTextInOrder(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		want       []string
	}{
		{"裸文字", "甲", []string{"甲"}},
		{"行内", "甲<span>乙</span><p>丙</p>丁", []string{"甲乙", "丙", "丁"}},
		{"段落与嵌套", "甲<div>乙<p>丙</p>丁</div>戊", []string{"甲", "乙", "丙", "丁", "戊"}},
		{
			"媒体",
			`甲<img src="https://example.org/a.jpg">乙<video src="/movie.mp4"></video>丙<img data-src="https://example.org/b.jpg" src="/placeholder">丁`,
			[]string{"甲", "img:https://example.org/a.jpg", "乙", "video:/movie.mp4", "丙", "img:https://example.org/b.jpg", "丁"},
		},
		{"忽略空白及脚本", "  <script>不应出现</script><p>甲</p>  ", []string{"甲"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			html := "<div id=\"js_content\">" + tc.body + "</div><div class=\"rich_media_tool\">页尾</div>"
			var got []string
			for _, block := range ArticleBlocks(html, DefaultBlockOptions()) {
				if block.K == "img" || block.K == "video" {
					got = append(got, block.K+":"+block.Src)
				} else {
					got = append(got, block.PlainText())
				}
			}
			if !slices.Equal(got, tc.want) {
				t.Fatalf("正文块 %q，预期 %q", got, tc.want)
			}
		})
	}
}

func TestArticleBlocksKeepRootLinkOutsideHead(t *testing.T) {
	const link = "https://example.org/read"
	for _, page := range []string{
		"<div id=\"js_content\"><a href=\"" + link + "\">正文</a></div>",
		"<head><title>页面标题</title></head><body><a href=\"" + link + "\">正文</a></body>",
	} {
		_, blocks, _ := ExtractArticleBlocks(page)
		if len(blocks) != 1 || len(blocks[0].Runs) != 1 || blocks[0].PlainText() != "正文" ||
			blocks[0].Runs[0].Type != "link" || blocks[0].Runs[0].Href != link {
			t.Fatalf("应只留下正文链接，得到 %+v", blocks)
		}
	}
}
