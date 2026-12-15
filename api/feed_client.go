package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"strings"
)

// 资讯订阅（FoodTalks_Feed）的内部接口一律 POST JSON，口令放 X-Publish-Sync-Token，
// 和它调本服务用的是同一把（PUBLISH_SYNC_SERVICE_TOKEN）。

const defaultFoodTalksFeedBase = "https://feed.foodtalks.cn"

var errFeedTokenMissing = errors.New("feed service token missing")

// foodTalksFeedBaseURL 资讯订阅的地址（FOODTALKS_FEED_BASE_URL，没配就是正式域名），不带结尾斜杠。
func foodTalksFeedBaseURL() string {
	if base := strings.TrimRight(strings.TrimSpace(os.Getenv("FOODTALKS_FEED_BASE_URL")), "/"); base != "" {
		return base
	}
	return defaultFoodTalksFeedBase
}

// newFeedRequest 带口令向资讯订阅 path POST payload 的请求；截止时间由 ctx 定。没配口令回 errFeedTokenMissing。
func newFeedRequest(ctx context.Context, path string, payload any) (*http.Request, error) {
	token := publishSyncServiceToken()
	if token == "" {
		return nil, errFeedTokenMissing
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, foodTalksFeedBaseURL()+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set(publishSyncServiceHeader, token)
	return req, nil
}
