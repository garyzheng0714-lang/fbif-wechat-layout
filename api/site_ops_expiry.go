package main

import (
	"context"
	"log"
	"sync/atomic"
	"time"

	"fbif-wechat-layout/api/internal/jobline"
)

// 到期时间只由任务库里的首次审核时间决定。启动时先扫一遍，之后只等最近到期、新进待审或失败重试。
type reviewExpiry struct {
	reviewWorker
}

type reviewWorker struct {
	stop     context.CancelFunc
	failures atomic.Int64
	notify   func()
}

func (p *publishPipeline) startReviewExpiry() {
	if p.store == nil || publishWorkersPaused() {
		return
	}
	ctx, stop := context.WithCancel(context.Background())
	p.staleReviews.expiry.stop = stop
	go p.runReviewExpiry(ctx)
}

func (p *publishPipeline) runReviewExpiry(ctx context.Context) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for ctx.Err() == nil && !publishWorkersPaused() {
		// 这一轮会读到的变动合并处理。退避期间的新进稿不能绕过退避。
		select {
		case <-p.store.reviewReady:
		default:
		}
		next, err := p.expireReviews(ctx)
		if delay := p.staleReviews.expiry.record(err); delay > 0 {
			if !sleepCtx(ctx, delay) {
				return
			}
			continue
		}
		resetAt(timer, next, pipelineNow(p))
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		case <-p.store.reviewReady:
		}
	}
}

func (e *reviewExpiry) record(err error) time.Duration {
	return e.recordResult("正式站转载关卡", lineBackoff.reviewExpiry, err)
}

func (e *reviewWorker) recordResult(name string, backoff jobline.Backoff, err error) time.Duration {
	n := 0
	if err != nil {
		n = int(e.failures.Load()) + 1
	}
	prev := e.failures.Swap(int64(n))
	if (prev >= jobline.AlertAfterFailures) != (n >= jobline.AlertAfterFailures) && e.notify != nil {
		e.notify()
	}
	if err == nil {
		return 0
	}
	delay := backoff.After(n - 1)
	log.Printf("publish: %s第 %d 次失败，%s 后重试：%v", name, n, delay, err)
	return delay
}

func (p *publishPipeline) expireReviews(ctx context.Context) (time.Time, error) {
	now := pipelineNow(p)
	var next time.Time
	var due []staleReviewTask
	err := p.store.ReadWith(func(jobs []publishJob) error {
		for _, j := range jobs {
			at := j.reviewDeadline()
			switch {
			case at.IsZero():
				continue
			case !at.After(now):
				due = append(due, j.reviewCloseTask())
			case next.IsZero() || at.Before(next):
				next = at
			}
		}
		return nil
	})
	if err != nil || len(due) == 0 {
		return next, err
	}
	// 一批处理完重读一次，接住排队时换版或新到期的卡。
	return now, p.closeStaleReviews(ctx, due, true)
}
