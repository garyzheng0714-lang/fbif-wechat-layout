// Package ai 提供唯一的大模型（Xiaomi MiMo，OpenAI Responses / Chat Completions 兼容接口）调用底座：
// 支持按档位选型（Pro / Flash / Vision）、SSE 流式保活防长思考超时、429/5xx 指数退避重试与 ctx 级 token 统计。
package ai

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
)

const (
	ResponsesPath  = "/responses"
	ChatPath       = "/chat/completions"
	streamMaxBytes = 32 << 20
)

type Tier string

const (
	TierPro   Tier = "pro"
	TierFlash Tier = "flash"
	// 模型入口按用途区分看图和短改写，两者原先共用 Flash。
	TierVision Tier = "vision"
)

var ErrStalled = errors.New("MiMo 连着几分钟没动静")

type StatusError struct {
	Status  int
	Message string
}

func (e *StatusError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("MiMo 调用失败（HTTP %d）", e.Status)
	}
	return fmt.Sprintf("MiMo 调用失败（HTTP %d）: %s", e.Status, e.Message)
}

func Retryable(err error) bool {
	var se *StatusError
	if !errors.As(err, &se) {
		return false
	}
	return se.Status == http.StatusTooManyRequests || se.Status == http.StatusInternalServerError ||
		se.Status == http.StatusServiceUnavailable
}

// Client 可注入凭证、HTTP 客户端与超时的 MiMo 客户端，便于测试并行且不依赖全局状态。
type Client struct {
	HubTask     string // 非空时仅向中台提交一次，主备由中台决定
	Credential  func(ctx context.Context) (key, baseURL string, err error)
	HTTPClient  *http.Client
	IdleTimeout time.Duration
	MaxDuration time.Duration
	RetryDelays []time.Duration
}

var defaultHTTPClient = &http.Client{
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
}

func (c *Client) httpClient() *http.Client {
	if c != nil && c.HTTPClient != nil {
		return c.HTTPClient
	}
	return defaultHTTPClient
}

func (c *Client) idleTimeout() time.Duration {
	if c != nil && c.IdleTimeout > 0 {
		return c.IdleTimeout
	}
	return 2 * time.Minute
}

func (c *Client) maxDuration() time.Duration {
	if c != nil && c.MaxDuration > 0 {
		return c.MaxDuration
	}
	return 15 * time.Minute
}

func (c *Client) retryDelays() []time.Duration {
	if c != nil && c.RetryDelays != nil {
		return c.RetryDelays
	}
	return []time.Duration{2 * time.Second, 6 * time.Second}
}

// Responses Responses API 流式调用内核，支持多模态 userContent。
func (c *Client) Responses(ctx context.Context, model, systemPrompt string, userContent []map[string]any) (string, error) {
	return c.call(ctx, ResponsesPath, map[string]any{
		"model":  model,
		"stream": true,
		"input": []any{
			map[string]any{"role": "system", "content": []map[string]any{{"type": "input_text", "text": systemPrompt}}},
			map[string]any{"role": "user", "content": userContent},
		},
	}, ExtractOutputText)
}

// Rewrite Chat Completions 短改写调用（关闭思考），用于缩写标题、摘要、图注。
func (c *Client) Rewrite(ctx context.Context, model, systemPrompt, text string) (string, error) {
	return c.call(ctx, ChatPath, map[string]any{
		"model":    model,
		"messages": []map[string]string{{"role": "system", "content": systemPrompt}, {"role": "user", "content": text}},
		"thinking": map[string]string{"type": "disabled"},
	}, ExtractChatText)
}

func (c *Client) call(ctx context.Context, path string, body map[string]any, extract func([]byte, int) (string, error)) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, c.maxDuration())
	defer cancel()
	if c == nil || c.Credential == nil {
		return "", errors.New("MiMo 凭证提供器未配置")
	}
	apiKey, baseURL, err := c.Credential(ctx)
	if err != nil {
		return "", err
	}
	if c.HubTask != "" {
		body["model"] = "default"
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return "", fmt.Errorf("序列化 MiMo 请求失败: %w", err)
	}
	delays := c.retryDelays()
	for attempt := 0; ; attempt++ {
		text, err := c.postOnce(ctx, apiKey, baseURL+path, payload, extract)
		if err == nil || c.HubTask != "" || !Retryable(err) || attempt >= len(delays) {
			return text, err
		}
		select {
		case <-ctx.Done():
			return "", err
		case <-time.After(delays[attempt]):
		}
	}
}

func (c *Client) postOnce(ctx context.Context, apiKey, url string, payload []byte, extract func([]byte, int) (string, error)) (string, error) {
	idleTimeout := c.idleTimeout()
	ctx, stall := context.WithCancelCause(ctx)
	defer stall(nil)
	idle := time.AfterFunc(idleTimeout, func() { stall(ErrStalled) })
	defer idle.Stop()
	fail := func(what string, err error) error {
		if cause := context.Cause(ctx); errors.Is(cause, ErrStalled) || errors.Is(cause, context.DeadlineExceeded) {
			err = cause
		}
		return fmt.Errorf("%s: %w", what, err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return "", fmt.Errorf("构造 MiMo 请求失败: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+apiKey)
	if c.HubTask != "" {
		req.Header.Set("X-FBIF-Task", c.HubTask)
		req.Header.Set("Idempotency-Key", rand.Text())
	}
	resp, err := c.httpClient().Do(req)
	if err != nil {
		return "", fail("MiMo 接口不可达", err)
	}
	defer resp.Body.Close()
	body := &activityReader{r: resp.Body, idle: idle, timeout: idleTimeout}
	var respBody []byte
	if resp.StatusCode == http.StatusOK && strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
		respBody, err = readStream(body)
	} else {
		respBody, err = outbound.ReadBounded(body, 4<<20)
	}
	if err != nil {
		return "", fail("读 MiMo 响应失败", err)
	}
	if rec, ok := ctx.Value(usageKey{}).(*Usage); ok && resp.StatusCode == http.StatusOK {
		rec.Add(respBody)
	}
	return extract(respBody, resp.StatusCode)
}

type activityReader struct {
	r       io.Reader
	idle    *time.Timer
	timeout time.Duration
}

func (a *activityReader) Read(p []byte) (int, error) {
	n, err := a.r.Read(p)
	if n > 0 {
		a.idle.Reset(a.timeout)
	}
	return n, err
}

func readStream(r io.Reader) ([]byte, error) {
	br := bufio.NewReaderSize(io.LimitReader(r, streamMaxBytes), 64<<10)
	for {
		line, err := br.ReadBytes('\n')
		if data, ok := bytes.CutPrefix(bytes.TrimSpace(line), []byte("data:")); ok {
			var ev struct {
				Type     string          `json:"type"`
				Response json.RawMessage `json:"response"`
				Message  string          `json:"message"`
				Error    *struct {
					Message string `json:"message"`
				} `json:"error"`
			}
			if json.Unmarshal(bytes.TrimSpace(data), &ev) == nil {
				switch ev.Type {
				case "response.completed":
					if len(ev.Response) == 0 {
						return nil, errors.New("MiMo 流的收尾没带响应")
					}
					return ev.Response, nil
				case "response.failed", "response.incomplete", "error":
					msg := ev.Message
					if ev.Error != nil && msg == "" {
						msg = ev.Error.Message
					}
					if msg == "" {
						msg = streamResponseError(ev.Response)
					}
					return nil, fmt.Errorf("MiMo 流里报错（%s）: %s", ev.Type, msg)
				}
			}
		}
		if err == io.EOF {
			return nil, errors.New("MiMo 流没收尾就断了")
		}
		if err != nil {
			return nil, err
		}
	}
}

func streamResponseError(raw json.RawMessage) string {
	var r struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
		IncompleteDetails *struct {
			Reason string `json:"reason"`
		} `json:"incomplete_details"`
	}
	if json.Unmarshal(raw, &r) == nil {
		if r.Error != nil && r.Error.Message != "" {
			return r.Error.Message
		}
		if r.IncompleteDetails != nil && r.IncompleteDetails.Reason != "" {
			return r.IncompleteDetails.Reason
		}
	}
	return "没写原因"
}

// TokenUsage 几次 MiMo 调用一共用掉的 token。
type TokenUsage struct {
	Calls             int `json:"calls"`
	InputTokens       int `json:"input_tokens"`
	CachedInputTokens int `json:"cached_input_tokens,omitempty"`
	OutputTokens      int `json:"output_tokens"`
	ReasoningTokens   int `json:"reasoning_tokens,omitempty"`
}

type Usage struct {
	mu    sync.Mutex
	total TokenUsage
}

type usageKey struct{}

func WithUsage(ctx context.Context, rec *Usage) context.Context {
	return context.WithValue(ctx, usageKey{}, rec)
}

func (u *Usage) Add(respBody []byte) {
	var out struct {
		Usage *struct {
			InputTokens        int `json:"input_tokens"`
			OutputTokens       int `json:"output_tokens"`
			PromptTokens       int `json:"prompt_tokens"`
			CompletionTokens   int `json:"completion_tokens"`
			InputTokensDetails struct {
				CachedTokens int `json:"cached_tokens"`
			} `json:"input_tokens_details"`
			PromptTokensDetails struct {
				CachedTokens int `json:"cached_tokens"`
			} `json:"prompt_tokens_details"`
			OutputTokensDetails struct {
				ReasoningTokens int `json:"reasoning_tokens"`
			} `json:"output_tokens_details"`
			CompletionTokensDetails struct {
				ReasoningTokens int `json:"reasoning_tokens"`
			} `json:"completion_tokens_details"`
		} `json:"usage"`
	}
	if json.Unmarshal(respBody, &out) != nil || out.Usage == nil {
		return
	}
	v := out.Usage
	u.mu.Lock()
	defer u.mu.Unlock()
	u.total.Calls++
	u.total.InputTokens += v.InputTokens + v.PromptTokens
	u.total.OutputTokens += v.OutputTokens + v.CompletionTokens
	u.total.CachedInputTokens += v.InputTokensDetails.CachedTokens + v.PromptTokensDetails.CachedTokens
	u.total.ReasoningTokens += v.OutputTokensDetails.ReasoningTokens + v.CompletionTokensDetails.ReasoningTokens
}

func (u *Usage) Snapshot() TokenUsage {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.total
}

func decode(respBody []byte, statusCode int, out any) error {
	var e struct {
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(respBody, &e); err != nil {
		if statusCode != http.StatusOK {
			return &StatusError{Status: statusCode}
		}
		return fmt.Errorf("MiMo 响应不是预期 JSON（HTTP %d）: %w", statusCode, err)
	}
	msg := ""
	if e.Error != nil {
		msg = e.Error.Message
	}
	if statusCode != http.StatusOK {
		return &StatusError{Status: statusCode, Message: msg}
	}
	if msg != "" {
		return fmt.Errorf("MiMo 调用失败: %s", msg)
	}
	return json.Unmarshal(respBody, out)
}

func ExtractChatText(respBody []byte, statusCode int) (string, error) {
	var out struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := decode(respBody, statusCode, &out); err != nil {
		return "", err
	}
	if len(out.Choices) == 0 || strings.TrimSpace(out.Choices[0].Message.Content) == "" {
		return "", errors.New("MiMo 响应没有模型输出文本")
	}
	return strings.TrimSpace(out.Choices[0].Message.Content), nil
}

func ExtractOutputText(respBody []byte, statusCode int) (string, error) {
	var out struct {
		Output []struct {
			Type    string `json:"type"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
	}
	if err := decode(respBody, statusCode, &out); err != nil {
		return "", err
	}
	var sb strings.Builder
	for _, item := range out.Output {
		if item.Type != "" && item.Type != "message" {
			continue
		}
		for _, c := range item.Content {
			if c.Type == "output_text" {
				sb.WriteString(c.Text)
			}
		}
	}
	text := strings.TrimSpace(sb.String())
	if text == "" {
		return "", errors.New("MiMo 响应没有模型输出文本")
	}
	return text, nil
}
