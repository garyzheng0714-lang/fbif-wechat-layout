package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const maxImageUploadBodyBytes = 50 << 20

var uploadProxyHTTPClient = &http.Client{Timeout: 65 * time.Second}

// handleImageUpload 只管转存；谁能调由注册处的 expensiveRoute 把门。
func handleImageUpload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxImageUploadBodyBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeError(w, http.StatusRequestEntityTooLarge, "上传内容过大（最大 50 MB）")
			return
		}
		writeError(w, 400, "failed to read body")
		return
	}

	// Proxy to upload endpoint if configured
	legacyURL := os.Getenv("WECHAT_UPLOAD_ENDPOINT")
	if legacyURL != "" {
		proxyReq, err := newUploadProxyRequest(r.Context(), legacyURL, r.URL.Path, r.Header.Get("Content-Type"), body)
		if err != nil {
			writeError(w, 500, "proxy error: "+err.Error())
			return
		}
		resp, err := uploadProxyHTTPClient.Do(proxyReq)
		if err != nil {
			writeError(w, 502, "upload service unavailable")
			return
		}
		defer resp.Body.Close()
		respBody, readErr := readBoundedBody(resp.Body, maxArticlePageBytes)
		if errors.Is(readErr, errOutboundResponseTooLarge) {
			writeError(w, 502, "upload service response too large")
			return
		}
		if readErr != nil {
			writeError(w, 502, "failed to read upload service response")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(respBody)
		return
	}

	// No upload endpoint — return base64 as-is (preview works; WeChat re-hosts on paste)
	var req struct {
		Base64Images map[string]string `json:"base64_images"`
		URLs         []string          `json:"urls"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		writeError(w, 400, "invalid JSON")
		return
	}
	// URL mode is used by the website channel and cannot safely fall back to
	// returning the original WeChat CDN URLs. Fail loudly so deployment smoke
	// tests and the browser retry state expose a missing upload service instead
	// of reporting a misleading 200 with an empty result map.
	if req.URLs != nil {
		writeError(w, http.StatusServiceUnavailable, "图片转存服务未配置")
		return
	}

	results := make(map[string]string)
	for key, val := range req.Base64Images {
		results[key] = val
	}
	writeJSON(w, 200, map[string]interface{}{"results": results})
}

func uploadProxyURL(configured, requestPath string) string {
	u, err := url.Parse(configured)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return configured
	}

	switch {
	case strings.HasSuffix(requestPath, "/api/oss-upload"):
		u.Path = uploadProxyEndpointPath(u.Path, "/api/oss-upload")
	case strings.HasSuffix(requestPath, "/api/wechat-upload"):
		u.Path = uploadProxyEndpointPath(u.Path, "/api/wechat-upload")
	case strings.HasSuffix(requestPath, "/api/oss-presign"):
		u.Path = uploadProxyEndpointPath(u.Path, "/api/oss-presign")
	}
	return u.String()
}

func uploadProxyEndpointPath(current, endpoint string) string {
	trimmed := strings.TrimRight(current, "/")
	for _, legacyEndpoint := range []string{"/api/oss-upload", "/api/wechat-upload", "/api/oss-presign"} {
		if strings.HasSuffix(trimmed, legacyEndpoint) {
			return strings.TrimSuffix(trimmed, legacyEndpoint) + endpoint
		}
	}
	if trimmed == "" {
		return endpoint
	}
	return current
}

// registerImageUploadRoutes 图片转存的两个入口：登录的同事（同源）或持服务钥匙的服务器才放行（expensiveRoute）。
// /api/wechat-upload 是老别名。
func registerImageUploadRoutes(mux *http.ServeMux, auth *authService) {
	mux.HandleFunc("POST /api/oss-upload", expensiveRoute(auth, imageUploadCostGuard, handleImageUpload))
	mux.HandleFunc("POST /api/wechat-upload", expensiveRoute(auth, imageUploadCostGuard, handleImageUpload))
}

// newUploadProxyRequest 上游图片上传代理的请求构造内核：/api/oss-upload（及 wechat 别名）
// handler 与发布流水线共用这一份（ADR 四层模型 L1：能力代码只此一份），不许出现第二套上游请求实现。
// 上传服务只在本机、只有本程序调，登录由本程序把过；它按来源地址放行，所以一律报本站地址
// （publishPreviewBaseURL），不转浏览器的地址：2026-11-30 人用的界面搬到 work.fbif.com/layout 后
// 转过去的是新地址，上传服务全回 403，网站排版复制时图片全部上传失败。
func newUploadProxyRequest(ctx context.Context, endpoint, requestPath, contentType string, body []byte) (*http.Request, error) {
	proxyReq, err := http.NewRequestWithContext(ctx, "POST", uploadProxyURL(endpoint, requestPath), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	origin := publishPreviewBaseURL()
	proxyReq.Header.Set("Content-Type", contentType)
	proxyReq.Header.Set("Origin", origin)
	proxyReq.Header.Set("Referer", origin+"/")
	return proxyReq, nil
}

// ossUploadByURLs 进程内复用 handleImageUpload 的上游代理内核（urls 模式：上游服务器
// 内网并发「取图+传 OSS」）。返回 {原url: oss_url}；上游取图失败的 URL 不在响应里，
// 缺失项的重试与 fail loud 由 stageMirror 负责。
func ossUploadByURLs(ctx context.Context, urls []string) (map[string]string, error) {
	return ossUploadPayload(ctx, map[string]any{"urls": urls})
}

func ossUploadByBase64Images(ctx context.Context, images map[string]string) (map[string]string, error) {
	return ossUploadPayload(ctx, map[string]any{"base64_images": images})
}

func ossUploadPayload(ctx context.Context, payload map[string]any) (map[string]string, error) {
	endpoint := strings.TrimSpace(os.Getenv("WECHAT_UPLOAD_ENDPOINT"))
	if endpoint == "" {
		return nil, errors.New("WECHAT_UPLOAD_ENDPOINT 未配置：图片转存不可用")
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("序列化转存请求失败: %w", err)
	}
	req, err := newUploadProxyRequest(ctx, endpoint, "/api/oss-upload", "application/json", body)
	if err != nil {
		return nil, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("图片转存上游不可达: %w", err)
	}
	defer resp.Body.Close()
	respBody, err := readBoundedBody(resp.Body, maxArticlePageBytes)
	if err != nil {
		return nil, fmt.Errorf("读转存响应失败: %w", err)
	}
	var out struct {
		Results map[string]string `json:"results"`
		Error   string            `json:"error"`
	}
	if err := json.Unmarshal(respBody, &out); err != nil {
		return nil, fmt.Errorf("转存上游响应异常（HTTP %d）: %w", resp.StatusCode, err)
	}
	if resp.StatusCode != http.StatusOK {
		if out.Error != "" {
			return nil, fmt.Errorf("图片转存失败（HTTP %d）: %s", resp.StatusCode, out.Error)
		}
		return nil, fmt.Errorf("图片转存失败（HTTP %d）", resp.StatusCode)
	}
	if out.Results == nil {
		out.Results = map[string]string{}
	}
	return out.Results, nil
}
