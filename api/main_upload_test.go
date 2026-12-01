package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/login"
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

// 同事从工作台登录后传图，一路走到上传服务（2026-12-01 Codex 复审）：经登录入口给的 X-FBIF-User 认人、
// 按入口转来的 Host 和 X-Forwarded-Proto 认同源，再拿本站地址调上传服务。上线探针用服务钥匙、跳过这两道，
// 入口少转了 Host 也测不出来；这里补上，入口那几行由上线时的 require_workbench_layout 核对。
func TestWorkbenchColleagueUploadReachesUploadService(t *testing.T) {
	const siteOrigin = "https://fbifmp-layout.foodtalks.cn"
	var calls int
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("Origin") != siteOrigin {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error": "forbidden"}`))
			return
		}
		_, _ = w.Write([]byte(`{"results":{"tiny":"https://oss.example/tiny.png"}}`))
	}))
	defer upstream.Close()
	t.Setenv("WECHAT_UPLOAD_ENDPOINT", upstream.URL)
	t.Setenv("WECHAT_UPLOAD_ORIGIN", siteOrigin)

	service := newTestAuthService(t, &fakeFeishuProvider{})
	mux := http.NewServeMux()
	registerImageUploadRoutes(mux, service)
	handler := service.Wrap(mux)
	colleague := fbifUserHeader(t, login.User{ID: fbifCompanyCode + ":on_kiki", Name: "同事", CompanyCode: fbifCompanyCode})

	// host 是入口转给 Go 的 Host：登录入口片段转 $host 时是 work.fbif.com；漏转时 nginx 默认填上游地址。
	upload := func(host, user string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/api/oss-upload", bytes.NewBufferString(`{"base64_images":{"tiny":"data:image/png;base64,AA=="}}`))
		req.Host = host
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Forwarded-Proto", "https")
		req.Header.Set("X-Forwarded-Prefix", "/layout")
		req.Header.Set("Origin", "https://work.fbif.com")
		req.Header.Set("Referer", "https://work.fbif.com/layout/ft/ft-default")
		if user != "" {
			req.Header.Set(login.Header, user)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	if rec := upload("work.fbif.com", colleague); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "oss.example") || calls != 1 {
		t.Fatalf("同事在工作台里传图要传上去：status=%d calls=%d body=%s", rec.Code, calls, rec.Body.String())
	}
	if rec := upload("127.0.0.1:9001", colleague); rec.Code != http.StatusForbidden || calls != 1 {
		t.Fatalf("入口没转 Host 时 Go 认不出同源、要拒（上线检查因此核对入口）：status=%d calls=%d", rec.Code, calls)
	}
	if rec := upload("work.fbif.com", ""); rec.Code != http.StatusUnauthorized || calls != 1 {
		t.Fatalf("没登录不许传：status=%d calls=%d", rec.Code, calls)
	}
}
