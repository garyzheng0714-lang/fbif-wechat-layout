package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

// TikHub（api.tikhub.dev）：公众号广域搜、读公众号文章详情。钥匙 TIKHUB_API_KEY，地址可用 TIKHUB_API_BASE_URL 换。

const (
	defaultTikhubAPIBase = "https://api.tikhub.dev"
	tikhubRequestTimeout = 30 * time.Second
	tikhubSuccessCode    = 200
)

func tikhubAPIBase() string {
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("TIKHUB_API_BASE_URL")), "/")
	if base == "" {
		return defaultTikhubAPIBase
	}
	return base
}

func tikhubAPIKey() string {
	return strings.TrimSpace(os.Getenv("TIKHUB_API_KEY"))
}

func tikhubPOST(ctx context.Context, path string, payload any) (any, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	return tikhubRequest(ctx, http.MethodPost, path, bytes.NewReader(raw))
}

func tikhubGET(ctx context.Context, path string, query url.Values) (any, error) {
	return tikhubRequest(ctx, http.MethodGet, path+"?"+query.Encode(), nil)
}

func tikhubRequest(ctx context.Context, method, path string, reqBody io.Reader) (any, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	reqCtx, cancel := context.WithTimeout(ctx, tikhubRequestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, method, tikhubAPIBase()+path, reqBody)
	if err != nil {
		return nil, err
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Mozilla/5.0 (compatible; FBIF-layout/1.0)")
	req.Header.Set("Authorization", "Bearer "+tikhubAPIKey())
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := readBoundedBody(resp.Body, maxArticlePageBytes)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var parsed struct {
		Code int             `json:"code"`
		Msg  string          `json:"message_zh"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return nil, err
	}
	if parsed.Code != tikhubSuccessCode {
		if strings.TrimSpace(parsed.Msg) != "" {
			return nil, fmt.Errorf("%s", parsed.Msg)
		}
		return nil, fmt.Errorf("TikHub 返回 %d", parsed.Code)
	}
	return decodeTikhubData(parsed.Data), nil
}

func decodeTikhubData(raw json.RawMessage) any {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	if raw[0] == '"' {
		var inner string
		if json.Unmarshal(raw, &inner) == nil {
			return decodeTikhubData([]byte(inner))
		}
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil
	}
	return v
}

func firstString(m map[string]any, keys ...string) string {
	for _, key := range keys {
		s, ok := m[key].(string)
		if !ok {
			continue
		}
		s = strings.TrimSpace(s)
		if s != "" {
			return s
		}
	}
	return ""
}

func nestedMap(m map[string]any, keys ...string) (map[string]any, bool) {
	for _, key := range keys {
		child, ok := m[key].(map[string]any)
		if ok {
			return child, true
		}
	}
	return nil, false
}

func tikhubString(v any, keys ...string) string {
	m, ok := v.(map[string]any)
	if !ok {
		return ""
	}
	return firstString(m, keys...)
}

func tikhubFlag(v any, keys ...string) bool {
	m, ok := v.(map[string]any)
	if !ok {
		return false
	}
	for _, key := range keys {
		if _, exists := m[key]; exists {
			return jsonFlagTrue(m[key])
		}
	}
	return false
}

func jsonFlagTrue(v any) bool {
	switch n := v.(type) {
	case bool:
		return n
	case float64:
		return n != 0
	case json.Number:
		i, err := n.Int64()
		return err == nil && i != 0
	case string:
		s := strings.ToLower(strings.TrimSpace(n))
		return s == "true" || s == "1"
	default:
		return false
	}
}
