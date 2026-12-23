package foodtalks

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

// roundTripFunc 把一个函数当 http.RoundTripper 用。
type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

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
	cli, err := New(srv.URL, "tok", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	news, err := cli.GetNews(context.Background(), 62852)
	if err != nil {
		t.Fatal(err)
	}
	if news.ID != 62852 || news.PublishStatus != PublishStatusPublished || !strings.Contains(news.Content, "最新已发布正文") {
		t.Fatalf("GetNews 未读到已发布详情：%+v", news)
	}
}

func TestFoodTalksGetNewsResponseLimit(t *testing.T) {
	// 开头已是完整 JSON，仍须核对整个响应的大小，不能截断后当作成功。
	const payload = `{"code":0,"data":{"id":8042,"content":"正文"}}`
	body := payload + strings.Repeat(" ", outbound.MaxPageBytes-len(payload)+1)
	client := func(size int) *Client {
		return &Client{baseURL: "https://example.com", HTTPClient: &http.Client{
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
	cli := &Client{baseURL: "https://example.com", HTTPClient: &http.Client{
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
	withTag, err := json.Marshal(buildNewsBody(json.RawMessage(`""`), News{
		NewsTags: []NewsTag{{TagID: 10752, TagName: "沃尔玛"}},
	}))
	if err != nil {
		t.Fatalf("marshal newsTags: %v", err)
	}
	if !strings.Contains(string(withTag), `"newsTags":[{"tagId":10752,"tagName":"沃尔玛"}]`) {
		t.Fatalf("newsTags 必须使用 API 确认的对象数组结构：%s", withTag)
	}

	empty, err := json.Marshal(buildNewsBody(json.RawMessage(`""`), News{}))
	if err != nil {
		t.Fatalf("marshal empty newsTags: %v", err)
	}
	if !strings.Contains(string(empty), `"newsTags":[]`) {
		t.Fatalf("没有标签时必须显式发送空数组，不能是 null：%s", empty)
	}
}

func TestFoodTalksListRecentPublishedNewsSinglePage(t *testing.T) {
	var gotQuery string
	var calls int
	cli := &Client{baseURL: "https://example.com", HTTPClient: &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			calls++
			gotQuery = r.URL.RawQuery
			body := `{"code":0,"data":{"total":500,"records":[{"id":101,"title":"甲","publishStatus":1},{"id":101,"title":"重复忽略","publishStatus":1},{"id":102,"title":"乙","publishStatus":1}]}}`
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
		}),
	}}
	items, err := cli.ListRecentPublishedNews(t.Context(), 100)
	if err != nil {
		t.Fatalf("ListRecentPublishedNews: %v", err)
	}
	if calls != 1 {
		t.Fatalf("单页拉取必须只发 1 次请求，实际 %d", calls)
	}
	if !strings.Contains(gotQuery, "current=1") || !strings.Contains(gotQuery, "size=100") || !strings.Contains(gotQuery, "publishStatus=1") {
		t.Fatalf("意外查询参数：%s", gotQuery)
	}
	if len(items) != 2 || items[0].ID != 101 || items[1].ID != 102 {
		t.Fatalf("返回去重列表不符：%+v", items)
	}
}
