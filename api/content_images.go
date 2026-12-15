package main

import (
	"regexp"
	"strings"

	"golang.org/x/net/html"
)

// 正文图片提取 / 重写（照抄资讯订阅仓 pipeline.go 同名函数）。

var publishImgSrcRe = regexp.MustCompile(`(?i)<img\b[^>]*?\bsrc="([^"]+)"`)

// extractImgSrcs 按出现顺序提取去重后的 img src。
func extractImgSrcs(rawHTML string) []string {
	seen := map[string]bool{}
	var out []string
	for _, m := range publishImgSrcRe.FindAllStringSubmatch(rawHTML, -1) {
		src := html.UnescapeString(m[1])
		if src == "" || seen[src] {
			continue
		}
		seen[src] = true
		out = append(out, src)
	}
	return out
}

// rewriteImgSrcs 把已转存图片的 src 替换为 OSS URL（只替换 src 属性值，不动其他）。
func rewriteImgSrcs(rawHTML string, imageMap map[string]string) string {
	if len(imageMap) == 0 {
		return rawHTML
	}
	for src, ossURL := range imageMap {
		if ossURL == "" {
			continue
		}
		escaped := html.EscapeString(src)
		rawHTML = strings.ReplaceAll(rawHTML, `src="`+src+`"`, `src="`+ossURL+`"`)
		if escaped != src {
			rawHTML = strings.ReplaceAll(rawHTML, `src="`+escaped+`"`, `src="`+ossURL+`"`)
		}
	}
	return rawHTML
}
