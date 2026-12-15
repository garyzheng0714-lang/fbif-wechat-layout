package main

// feishu_chats_http.go — 登录用户可见的飞书群目录。
// user_access_token 只在服务端调用 provider，永远不返回给浏览器。

import (
	"context"
	"net/http"
)

func registerFeishuChatRoutes(mux *http.ServeMux, service *authService) {
	mux.HandleFunc("GET /api/feishu/chats", noStoreHandler(service.handleFeishuChatList))
}

var feishuChatAuthMessages = map[string]string{
	"authentication_required":   "请先登录",
	"login_service_unavailable": "登录服务暂时连不上，请稍后重试。已保存的审核群不受影响。",
	"feishu_login_required":     "读取审核群需要用 FBIF 的飞书账号登录。",
	"feishu_grant_required":     "要先授权飞书才能读审核群，授权一次之后会自动续期。已保存的审核群不受影响。",
}

func feishuChatErrorResponse(err error) (int, string, string) {
	if status, code, message, ok := authErrorResponse(err, feishuChatAuthMessages); ok {
		return status, code, message
	}
	return http.StatusBadGateway, "feishu_chat_list_failed", "飞书群列表暂时读不到，请稍后重试。已保存的审核群不受影响。"
}

func writeFeishuChatError(w http.ResponseWriter, err error) {
	status, code, message := feishuChatErrorResponse(err)
	writeAuthError(w, status, code, message)
}

func (s *authService) handleFeishuChatList(w http.ResponseWriter, r *http.Request) {
	user, err := s.requireFeishuUser(r)
	if err != nil {
		writeFeishuChatError(w, err)
		return
	}
	chats, err := s.listFeishuChats(r.Context(), user)
	if err != nil {
		writeFeishuChatError(w, err)
		return
	}
	if chats == nil {
		chats = []feishuChat{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"chats": chats})
}

func (s *authService) listFeishuChats(ctx context.Context, user authUser) ([]feishuChat, error) {
	accessToken, err := s.userAccessToken(ctx, user)
	if err != nil {
		return nil, err
	}
	return s.feishu.ListChats(ctx, accessToken)
}
