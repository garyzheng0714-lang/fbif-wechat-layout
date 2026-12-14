package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"time"
)

// 每次只等下一个北京时间或失败重试时间。缺少时刻就是停用，不设系统 cron。
func spotcheckTimes(raw string) []int {
	if raw == "" {
		return nil
	}
	var times []int
	for _, part := range strings.Split(raw, ",") {
		t, err := time.Parse("15:04", part)
		if err != nil || t.Format("15:04") != part {
			return nil
		}
		times = append(times, t.Hour()*60+t.Minute())
	}
	slices.Sort(times)
	if len(times) != 2 || times[0] == times[1] {
		return nil
	}
	return times
}

func spotcheckBounds(now time.Time, times []int) (time.Time, time.Time) {
	local := now.In(beijing)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, beijing)
	prev := day.AddDate(0, 0, -1).Add(time.Duration(times[len(times)-1]) * time.Minute)
	for _, m := range times {
		at := day.Add(time.Duration(m) * time.Minute)
		if at.After(now) {
			return prev, at
		}
		prev = at
	}
	return prev, day.AddDate(0, 0, 1).Add(time.Duration(times[0]) * time.Minute)
}

type spotcheckItem struct {
	Line    string `json:"line"`
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	Link    string `json:"link"`
	Version string `json:"version,omitempty"`
}

func (i spotcheckItem) key() string { return fmt.Sprintf("%s:%d", i.Line, i.ID) }

type spotcheckBatch struct {
	Slot  time.Time       `json:"slot"`
	Items []spotcheckItem `json:"items"`
}
type spotcheckLedger struct {
	Through  time.Time         `json:"through"`
	Sent     map[string]string `json:"sent"`
	Pending  *spotcheckBatch   `json:"pending,omitempty"`
	Failures int               `json:"failures"`
	RetryAt  time.Time         `json:"retry_at"`
}

type spotcheckWorker struct {
	times    []int
	path     string
	collect  func(time.Time, map[string]string) ([]spotcheckItem, error)
	send     func(context.Context, string, string) (string, error)
	notify   func()
	failures atomic.Int64
}

func newSpotcheckWorker(p *publishPipeline) *spotcheckWorker {
	raw := os.Getenv("FOODTALKS_SPOTCHECK_TIMES")
	times := spotcheckTimes(raw)
	if len(times) == 0 {
		if raw != "" {
			log.Printf("spotcheck: 抽查时刻格式错误，暂停发送")
		}
		return nil
	}
	w := &spotcheckWorker{times: times, path: filepath.Join(filepath.Dir(p.store.path), "foodtalks-spotchecks.json"), collect: p.spotcheckItems, send: p.sendSpotcheck}
	if state, err := w.read(); err == nil {
		w.failures.Store(int64(state.Failures))
	}
	log.Printf("spotcheck: 抽查清单按北京时间 %s 执行", raw)
	return w
}
func (w *spotcheckWorker) read() (spotcheckLedger, error) {
	state := spotcheckLedger{Sent: make(map[string]string)}
	data, err := os.ReadFile(w.path)
	if os.IsNotExist(err) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	if err = json.Unmarshal(data, &state); err != nil || state.Sent == nil {
		return state, errors.New("抽查清单的发送记录读不懂")
	}
	return state, nil
}
func (w *spotcheckWorker) save(state spotcheckLedger) error {
	return writeDurableJSON(w.path, ".spotcheck-*.tmp", state)
}
func (p *publishPipeline) spotcheckItems(slot time.Time, sent map[string]string) ([]spotcheckItem, error) {
	var items []spotcheckItem
	add := func(r opsRecord, i spotcheckItem) error {
		if !r.AutoPublished || sent[i.key()] != "" {
			return nil
		}
		at, err := time.Parse(time.RFC3339, r.AutoPublishedAt)
		if err != nil || reviewCardSafeURL(i.Link) == "" || i.Title == "" {
			return fmt.Errorf("自动发布记录不完整 %s", i.key())
		}
		if !at.After(slot) {
			items = append(items, i)
		}
		return nil
	}
	if p.flash != nil {
		jobs, err := p.flash.store.list()
		if err != nil {
			return nil, err
		}
		for _, j := range jobs {
			title := ""
			if j.Draft != nil {
				title = j.Draft.Title
			}
			if err = add(j.opsRecord, spotcheckItem{Line: opsFlash, ID: j.ID, Title: title, Link: j.FlashURL, Version: flashFeedbackVersion(j)}); err != nil {
				return nil, err
			}
		}
	}
	jobs, err := p.store.all()
	if err != nil {
		return nil, err
	}
	for _, j := range jobs {
		if publishJobIsAutoReprint(j) {
			if err = add(j.opsRecord, spotcheckItem{Line: opsReprint, ID: j.ID, Title: j.Title, Link: j.ArticleURL, Version: reprintFeedbackVersion(j)}); err != nil {
				return nil, err
			}
		}
	}
	return items, nil
}

// 哈希排序可复算，重试和重启不会换样本。两条线分开向上取整。
func (b spotcheckBatch) card() string {
	var sections []any
	var anchor spotcheckItem
	for _, line := range []string{opsFlash, opsReprint} {
		label, divisor := "快讯", 5
		if line == opsReprint {
			label, divisor = "新闻", 10
		}
		var group []spotcheckItem
		for _, i := range b.Items {
			if i.Line == line {
				group = append(group, i)
			}
		}
		if len(group) == 0 {
			continue
		}
		rank := func(i spotcheckItem) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(i.key()))) }
		slices.SortFunc(group, func(a, c spotcheckItem) int { return strings.Compare(rank(a), rank(c)) })
		count := (len(group) + divisor - 1) / divisor
		lines := []string{fmt.Sprintf("**%s %d 条，通读 %d 条**", label, len(group), count)}
		for n, i := range group {
			if anchor.Version == "" && i.ID > 0 && strings.TrimSpace(i.Version) != "" {
				anchor = i
				anchor.Version = strings.TrimSpace(i.Version)
			}
			prefix := ""
			if n < count {
				prefix = "**通读** "
			}
			lines = append(lines, prefix+"["+reviewCardSafeText(i.Title, 200)+"]("+reviewCardSafeURL(i.Link)+")")
		}
		sections = append(sections, map[string]any{"tag": "markdown", "content": strings.Join(lines, "\n")})
	}
	sections = append(sections, map[string]any{"tag": "markdown", "content": "新闻标题请全部过一遍。发现严重事实错误请立即更正并反馈，需要下线请在原卡选原因。"})
	if anchor.Version != "" {
		sections = append(sections, siteFeedbackMissedElements(anchor.Line, anchor.ID, anchor.Version)...)
	}
	data, _ := json.Marshal(map[string]any{"schema": "2.0", "header": map[string]any{"title": feishuPlainText("FoodTalks 自动发布抽查清单 · " + b.Slot.In(beijing).Format("01-02 15:04")), "template": "wathet"}, "body": map[string]any{"elements": sections}})
	return string(data)
}
func (p *publishPipeline) sendSpotcheck(ctx context.Context, uuid, content string) (string, error) {
	chat := foodTalksAutoOpsChatID()
	if chat == "" || p.deliverySettings == nil {
		return "", errors.New("未配置网站自动运营群或审核应用")
	}
	settings, apps, err := p.deliverySettings.resolve()
	if err != nil {
		return "", err
	}
	n, err := p.configuredReviewNotifier(settings, apps, chat)
	if err != nil {
		return "", err
	}
	return n.sendMessageWithUUID(ctx, "interactive", content, uuid)
}

func (w *spotcheckWorker) start() {
	if w == nil || publishWorkersPaused() {
		return
	}
	go func() {
		for {
			next := w.run(time.Now())
			timer := time.NewTimer(time.Until(next))
			<-timer.C
		}
	}()
}

func (w *spotcheckWorker) setFailures(n int) {
	prev := w.failures.Swap(int64(n))
	if (prev >= lineAlertAfterFailures) != (n >= lineAlertAfterFailures) && w.notify != nil {
		w.notify()
	}
}
func (w *spotcheckWorker) run(now time.Time) time.Time {
	slot, next := spotcheckBounds(now, w.times)
	if publishWorkersPaused() {
		return next
	}
	state, err := w.read()
	if err != nil {
		return w.failed(now, nil, err)
	}
	if state.RetryAt.After(now) {
		return state.RetryAt
	}
	if state.Pending == nil {
		if !state.Through.Before(slot) {
			return next
		}
		items, err := w.collect(slot, state.Sent)
		if err != nil {
			return w.failed(now, &state, err)
		}
		if len(items) == 0 {
			state.Through = slot
			state.Failures = 0
			state.RetryAt = time.Time{}
			if err = w.save(state); err != nil {
				return w.failed(now, nil, err)
			}
			w.setFailures(0)
			return next
		}
		state.Pending = &spotcheckBatch{Slot: slot, Items: items}
		if err = w.save(state); err != nil {
			return w.failed(now, nil, err)
		}
	}
	// 发送前已固化同一批标题、链接与时刻。用固定 uuid 消除飞书已收但应答丢失的短期重发。
	b := state.Pending
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	id, err := w.send(ctx, fmt.Sprintf("foodtalks-spot-%d", b.Slot.Unix()), b.card())
	if err == nil && id == "" {
		err = errors.New("飞书未返回清单消息编号")
	}
	if err != nil {
		return w.failed(now, &state, err)
	}
	for _, i := range b.Items {
		state.Sent[i.key()] = id
	}
	state.Pending = nil
	state.Through = b.Slot
	state.Failures = 0
	state.RetryAt = time.Time{}
	if err = w.save(state); err != nil {
		return w.failed(now, nil, err)
	}
	w.setFailures(0)
	if state.Through.Before(slot) {
		return now
	}
	return next
}

func (w *spotcheckWorker) failed(now time.Time, state *spotcheckLedger, err error) time.Time {
	n := int(w.failures.Load()) + 1
	delays := []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}
	retry := now.Add(delays[min(n, len(delays))-1])
	log.Printf("spotcheck: 抽查清单第 %d 次失败，%s 重试，%v", n, retry.In(beijing).Format("15:04"), err)
	if state != nil {
		state.Failures, state.RetryAt = n, retry
		if err := w.save(*state); err != nil {
			log.Printf("spotcheck: 保存抽查清单重试状态失败 %v", err)
		}
	}
	w.setFailures(n)
	return retry
}
