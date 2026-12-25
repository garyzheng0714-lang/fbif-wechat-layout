// Package feishu 用应用身份（tenant_access_token）调飞书开放接口的唯一一处：换凭证并缓存、
// 带 Bearer、限量读回包、拆 {code,msg,data}、看 HTTP 状态，顺序固定。发消息、读群成员和通讯录、
// 读快讯规范文档都走它；只要凭证的（排版接口导飞书文档）也从这里借。
// 用户授权的读文档、群列表在 api/feishu_provider.go，只共用回包外壳 Envelope。
package feishu

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/plaintext"
)

// BaseURL 飞书开放接口的地址；测试换成本机假服务。
const BaseURL = "https://open.feishu.cn"

// Envelope 飞书开放接口统一的回包外壳。
type Envelope[T any] struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
	Data T      `json:"data"`
}

// Client 一个飞书应用的租户身份：凭证在锁里缓存，Token/TokenExpire 测试可预置。
type Client struct {
	BaseURL    string
	AppID      string
	AppSecret  string
	HTTPClient *http.Client

	mu          sync.Mutex
	Token       string
	TokenExpire time.Time
	botMu       sync.Mutex
	botID       string
}

// BotOpenID 飞书把机器人身份放在顶层 bot 而不是 data。只缓存成功结果，不按昵称判断 @。
func (c *Client) BotOpenID(ctx context.Context) (string, error) {
	c.botMu.Lock()
	defer c.botMu.Unlock()
	if c.botID != "" {
		return c.botID, nil
	}
	token, err := c.TenantAccessToken(ctx)
	if err != nil {
		return "", err
	}
	status, raw, err := c.roundTrip(ctx, c.HTTPClient, http.MethodGet, "/open-apis/bot/v3/info",
		http.Header{"Authorization": {"Bearer " + token}}, nil, 0, OpWords("读取机器人身份"))
	if err != nil {
		return "", err
	}
	var out struct {
		Code int `json:"code"`
		Bot  struct {
			ID string `json:"open_id"`
		} `json:"bot"`
	}
	if status != http.StatusOK || json.Unmarshal(raw, &out) != nil || out.Code != 0 || !OpenIDSafe(out.Bot.ID) || !strings.HasPrefix(out.Bot.ID, "ou_") {
		return "", fmt.Errorf("读取飞书机器人身份失败（HTTP %d，code %d）", status, out.Code)
	}
	c.botID = out.Bot.ID
	return c.botID, nil
}

// NewClient 按应用凭证建客户端，timeout 是单次请求的总时限。
func NewClient(appID, appSecret string, timeout time.Duration) *Client {
	return &Client{BaseURL: BaseURL, AppID: appID, AppSecret: appSecret, HTTPClient: &http.Client{Timeout: timeout}}
}

// Words 一类调用出错时的说法（报错文字会写进任务记录、卡片和日志，别随手改）。
// Decode 里 %[1]d 是 HTTP 状态、%[2]w 是解析错误、%[3]s 是回包开头 160 个字。
type Words struct {
	Unreachable string
	Read        string
	Decode      string
	Failed      string // code=%d msg=%s
}

// OpWords 按「飞书X接口」的通用说法生成一类调用的报错文字。
func OpWords(op string) Words {
	return Words{
		Unreachable: "飞书" + op + "接口不可达: %w",
		Read:        "飞书" + op + "响应读取失败或超过 1 MB: %w",
		Decode:      "飞书" + op + "响应异常（HTTP %[1]d）: %[2]w",
		Failed:      "飞书" + op + "失败 code=%d msg=%s",
	}
}

// Call 一次开放接口调用：方法、路径、参数、请求体、回包上限和出错时的说法。
type Call struct {
	Method      string
	Path        string // 以 /open-apis/ 开头，各段已转义
	Query       url.Values
	Body        []byte
	ContentType string       // 有 body 时默认 JSON
	Limit       int64        // 回包上限，默认 1 MB
	Client      *http.Client // 空用客户端自己的
	Words       Words
}

// APIError 飞书回了非 0 的 code。
type APIError struct {
	Code int
	text string
}

func (e *APIError) Error() string { return e.text }

// UncertainError 请求可能已经到了飞书、却不知道办没办成（连接中断、响应读不了）。
// 只包一层类型，报错文字不变；重发消息前要靠 uuid 去重，超过飞书去重期就不能再盲发。
type UncertainError struct{ Err error }

func (e *UncertainError) Error() string { return e.Err.Error() }
func (e *UncertainError) Unwrap() error { return e.Err }

// ErrMessageExpired 消息过了飞书 14 天可更新期限，改卡一律不再试（红线 34）。
var ErrMessageExpired = errors.New("飞书消息已超过 14 天可更新期限")

// Uncertain err 是不是「不知道办没办成」（UncertainError）。
func Uncertain(err error) bool {
	var uncertain *UncertainError
	return errors.As(err, &uncertain)
}

// Do 一次带凭证的调用，固定顺序：换凭证 → 发出 → 限量读 → 拆外壳 → code → HTTP 状态 → data 解进 into。
func (c *Client) Do(ctx context.Context, call Call, into any) error {
	token, err := c.TenantAccessToken(ctx)
	if err != nil {
		return err
	}
	header := http.Header{"Authorization": {"Bearer " + token}}
	if call.Body != nil {
		contentType := call.ContentType
		if contentType == "" {
			contentType = "application/json; charset=utf-8"
		}
		header.Set("Content-Type", contentType)
	}
	endpoint := call.Path
	if len(call.Query) > 0 {
		endpoint += "?" + call.Query.Encode()
	}
	client := call.Client
	if client == nil {
		client = c.HTTPClient
	}
	status, raw, err := c.roundTrip(ctx, client, call.Method, endpoint, header, call.Body, call.Limit, call.Words)
	if err != nil {
		return &UncertainError{Err: err}
	}
	decodeErr := func(err error) error {
		return &UncertainError{Err: fmt.Errorf(call.Words.Decode, status, err, plaintext.TruncateRunes(string(raw), 160))}
	}
	var env Envelope[json.RawMessage]
	if err := json.Unmarshal(raw, &env); err != nil {
		return decodeErr(err)
	}
	if env.Code != 0 {
		return &APIError{Code: env.Code, text: fmt.Sprintf(call.Words.Failed, env.Code, env.Msg)}
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("飞书接口返回 HTTP %d", status)
	}
	if into == nil || len(env.Data) == 0 || string(env.Data) == "null" {
		return nil
	}
	if err := json.Unmarshal(env.Data, into); err != nil {
		return decodeErr(err)
	}
	return nil
}

// roundTrip 发出请求并限量读回包；出错文字按 words。
func (c *Client) roundTrip(ctx context.Context, client *http.Client, method, endpoint string, header http.Header, body []byte, limit int64, words Words) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.BaseURL+endpoint, reader)
	if err != nil {
		return 0, nil, fmt.Errorf("feishu: 构造请求: %w", err)
	}
	req.Header = header
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf(words.Unreachable, err)
	}
	defer resp.Body.Close()
	if limit <= 0 {
		limit = 1 << 20
	}
	raw, err := outbound.ReadBounded(resp.Body, limit)
	if err != nil {
		return resp.StatusCode, nil, fmt.Errorf(words.Read, err)
	}
	return resp.StatusCode, raw, nil
}

// TenantAccessToken 获取并缓存 tenant_access_token；离过期不足 60s 视为过期提前刷新。
func (c *Client) TenantAccessToken(ctx context.Context) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.Token != "" && time.Now().Before(c.TokenExpire.Add(-60*time.Second)) {
		return c.Token, nil
	}
	body, err := json.Marshal(map[string]string{"app_id": c.AppID, "app_secret": c.AppSecret})
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化鉴权请求: %w", err)
	}
	words := OpWords("鉴权")
	header := http.Header{"Content-Type": {"application/json; charset=utf-8"}}
	status, raw, err := c.roundTrip(ctx, c.HTTPClient, http.MethodPost, "/open-apis/auth/v3/tenant_access_token/internal", header, body, 0, words)
	if err != nil {
		return "", err
	}
	var env struct {
		Code              int    `json:"code"`
		Msg               string `json:"msg"`
		TenantAccessToken string `json:"tenant_access_token"`
		Expire            int    `json:"expire"` // 秒
	}
	if err := json.Unmarshal(raw, &env); err != nil {
		return "", fmt.Errorf(words.Decode, status, err)
	}
	if env.Code != 0 || env.TenantAccessToken == "" {
		return "", fmt.Errorf(words.Failed, env.Code, env.Msg)
	}
	if env.Expire <= 0 {
		return "", errors.New("飞书鉴权响应缺少有效 expire")
	}
	c.Token = env.TenantAccessToken
	c.TokenExpire = time.Now().Add(time.Duration(env.Expire) * time.Second)
	return c.Token, nil
}

// feishuIDSafe 飞书的 open_id、message_id 只有字母、数字、下划线和连字符。
func feishuIDSafe(id string, maxLen int) bool {
	if id == "" || len(id) > maxLen {
		return false
	}
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || r == '_' || r == '-' {
			continue
		}
		return false
	}
	return true
}

// OpenIDSafe、MessageIDSafe 编号形态对不对（拼进地址前先查）。
func OpenIDSafe(openID string) bool       { return feishuIDSafe(openID, 128) }
func MessageIDSafe(messageID string) bool { return feishuIDSafe(messageID, 256) }

// ParseOpenIDList 逗号、分号或空白分隔的 open_id 单子；形态不对的不算。
func ParseOpenIDList(raw string) []string {
	var ids []string
	for _, item := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t' || r == ' '
	}) {
		if id := strings.TrimSpace(item); OpenIDSafe(id) {
			ids = append(ids, id)
		}
	}
	return ids
}

// UserProfileNames 一个人飞书资料里的英文名与别名（笔名填在这里）；要审核应用开通读通讯录的权限。
func (c *Client) UserProfileNames(ctx context.Context, openID string) ([]string, error) {
	var data struct {
		User struct {
			EnName   string `json:"en_name"`
			Nickname string `json:"nickname"`
		} `json:"user"`
	}
	err := c.Do(ctx, Call{Method: http.MethodGet, Path: "/open-apis/contact/v3/users/" + url.PathEscape(openID),
		Query: url.Values{"user_id_type": {"open_id"}}, Words: Words{
			Unreachable: "飞书用户资料接口不可达: %w",
			Read:        "飞书用户资料响应读取失败: %w",
			Decode:      "飞书用户资料响应异常（HTTP %[1]d）: %[2]w",
			Failed:      "读取飞书用户资料失败 code=%d msg=%s",
		}}, &data)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, name := range []string{data.User.EnName, data.User.Nickname} {
		if name = strings.TrimSpace(name); name != "" {
			names = append(names, name)
		}
	}
	return names, nil
}
