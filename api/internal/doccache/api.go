// Package doccache 提供 Word（.docx）图片剥离、受限解压与带容量/过期回收的内存图片缓存。
package doccache

import (
	"context"
	"io"
	"net/http"
	"time"
)

const (
	MaxDocImageBytes  = maxDocImageBytes
	MaxDocMediaFiles  = maxDocMediaFiles
	MaxDocxEntryBytes = maxDocxEntryBytes
)

type Stats = docCacheStats

func StatsNow() Stats { return docImageCache.stats(time.Now()) }
func Get(hash, filename string) ([]byte, bool) {
	return docCacheGet(hash, filename)
}
func MirroredURLs(hash string) (map[string]string, bool) {
	return docCacheMirroredURLs(hash)
}
func SetMirroredURLs(hash string, urls map[string]string) bool {
	return docCacheSetMirroredURLs(hash, urls)
}
func StartGC() { startDocImageCacheGC() }
func StripImagesFromDocx(docxBytes []byte) ([]byte, error) {
	return stripImagesFromDocx(docxBytes)
}
func StripImagesFromDocxWithProgress(ctx context.Context, docxBytes []byte) ([]byte, error) {
	return stripImagesFromDocxWithProgress(ctx, docxBytes)
}
func CopyBounded(dst io.Writer, src io.Reader, maxBytes int64) (int64, error) {
	return copyBounded(dst, src, maxBytes)
}
func HandleImageCache(w http.ResponseWriter, r *http.Request) { handleDocImageCache(w, r) }
func MimeFromExt(ext string) string                           { return docImageMimeFromExt(ext) }
