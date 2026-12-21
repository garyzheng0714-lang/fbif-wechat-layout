package main

// publish_manual_callback.go — 人工贴链接直发公开到 FoodTalks 正式站后，异步通知 FoodTalks-资讯订阅
// （POST {FOODTALKS_FEED_BASE_URL}/api/internal/manual-publish，事件 publish.manual.published）。
// 与 publish.job.status 共用同一套 Standard Webhooks 签名（PUBLISH_SYNC_SERVICE_TOKEN）和重试退避发送器；
// 不含正文 HTML，只传归因所需的轻量事实，且仅正式站公开并读回确认后才发送。

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"strings"

	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	publishManualCallbackEventType = "publish.manual.published"
	publishManualCallbackPath      = "/api/internal/manual-publish"
)

var allowedPublishEditFields = map[string]struct{}{
	"title":      {},
	"summary":    {},
	"cover":      {},
	"tags":       {},
	"category":   {},
	"source":     {},
	"body_text":  {},
	"body_media": {},
	"footer":     {},
}

// publishEditFieldOrder 固定输出顺序，便于审计与指纹稳定。
var publishEditFieldOrder = []string{
	"title", "summary", "cover", "tags", "category", "source", "body_text", "body_media", "footer",
}

func normalizePublishEditFields(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(in))
	for _, raw := range in {
		key := strings.TrimSpace(raw)
		if _, ok := allowedPublishEditFields[key]; ok {
			seen[key] = struct{}{}
		}
	}
	if len(seen) == 0 {
		return nil
	}
	out := make([]string, 0, len(seen))
	for _, key := range publishEditFieldOrder {
		if _, ok := seen[key]; ok {
			out = append(out, key)
		}
	}
	return out
}

// publishManualCallbackPayload 严格对齐 FoodTalks-资讯订阅 store.ManualPublishRequest（对端启用 DisallowUnknownFields）。
type publishManualCallbackPayload struct {
	FoodTalksSite   string `json:"foodtalks_site"`
	FoodTalksNewsID int64  `json:"foodtalks_news_id"`
	ArticleURL      string `json:"article_url,omitempty"`
	SourceURL       string `json:"source_url,omitempty"`
	SourceName      string `json:"source_name,omitempty"`
	SourceType      int    `json:"source_type"`
	Title           string `json:"title"`
	PublishedAt     string `json:"published_at,omitempty"`
	PublishedBy     string `json:"published_by,omitempty"`
	LayoutJobID     int64  `json:"layout_job_id,omitempty"`
}

type manualPublishCallbackLedger struct {
	store *publishJobStore
}

func (l manualPublishCallbackLedger) UpdateStatusCallback(id int64, cond func(statuscallback.Record) bool, mutate func(*statuscallback.Record)) error {
	if l.store == nil {
		return nil
	}
	_, _, err := l.store.UpdateIf(id, func(j publishJob) bool {
		return cond(j.ManualPublishCallback)
	}, func(j *publishJob) {
		mutate(&j.ManualPublishCallback)
	})
	return err
}

func newManualPublishCallbacks(store *publishJobStore) *statuscallback.Sender {
	c := newStatusCallbackSender(publishManualCallbackEventType, "manual-publish")
	c.Ledger = manualPublishCallbackLedger{store: store}
	c.Encode = func(e statuscallback.Entry) ([]byte, error) {
		return json.Marshal(struct {
			Type      string          `json:"type"`
			Timestamp string          `json:"timestamp,omitempty"`
			Data      json.RawMessage `json:"data"`
		}{
			Type:      publishManualCallbackEventType,
			Timestamp: e.QueuedAt(),
			Data:      e.Snapshot,
		})
	}
	c.MessageID = func(e statuscallback.Entry) string {
		var p struct {
			Site   string `json:"foodtalks_site"`
			NewsID int64  `json:"foodtalks_news_id"`
		}
		if json.Unmarshal(e.Snapshot, &p) == nil && p.Site != "" && p.NewsID > 0 {
			return fmt.Sprintf("manual-publish-%s-%d", p.Site, p.NewsID)
		}
		return fmt.Sprintf("manual-publish-job-%d-%d", e.JobID(), e.Seq)
	}
	return c
}

func publishManualCallbackTarget() string {
	baseRaw := strings.TrimSpace(foodTalksFeedBaseURL())
	if baseRaw == "" || !publishSyncServiceTokenConfigured() {
		return ""
	}
	u, err := url.Parse(baseRaw)
	if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil {
		return ""
	}
	return strings.TrimRight(baseRaw, "/") + publishManualCallbackPath
}

func sanitizeManualCallbackURL(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > publishStatusCallbackMaxURLBytes {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil {
		return ""
	}
	if !strings.EqualFold(u.Scheme, "http") && !strings.EqualFold(u.Scheme, "https") {
		return ""
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" || host == "localhost" || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".internal") {
		return ""
	}
	if ip := net.ParseIP(host); ip != nil {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() {
			return ""
		}
	}
	s := u.String()
	if len(s) > publishStatusCallbackMaxURLBytes {
		return ""
	}
	return s
}

func buildManualPublishCallbackPayload(job publishJob) (publishManualCallbackPayload, bool) {
	if job.Stage != publishStagePublished || job.FoodTalksNewsID <= 0 {
		return publishManualCallbackPayload{}, false
	}
	if foodTalksSiteTarget(job.FoodTalksSite) != foodTalksMain.name {
		return publishManualCallbackPayload{}, false
	}
	title := strings.TrimSpace(job.Title)
	if title == "" && job.ReprintNews != nil {
		title = strings.TrimSpace(job.ReprintNews.Title)
	}
	if title == "" {
		return publishManualCallbackPayload{}, false
	}
	sourceType := 1
	sourceName := strings.TrimSpace(job.SourceName)
	if job.ReprintNews != nil {
		sourceType = job.ReprintNews.SourceType
		if s := strings.TrimSpace(job.ReprintNews.SourceName); s != "" {
			sourceName = s
		}
	}
	if sourceType != 0 && sourceType != 1 {
		sourceType = 1
	}
	articleURL := sanitizeManualCallbackURL(job.ArticleURL)
	if articleURL == "" {
		articleURL = fmt.Sprintf("https://www.foodtalks.cn/news/%d", job.FoodTalksNewsID)
	}
	publishedBy := strings.TrimSpace(job.ReviewedBy)
	if publishedBy == "" {
		publishedBy = strings.TrimSpace(job.PublicationActor)
	}
	return publishManualCallbackPayload{
		FoodTalksSite:   foodTalksMain.name,
		FoodTalksNewsID: job.FoodTalksNewsID,
		ArticleURL:      articleURL,
		SourceURL:       sanitizeManualCallbackURL(job.SourceURL),
		SourceName:      sourceName,
		SourceType:      sourceType,
		Title:           title,
		PublishedAt:     strings.TrimSpace(job.PublishedAt),
		PublishedBy:     publishedBy,
		LayoutJobID:     job.ID,
	}, true
}

func stampManualPublishCallback(job *publishJob, queuedAt string) bool {
	target := publishManualCallbackTarget()
	if target == "" {
		return false
	}
	payload, ok := buildManualPublishCallbackPayload(*job)
	if !ok {
		return false
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return false
	}
	sum := sha256.Sum256(raw)
	fp := hex.EncodeToString(sum[:16])
	job.ManualPublishCallback.URL = target
	return statuscallback.Stamp(&job.ManualPublishCallback, payload, fp, queuedAt)
}

func (p *publishPipeline) enqueueManualPublishCallback(job publishJob) {
	if p == nil || p.manualPublishCallbacks == nil {
		return
	}
	p.manualPublishCallbacks.Enqueue(job.ID, job.ManualPublishCallback)
}
