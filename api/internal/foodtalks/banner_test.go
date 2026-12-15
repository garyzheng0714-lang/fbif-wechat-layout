package foodtalks

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 客户端：参数都在网址里（放请求体会回参数错误），正式环境不带浏览器头。
func TestFoodTalksBannerClientRequests(t *testing.T) {
	type call struct{ method, path, query, body string }
	var calls []call
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		calls = append(calls, call{r.Method, r.URL.Path, r.URL.RawQuery, string(body)})
		if r.Header.Get("Origin") != "" || r.Header.Get("User-Agent") != "" || r.Header.Get("Authorization") != "Bearer tok" {
			t.Errorf("正式环境只带凭证：Origin=%q UA=%q", r.Header.Get("Origin"), r.Header.Get("User-Agent"))
		}
		switch {
		case r.Method == http.MethodPost:
			fmt.Fprint(w, `{"code":0,"msg":"success","data":5875}`)
		case strings.HasSuffix(r.URL.Path, "/page"):
			json.NewEncoder(w).Encode(map[string]any{"code": 0, "msg": "success", "data": map[string]any{"records": []map[string]any{
				{"id": 5875, "position": "home", "isBanned": 0, "isActive": 1, "url": "https://www.foodtalks.cn/news/63487"},
				{"id": 5868, "position": "home", "isBanned": 1, "isActive": 1},
				{"id": 99, "position": "news", "isBanned": 0, "isActive": 1},
			}}})
		default:
			fmt.Fprint(w, `{"code":0,"msg":"success","data":true}`)
		}
	}))
	defer srv.Close()
	cli, err := New(srv.URL, "tok", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	id, err := cli.CreateBanner(ctx, NewBanner{Img: "i", ImgMobile: "i", Position: "home", Title: "t", URL: "u"})
	if err != nil || id != 5875 {
		t.Fatalf("CreateBanner: %d %v", id, err)
	}
	live, err := cli.ListBanners(ctx, BannerQuery{Position: "home", OnlyLive: true})
	if err != nil || len(live) != 1 || live[0].ID != 5875 {
		t.Fatalf("列表应只留首页在架的：%+v %v", live, err)
	}
	if err := cli.BanBanner(ctx, 5869); err != nil {
		t.Fatal(err)
	}
	if err := cli.SortBanner(ctx, 5875, 5880); err != nil {
		t.Fatal(err)
	}
	want := []call{
		{"POST", "/basic/admin/advertisement", "", `{"img":"i","imgMobile":"i","position":"home","title":"t","url":"u"}`},
		{"GET", "/basic/admin/advertisement/page", "current=1&isBanned=0&position=home&size=50", ""},
		{"PUT", "/basic/admin/advertisement/banned", "bannedStatus=1&id=5869", ""},
		{"PUT", "/basic/admin/advertisement/sort", "id=5875&sort=5880", ""},
	}
	if len(calls) != len(want) {
		t.Fatalf("calls=%+v", calls)
	}
	for i := range want {
		if calls[i] != want[i] {
			t.Errorf("第 %d 个请求：\n got %+v\nwant %+v", i+1, calls[i], want[i])
		}
	}
}
