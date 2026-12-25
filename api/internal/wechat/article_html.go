package wechat

import (
	"regexp"
	"strings"
)

// resolveContentHTML 按 WeChat js_content → <article> → <main> → 整页兜底的
// 顺序取出文章正文 HTML。WeChat 文章页正文在 js_content div；非 WeChat 页退到
// 语义标签；都取不到时返回 rawHTML，由调用方自己 strip。
func resolveContentHTML(rawHTML string) string {
	contentHTML := extractJsContent(rawHTML)
	if contentHTML == "" {
		// Not a WeChat page, try <article> or <main>
		contentHTML = extractTag(rawHTML, "article")
		if contentHTML == "" {
			contentHTML = extractTag(rawHTML, "main")
		}
		if contentHTML == "" {
			// Last resort: hand back the whole page
			contentHTML = rawHTML
		}
	}
	return contentHTML
}

var (
	jsContentStrictRe   = regexp.MustCompile(`(?is)<div[^>]+id="js_content"[^>]*>(.*?)</div>\s*(?:<div[^>]+class="(?:ct_mpda_wrp|qr_code_pc|rich_media_tool)")`)
	jsContentFallbackRe = regexp.MustCompile(`(?is)<div[^>]+id="js_content"[^>]*>(.*?)$`)
	articleTagRe        = regexp.MustCompile(`(?is)<article[^>]*>(.*?)</article>`)
	mainTagRe           = regexp.MustCompile(`(?is)<main[^>]*>(.*?)</main>`)
)

func extractJsContent(rawHTML string) string {
	// WeChat puts article content in <div class="rich_media_content" id="js_content">
	if m := jsContentStrictRe.FindStringSubmatch(rawHTML); len(m) > 1 {
		return m[1]
	}
	// Simpler fallback
	if m := jsContentFallbackRe.FindStringSubmatch(rawHTML); len(m) > 1 {
		// Cut at the earliest WeChat page element after the article body. 2026-10 起正文后先是
		// 「预览时标签不可点」提示（js_tags_preview_toast），不切掉它会混进正文末尾。
		content := m[1]
		end := len(content)
		for _, marker := range []string{"<div class=\"rich_media_tool\"", "<div id=\"js_pc_qr_code\"", "<div class=\"qr_code_pc\"", "<!-- 文章底部 -->", "<div id=\"js_tags_preview_toast\"", "<div id=\"content_bottom_area\""} {
			if idx := strings.Index(content, marker); idx > 0 && idx < end {
				end = idx
			}
		}
		return content[:end]
	}
	return ""
}

func extractTag(rawHTML, tag string) string {
	var re *regexp.Regexp
	switch tag {
	case "article":
		re = articleTagRe
	case "main":
		re = mainTagRe
	default:
		re = regexp.MustCompile(`(?is)<` + tag + `[^>]*>(.*?)</` + tag + `>`)
	}
	if m := re.FindStringSubmatch(rawHTML); len(m) > 1 {
		return m[1]
	}
	return ""
}
