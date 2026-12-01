package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 上传服务只认排版工具自己的站点地址（它在本机、只有 Go 调，登录已由 Go 把过）。同事从哪个地址打开页面
// 都一样：2026-11-30 人用的界面搬到 work.fbif.com/layout 后，Go 把浏览器的地址原样转过去，上传服务全回
// 403，网站排版复制时图片全部上传失败；部署探针不带浏览器地址，照样通过。
func TestHandleImageUploadProxySendsSiteOriginWhateverPageAddress(t *testing.T) {
	const siteOrigin = "https://fbifmp-layout.foodtalks.cn"
	var gotOrigin, gotReferer string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotOrigin = r.Header.Get("Origin")
		gotReferer = r.Header.Get("Referer")
		w.Header().Set("Content-Type", "application/json")
		if gotOrigin != siteOrigin {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error": "forbidden"}`))
			return
		}
		_, _ = w.Write([]byte(`{"results":{"tiny":"ok"}}`))
	}))
	defer upstream.Close()
	t.Setenv("WECHAT_UPLOAD_ENDPOINT", upstream.URL)

	pages := []struct{ name, origin, referer, host string }{
		{"工作台里的排版工具", "https://work.fbif.com", "https://work.fbif.com/layout/ft/ft-default", "work.fbif.com"},
		{"老域名", siteOrigin, siteOrigin + "/ft/default", "fbifmp-layout.foodtalks.cn"},
		{"本机程序不带地址", "", "", "127.0.0.1:9001"},
	}
	for _, configured := range []string{"", siteOrigin + "/"} {
		t.Setenv("WECHAT_UPLOAD_ORIGIN", configured)
		for _, page := range pages {
			gotOrigin, gotReferer = "", ""
			req := httptest.NewRequest(http.MethodPost, "/api/oss-upload", bytes.NewBufferString(`{"base64_images":{"tiny":"data:image/png;base64,AA=="}}`))
			req.Host = page.host
			req.Header.Set("Content-Type", "application/json")
			if page.origin != "" {
				req.Header.Set("Origin", page.origin)
			}
			if page.referer != "" {
				req.Header.Set("Referer", page.referer)
			}
			rec := httptest.NewRecorder()

			handleImageUpload(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("%s（WECHAT_UPLOAD_ORIGIN=%q）：status = %d, body = %s", page.name, configured, rec.Code, rec.Body.String())
			}
			if gotOrigin != siteOrigin || gotReferer != siteOrigin+"/" {
				t.Fatalf("%s（WECHAT_UPLOAD_ORIGIN=%q）：Origin = %q, Referer = %q", page.name, configured, gotOrigin, gotReferer)
			}
		}
	}
}

func TestHandleImageUploadProxyRoutesOSSAliasToOSSUpstream(t *testing.T) {
	var gotPath string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{"results": map[string]string{"tiny": "ok"}})
	}))
	defer upstream.Close()

	t.Setenv("WECHAT_UPLOAD_ENDPOINT", upstream.URL+"/api/wechat-upload")
	t.Setenv("WECHAT_UPLOAD_ORIGIN", "")

	req := httptest.NewRequest(http.MethodPost, "/api/oss-upload", bytes.NewBufferString(`{"base64_images":{"tiny":"data:image/png;base64,AA=="}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://example.com")
	rec := httptest.NewRecorder()

	handleImageUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if gotPath != "/api/oss-upload" {
		t.Fatalf("upstream path = %q", gotPath)
	}
}

func TestHandleImageUploadProxyKeepsWechatAliasOnWechatUpstream(t *testing.T) {
	var gotPath string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(map[string]any{"results": map[string]string{"tiny": "ok"}})
	}))
	defer upstream.Close()

	t.Setenv("WECHAT_UPLOAD_ENDPOINT", upstream.URL+"/api/wechat-upload")
	t.Setenv("WECHAT_UPLOAD_ORIGIN", "")

	req := httptest.NewRequest(http.MethodPost, "/api/wechat-upload", bytes.NewBufferString(`{"base64_images":{"tiny":"data:image/png;base64,AA=="}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://example.com")
	rec := httptest.NewRecorder()

	handleImageUpload(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if gotPath != "/api/wechat-upload" {
		t.Fatalf("upstream path = %q", gotPath)
	}
}

func TestHandleImageUploadURLModeFailsLoudlyWithoutUpstream(t *testing.T) {
	t.Setenv("WECHAT_UPLOAD_ENDPOINT", "")

	req := httptest.NewRequest(http.MethodPost, "/api/oss-upload", bytes.NewBufferString(`{"urls":[]}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://example.com")
	rec := httptest.NewRecorder()

	handleImageUpload(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "图片转存服务未配置") {
		t.Fatalf("missing actionable error: %s", rec.Body.String())
	}
}

func TestHandleImageUploadBase64FallbackRemainsAvailableWithoutUpstream(t *testing.T) {
	t.Setenv("WECHAT_UPLOAD_ENDPOINT", "")

	req := httptest.NewRequest(http.MethodPost, "/api/oss-upload", bytes.NewBufferString(`{"base64_images":{"tiny":"data:image/png;base64,AA=="}}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://example.com")
	rec := httptest.NewRecorder()

	handleImageUpload(rec, req)

	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "data:image/png;base64,AA==") {
		t.Fatalf("base64 preview fallback changed: status=%d body=%s", rec.Code, rec.Body.String())
	}
}
