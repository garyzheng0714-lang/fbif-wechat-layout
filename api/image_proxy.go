package main

import (
	"context"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
)

var imageProxyHTTPClient = outbound.NewClient(20*time.Second, outbound.ImageProxyURLPolicy)

// handleImageProxy streams an allowlisted image URL so the frontend Canvas can
// read its pixels without tainting. Only WeChat CDN hosts are allowed so this
// cannot be abused as an open proxy.
func handleImageProxy(w http.ResponseWriter, r *http.Request) {
	handleImageProxyWithClient(imageProxyHTTPClient)(w, r)
}

func handleImageProxyWithClient(client *http.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		target := r.URL.Query().Get("url")
		if target == "" {
			writeError(w, 400, "url query param required")
			return
		}
		u, err := outbound.ParsePublicWebURL(target)
		if err != nil {
			writeError(w, 400, "invalid or unsafe public URL")
			return
		}
		if err := outbound.ImageProxyURLPolicy(u); err != nil {
			writeError(w, 403, "image host not allowed")
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
		if err != nil {
			writeError(w, 400, "invalid URL")
			return
		}
		req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
		req.Header.Set("Referer", "https://mp.weixin.qq.com/")
		resp, err := outbound.Do(client, req, outbound.ImageProxyURLPolicy)
		if err != nil {
			writeError(w, 502, "image fetch failed")
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			writeError(w, 502, fmt.Sprintf("upstream HTTP %d", resp.StatusCode))
			return
		}

		body, err := outbound.ReadBounded(resp.Body, 10*1024*1024)
		if errors.Is(err, outbound.ErrResponseTooLarge) {
			writeError(w, 413, "image exceeds 10 MB")
			return
		}
		if err != nil {
			writeError(w, 502, "failed to read image")
			return
		}
		ct := detectedRasterImageType(body)
		if ct == "" {
			writeError(w, http.StatusUnsupportedMediaType, "upstream response is not a supported raster image")
			return
		}

		w.Header().Set("Content-Type", ct)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
	}
}

func detectedRasterImageType(body []byte) string {
	if len(body) == 0 {
		return ""
	}
	detected, _, err := mime.ParseMediaType(http.DetectContentType(body))
	if err != nil {
		return ""
	}
	switch detected {
	case "image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/x-icon":
		return detected
	default:
		return ""
	}
}
