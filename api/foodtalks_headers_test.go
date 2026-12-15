package main

// 白名单模式头契约（2026-07-10 用户裁定 + 双环境实测）：
// FOODTALKS_ORIGIN 未配置 = 正式环境 IP 白名单模式，不得伪装浏览器——
// 请求必须无 Origin/Referer 且 UA 为空（后端按「白名单 IP + 非浏览器请求」识别服务调用）。
// ORIGIN 配置 = 测试环境浏览器头模式，三头齐全否则网关 403。
// 本测试防止任何一侧被悄悄改坏（改坏白名单侧=正式环境被当伪装拦；改坏浏览器侧=测试环境 403）。

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/outbound"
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
	if _, err := cli.CreateNews(context.Background(), foodTalksNews{PublishStatus: foodTalksPublishStatusDraft}); err != nil {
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

func TestFoodTalksGetNewsReadsPublishedDetail(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/news/admin/news/62852" {
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{
			"code": 0, "msg": "success",
			"data": map[string]any{
				"id": 62852, "title": "把茶做成零食", "publishStatus": 1,
				"content": "<p>最新已发布正文</p>", "coverImg": "https://cdn.example.com/a.jpg",
				"sourceName": "FBIF食品饮料创新", "sourceType": 0,
			},
		})
	}))
	defer srv.Close()
	t.Setenv("FOODTALKS_BASE_URL", srv.URL)
	t.Setenv("FOODTALKS_TOKEN", "tok")
	t.Setenv("FOODTALKS_ORIGIN", "")
	cli, err := newFoodTalksClientFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	news, err := cli.GetNews(context.Background(), 62852)
	if err != nil {
		t.Fatal(err)
	}
	if news.ID != 62852 || news.PublishStatus != foodTalksPublishStatusPublished || !strings.Contains(news.Content, "最新已发布正文") {
		t.Fatalf("GetNews 未读到已发布详情：%+v", news)
	}
}

func TestFoodTalksGetNewsResponseLimit(t *testing.T) {
	// 开头已是完整 JSON，仍须核对整个响应的大小，不能截断后当作成功。
	const payload = `{"code":0,"data":{"id":8042,"content":"正文"}}`
	body := payload + strings.Repeat(" ", outbound.MaxPageBytes-len(payload)+1)
	client := func(size int) *foodTalksClient {
		return &foodTalksClient{baseURL: "https://example.com", httpClient: &http.Client{
			Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body[:size]))}, nil
			}),
		}}
	}
	news, err := client(outbound.MaxPageBytes).GetNews(t.Context(), 8042)
	if err != nil || news.Content != "正文" {
		t.Fatalf("刚好到上限的详情应完整读出，err=%v", err)
	}
	_, err = client(outbound.MaxPageBytes+1).GetNews(t.Context(), 8042)
	if !errors.Is(err, outbound.ErrResponseTooLarge) || !strings.Contains(err.Error(), "8042") {
		t.Fatalf("超过上限应报错并指出是哪篇资讯，err=%v", err)
	}
	if _, err := client(outbound.MaxPageBytes+1).SearchNewsByTitle(t.Context(), "标题"); !errors.Is(err, outbound.ErrResponseTooLarge) {
		t.Fatalf("超限的标题检索不能当作没有重复，err=%v", err)
	}
	if _, err := client(outbound.MaxPageBytes+1).GetFlash(t.Context(), 8042); !errors.Is(err, outbound.ErrResponseTooLarge) || !strings.Contains(err.Error(), "快讯 8042") {
		t.Fatalf("超限的快讯详情也应报错并指出编号，err=%v", err)
	}
	if _, err := client(outbound.MaxPageBytes+1).SearchFlashes(t.Context(), "标题", 20); !errors.Is(err, outbound.ErrResponseTooLarge) {
		t.Fatalf("超限的快讯列表不能截断后放行，err=%v", err)
	}
}

func TestFoodTalksLargeListsAndLaterTitleMatch(t *testing.T) {
	padding := strings.Repeat(" ", 1<<20)
	cli := &foodTalksClient{baseURL: "https://example.com", httpClient: &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			record := `{"id":17,"title":"同名","publishStatus":0}`
			if r.URL.Query().Get("current") == "2" {
				record = `{"id":18,"title":"同名","publishStatus":1}`
			}
			body := `{"code":0,"data":{"total":2,"records":[` + padding + record + `]}}`
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		}),
	}}
	items, err := cli.SearchNewsByTitle(t.Context(), "同名")
	if err != nil || len(items) != 2 || items[1].ID != 18 || items[1].PublishStatus != 1 {
		t.Fatalf("漏掉后页同名已发稿：%v %v", items, err)
	}
	if rows, err := cli.SearchFlashes(t.Context(), "同名", 1); err != nil || len(rows) != 1 || rows[0].ID != 17 {
		t.Fatalf("快讯列表应读到末尾：%v %v", rows, err)
	}
}

func TestFoodTalksIncompleteTitleLookup(t *testing.T) {
	for _, body := range []string{
		`{"code":0,"data":null}`,
		`{"code":0,"data":{"total":2,"records":[]}}`,
		`{"code":0,"data":{"total":2,"records":[{"id":1}]}}`,
	} {
		cli := foodTalksRedactionClient(t, http.StatusOK, body)
		if _, err := cli.SearchNewsByTitle(t.Context(), "同名"); err == nil {
			t.Fatal("缺页或重复返回第一页不能当作查重通过")
		}
	}
}

func TestFoodTalksNewsTagsUseConfirmedObjectShape(t *testing.T) {
	withTag, err := json.Marshal(buildFoodTalksNewsBody(json.RawMessage(`""`), foodTalksNews{
		NewsTags: []foodTalksNewsTag{{TagID: 10752, TagName: "沃尔玛"}},
	}))
	if err != nil {
		t.Fatalf("marshal newsTags: %v", err)
	}
	if !strings.Contains(string(withTag), `"newsTags":[{"tagId":10752,"tagName":"沃尔玛"}]`) {
		t.Fatalf("newsTags 必须使用 API 确认的对象数组结构：%s", withTag)
	}

	empty, err := json.Marshal(buildFoodTalksNewsBody(json.RawMessage(`""`), foodTalksNews{}))
	if err != nil {
		t.Fatalf("marshal empty newsTags: %v", err)
	}
	if !strings.Contains(string(empty), `"newsTags":[]`) {
		t.Fatalf("没有标签时必须显式发送空数组，不能是 null：%s", empty)
	}
}
