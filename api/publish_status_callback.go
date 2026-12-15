package main

// publish_status_callback.go — 任务状态一变就推给资讯订阅（2026-11-08 资讯订阅提的需求：用户的
// 规矩是不轮询、有改动才同步）。对外约定只在 docs/publish-status-callback.md，改这里要同步改它。
//
// 怎么转：
//   - 资讯订阅调 site-sync / official-sync 时带 status_callback_url（只许指向 FOODTALKS_FEED_BASE_URL
//     同一个源），登记在任务上（registerStatusCallback），登记那一刻先推一次当前状态。
//   - 任务库每次写盘（updateIf）都拿 sync-status 会回的那份紧凑摘要比一次指纹（不算 updated_at）；
//     变了就在同一次原子写里 seq+1、存下这一刻的摘要（stampPublishStatusCallback），写完叫醒发送器。
//     所以不管哪段代码改了阶段、错误、链接，调用方都不用操心推送。
//   - 发送器一个 goroutine 串行发，按 Standard Webhooks 签名（密钥是两边已共用的
//     PUBLISH_SYNC_SERVICE_TOKEN，不新建、也不随请求发出去）。没发出去之前又变了，只发最新的一版。
//   - 失败按 publishStatusCallbackRetryDelays 退避，连续 8 次不成就放弃这一版（dead_letter），
//     下一次状态变化重新开始；对方回 410 就不再推（gone），重新登记才恢复。
//   - 只有送达、放弃、410 才写盘（每次送达多写一次任务库）；进程重启后，没送达的按盘上 seq 补推。

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	publishStatusCallbackEventType   = "publish.job.status"
	publishStatusCallbackMaxURLBytes = 2048
)

// publishStatusCallbackTarget 校验调用方给的回调地址：只许和资讯订阅同一个源（协议 + 域名 + 端口），
// 不带用户信息和 #。空串表示没带，照旧不推。
func publishStatusCallbackTarget(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", nil
	}
	if len(raw) > publishStatusCallbackMaxURLBytes {
		return "", fmt.Errorf("status_callback_url 太长（最多 %d 字节）", publishStatusCallbackMaxURLBytes)
	}
	base, err := url.Parse(foodTalksFeedBaseURL())
	if err != nil || base.Host == "" {
		return "", errors.New("FOODTALKS_FEED_BASE_URL 不是有效地址，暂时不能登记 status_callback_url")
	}
	u, err := url.Parse(raw)
	if err != nil || !u.IsAbs() || u.Host == "" || u.User != nil || u.Fragment != "" {
		return "", errors.New("status_callback_url 要是完整地址，不带用户信息和 #")
	}
	if !strings.EqualFold(u.Scheme, base.Scheme) || !strings.EqualFold(u.Host, base.Host) {
		return "", fmt.Errorf("status_callback_url 只能指向资讯订阅（%s://%s）", base.Scheme, base.Host)
	}
	if !publishSyncServiceTokenConfigured() {
		return "", errors.New("PUBLISH_SYNC_SERVICE_TOKEN 未配置，没法给回调签名")
	}
	return u.String(), nil
}

// registerStatusCallback 把回调地址登记到任务上，并让它马上推一次当前状态。同一个地址重复登记不动，
// 除非上次已放弃（dead_letter）或对方回过 410（gone）。
func (s *publishJobStore) registerStatusCallback(id int64, target string) (publishJob, error) {
	job, _, err := s.UpdateIf(id, func(current publishJob) bool {
		cb := current.StatusCallback
		return cb.URL != target || cb.State != ""
	}, func(j *publishJob) {
		j.StatusCallback.URL = target
		j.StatusCallback.State = ""
		j.StatusCallback.StateAt = ""
		j.StatusCallback.Error = ""
		j.StatusCallback.Fingerprint = "" // 指纹清空 → 这次写盘必定排上一版
	})
	return job, err
}

func publishStatusFingerprint(summary publishSyncJobSummary) string {
	summary.UpdatedAt = ""
	b, _ := json.Marshal(summary)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:16])
}

// stampPublishStatusCallback 由 updateIf 在写盘前调用：登记过回调、摘要变了，就排上新的一版。
// 返回 true 表示写完要叫醒发送器。
func stampPublishStatusCallback(job *publishJob) bool {
	if job.StatusCallback.URL == "" {
		return false
	}
	summary := newPublishSyncJobSummary(*job)
	return statuscallback.Stamp(&job.StatusCallback, summary, publishStatusFingerprint(summary), job.UpdatedAt)
}

// newStatusCallbackSender 推给资讯订阅的发送器（文章、快讯；客户投稿再换成投稿站的请求体、钥匙和叫法）：
// 同步令牌签名，部署暂停时不发，退避加随机抖动。
func newStatusCallbackSender(eventType, idPrefix string) *statuscallback.Sender {
	c := statuscallback.NewSender(eventType, idPrefix, feedStatusCallbackKey)
	c.Paused = publishWorkersPaused
	c.Jitter = randomNotificationJitter
	return c
}

// feedStatusCallbackKey 推给资讯订阅的签名钥匙：两边已共用的 PUBLISH_SYNC_SERVICE_TOKEN，不新建、也不随请求发出去。
func feedStatusCallbackKey() ([]byte, error) {
	if secret := publishSyncServiceToken(); secret != "" {
		return []byte(secret), nil
	}
	return nil, errors.New("PUBLISH_SYNC_SERVICE_TOKEN 未配置，没法签名")
}

// newPublishStatusCallbacks 建文章任务的发送器并挂到任务库上（任务库写盘后叫醒它）。
func newPublishStatusCallbacks(store *publishJobStore) *statuscallback.Sender {
	c := newStatusCallbackSender(publishStatusCallbackEventType, "layout-job")
	if store != nil {
		c.Ledger = store
		store.Callbacks = c
	}
	return c
}

// monitorStatusCallbackJob 7 天内连续推不出去、已放弃的任务状态推送（资讯订阅还有兜底回查，不是 P0）。
func monitorStatusCallbackJob(status *publishMonitoringStatus, _ *publishJobWatch, job publishJob, now time.Time, _ int64) {
	if statuscallback.DeadLetterRecent(job.StatusCallback, now) {
		status.StatusCallbackDeadLetters++
	}
}

func statusCallbackMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.StatusCallbackDeadLetters > 0, fmt.Sprintf("status_callback_dead_letters:%d", status.StatusCallbackDeadLetters), publishMonitoringWarning, publishMonitoringHint{}},
	}
}
