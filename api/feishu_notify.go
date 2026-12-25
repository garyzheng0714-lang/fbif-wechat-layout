package main

// feishu_notify.go — 飞书通知（施工图 S4，极简实现不引 SDK）。
// 审核卡与发布结果使用后台选定的应用 profile 和多个审核群；凭证来自
// FEISHU_NOTIFICATION_APPS_JSON（未配置时兼容 FEISHU_APP_ID/SECRET +
// FEISHU_REVIEW_CHAT_ID）。P0 异常、恢复与心跳仍使用默认应用私聊
// PUBLISH_MONITOR_FEISHU_USER_ID，避免监控跟随文章审核群配置串线。
//   1) POST /open-apis/auth/v3/tenant_access_token/internal 换 tenant_access_token（缓存，
//      过期前刷新，简单 mutex）
//   2) POST /open-apis/im/v1/messages，审核走 chat_id，监控走 user_id；审核卡
//      读取返回的 message_id，并用 PATCH 原位更新后续状态。
// 任一路径缺少自己的收件人配置就单独禁用，监控不得回退到审核群。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime/multipart"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/outbound"
)

// feishuCodeMessageExpired 飞书只允许更新 14 天内发出的消息；过期后这张卡永远改不了，重试无用。
const feishuCodeMessageExpired = 230031

const (
	feishuReceiveIDTypeChat = "chat_id"
	feishuReceiveIDTypeUser = "user_id"
	feishuReceiveIDTypeOpen = "open_id"
)

// feishuNotifier 一个应用加一个收件人；不发给收件人的（回复、改卡、撤回、上传图、读通讯录）只用到应用。
type feishuNotifier struct {
	*feishu.Client
	receiveID   string
	receiveType string
}

// newFeishuMonitorNotifierFromEnv 只构造 P0 监控私聊发送器。缺 user_id 时返回 nil；
// 调用方必须显式失败，不能把监控消息回退到审核群。
func newFeishuMonitorNotifierFromEnv() *feishuNotifier {
	app, ok := defaultFeishuNotificationApp()
	userID := publishMonitorFeishuUserID()
	if !ok || userID == "" {
		return nil
	}
	return &feishuNotifier{
		Client:      feishu.NewClient(app.AppID, app.AppSecret, 15*time.Second),
		receiveID:   userID,
		receiveType: feishuReceiveIDTypeUser,
	}
}

// newFeishuNotifierFromEnv 从 env 构造；任一配置缺失返回 nil（通知禁用，不影响流水线）。
func newFeishuNotifierFromEnv() *feishuNotifier {
	app, ok := defaultFeishuNotificationApp()
	if !ok {
		return nil
	}
	return newFeishuNotifierForProfile(app, feishuReviewChatID())
}

func newFeishuNotifierForProfile(profile feishuNotificationApp, chatID string) *feishuNotifier {
	appID, appSecret, chatID := strings.TrimSpace(profile.AppID), strings.TrimSpace(profile.AppSecret), strings.TrimSpace(chatID)
	if appID == "" || appSecret == "" || chatID == "" {
		return nil
	}
	return &feishuNotifier{
		Client:      feishu.NewClient(appID, appSecret, 15*time.Second),
		receiveID:   chatID,
		receiveType: feishuReceiveIDTypeChat,
	}
}

// newFeishuNotifierForOpenID 用审核应用私信某个人（open_id 属于这个应用）：手改周报用。
func newFeishuNotifierForOpenID(profile feishuNotificationApp, openID string) *feishuNotifier {
	notifier := newFeishuNotifierForProfile(profile, openID)
	if notifier == nil || !safePublishDeliveryID(openID) {
		return nil
	}
	notifier.receiveType = feishuReceiveIDTypeOpen
	return notifier
}

// send 向构造时选定的群或私聊收件人发一条文本。
func (n *feishuNotifier) send(ctx context.Context, text string) error {
	content, err := json.Marshal(map[string]string{"text": text})
	if err != nil {
		return fmt.Errorf("feishu: 序列化消息内容: %w", err)
	}
	return n.sendMessage(ctx, "text", string(content))
}

// sendCard 发一张 interactive 卡片（M4：审核卡）。content 是卡片 JSON 对象本体；
// 构建/发送失败由调用方降级回文本通知，卡片永远不是发布流水线的闸门。
func (n *feishuNotifier) sendCard(ctx context.Context, card map[string]any) error {
	_, err := n.sendCardWithID(ctx, card)
	return err
}

// sendCardWithID 发送 interactive 卡片并返回 message_id。只有拿到这个 ID，
// 发布终态才能更新当前卡片，而不是在群里再发一张新卡。
func (n *feishuNotifier) sendCardWithID(ctx context.Context, card map[string]any) (string, error) {
	return n.sendCardWithUUID(ctx, card, "")
}

func (n *feishuNotifier) sendCardWithUUID(ctx context.Context, card map[string]any, uuid string) (string, error) {
	content, err := json.Marshal(card)
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化卡片: %w", err)
	}
	messageID, err := n.sendMessageWithUUID(ctx, "interactive", string(content), uuid)
	if err != nil {
		return "", err
	}
	if !feishu.MessageIDSafe(messageID) {
		return "", errors.New("feishu: 发卡响应缺少有效 message_id")
	}
	return messageID, nil
}

// sendMessage 发送内核：text 与 interactive 共用同一条 im/v1/messages 通道。
func (n *feishuNotifier) sendMessage(ctx context.Context, msgType, content string) error {
	_, err := n.sendMessageWithID(ctx, msgType, content)
	return err
}

// sendMessageWithID 发送消息并读取响应里的 data.message_id。文本通知不需要
// 使用该 ID，但审核卡必须保存它以便后续 PATCH 原卡。
func (n *feishuNotifier) sendMessageWithID(ctx context.Context, msgType, content string) (string, error) {
	return n.sendMessageWithUUID(ctx, msgType, content, "")
}

type feishuMessageData struct {
	MessageID string `json:"message_id"`
}

// sendMessageWithUUID 同 sendMessageWithID，带飞书去重键 uuid：同一 uuid 一小时内至多成功发出一条，
// 结果不确定时重发不会让人收到两条（手改周报用）。uuid 为空即不去重。
func (n *feishuNotifier) sendMessageWithUUID(ctx context.Context, msgType, content, uuid string) (string, error) {
	receiveIDType := strings.TrimSpace(n.receiveType)
	receiveID := strings.TrimSpace(n.receiveID)
	if receiveID == "" {
		return "", errors.New("feishu: 缺少消息收件人")
	}
	if receiveIDType != feishuReceiveIDTypeChat && receiveIDType != feishuReceiveIDTypeUser && receiveIDType != feishuReceiveIDTypeOpen {
		return "", errors.New("feishu: 不支持的消息收件人类型")
	}
	payload := map[string]string{
		"receive_id": receiveID,
		"msg_type":   msgType,
		"content":    content,
	}
	if uuid = strings.TrimSpace(uuid); uuid != "" {
		payload["uuid"] = uuid
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化请求体: %w", err)
	}
	words := feishu.OpWords("发消息")
	words.Unreachable = "飞书接口不可达: %w"
	var data feishuMessageData
	err = n.Do(ctx, feishu.Call{Method: http.MethodPost, Path: "/open-apis/im/v1/messages",
		Query: url.Values{"receive_id_type": {receiveIDType}}, Body: body, Words: words}, &data)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(data.MessageID), nil
}

// replyCardWithUUID 以引用回复（reply_in_thread=false）发送交互卡，保留 uuid 幂等去重。
// 原消息号无效或已被撤回/删除时，安全退回到普通发卡，避免永久卡死。
func (n *feishuNotifier) replyCardWithUUID(ctx context.Context, parentID string, card map[string]any, uuid string) (string, error) {
	parentID = strings.TrimSpace(parentID)
	if !feishu.MessageIDSafe(parentID) {
		return n.sendCardWithUUID(ctx, card, uuid)
	}
	content, err := json.Marshal(card)
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化卡片: %w", err)
	}
	payload := map[string]any{
		"content":         string(content),
		"msg_type":        "interactive",
		"reply_in_thread": false,
	}
	if uuid = strings.TrimSpace(uuid); uuid != "" {
		payload["uuid"] = uuid
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化回复请求体: %w", err)
	}
	var data feishuMessageData
	err = n.Do(ctx, feishu.Call{
		Method: http.MethodPost,
		Path:   "/open-apis/im/v1/messages/" + url.PathEscape(parentID) + "/reply",
		Body:   body,
		Words:  feishu.OpWords("回复卡片"),
	}, &data)
	if err != nil {
		var apiErr *feishu.APIError
		if errors.As(err, &apiErr) && (apiErr.Code == 230011 || apiErr.Code == 230002) {
			return n.sendCardWithUUID(ctx, card, uuid)
		}
		return "", err
	}
	messageID := strings.TrimSpace(data.MessageID)
	if !feishu.MessageIDSafe(messageID) {
		return "", errors.New("feishu: 回复卡片响应缺少有效 message_id")
	}
	return messageID, nil
}

// replyPostWithID 以富文本（post）回复：话题里 @ 人用普通消息，卡片里的 @ 不一定提醒得到
// （2026-10-12 用户：「在卡片里@人可能收不到」）。post 是 {"zh_cn":{"content":[[…]]}}。
func (n *feishuNotifier) replyPostWithID(ctx context.Context, parentID string, post map[string]any, inThread bool) (string, error) {
	content, err := json.Marshal(post)
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化回复消息: %w", err)
	}
	return n.replyMessageWithID(ctx, parentID, "post", string(content), inThread)
}

// replyMessageWithID 回复一条消息；inThread=true 时回复进它的话题。
func (n *feishuNotifier) replyMessageWithID(ctx context.Context, parentID, msgType, content string, inThread bool) (string, error) {
	parentID = strings.TrimSpace(parentID)
	if !feishu.MessageIDSafe(parentID) {
		return "", errors.New("feishu: 回复的 message_id 无效")
	}
	body, err := json.Marshal(map[string]any{
		"content":         content,
		"msg_type":        msgType,
		"reply_in_thread": inThread,
	})
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化回复请求体: %w", err)
	}
	var data feishuMessageData
	err = n.Do(ctx, feishu.Call{Method: http.MethodPost, Path: "/open-apis/im/v1/messages/" + url.PathEscape(parentID) + "/reply",
		Body: body, Words: feishu.OpWords("回复消息")}, &data)
	if err != nil {
		return "", err
	}
	messageID := strings.TrimSpace(data.MessageID)
	if !feishu.MessageIDSafe(messageID) {
		return "", errors.New("feishu: 回复响应缺少有效 message_id")
	}
	return messageID, nil
}

// updateCard 原位更新当前应用发送的交互卡。飞书卡片使用 PATCH，而不是普通
// 文本消息的 PUT；content 仍是卡片 JSON 序列化后的字符串。
func (n *feishuNotifier) updateCard(ctx context.Context, messageID string, card map[string]any) error {
	messageID = strings.TrimSpace(messageID)
	if !feishu.MessageIDSafe(messageID) {
		return errors.New("feishu: message_id 无效")
	}
	content, err := json.Marshal(card)
	if err != nil {
		return fmt.Errorf("feishu: 序列化更新卡片: %w", err)
	}
	body, err := json.Marshal(map[string]string{"content": string(content)})
	if err != nil {
		return fmt.Errorf("feishu: 序列化更新卡片请求体: %w", err)
	}
	err = n.Do(ctx, feishu.Call{Method: http.MethodPatch, Path: "/open-apis/im/v1/messages/" + url.PathEscape(messageID),
		Body: body, Words: feishu.OpWords("更新卡片")}, nil)
	var apiErr *feishu.APIError
	if errors.As(err, &apiErr) && apiErr.Code == feishuCodeMessageExpired {
		return fmt.Errorf("%w: %w", err, feishu.ErrMessageExpired)
	}
	return err
}

// messageCreateTime 读一条消息的发送时间（GET /im/v1/messages/{id}）。飞书只让更新 14 天内发出的消息，
// 外发提醒据此判断审核卡上的改稿按钮还在不在。
func (n *feishuNotifier) messageCreateTime(ctx context.Context, messageID string) (time.Time, error) {
	messageID = strings.TrimSpace(messageID)
	if !feishu.MessageIDSafe(messageID) {
		return time.Time{}, errors.New("feishu: message_id 无效")
	}
	words := feishu.OpWords("读消息")
	words.Read = "飞书读消息响应读取失败: %w"
	var data struct {
		Items []struct {
			CreateTime string `json:"create_time"`
		} `json:"items"`
	}
	err := n.Do(ctx, feishu.Call{Method: http.MethodGet, Path: "/open-apis/im/v1/messages/" + url.PathEscape(messageID), Words: words}, &data)
	if err != nil {
		return time.Time{}, err
	}
	if len(data.Items) == 0 {
		return time.Time{}, errors.New("飞书读消息没有返回这条消息")
	}
	ms, err := strconv.ParseInt(strings.TrimSpace(data.Items[0].CreateTime), 10, 64)
	if err != nil || ms <= 0 {
		return time.Time{}, errors.New("飞书读消息没有返回发送时间")
	}
	return time.UnixMilli(ms).UTC(), nil
}

// recallMessage 撤回机器人自己发出的消息（DELETE /im/v1/messages/{id}）。
// 用于审核卡「撤回重发」：超出撤回窗口等失败由调用方决定是否降级继续。
func (n *feishuNotifier) recallMessage(ctx context.Context, messageID string) error {
	messageID = strings.TrimSpace(messageID)
	if !feishu.MessageIDSafe(messageID) {
		return errors.New("feishu: message_id 无效")
	}
	words := feishu.OpWords("撤回")
	words.Read = "飞书撤回响应读取失败: %w"
	return n.Do(ctx, feishu.Call{Method: http.MethodDelete, Path: "/open-apis/im/v1/messages/" + url.PathEscape(messageID), Words: words}, nil)
}

// uploadImageByURL 把一张图（OSS/外链）转成完整可见的方形封面，再上传为飞书图片
// 素材并返回 img_key（卡片 img 元素只认 img_key，不认外链 URL）。下载与上传都设
// 上限与超时；任何失败由调用方降级为「卡片不带图」，绝不阻塞流水线。
func (n *feishuNotifier) uploadImageByURL(ctx context.Context, imgURL string) (string, error) {
	imgBytes, err := n.downloadCoverImage(ctx, imgURL)
	if err != nil {
		return "", err
	}
	imgBytes, err = squareFeishuCoverPNG(imgBytes)
	if err != nil {
		return "", fmt.Errorf("生成方形封面失败: %w", err)
	}
	return n.uploadImageBytes(ctx, "cover.png", imgBytes)
}

// uploadThumbByURL 下载封面并上传审核聚合卡用的方形封面（thumbFeishuCoverJPEG）。
func (n *feishuNotifier) uploadThumbByURL(ctx context.Context, imgURL string) (string, error) {
	imgBytes, err := n.downloadCoverImage(ctx, imgURL)
	if err != nil {
		return "", err
	}
	imgBytes, err = thumbFeishuCoverJPEG(imgBytes)
	if err != nil {
		return "", err
	}
	return n.uploadImageBytes(ctx, "thumb.jpg", imgBytes)
}

// feishuCoverHTTPClient 下载审核卡封面。封面地址来自原文页和 AI，和别的外取一样过出站守卫：
// 只连公网、不跟去内网的跳转、不走代理。
var feishuCoverHTTPClient = outbound.NewClient(15*time.Second, outbound.PublicWebURLPolicy)

func (n *feishuNotifier) downloadCoverImage(ctx context.Context, imgURL string) ([]byte, error) {
	dlReq, err := http.NewRequestWithContext(ctx, http.MethodGet, imgURL, nil)
	if err != nil {
		return nil, fmt.Errorf("feishu: 构造封面下载请求: %w", err)
	}
	dlResp, err := outbound.Do(feishuCoverHTTPClient, dlReq, outbound.PublicWebURLPolicy)
	if err != nil {
		return nil, fmt.Errorf("封面图下载失败: %w", err)
	}
	defer dlResp.Body.Close()
	if dlResp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("封面图下载失败（HTTP %d）", dlResp.StatusCode)
	}
	imgBytes, err := outbound.ReadBounded(dlResp.Body, 10<<20)
	if err != nil {
		return nil, fmt.Errorf("读封面图失败或超过 10 MB: %w", err)
	}
	return imgBytes, nil
}

// uploadImageBytes 把一张图片上传到飞书消息图片素材，返回卡片 img/custom_icon 可用的
// img_key。img_key 与上传它的应用绑定，换应用发卡必须由该应用重新上传。
func (n *feishuNotifier) uploadImageBytes(ctx context.Context, filename string, imgBytes []byte) (string, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if err := mw.WriteField("image_type", "message"); err != nil {
		return "", fmt.Errorf("feishu: 构造上传表单: %w", err)
	}
	fw, err := mw.CreateFormFile("image", filename)
	if err != nil {
		return "", fmt.Errorf("feishu: 构造上传表单: %w", err)
	}
	if _, err := fw.Write(imgBytes); err != nil {
		return "", fmt.Errorf("feishu: 写上传表单: %w", err)
	}
	if err := mw.Close(); err != nil {
		return "", fmt.Errorf("feishu: 收口上传表单: %w", err)
	}
	words := feishu.OpWords("图片上传")
	words.Unreachable = "飞书图片接口不可达: %w"
	var data struct {
		ImageKey string `json:"image_key"`
	}
	err = n.Do(ctx, feishu.Call{Method: http.MethodPost, Path: "/open-apis/im/v1/images",
		Body: buf.Bytes(), ContentType: mw.FormDataContentType(), Words: words}, &data)
	if err != nil {
		return "", err
	}
	if data.ImageKey == "" {
		return "", fmt.Errorf(words.Failed, 0, "")
	}
	return data.ImageKey, nil
}
