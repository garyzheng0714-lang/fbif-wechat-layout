package main

// 白名单模式头契约（2026-07-10 用户裁定 + 双环境实测）：
// FOODTALKS_ORIGIN 未配置 = 正式环境 IP 白名单模式，不得伪装浏览器——
// 请求必须无 Origin/Referer 且 UA 为空（后端按「白名单 IP + 非浏览器请求」识别服务调用）。
// ORIGIN 配置 = 测试环境浏览器头模式，三头齐全否则网关 403。
// 本测试防止任何一侧被悄悄改坏（改坏白名单侧=正式环境被当伪装拦；改坏浏览器侧=测试环境 403）。

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func foodTalksHeaderProbe(t *testing.T, origin string) http.Header {
	t.Helper()
	var got http.Header
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		json.NewEncoder(w).Encode(map[string]any{"code": 0, "msg": "success", "data": 1})
	}))
	defer srv.Close()
	t.Setenv("FOODTALKS_BASE_URL", srv.URL)
	t.Setenv("FOODTALKS_TOKEN", "tok")
	t.Setenv("FOODTALKS_ORIGIN", origin)
	cli, err := newFoodTalksClientFromEnv()
	if err != nil {
		t.Fatalf("构造失败: %v", err)
	}
	if _, err := cli.CreateNews(context.Background(), foodtalks.News{PublishStatus: foodtalks.PublishStatusDraft}); err != nil {
		t.Fatalf("CreateNews: %v", err)
	}
	return got
}

func TestFoodTalksWhitelistModeNoBrowserHeaders(t *testing.T) {
	h := foodTalksHeaderProbe(t, "")
	if h.Get("Origin") != "" || h.Get("Referer") != "" || h.Get("User-Agent") != "" {
		t.Fatalf("白名单模式不得带浏览器头：Origin=%q Referer=%q UA=%q", h.Get("Origin"), h.Get("Referer"), h.Get("User-Agent"))
	}
}

func TestFoodTalksBrowserHeaderModeKeepsAllThree(t *testing.T) {
	h := foodTalksHeaderProbe(t, "https://admin-we-test.example")
	if h.Get("Origin") == "" || h.Get("Referer") == "" || h.Get("User-Agent") == "" {
		t.Fatalf("浏览器头模式三头必须齐全（测试环境网关 403 教训）：Origin=%q Referer=%q UA=%q", h.Get("Origin"), h.Get("Referer"), h.Get("User-Agent"))
	}
}

// 用本机假响应核对实际发出的地址和请求头，全程不连 FoodTalks。
func probeSiteRequest(t *testing.T, api any) *http.Request {
	t.Helper()
	c, ok := api.(*foodTalksClient)
	if !ok || c == nil {
		t.Fatal("没有取得 FoodTalks 客户端")
	}
	var got *http.Request
	c.HTTPClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		got = r
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"code":0,"data":{"records":[]}}`))}, nil
	})
	if _, err := c.SearchNewsByTitle(context.Background(), "测试标题"); err != nil || got == nil {
		t.Fatalf("测试请求失败：%v", err)
	}
	return got
}
