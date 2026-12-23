// Package doccache 提供 Word（.docx）图片剥离、受限解压与带容量/过期回收的内存图片缓存。
package doccache

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/feishudoc"

	"fbif-wechat-layout/api/internal/outbound"
)

type docCacheEntry struct {
	files        map[string][]byte
	mirroredURLs map[string]string
	expires      time.Time
	lastAccess   time.Time
	bytes        int64
}

const (
	docCacheTTL              = 2 * time.Hour
	maxDocCacheBytes         = feishudoc.MaxDocMirrorRawBytes
	maxDocCacheEntries       = 128
	maxDocMediaBytes         = feishudoc.MaxDocMirrorRawBytes
	MaxDocImageBytes   int64 = 15 << 20
	MaxDocMediaFiles         = 100
	maxDocxEntries           = 5000
	MaxDocxEntryBytes  int64 = 100 << 20
	maxDocxTotalBytes        = feishudoc.MaxDocMirrorRawBytes
)

type Stats struct {
	Entries   int
	Bytes     int64
	Evictions uint64
}

type docImageMemoryCache struct {
	mu         sync.Mutex
	entries    map[string]docCacheEntry
	totalBytes int64
	evictions  uint64
	maxBytes   int64
	maxEntries int
	ttl        time.Duration
}

func newDocImageMemoryCache(maxBytes int64, maxEntries int, ttl time.Duration) *docImageMemoryCache {
	return &docImageMemoryCache{
		entries:    make(map[string]docCacheEntry),
		maxBytes:   maxBytes,
		maxEntries: maxEntries,
		ttl:        ttl,
	}
}

var docImageCache = newDocImageMemoryCache(maxDocCacheBytes, maxDocCacheEntries, docCacheTTL)

func validateDocCacheFiles(files map[string][]byte) (int64, error) {
	if len(files) > MaxDocMediaFiles {
		return 0, fmt.Errorf("too many document images: %d > %d", len(files), MaxDocMediaFiles)
	}
	var total int64
	for name, data := range files {
		if int64(len(data)) > MaxDocImageBytes {
			return 0, fmt.Errorf("document image %s exceeds %d MB", name, MaxDocImageBytes>>20)
		}
		if int64(len(data)) > maxDocMediaBytes-total {
			return 0, fmt.Errorf("document media exceeds %d MB", maxDocMediaBytes>>20)
		}
		total += int64(len(data))
	}
	return total, nil
}

func (c *docImageMemoryCache) put(hash string, files map[string][]byte, now time.Time) error {
	size, err := validateDocCacheFiles(files)
	if err != nil {
		return err
	}
	if size > c.maxBytes || c.maxEntries < 1 {
		return fmt.Errorf("document image cache entry exceeds global capacity")
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	c.removeExpiredLocked(now)
	var mirroredURLs map[string]string
	if existing, exists := c.entries[hash]; exists {
		mirroredURLs = maps.Clone(existing.mirroredURLs)
		c.removeLocked(hash, false)
	}
	for len(c.entries) >= c.maxEntries || c.totalBytes > c.maxBytes-size {
		oldestKey := ""
		var oldest time.Time
		for key, entry := range c.entries {
			if oldestKey == "" || entry.lastAccess.Before(oldest) {
				oldestKey = key
				oldest = entry.lastAccess
			}
		}
		if oldestKey == "" {
			return fmt.Errorf("document image cache cannot free enough capacity")
		}
		c.removeLocked(oldestKey, true)
	}
	c.entries[hash] = docCacheEntry{
		files:        files,
		mirroredURLs: mirroredURLs,
		expires:      now.Add(c.ttl),
		lastAccess:   now,
		bytes:        size,
	}
	c.totalBytes += size
	return nil
}

func (c *docImageMemoryCache) mirroredURLs(hash string, now time.Time) (map[string]string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[hash]
	if !ok {
		return nil, false
	}
	if !now.Before(entry.expires) {
		c.removeLocked(hash, true)
		return nil, false
	}
	if len(entry.mirroredURLs) == 0 {
		return nil, false
	}
	entry.lastAccess = now
	c.entries[hash] = entry
	return maps.Clone(entry.mirroredURLs), true
}

func (c *docImageMemoryCache) setMirroredURLs(hash string, urls map[string]string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[hash]
	if !ok || !now.Before(entry.expires) {
		if ok {
			c.removeLocked(hash, true)
		}
		return false
	}
	entry.mirroredURLs = maps.Clone(urls)
	entry.lastAccess = now
	c.entries[hash] = entry
	return true
}

func (c *docImageMemoryCache) get(hash, filename string, now time.Time) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[hash]
	if !ok {
		return nil, false
	}
	if !now.Before(entry.expires) {
		c.removeLocked(hash, true)
		return nil, false
	}
	data, ok := entry.files[filename]
	if !ok {
		return nil, false
	}
	entry.lastAccess = now
	c.entries[hash] = entry
	return data, true
}

func (c *docImageMemoryCache) stats(now time.Time) Stats {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.removeExpiredLocked(now)
	return Stats{Entries: len(c.entries), Bytes: c.totalBytes, Evictions: c.evictions}
}

func (c *docImageMemoryCache) removeExpiredLocked(now time.Time) {
	for key, entry := range c.entries {
		if !now.Before(entry.expires) {
			c.removeLocked(key, true)
		}
	}
}

func (c *docImageMemoryCache) removeLocked(hash string, evicted bool) {
	entry, ok := c.entries[hash]
	if !ok {
		return
	}
	delete(c.entries, hash)
	c.totalBytes -= entry.bytes
	if evicted {
		c.evictions++
	}
}

func StatsNow() Stats { return docImageCache.stats(time.Now()) }

func docCachePut(hash string, files map[string][]byte) error {
	return docImageCache.put(hash, files, time.Now())
}

func Get(hash, filename string) ([]byte, bool) {
	return docImageCache.get(hash, filename, time.Now())
}

func MirroredURLs(hash string) (map[string]string, bool) {
	return docImageCache.mirroredURLs(hash, time.Now())
}

func SetMirroredURLs(hash string, urls map[string]string) bool {
	return docImageCache.setMirroredURLs(hash, urls, time.Now())
}

func StartGC() {
	go func() {
		t := time.NewTicker(5 * time.Minute)
		defer t.Stop()
		for range t.C {
			docImageCache.stats(time.Now())
		}
	}()
}

// StripImagesFromDocx opens the docx zip, extracts every word/media/* entry
// into the in-memory cache (keyed by a sha256-prefix hash of the original
// docx bytes), and rewrites the zip with those entries removed. It injects
// word/_fbif_imageUrls.json mapping filename → /api/doc-cache/<hash>/<filename>
// so the frontend parseDocx can wire <img src> without fetching bytes again.
func StripImagesFromDocx(docxBytes []byte) ([]byte, error) {
	return StripImagesFromDocxWithProgress(context.Background(), docxBytes)
}

type docxContextReader struct {
	ctx    context.Context
	reader io.Reader
}

func (r docxContextReader) Read(buffer []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	read, err := r.reader.Read(buffer)
	if err == nil {
		if contextErr := r.ctx.Err(); contextErr != nil {
			return read, contextErr
		}
	}
	return read, err
}

func StripImagesFromDocxWithProgress(ctx context.Context, docxBytes []byte) ([]byte, error) {
	feishudoc.ReportExportProgress(ctx, "optimize", 0, 0, "operations")
	zr, err := zip.NewReader(bytes.NewReader(docxBytes), int64(len(docxBytes)))
	if err != nil {
		return nil, fmt.Errorf("open zip: %w", err)
	}
	if len(zr.File) > maxDocxEntries {
		return nil, fmt.Errorf("docx has too many zip entries: %d > %d", len(zr.File), maxDocxEntries)
	}
	totalOperations := int64(len(zr.File) + 2)
	feishudoc.ReportExportProgress(ctx, "optimize", 0, totalOperations, "operations")
	var declaredTotal uint64
	for _, f := range zr.File {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if f.UncompressedSize64 > uint64(MaxDocxEntryBytes) {
			return nil, fmt.Errorf("docx entry %s exceeds %d MB", f.Name, MaxDocxEntryBytes>>20)
		}
		if f.UncompressedSize64 > uint64(maxDocxTotalBytes)-declaredTotal {
			return nil, fmt.Errorf("docx uncompressed content exceeds %d MB", maxDocxTotalBytes>>20)
		}
		declaredTotal += f.UncompressedSize64
		if suspiciousZipExpansion(f, 1000) {
			return nil, fmt.Errorf("docx entry %s has an unsafe compression ratio", f.Name)
		}
	}

	sum := sha256.Sum256(docxBytes)
	hash := hex.EncodeToString(sum[:])[:16]

	images := map[string][]byte{}
	imageUrls := map[string]string{}
	var mediaBytes int64
	var actualTotal int64

	var out bytes.Buffer
	zw := zip.NewWriter(&out)
	for index, f := range zr.File {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if strings.HasPrefix(f.Name, "word/media/") && !f.FileInfo().IsDir() {
			if len(images) >= MaxDocMediaFiles {
				return nil, fmt.Errorf("docx has too many media files: more than %d", MaxDocMediaFiles)
			}
			base := strings.TrimPrefix(f.Name, "word/media/")
			if base == "" || path.Base(base) != base || strings.ContainsAny(base, "/\\") || strings.HasPrefix(base, ".") {
				return nil, fmt.Errorf("unsafe media path: %s", f.Name)
			}
			if f.UncompressedSize64 > uint64(MaxDocImageBytes) || suspiciousZipExpansion(f, 200) {
				return nil, fmt.Errorf("document image %s exceeds safe size or compression ratio", base)
			}
			rc, err := f.Open()
			if err != nil {
				return nil, fmt.Errorf("read %s: %w", f.Name, err)
			}
			data, err := outbound.ReadBounded(docxContextReader{ctx: ctx, reader: rc}, MaxDocImageBytes)
			closeErr := rc.Close()
			if err != nil {
				return nil, fmt.Errorf("read %s: %w", f.Name, err)
			}
			if closeErr != nil {
				return nil, fmt.Errorf("close %s: %w", f.Name, closeErr)
			}
			if int64(len(data)) > maxDocMediaBytes-mediaBytes || int64(len(data)) > maxDocxTotalBytes-actualTotal {
				return nil, fmt.Errorf("document media exceeds safe uncompressed size")
			}
			mediaBytes += int64(len(data))
			actualTotal += int64(len(data))
			images[base] = data
			imageUrls[base] = "/api/doc-cache/" + hash + "/" + base
			feishudoc.ReportExportProgress(ctx, "optimize", int64(index+1), totalOperations, "operations")
			continue
		}
		// Copy every other entry verbatim
		hdr := f.FileHeader
		w, err := zw.CreateHeader(&hdr)
		if err != nil {
			return nil, fmt.Errorf("create %s: %w", f.Name, err)
		}
		rc, err := f.Open()
		if err != nil {
			return nil, fmt.Errorf("open %s: %w", f.Name, err)
		}
		remaining := maxDocxTotalBytes - actualTotal
		entryLimit := MaxDocxEntryBytes
		if remaining < entryLimit {
			entryLimit = remaining
		}
		written, err := CopyBounded(w, docxContextReader{ctx: ctx, reader: rc}, entryLimit)
		closeErr := rc.Close()
		if err != nil {
			return nil, fmt.Errorf("copy %s: %w", f.Name, err)
		}
		if closeErr != nil {
			return nil, fmt.Errorf("close %s: %w", f.Name, closeErr)
		}
		actualTotal += written
		feishudoc.ReportExportProgress(ctx, "optimize", int64(index+1), totalOperations, "operations")
	}

	if len(imageUrls) > 0 {
		urlsJSON, err := json.Marshal(imageUrls)
		if err != nil {
			return nil, fmt.Errorf("encode imageUrls: %w", err)
		}
		uw, err := zw.Create("word/_fbif_imageUrls.json")
		if err != nil {
			return nil, fmt.Errorf("create imageUrls file: %w", err)
		}
		if _, err := uw.Write(urlsJSON); err != nil {
			return nil, fmt.Errorf("write imageUrls: %w", err)
		}
	}

	if err := zw.Close(); err != nil {
		return nil, fmt.Errorf("close zip: %w", err)
	}
	feishudoc.ReportExportProgress(ctx, "optimize", int64(len(zr.File)+1), totalOperations, "operations")

	if len(images) > 0 {
		if err := docCachePut(hash, images); err != nil {
			return nil, fmt.Errorf("cache document images: %w", err)
		}
	}
	feishudoc.ReportExportProgress(ctx, "optimize", totalOperations, totalOperations, "operations")
	return out.Bytes(), nil
}

func suspiciousZipExpansion(f *zip.File, maxRatio uint64) bool {
	if f == nil || f.UncompressedSize64 == 0 {
		return false
	}
	if f.CompressedSize64 == 0 {
		return true
	}
	return f.UncompressedSize64/f.CompressedSize64 > maxRatio
}

func CopyBounded(dst io.Writer, src io.Reader, maxBytes int64) (int64, error) {
	if maxBytes < 0 {
		return 0, outbound.ErrResponseTooLarge
	}
	limited := &io.LimitedReader{R: src, N: maxBytes + 1}
	written, err := io.Copy(dst, limited)
	if err != nil {
		return written, err
	}
	if written > maxBytes {
		return written, outbound.ErrResponseTooLarge
	}
	return written, nil
}

func HandleImageCache(w http.ResponseWriter, r *http.Request) {
	hash := r.PathValue("hash")
	filename := r.PathValue("filename")
	// Sanitize: filename must be plain (no slashes, no parent refs).
	if filename == "" || strings.ContainsAny(filename, "/\\") || strings.HasPrefix(filename, ".") {
		http.NotFound(w, r)
		return
	}
	data, ok := Get(hash, filename)
	if !ok {
		http.NotFound(w, r)
		return
	}
	mime := MimeFromExt(strings.ToLower(path.Ext(filename)))
	if mime == "" {
		mime = "application/octet-stream"
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "private, max-age=900")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Length", fmt.Sprintf("%d", len(data)))
	w.Write(data)
}

func MimeFromExt(ext string) string {
	switch ext {
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".bmp":
		return "image/bmp"
	case ".tif", ".tiff":
		return "image/tiff"
	case ".svg":
		return "image/svg+xml"
	case ".emf":
		return "image/x-emf"
	case ".wmf":
		return "image/x-wmf"
	}
	return ""
}
