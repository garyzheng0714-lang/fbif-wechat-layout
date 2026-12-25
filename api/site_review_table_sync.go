package main

import (
	"context"
	"errors"
	"log"
	"maps"
	"slices"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
)

// 任务库是审核决定的原件。每次启动核对一次，此后只在存盘内容有变化或上次同步失败时工作。
// 只在内存保留每篇的最新摘要，不让飞书网络请求占用审核、发稿或任务库的锁。
type reviewTableWorker struct {
	reviewWorker
	client *reviewTableClient
	wake   chan struct{}

	mu      sync.Mutex
	latest  map[string]reviewTableRow
	pending map[string]bool
}

func (w *reviewTableWorker) initQueue() {
	w.wake = make(chan struct{}, 1)
	w.latest = make(map[string]reviewTableRow)
	w.pending = make(map[string]bool)
}

func (p *publishPipeline) startReviewTable() {
	raw := foodTalksReviewTableSetting()
	if raw == "" || p.store == nil || publishWorkersPaused() || foodTalksExpectedTarget() != foodTalksMain.name {
		return
	}
	w := &p.reviewTable
	ctx, stop := context.WithCancel(context.Background())
	w.stop = stop
	w.initQueue()
	go w.run(ctx, func() error {
		app, secret := feishuReviewAppSetting()
		chat := foodTalksAutoOpsChatID()
		if app == "" || secret == "" || chat == "" {
			return errors.New("缺少审核应用或运营群配置")
		}
		client, err := newReviewTableClient(raw, feishu.NewClient(app, secret, 15*time.Second))
		if err != nil {
			return err
		}
		w.client = client
		return p.observeReviews(chat)
	})
}

func (p *publishPipeline) observeReviews(chat string) error {
	if err := p.store.ObserveUpdates(func(j publishJob) { p.reviewTable.note(j.reviewTableRow(chat)) }); err != nil {
		return errors.New("无法读取转载审核记录")
	}
	if p.flash != nil && p.flash.store != nil {
		if err := p.flash.store.ObserveUpdates(func(j flashJob) { p.reviewTable.note(j.reviewTableRow(chat)) }); err != nil {
			return errors.New("无法读取快讯审核记录")
		}
	}
	return nil
}

func (w *reviewTableWorker) note(row reviewTableRow) {
	if row.key == "" {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.latest[row.key] == row {
		return
	}
	w.latest[row.key], w.pending[row.key] = row, true
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *reviewTableWorker) run(ctx context.Context, start func() error) {
	for ctx.Err() == nil && !publishWorkersPaused() {
		var err error
		if start != nil {
			if err = start(); err == nil {
				start = nil
			}
		}
		if err == nil {
			select {
			case <-w.wake:
			default:
			}
			err = w.sync(ctx)
		}
		if ctx.Err() != nil {
			return
		}
		if delay := w.recordResult("审核记录表", lineBackoff.reviewTable, err); delay > 0 {
			if !sleepCtx(ctx, delay) {
				return
			}
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-w.wake:
		}
	}
}

func (w *reviewTableWorker) sync(ctx context.Context) error {
	w.mu.Lock()
	keys := slices.Collect(maps.Keys(w.pending))
	w.mu.Unlock()
	slices.Sort(keys)
	var first error
	var written int
	for batch := range slices.Chunk(keys, 20) {
		if ctx.Err() != nil || publishWorkersPaused() {
			return ctx.Err()
		}
		records, err := w.client.search(ctx, batch)
		if err != nil {
			return err // 整批读不全时不能猜哪篇要新建。
		}
		for _, key := range batch {
			if ctx.Err() != nil || publishWorkersPaused() {
				return ctx.Err()
			}
			w.mu.Lock()
			row := w.latest[key]
			w.mu.Unlock()
			changed, err := w.client.save(ctx, row, records[key])
			if err != nil {
				if first == nil {
					first = err
				}
				continue
			}
			if changed {
				written++
			}
			w.mu.Lock()
			// 写表期间编辑已经作了新决定，保留待办，下一轮仍查同一行。
			if w.latest[key] == row {
				delete(w.pending, key)
			}
			w.mu.Unlock()
		}
	}
	if len(keys) > 0 && first == nil {
		log.Printf("publish: 审核记录表核对 %d 篇，写入 %d 篇", len(keys), written)
	}
	return first
}
