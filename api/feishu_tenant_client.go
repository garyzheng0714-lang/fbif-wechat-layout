package main

// feishu_tenant_client.go — 用应用身份（tenant_access_token）调飞书开放接口的唯一一处：换凭证并缓存、
// 带 Bearer、限量读回包、拆 {code,msg,data}、看 HTTP 状态，顺序固定。发消息、读群成员和通讯录、
// 读快讯规范文档都走它；只要凭证的（排版接口导飞书文档）也从这里借。
// 用户授权的读文档、群列表在 feishu_provider.go，只共用回包外壳 feishuEnvelope。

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
)

const feishuBaseURL = "https://open.feishu.cn"

// feishuEnvelope 飞书开放接口统一的回包外壳。
type feishuEnvelope[T any] struct {
	Code int    `json:"code"`
	Msg  string `json:"msg"`
	Data T      `json:"data"`
}

type feishuTenantClient struct {
	baseURL    string
	appID      string
	appSecret  string
	httpClient *http.Client

	mu          sync.Mutex
	token       string
	tokenExpire time.Time
}

func newFeishuTenantClient(appID, appSecret string, timeout time.Duration) *feishuTenantClient {
	return &feishuTenantClient{baseURL: feishuBaseURL, appID: appID, appSecret: appSecret, httpClient: &http.Client{Timeout: timeout}}
}

// feishuWords 一类调用出错时的说法（报错文字会写进任务记录、卡片和日志，别随手改）。
// decode 里 %[1]d 是 HTTP 状态、%[2]w 是解析错误、%[3]s 是回包开头 160 个字。
type feishuWords struct {
	unreachable string
	read        string
	decode      string
	failed      string // code=%d msg=%s
}

func feishuOpWords(op string) feishuWords {
	return feishuWords{
		unreachable: "飞书" + op + "接口不可达: %w",
		read:        "飞书" + op + "响应读取失败或超过 1 MB: %w",
		decode:      "飞书" + op + "响应异常（HTTP %[1]d）: %[2]w",
		failed:      "飞书" + op + "失败 code=%d msg=%s",
	}
}

type feishuCall struct {
	method      string
	path        string // 以 /open-apis/ 开头，各段已转义
	query       url.Values
	body        []byte
	contentType string       // 有 body 时默认 JSON
	limit       int64        // 回包上限，默认 1 MB
	client      *http.Client // 空用客户端自己的
	words       feishuWords
}

// feishuAPIError 飞书回了非 0 的 code。
type feishuAPIError struct {
	Code int
	text string
}

func (e *feishuAPIError) Error() string { return e.text }

// feishuUncertainError 请求可能已经到了飞书、却不知道办没办成（连接中断、响应读不了）。
// 只包一层类型，报错文字不变；重发消息前要靠 uuid 去重，超过飞书去重期就不能再盲发。
type feishuUncertainError struct{ err error }

func (e *feishuUncertainError) Error() string { return e.err.Error() }
func (e *feishuUncertainError) Unwrap() error { return e.err }

func feishuUncertain(err error) bool {
	var uncertain *feishuUncertainError
	return errors.As(err, &uncertain)
}

// do 一次带凭证的调用，固定顺序：换凭证 → 发出 → 限量读 → 拆外壳 → code → HTTP 状态 → data 解进 into。
func (c *feishuTenantClient) do(ctx context.Context, call feishuCall, into any) error {
	token, err := c.tenantAccessToken(ctx)
	if err != nil {
		return err
	}
	header := http.Header{"Authorization": {"Bearer " + token}}
	if call.body != nil {
		contentType := call.contentType
		if contentType == "" {
			contentType = "application/json; charset=utf-8"
		}
		header.Set("Content-Type", contentType)
	}
	endpoint := call.path
	if len(call.query) > 0 {
		endpoint += "?" + call.query.Encode()
	}
	client := call.client
	if client == nil {
		client = c.httpClient
	}
	status, raw, err := c.roundTrip(ctx, client, call.method, endpoint, header, call.body, call.limit, call.words)
	if err != nil {
		return &feishuUncertainError{err}
	}
	decodeErr := func(err error) error {
		return &feishuUncertainError{fmt.Errorf(call.words.decode, status, err, truncateRunes(string(raw), 160))}
	}
	var env feishuEnvelope[json.RawMessage]
	if err := json.Unmarshal(raw, &env); err != nil {
		return decodeErr(err)
	}
	if env.Code != 0 {
		return &feishuAPIError{Code: env.Code, text: fmt.Sprintf(call.words.failed, env.Code, env.Msg)}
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
func (c *feishuTenantClient) roundTrip(ctx context.Context, client *http.Client, method, endpoint string, header http.Header, body []byte, limit int64, words feishuWords) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+endpoint, reader)
	if err != nil {
		return 0, nil, fmt.Errorf("feishu: 构造请求: %w", err)
	}
	req.Header = header
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf(words.unreachable, err)
	}
	defer resp.Body.Close()
	if limit <= 0 {
		limit = 1 << 20
	}
	raw, err := readBoundedBody(resp.Body, limit)
	if err != nil {
		return resp.StatusCode, nil, fmt.Errorf(words.read, err)
	}
	return resp.StatusCode, raw, nil
}

// tenantAccessToken 获取并缓存 tenant_access_token；离过期不足 60s 视为过期提前刷新。
func (c *feishuTenantClient) tenantAccessToken(ctx context.Context) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.token != "" && time.Now().Before(c.tokenExpire.Add(-60*time.Second)) {
		return c.token, nil
	}
	body, err := json.Marshal(map[string]string{"app_id": c.appID, "app_secret": c.appSecret})
	if err != nil {
		return "", fmt.Errorf("feishu: 序列化鉴权请求: %w", err)
	}
	words := feishuOpWords("鉴权")
	header := http.Header{"Content-Type": {"application/json; charset=utf-8"}}
	status, raw, err := c.roundTrip(ctx, c.httpClient, http.MethodPost, "/open-apis/auth/v3/tenant_access_token/internal", header, body, 0, words)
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
		return "", fmt.Errorf(words.decode, status, err)
	}
	if env.Code != 0 || env.TenantAccessToken == "" {
		return "", fmt.Errorf(words.failed, env.Code, env.Msg)
	}
	if env.Expire <= 0 {
		return "", errors.New("飞书鉴权响应缺少有效 expire")
	}
	c.token = env.TenantAccessToken
	c.tokenExpire = time.Now().Add(time.Duration(env.Expire) * time.Second)
	return c.token, nil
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

func feishuOpenIDSafe(openID string) bool       { return feishuIDSafe(openID, 128) }
func feishuMessageIDSafe(messageID string) bool { return feishuIDSafe(messageID, 256) }

// userProfileNames 一个人飞书资料里的英文名与别名（笔名填在这里）；要审核应用开通读通讯录的权限。
func (c *feishuTenantClient) userProfileNames(ctx context.Context, openID string) ([]string, error) {
	var data struct {
		User struct {
			EnName   string `json:"en_name"`
			Nickname string `json:"nickname"`
		} `json:"user"`
	}
	err := c.do(ctx, feishuCall{method: http.MethodGet, path: "/open-apis/contact/v3/users/" + url.PathEscape(openID),
		query: url.Values{"user_id_type": {"open_id"}}, words: feishuWords{
			unreachable: "飞书用户资料接口不可达: %w",
			read:        "飞书用户资料响应读取失败: %w",
			decode:      "飞书用户资料响应异常（HTTP %[1]d）: %[2]w",
			failed:      "读取飞书用户资料失败 code=%d msg=%s",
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
