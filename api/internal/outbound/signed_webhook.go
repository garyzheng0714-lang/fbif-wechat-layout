package outbound

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"strconv"
)

// NewSignedWebhookRequest Standard Webhooks 的 POST：JSON 请求体，带 webhook-id、webhook-timestamp、webhook-signature。
// 资讯订阅收任务状态推送和站内反馈都认这一种；msgID 同一事件重发不变，对方按它去重。
func NewSignedWebhookRequest(ctx context.Context, url, userAgent string, key []byte, msgID string, timestamp int64, body []byte) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("webhook-id", msgID)
	req.Header.Set("webhook-timestamp", strconv.FormatInt(timestamp, 10))
	req.Header.Set("webhook-signature", SignWebhook(key, msgID, timestamp, body))
	return req, nil
}

// SignWebhook Standard Webhooks 的对称签名：v1,base64(HMAC-SHA256(密钥, "id.时间戳.请求体"))。
func SignWebhook(key []byte, msgID string, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, key)
	fmt.Fprintf(mac, "%s.%d.", msgID, timestamp)
	mac.Write(body)
	return "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
}
