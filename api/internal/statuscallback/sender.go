// Package statuscallback 任务状态推送的发送器和记账口径（文章、快讯推给资讯订阅，客户投稿推给投稿站共用）：
// 每个任务只留最新一版待推，一个 goroutine 串行发，Standard Webhooks 签名；失败按退避再试，连续 8 次不成就放弃这一版
// （dead_letter），状态再变重新开始；对方回 410 就不再推（gone），重新登记才恢复。只有送达、放弃、410 才记账。
// 推什么（摘要、指纹）、推给谁、用哪把钥匙签由各条线定。
package statuscallback

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	// DeadLetter 这一版连续失败 publishStatusCallbackMaxAttempts 次，放弃了；状态再变会重新推。
	DeadLetter = "dead_letter"
	// Gone 对方回了 410：这个地址不要了，不再推，重新登记才恢复。
	Gone = "gone"

	publishStatusCallbackTimeout = 15 * time.Second
	publishStatusCallbackWarnFor = 7 * 24 * time.Hour
)

// publishStatusCallbackRetryDelays 第 N 次失败后隔多久再试；用完（共 8 次）就放弃这一版。
// 只在出错时跑、成了就停，按中台「轮询和定时任务」的口径不用登记。
var publishStatusCallbackRetryDelays = []time.Duration{
	5 * time.Second, 30 * time.Second, 2 * time.Minute, 10 * time.Minute,
	30 * time.Minute, time.Hour, 2 * time.Hour,
}

var publishStatusCallbackMaxAttempts = len(publishStatusCallbackRetryDelays) + 1

// Record 记在任务上的推送状态。Seq/Snapshot 与任务状态同一次写盘，
// DeliveredSeq 是对方回过 2xx 的最大一版。
type Record struct {
	URL string `json:"url,omitempty"`
	// Seq 状态每变一次加一；Fingerprint 是这一版摘要（不算 updated_at）的指纹；Snapshot 是这一版要推的摘要。
	Seq          int64           `json:"seq,omitempty"`
	Fingerprint  string          `json:"fingerprint,omitempty"`
	Snapshot     json.RawMessage `json:"snapshot,omitempty"`
	QueuedAt     string          `json:"queued_at,omitempty"`
	DeliveredSeq int64           `json:"delivered_seq,omitempty"`
	DeliveredAt  string          `json:"delivered_at,omitempty"`
	State        string          `json:"state,omitempty"` // "" / dead_letter / gone
	StateAt      string          `json:"state_at,omitempty"`
	Error        string          `json:"error,omitempty"`
}

// Stamp 文章、快讯共用：摘要指纹 fp（不算更新时间）变了就把 summary 记成新的一版。返回 true 表示写完要叫醒发送器。
func Stamp(cb *Record, summary any, fp, queuedAt string) bool {
	if cb.URL == "" || fp == cb.Fingerprint {
		return false
	}
	snapshot, err := json.Marshal(summary)
	if err != nil {
		return false
	}
	cb.Seq++
	cb.Fingerprint = fp
	cb.Snapshot = snapshot
	cb.QueuedAt = queuedAt
	if cb.State == DeadLetter { // 新的一版重新开始推
		cb.State, cb.StateAt, cb.Error = "", "", ""
	}
	return cb.State != Gone
}

// Body 推送的请求体。同一版每次重试一字不差（签名里的时间戳另算）。
// eventType 是文章任务的 publish.job.status 或快讯任务的 publish.flash.status（flash_jobs.go）。
func Body(eventType string, jobID, seq int64, queuedAt string, snapshot json.RawMessage) ([]byte, error) {
	type data struct {
		JobID int64           `json:"job_id"`
		Seq   int64           `json:"seq"`
		Job   json.RawMessage `json:"job"`
	}
	return json.Marshal(struct {
		Type      string `json:"type"`
		Timestamp string `json:"timestamp"`
		Data      data   `json:"data"`
	}{eventType, queuedAt, data{jobID, seq, snapshot}})
}

// publishStatusCallbackMessageID webhook-id：文章 layout-job-<编号>-<版>，快讯 layout-flash-<编号>-<版>。
func publishStatusCallbackMessageID(prefix string, jobID, seq int64) string {
	return fmt.Sprintf("%s-%d-%d", prefix, jobID, seq)
}

// ---- 发送器 ----

// Entry 发送器里排着的一版：哪个任务、推到哪、第几版、快照，以及重试到第几次。
type Entry struct {
	jobID    int64
	url      string
	Seq      int64
	queuedAt string
	Snapshot json.RawMessage
	attempts int
	nextAt   time.Time
	lastErr  string
}

func (e Entry) JobID() int64     { return e.jobID }
func (e Entry) QueuedAt() string { return e.queuedAt }

type publishStatusCallbackResult int

const (
	publishStatusCallbackDelivered publishStatusCallbackResult = iota
	publishStatusCallbackFailed
	publishStatusCallbackRefused // 410
)

// Ledger 推送记在哪本账上：文章任务库或快讯任务库。送达、放弃、410 都改那条任务上的推送记录，
// cond 不成立（地址换了、又变了一版）就不动。
type Ledger interface {
	UpdateStatusCallback(id int64, cond func(Record) bool, mutate func(*Record)) error
}

// Sender 每个任务只留最新一版待推；一个 goroutine 串行发，失败按退避排下一次。
// 文章任务和快讯任务各一个发送器，差别只在记账的库、事件类型和 webhook-id 前缀。
type Sender struct {
	Ledger    Ledger
	eventType string
	idPrefix  string
	client    *http.Client
	Now       func() time.Time
	Jitter    func(time.Duration) time.Duration
	Paused    func() bool // 部署暂停时不发
	// Key 签名钥匙；Encode 不设就是推给资讯订阅那套 {type,timestamp,data} 信封。
	// 客户投稿推给投稿站时请求体就是快照本身、签名用投稿站那把回调钥匙（contrib_jobs.go）。
	Encode func(e Entry) ([]byte, error)
	// MessageID 可选：覆盖默认的 "<idPrefix>-<jobID>-<seq>" webhook-id。
	MessageID func(e Entry) string
	Key       func() ([]byte, error)
	Peer      string // 报错时说推给谁

	mu    sync.Mutex
	due   map[int64]*Entry
	wake  chan struct{}
	start sync.Once
}

// NewSender 推往 key 签名的那一方的发送器：3xx 一律算失败、不跟，签过名的请求不送到别处去。
func NewSender(eventType, idPrefix string, key func() ([]byte, error)) *Sender {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	return &Sender{
		eventType: eventType,
		idPrefix:  idPrefix,
		Key:       key,
		client: &http.Client{
			Timeout:       publishStatusCallbackTimeout,
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		Now:  time.Now,
		due:  map[int64]*Entry{},
		wake: make(chan struct{}, 1),
	}
}

// Enqueue 某条任务的推送记录有没送达的一版就排上（文章、快讯共用）。
func (c *Sender) Enqueue(id int64, cb Record) {
	if c == nil || cb.URL == "" || cb.Seq <= cb.DeliveredSeq || cb.State != "" || len(cb.Snapshot) == 0 {
		return
	}
	c.mu.Lock()
	if cur := c.due[id]; cur == nil || cur.Seq < cb.Seq || cur.url != cb.URL {
		c.due[id] = &Entry{
			jobID: id, url: cb.URL, Seq: cb.Seq, queuedAt: cb.QueuedAt,
			Snapshot: append(json.RawMessage(nil), cb.Snapshot...), nextAt: c.Now(),
		}
	}
	c.mu.Unlock()
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// run 生产里唯一的发送 goroutine：有事就发，没事就等写盘叫醒或下一次重试到点，不空转。
func (c *Sender) run() {
	for {
		next := c.Drain(context.Background())
		var timer *time.Timer
		var fire <-chan time.Time
		if !next.IsZero() {
			timer = time.NewTimer(max(time.Until(next), 0))
			fire = timer.C
		}
		select {
		case <-c.wake:
		case <-fire:
		}
		if timer != nil {
			timer.Stop()
		}
	}
}

// Queued 还有几个任务的状态等着推。
func (c *Sender) Queued() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.due)
}

// StartSending 起唯一的发送 goroutine，多次调只起一个。
func (c *Sender) StartSending() {
	if c == nil {
		return
	}
	c.start.Do(func() { go c.run() })
}

// Drain 把已到点的全发掉，返回下一次重试的时刻（没有就是零值）。
func (c *Sender) Drain(ctx context.Context) time.Time {
	if c == nil || (c.Paused != nil && c.Paused()) {
		return time.Time{}
	}
	for {
		entry, next := c.nextDue()
		if entry == nil {
			return next
		}
		result, retryAfter, errText := c.deliver(ctx, *entry)
		c.settle(*entry, result, retryAfter, errText)
	}
}

func (c *Sender) nextDue() (*Entry, time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.Now()
	ids := make([]int64, 0, len(c.due))
	for id := range c.due {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	var next time.Time
	for _, id := range ids {
		e := c.due[id]
		if !e.nextAt.After(now) {
			copied := *e
			return &copied, time.Time{}
		}
		if next.IsZero() || e.nextAt.Before(next) {
			next = e.nextAt
		}
	}
	return nil, next
}

func (c *Sender) deliver(ctx context.Context, e Entry) (publishStatusCallbackResult, time.Duration, string) {
	key, err := c.Key()
	if err != nil {
		return publishStatusCallbackFailed, 0, err.Error()
	}
	var body []byte
	if c.Encode != nil {
		body, err = c.Encode(e)
	} else {
		body, err = Body(c.eventType, e.jobID, e.Seq, e.queuedAt, e.Snapshot)
	}
	if err != nil {
		return publishStatusCallbackFailed, 0, "请求体生成失败：" + err.Error()
	}
	msgID := publishStatusCallbackMessageID(c.idPrefix, e.jobID, e.Seq)
	if c.MessageID != nil {
		if custom := strings.TrimSpace(c.MessageID(e)); custom != "" {
			msgID = custom
		}
	}
	timestamp := c.Now().Unix()
	req, err := outbound.NewSignedWebhookRequest(ctx, e.url, "FBIF-layout-status-callback/1", key, msgID, timestamp, body)
	if err != nil {
		return publishStatusCallbackFailed, 0, "请求生成失败：" + err.Error()
	}
	resp, err := c.client.Do(req)
	if err != nil {
		peer := c.Peer
		if peer == "" {
			peer = "资讯订阅"
		}
		return publishStatusCallbackFailed, 0, peer + "不可达：" + err.Error()
	}
	defer resp.Body.Close()
	snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	switch {
	case resp.StatusCode >= 200 && resp.StatusCode < 300:
		return publishStatusCallbackDelivered, 0, ""
	case resp.StatusCode == http.StatusGone:
		return publishStatusCallbackRefused, 0, "对方回 410，不再推"
	default:
		text := fmt.Sprintf("HTTP %d", resp.StatusCode)
		if s := strings.Join(strings.Fields(string(snippet)), " "); s != "" {
			text += "：" + s
		}
		return publishStatusCallbackFailed, publishRetryAfter(resp.Header.Get("Retry-After"), c.Now()), text
	}
}

// publishRetryAfter 读对方的 Retry-After（秒数或 HTTP 日期），最多认到最长的那档退避。
func publishRetryAfter(raw string, now time.Time) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	var d time.Duration
	if secs, err := strconv.Atoi(raw); err == nil {
		d = time.Duration(secs) * time.Second
	} else if at, err := http.ParseTime(raw); err == nil {
		d = at.Sub(now)
	}
	return min(max(d, 0), publishStatusCallbackRetryDelays[len(publishStatusCallbackRetryDelays)-1])
}

func (c *Sender) settle(sent Entry, result publishStatusCallbackResult, retryAfter time.Duration, errText string) {
	now := c.Now().UTC()
	stamp := now.Format(time.RFC3339)
	switch result {
	case publishStatusCallbackDelivered:
		c.forget(sent, false)
		if err := c.Ledger.UpdateStatusCallback(sent.jobID, func(cb Record) bool {
			return cb.URL == sent.url && cb.DeliveredSeq < sent.Seq
		}, func(cb *Record) {
			cb.DeliveredSeq = sent.Seq
			cb.DeliveredAt = stamp
		}); err != nil {
			log.Printf("publish: 任务 #%d 状态推送已送达，记账失败（重启后会再推一次）：%v", sent.jobID, err)
		}
	case publishStatusCallbackRefused:
		c.forget(sent, true)
		log.Printf("publish: 任务 #%d 状态推送对方回 410，这个地址不再推：%s", sent.jobID, sent.url)
		c.persistStop(sent, Gone, stamp, errText, false)
	default:
		c.mu.Lock()
		cur := c.due[sent.jobID]
		if cur == nil || cur.Seq != sent.Seq || cur.url != sent.url {
			c.mu.Unlock() // 发的时候又变了：新的一版自己从头试
			return
		}
		cur.attempts++
		cur.lastErr = errText
		attempts := cur.attempts
		if attempts >= publishStatusCallbackMaxAttempts {
			delete(c.due, sent.jobID)
		} else {
			delay := publishStatusCallbackRetryDelays[attempts-1]
			if c.Jitter != nil {
				delay += c.Jitter(delay / 5)
			}
			cur.nextAt = now.Add(max(delay, retryAfter))
		}
		c.mu.Unlock()
		if attempts >= publishStatusCallbackMaxAttempts {
			log.Printf("publish: 任务 #%d 第 %d 版状态连续 %d 次没推出去，放弃这一版：%s", sent.jobID, sent.Seq, attempts, errText)
			c.persistStop(sent, DeadLetter, stamp, errText, true)
		} else {
			log.Printf("publish: 任务 #%d 第 %d 版状态推送失败（第 %d 次），稍后再试：%s", sent.jobID, sent.Seq, attempts, errText)
		}
	}
}

// forget 从待推里拿掉刚发的这一版；anySeq 时连同一地址更新的版本一起拿掉（410）。
func (c *Sender) forget(sent Entry, anySeq bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if cur := c.due[sent.jobID]; cur != nil && cur.url == sent.url && (anySeq || cur.Seq == sent.Seq) {
		delete(c.due, sent.jobID)
	}
}

func (c *Sender) persistStop(sent Entry, state, stamp, errText string, sameSeq bool) {
	if err := c.Ledger.UpdateStatusCallback(sent.jobID, func(cb Record) bool {
		return cb.URL == sent.url && (!sameSeq || cb.Seq == sent.Seq)
	}, func(cb *Record) {
		cb.State = state
		cb.StateAt = stamp
		cb.Error = plaintext.TruncateRunes(errText, 500)
	}); err != nil {
		log.Printf("publish: 任务 #%d 记状态推送 %s 失败：%v", sent.jobID, state, err)
	}
}

// DeadLetterRecent 7 天内放弃过的推送：monitoring 给 warning（不挡 ready，对方还有兜底回查）。
func DeadLetterRecent(cb Record, now time.Time) bool {
	if cb.State != DeadLetter {
		return false
	}
	at, err := time.Parse(time.RFC3339, cb.StateAt)
	return err != nil || now.Sub(at) <= publishStatusCallbackWarnFor
}
