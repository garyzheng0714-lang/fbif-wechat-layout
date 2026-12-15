package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/outbound"
)

func TestPublishLargeRenderPayload(t *testing.T) {
	t.Setenv("RENDER_TOKEN", "test-render")
	renderer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil || n <= 8<<20 {
			t.Errorf("排版服务收到的稿件不完整：%d %v", n, err)
		}
		io.WriteString(w, `{"html":"<p>完整</p>"}`)
	}))
	defer renderer.Close()
	t.Setenv("RENDER_SERVICE_URL", renderer.URL)
	mux := http.NewServeMux()
	registerRenderRoutes(mux)
	for _, path := range []string{"/api/render", "/api/html-to-blocks"} {
		for _, size := range []int{(8 << 20) + 1, outbound.MaxPageBytes + 1} {
			// 用 JSON 内的空格把请求撑到准确字节数，不给解析器制造超长段落。
			const payload = `{"html":"<p>正文</p>"}`
			body := "{" + strings.Repeat(" ", size-len(payload)) + payload[1:]
			req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
			req.Header.Set("Authorization", "Bearer test-render")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, req)
			want := http.StatusOK
			if size > outbound.MaxPageBytes {
				want = http.StatusRequestEntityTooLarge
			}
			if w.Code != want {
				t.Errorf("%s %d 字节应返回 %d，实际 %d", path, size, want, w.Code)
			}
		}
	}
}
