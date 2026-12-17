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
)

func TestFoodTalksFlashClientRequests(t *testing.T) {
	var got []string
	var createBody map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = append(got, r.Method+" "+r.URL.RequestURI())
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == FlashPath:
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &createBody)
			_, _ = w.Write([]byte(`{"code":0,"data":1541}`))
		case r.Method == http.MethodGet && r.URL.Path == FlashPath+"/1541":
			_, _ = w.Write([]byte(`{"code":0,"data":{"id":1541,"title":"T","publishStatus":1,"isBanned":0}}`))
		case r.URL.Path == FlashPagePath:
			_, _ = w.Write([]byte(`{"code":0,"data":{"records":[{"id":1541,"title":"T","publishStatus":1,"isBanned":0}]}}`))
		case r.URL.Path == FlashBannedPath:
			_, _ = w.Write([]byte(`{"code":0,"data":true}`))
		case r.URL.Path == NewsPath+"/page":
			_, _ = w.Write([]byte(`{"code":0,"data":{"records":[{"id":9,"title":"资讯标题","publishTime":"2026-11-28 10:00:00"}]}}`))
		default:
			_, _ = w.Write([]byte(`{"code":500,"msg":"参数错误"}`))
		}
	}))
	defer srv.Close()
	c := &Client{HTTPClient: srv.Client(), baseURL: srv.URL, token: "tok"}
	ctx := context.Background()
	id, err := c.CreateFlash(ctx, NewFlash{Title: "T", Content: FlashHTML([]string{"甲<", "乙"}), SourceURL: "https://s", Publish: true})
	if err != nil || id != 1541 {
		t.Fatalf("create: %v %d", err, id)
	}
	if createBody["publishStatus"] != float64(1) || createBody["seoTitle"] != "T-FoodTalks全球食品资讯" || createBody["id"] != "" ||
		createBody["content"] != "<p>甲&lt;</p>\n<p>&nbsp;</p>\n<p>乙</p>" || createBody["language"] != "ZH" {
		t.Fatalf("新建请求体不对：%v", createBody)
	}
	f, err := c.GetFlash(ctx, 1541)
	if err != nil || !f.Live() {
		t.Fatalf("get: %v %+v", err, f)
	}
	list, err := c.SearchFlashes(ctx, "T", 5)
	if err != nil || len(list) != 1 {
		t.Fatalf("search: %v", err)
	}
	if published, err := c.SearchPublishedFlashes(ctx, "T", 5); err != nil || len(published) != 1 {
		t.Fatalf("search published: %v", err)
	}
	if err := c.BanFlash(ctx, 1541); err != nil {
		t.Fatal(err)
	}
	news, err := c.RecentNewsTitles(ctx, 3)
	if err != nil || len(news) != 1 {
		t.Fatalf("news: %v", err)
	}
	want := []string{"PUT /news/admin/short/news/banned?bannedStatus=1&id=1541", "GET /news/admin/short/news/page?current=1&size=5&title=T", "GET /news/admin/short/news/page?current=1&publishStatus=1&size=5&title=T"}
	joined := strings.Join(got, "\n")
	for _, w := range want {
		if !strings.Contains(joined, w) {
			t.Fatalf("缺请求 %s：\n%s", w, joined)
		}
	}
	c.token = "bad"
	if _, err := c.CreateFlash(ctx, NewFlash{Title: "T"}); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("401 要归成凭证失效：%v", err)
	}
}
