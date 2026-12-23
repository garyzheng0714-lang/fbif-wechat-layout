package main

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
)

func chatListClients(server *httptest.Server) (*httpFeishuProvider, *feishuNotifier) {
	p := newHTTPFeishuProvider(server.Client())
	p.SetAPIBaseURL(server.URL)
	n := &feishuNotifier{Client: &feishu.Client{BaseURL: server.URL, HTTPClient: server.Client(), Token: "tenant-test", TokenExpire: time.Now().Add(time.Hour)}}
	return p, n
}

func TestFeishuChatListsReachLastPage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		page, _ := strconv.Atoi(q.Get("page_token"))
		idKey, field, token := "user_id_type", "chat_id", "user-test"
		switch r.URL.Path {
		case "/open-apis/im/v1/chats":
		case "/open-apis/im/v1/chats/example/members":
			idKey, field, token = "member_id_type", "member_id", "tenant-test"
		default:
			http.NotFound(w, r)
			return
		}
		if r.Method != http.MethodGet || q.Get(idKey) != "open_id" || q.Get("page_size") != "100" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("wrong request method, list parameters or identity")
		}
		// 第 101 页有最后一人或最后一个群，不能按固定页数或条数提前结束。
		items := make([]map[string]string, 50)
		for i := range items {
			items[i] = map[string]string{field: fmt.Sprintf("%d-%d", page, i), "name": "test"}
		}
		writeJSON(w, 200, map[string]any{"code": 0, "data": map[string]any{"items": items, "has_more": page < 100, "page_token": strconv.Itoa(page + 1)}})
	}))
	defer server.Close()
	p, n := chatListClients(server)
	chats, err := p.ListChats(t.Context(), "user-test")
	if err != nil || len(chats) != 5050 || chats[5049].ChatID != "100-49" {
		t.Errorf("got %d chats, error %v", len(chats), err)
	}
	members, err := n.listChatMembers(t.Context(), "example")
	if err != nil || len(members) != 5050 || members[5049].OpenID != "100-49" {
		t.Errorf("got %d members, error %v", len(members), err)
	}
}

func TestFeishuChatListsAcceptEmptyResults(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"code":0,"data":{"items":[],"has_more":false}}`)
	}))
	defer server.Close()
	p, n := chatListClients(server)
	if chats, err := p.ListChats(t.Context(), "user-test"); err != nil || len(chats) != 0 {
		t.Errorf("chats=%v, err=%v", chats, err)
	}
	if members, err := n.listChatMembers(t.Context(), "example"); err != nil || len(members) != 0 {
		t.Errorf("members=%v, err=%v", members, err)
	}
}

func TestFeishuChatListsRejectPartialResults(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"missing cursor", 200, `{"code":0,"data":{"items":[],"has_more":true}}`},
		{"cursor cycle", 200, `{"code":0,"data":{"items":[],"has_more":true,"page_token":"a"}}`},
		{"missing list", 200, `{"code":0,"data":{"has_more":false}}`},
		{"null list", 200, `{"code":0,"data":{"items":null,"has_more":false}}`},
		{"missing flag", 200, `{"code":0,"data":{"items":[]}}`},
		{"missing page", 200, `{"code":0,"data":null}`},
		{"failed request", 503, `{"code":0,"data":{"has_more":false,"items":[]}}`},
		{"denied", 200, `{"code":999,"msg":"denied"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Query().Get("page_token") {
				case "":
					fmt.Fprint(w, `{"code":0,"data":{"has_more":true,"page_token":"a","items":[{"member_id":"first","chat_id":"first"}]}}`)
				case "a":
					fmt.Fprint(w, `{"code":0,"data":{"has_more":true,"page_token":"b","items":[]}}`)
				default:
					w.WriteHeader(tc.status)
					fmt.Fprint(w, tc.body)
				}
			}))
			defer server.Close()
			p, n := chatListClients(server)
			ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
			defer cancel()
			if chats, err := p.ListChats(ctx, "user-test"); err == nil || chats != nil || ctx.Err() != nil {
				t.Errorf("chats=%v, err=%v", chats, err)
			}
			if members, err := n.listChatMembers(ctx, "example"); err == nil || members != nil || ctx.Err() != nil {
				t.Errorf("members=%v, err=%v", members, err)
			}
		})
	}
}
