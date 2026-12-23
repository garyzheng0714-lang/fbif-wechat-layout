package main

// doccache_wiring.go — 将 api/internal/doccache 接入主包。

import (
	"context"
	"io"
	"net/http"

	"fbif-wechat-layout/api/internal/doccache"
)

const (
	maxDocImageBytes  = doccache.MaxDocImageBytes
	maxDocMediaFiles  = doccache.MaxDocMediaFiles
	maxDocxEntryBytes = doccache.MaxDocxEntryBytes
)

func docCacheGet(hash, filename string) ([]byte, bool) { return doccache.Get(hash, filename) }
func docCacheMirroredURLs(hash string) (map[string]string, bool) {
	return doccache.MirroredURLs(hash)
}
func docCacheSetMirroredURLs(hash string, urls map[string]string) bool {
	return doccache.SetMirroredURLs(hash, urls)
}
func startDocImageCacheGC() { doccache.StartGC() }
func stripImagesFromDocx(docxBytes []byte) ([]byte, error) {
	return doccache.StripImagesFromDocx(docxBytes)
}
func stripImagesFromDocxWithProgress(ctx context.Context, docxBytes []byte) ([]byte, error) {
	return doccache.StripImagesFromDocxWithProgress(ctx, docxBytes)
}
func copyBounded(dst io.Writer, src io.Reader, maxBytes int64) (int64, error) {
	return doccache.CopyBounded(dst, src, maxBytes)
}
func handleDocImageCache(w http.ResponseWriter, r *http.Request) { doccache.HandleImageCache(w, r) }
func docImageMimeFromExt(ext string) string                      { return doccache.MimeFromExt(ext) }
