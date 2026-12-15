package main

// image_mirror.go — 正文外链图转存进 OSS、记进图片映射：建稿时的转存（stageMirror）、修导流尾、「更新到最新」三处共用。
// 各处不一样的（转几次、报错怎么说、每批要不要先落库、哪些图不用转）都是参数，缺图时怎么说、没有转存通道怎么办留在各处。

import (
	"context"
	"strings"
)

// pendingImageSources 还要转存的图：去掉空的、data: 内联图、重复的和 skip 说不用转的（已转过的、封面等），顺序照原样。
func pendingImageSources(srcs []string, skip func(src string) bool) []string {
	var pending []string
	seen := map[string]bool{}
	for _, src := range srcs {
		if src == "" || strings.HasPrefix(src, "data:") || seen[src] || skip(src) {
			continue
		}
		seen[src] = true
		pending = append(pending, src)
	}
	return pending
}

// imageMirror 一次转存怎么做。
type imageMirror struct {
	upload func(ctx context.Context, urls []string) (map[string]string, error)
	// attempts 转存结果里缺的整批再转，连第一次最多转几次。
	attempts int
	// failed 转存接口报错时回什么错。
	failed func(err error) error
	// saved 每转完一批之后（可空）：建稿时先把转好的落库，重试不重传。
	saved func(imageMap map[string]string) error
}

// run 转存 pending，转好的写进 imageMap；回最后还缺的（顺序同 pending）。
func (m imageMirror) run(ctx context.Context, pending []string, imageMap map[string]string) ([]string, error) {
	for attempt := 0; len(pending) > 0 && attempt < m.attempts; attempt++ {
		results, err := m.upload(ctx, pending)
		if err != nil {
			return pending, m.failed(err)
		}
		var missing []string
		for _, src := range pending {
			if target := strings.TrimSpace(results[src]); target != "" {
				imageMap[src] = target
			} else {
				missing = append(missing, src)
			}
		}
		if m.saved != nil {
			if err := m.saved(imageMap); err != nil {
				return missing, err
			}
		}
		pending = missing
	}
	return pending, nil
}
