package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// feishuChat 是管理后台展示用的最小群信息。chat_id 只作为服务端配置键
// 使用，不在前端直接要求用户输入；名称、头像等展示字段来自当前登录用户
// 可见的群列表。
type feishuChat struct {
	ChatID           string `json:"chat_id"`
	Name             string `json:"name"`
	Avatar           string `json:"avatar,omitempty"`
	Description      string `json:"description,omitempty"`
	External         bool   `json:"external,omitempty"`
	ChatMode         string `json:"chat_mode,omitempty"`
	GroupMessageType string `json:"group_message_type,omitempty"`
}

type feishuChatPage[T any] struct {
	Items     []T    `json:"items"`
	PageToken string `json:"page_token"`
	HasMore   *bool  `json:"has_more"`
}

// 群列表用登录用户的授权，群成员用审核应用的授权。两者都必须读完才可供选人。
func listFeishuChatPages[T any](idType string, fetch func(url.Values, *feishuChatPage[T]) error) ([]T, error) {
	q := url.Values{idType: {"open_id"}, "page_size": {"100"}}
	seen := make(map[string]bool)
	var items []T
	for {
		var page feishuChatPage[T]
		if err := fetch(q, &page); err != nil {
			return nil, err
		}
		if page.HasMore == nil || page.Items == nil {
			return nil, errors.New("飞书返回的列表或分页信息不完整")
		}
		items = append(items, page.Items...)
		if !*page.HasMore {
			return items, nil
		}
		token := strings.TrimSpace(page.PageToken)
		if token == "" || seen[token] {
			return nil, errors.New("飞书群列表的下一页标记缺失或重复")
		}
		seen[token] = true
		q.Set("page_token", token)
	}
}

func (p *httpFeishuProvider) ListChats(ctx context.Context, accessToken string) ([]feishuChat, error) {
	items, err := listFeishuChatPages("user_id_type", func(q url.Values, page *feishuChatPage[feishuChat]) error {
		var response struct {
			Code int                        `json:"code"`
			Msg  string                     `json:"msg"`
			Data feishuChatPage[feishuChat] `json:"data"`
		}
		endpoint := p.apiBaseURL + "/open-apis/im/v1/chats?" + q.Encode()
		if err := p.doJSON(ctx, http.MethodGet, endpoint, accessToken, nil, &response); err != nil {
			return err
		}
		if response.Code != 0 {
			return fmt.Errorf("feishu chat list failed code=%d msg=%s", response.Code, response.Msg)
		}
		*page = response.Data
		return nil
	})
	if err != nil {
		return nil, err
	}
	chats := items[:0]
	for _, item := range items {
		item.ChatID = strings.TrimSpace(item.ChatID)
		item.ChatMode = strings.ToLower(strings.TrimSpace(item.ChatMode))
		// 审核只允许群。旧版飞书可能不返回 chat_mode。
		if item.ChatID == "" || (item.ChatMode != "" && item.ChatMode != "group" && item.ChatMode != "topic") {
			continue
		}
		item.Name = strings.TrimSpace(item.Name)
		item.Avatar = strings.TrimSpace(item.Avatar)
		item.Description = strings.TrimSpace(item.Description)
		item.GroupMessageType = strings.TrimSpace(item.GroupMessageType)
		chats = append(chats, item)
	}
	return chats, nil
}
