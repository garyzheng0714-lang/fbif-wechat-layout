package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

// roundTripFunc 测试里把一个函数当 http.RoundTripper 用，各处假上游共用。
type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestHandleImageProxyRejectsForgedImageContentType(t *testing.T) {
	t.Parallel()

	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     http.Header{"Content-Type": []string{"image/jpeg"}},
			Body:       io.NopCloser(strings.NewReader("<html>internal secret</html>")),
			Request:    req,
		}, nil
	})}
	handler := handleImageProxyWithClient(client)
	req := httptest.NewRequest(http.MethodGet, "/api/image-proxy?url="+url.QueryEscape("https://mmbiz.qpic.cn/a.jpg"), nil)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "internal secret") {
		t.Fatal("proxy leaked a non-image response body")
	}
}
