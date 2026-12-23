package main

// article_blocks.go — 指向 api/internal/blocks 的薄导出层；块格式真相源在 internal/blocks/article_blocks.go。

import "fbif-wechat-layout/api/internal/blocks"

type (
	Block                 = blocks.Block
	TableCell             = blocks.TableCell
	Run                   = blocks.Run
	articleBlocksResponse = blocks.Response
	articleProvenance     = blocks.Provenance
	articleBlockKind      = blocks.Kind
)

var (
	articleRunTypes         = blocks.RunTypes
	articleBlockKinds       = blocks.Kinds
	articleBlockLegacyKinds = blocks.LegacyKinds
)

func canonicalBlockKind(k string) string     { return blocks.CanonicalKind(k) }
func extractImgSrcs(rawHTML string) []string { return blocks.ExtractImgSrcs(rawHTML) }
func rewriteImgSrcs(rawHTML string, imageMap map[string]string) string {
	return blocks.RewriteImgSrcs(rawHTML, imageMap)
}
