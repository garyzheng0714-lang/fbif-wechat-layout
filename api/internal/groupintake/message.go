// Package groupintake 处理明确发给本应用的单篇发稿指令。
// 任务交出去后，正文、检查、审核和发布仍由原来的两条流水线负责。
package groupintake

import (
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	larkim "github.com/larksuite/oapi-sdk-go/v3/service/im/v1"
)

const (
	Flash        = "flash"
	Reprint      = "reprint"
	ChooseAction = "group_publish_choose"
	Usage        = "请发一条公众号文章链接，后面写快讯或转载。只发链接可以在卡片上选类型。"
)

// Origin 是一次授权的来源。选类型时 Sender 是交链接的人，Actor 是实际点选的人。
type Origin struct {
	AppID      string `json:"app_id"`
	MessageID  string `json:"message_id"`
	ChatID     string `json:"chat_id"`
	OpsChatID  string `json:"ops_chat_id,omitempty"` // 跨会话时绑定当时的运营群。
	Direct     bool   `json:"direct,omitempty"`
	ChatName   string `json:"chat_name,omitempty"`
	Sender     string `json:"sender"`
	SenderName string `json:"sender_name,omitempty"`
	Actor      string `json:"actor,omitempty"`
	ActorName  string `json:"actor_name,omitempty"`
	SentAt     string `json:"sent_at"`
	URL        string `json:"url,omitempty"`
	ChoiceCard string `json:"choice_card,omitempty"`
}

func (o Origin) ReviewChat() string {
	if o.OpsChatID != "" {
		return o.OpsChatID
	}
	return o.ChatID
}

func (o Origin) CrossChat() bool { return o.ChatID != o.ReviewChat() }

type Request struct {
	Origin
	Kind    string `json:"kind,omitempty"`
	Problem string `json:"problem,omitempty"`
}

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// EventChat 只用飞书事件里的群号，链接、正文和按钮不能指定投递群。
func EventChat(e *larkim.P2MessageReceiveV1) string {
	if e == nil || e.Event == nil || e.Event.Message == nil {
		return ""
	}
	id := value(e.Event.Message.ChatId)
	if !strings.HasPrefix(id, "oc_") || !feishu.OpenIDSafe(id) {
		return ""
	}
	return id
}

// Candidate 私聊只收本人直接发来的带链接消息，群聊要求明确点名且带链接。
// 未带链接的日常回复/反馈、机器人消息、其他应用和转发卡一律静默忽略，不回复“没有提交”。
func Candidate(e *larkim.P2MessageReceiveV1, appID, chatID string) bool {
	if e == nil || e.EventV2Base == nil || e.EventV2Base.Header == nil || e.EventV2Base.Header.EventType != "im.message.receive_v1" ||
		appID == "" || e.EventV2Base.Header.AppID != appID || e.Event == nil || e.Event.Sender == nil || e.Event.Sender.SenderId == nil ||
		value(e.Event.Sender.SenderType) != "user" || e.Event.Message == nil {
		return false
	}
	m := e.Event.Message
	user := value(e.Event.Sender.SenderId.OpenId)
	if !strings.HasPrefix(user, "ou_") || !feishu.OpenIDSafe(user) || chatID == "" || EventChat(e) != chatID ||
		!strings.HasPrefix(value(m.MessageId), "om_") || !feishu.MessageIDSafe(value(m.MessageId)) ||
		(value(m.MessageType) != "text" && value(m.MessageType) != "post") || !messageHasLink(m) {
		return false
	}
	if value(m.ChatType) == "p2p" {
		return len(m.Mentions) == 0
	}
	return (value(m.ChatType) == "group" || value(m.ChatType) == "topic_group") &&
		len(m.Mentions) == 1 && m.Mentions[0] != nil && m.Mentions[0].Id != nil
}

func containsLink(s string) bool {
	lower := strings.ToLower(s)
	return strings.Contains(lower, "http://") || strings.Contains(lower, "https://")
}

func messageHasLink(m *larkim.EventMessage) bool {
	if m == nil {
		return false
	}
	switch value(m.MessageType) {
	case "text":
		var data struct {
			Text string `json:"text"`
		}
		if json.Unmarshal([]byte(value(m.Content)), &data) != nil {
			return false
		}
		return containsLink(data.Text)
	case "post":
		var post struct {
			Title   string `json:"title"`
			Content [][]struct {
				Tag  string `json:"tag"`
				Text string `json:"text"`
				Href string `json:"href"`
			} `json:"content"`
		}
		if json.Unmarshal([]byte(value(m.Content)), &post) != nil {
			return false
		}
		if containsLink(post.Title) {
			return true
		}
		for _, line := range post.Content {
			var lineText strings.Builder
			for _, part := range line {
				if containsLink(part.Href) {
					return true
				}
				if part.Tag == "text" {
					lineText.WriteString(part.Text)
				}
			}
			if containsLink(lineText.String()) {
				return true
			}
		}
	}
	return false
}

// Parse 只信飞书签发的 mention 与 bot open_id，绝不按昵称或正文里的 @ 猜。
// 参数必须是独立的词。讨论「这条能发快讯吗」和多链接都不会产生发布授权。
func Parse(e *larkim.P2MessageReceiveV1, appID, chatID, botID string, now time.Time) (Request, bool) {
	if !Candidate(e, appID, chatID) {
		return Request{}, false
	}
	m := e.Event.Message
	direct := value(m.ChatType) == "p2p"
	var key string
	if !direct {
		mention := m.Mentions[0]
		key = value(mention.Key)
		if key == "" || !strings.HasPrefix(botID, "ou_") || value(mention.Id.OpenId) != botID {
			return Request{}, false
		}
	}
	ms, err := strconv.ParseInt(value(m.CreateTime), 10, 64)
	sent := time.UnixMilli(ms).UTC()
	if err != nil || sent.After(now.Add(time.Minute)) || now.Sub(sent) > 24*time.Hour {
		return Request{}, false
	}
	user := value(e.Event.Sender.SenderId.OpenId)
	r := Request{Origin: Origin{AppID: appID, MessageID: value(m.MessageId), ChatID: chatID, Direct: direct, Sender: user, SentAt: sent.Format(time.RFC3339)}}
	text, ok := commandText(m, key, botID)
	words := strings.Fields(text)
	if !ok || len(words) < 1 || len(words) > 2 {
		r.Problem = Usage
		return r, true
	}
	for _, w := range words {
		switch w {
		case "快讯":
			r.Kind = Flash
		case "文章", "转载":
			r.Kind = Reprint
		default:
			if r.URL != "" || len(w) > 2000 || !(strings.HasPrefix(w, "https://") || strings.HasPrefix(w, "http://")) {
				r.Problem = Usage
				return r, true
			}
			r.URL = w
		}
	}
	if r.URL == "" {
		r.Problem = Usage
	}
	if r.Kind != "" {
		r.Actor = user
	}
	return r, true
}

func commandText(m *larkim.EventMessage, key, botID string) (string, bool) {
	if value(m.MessageType) == "text" {
		var data struct {
			Text string `json:"text"`
		}
		if json.Unmarshal([]byte(value(m.Content)), &data) != nil {
			return "", false
		}
		if key == "" {
			return data.Text, true
		}
		if strings.Count(data.Text, key) != 1 {
			return "", false
		}
		return strings.Replace(data.Text, key, " ", 1), true
	}
	// 飞书将粘贴的超链接转成富文本。只取可见链接，拒绝多余的嵌入内容或标题。
	var post struct {
		Title   string `json:"title"`
		Content [][]struct {
			Tag    string `json:"tag"`
			Text   string `json:"text"`
			Href   string `json:"href"`
			UserID string `json:"user_id"`
		} `json:"content"`
	}
	if json.Unmarshal([]byte(value(m.Content)), &post) != nil || strings.TrimSpace(post.Title) != "" {
		return "", false
	}
	var body strings.Builder
	mentions := 0
	for _, line := range post.Content {
		for _, part := range line {
			switch part.Tag {
			case "at":
				if key == "" || part.UserID == "" || (part.UserID != key && part.UserID != botID) {
					return "", false
				}
				mentions++
				body.WriteByte(' ')
			case "text":
				body.WriteString(part.Text)
			case "a":
				if part.Href == "" || (strings.Contains(part.Text, "://") && strings.TrimSpace(part.Text) != part.Href) {
					return "", false
				}
				body.WriteString(" " + part.Href + " ")
			default:
				return "", false
			}
		}
		body.WriteByte('\n')
	}
	return body.String(), key == "" || mentions == 1
}
