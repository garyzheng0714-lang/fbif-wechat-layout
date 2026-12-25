package main

import (
	"context"
	"slices"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

// 只共享按稿件内容确定的只读模型调用。保存、审批、发卡始终由各自的请求负责。
// entries 和等待人数受 articleChecker.mu 保护，结果在关闭 ready 之后只读。
type reviewCalls[T any] map[string]*reviewCall[T]

type reviewCall[T any] struct {
	ready    chan struct{}
	value    T
	err      error
	finished time.Time
	waiters  int
	abandon  *time.Timer
	cancel   context.CancelFunc
}

func (q *reviewCalls[T]) cached(c *articleChecker, key string) (T, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	r := (*q)[key]
	if r == nil || r.finished.IsZero() || c.now().Sub(r.finished) >= articleCheckKeep {
		var zero T
		return zero, false
	}
	return r.value, true
}

func (q *reviewCalls[T]) get(ctx context.Context, c *articleChecker, key string, work func(context.Context) (T, error), keep func(T) bool) (T, error) {
	var zero T
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	c.mu.Lock()
	if *q == nil {
		*q = make(reviewCalls[T])
	}
	now := c.now()
	var oldest string
	for k, r := range *q {
		if r.finished.IsZero() {
			continue
		}
		if now.Sub(r.finished) >= articleCheckKeep {
			delete(*q, k)
			continue
		}
		if oldest == "" || r.finished.Before((*q)[oldest].finished) {
			oldest = k
		}
	}
	r := (*q)[key]
	if r == nil {
		if len(*q) >= articleCheckMaxJobs {
			if oldest == "" {
				c.mu.Unlock()
				return zero, errArticleCheckTooFrequent
			}
			delete(*q, oldest)
		}
		run, cancel := context.WithTimeout(context.Background(), aiCallMaxDuration)
		r = &reviewCall[T]{ready: make(chan struct{}), cancel: cancel}
		(*q)[key] = r
		go func() {
			defer cancel()
			value, err := work(run)
			c.mu.Lock()
			defer c.mu.Unlock()
			r.value, r.err, r.finished = value, err, c.now()
			if r.abandon != nil {
				r.abandon.Stop()
				r.abandon = nil
			}
			if (*q)[key] == r && (err != nil || keep != nil && !keep(value)) {
				delete(*q, key)
			}
			close(r.ready)
		}()
	}
	if !r.finished.IsZero() {
		c.mu.Unlock()
		return r.value, r.err
	}
	if r.abandon != nil {
		r.abandon.Stop()
		r.abandon = nil
	}
	r.waiters++
	c.mu.Unlock()
	select {
	case <-r.ready:
		return r.value, r.err
	case <-ctx.Done():
		q.leave(c, key, r)
		return zero, ctx.Err()
	}
}

// 最后一人离开后只保留一个长等候周期。重开可接续，确实离开则停止消耗。
// 定时器即使已排队，也不能误取消重开后新一轮的等候。
func (q *reviewCalls[T]) leave(c *articleChecker, key string, r *reviewCall[T]) {
	c.mu.Lock()
	defer c.mu.Unlock()
	r.waiters--
	if r.waiters != 0 || !r.finished.IsZero() || (*q)[key] != r {
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(articleCheckWait, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if r.abandon == timer && r.waiters == 0 && r.finished.IsZero() && (*q)[key] == r {
			delete(*q, key)
			r.cancel()
		}
	})
	r.abandon = timer
}

func (c *articleChecker) sharedRisk(ctx context.Context, key string, assess func(context.Context) (riskcheck.Assessment, error)) (riskcheck.Assessment, error) {
	if c == nil {
		return assess(ctx)
	}
	a, err := c.risks.get(ctx, c, key, assess, func(a riskcheck.Assessment) bool {
		return riskcheck.LevelKnown(a.Level) && !riskcheck.HasSystemFailure(a.Items)
	})
	a.Items = slices.Clone(a.Items)
	return a, err
}
