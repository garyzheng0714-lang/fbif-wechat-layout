// Package workerpool 发布流水线后台活的固定工人池：队列有上限，单个活 panic 不拖垮工人，关停可限时等。
package workerpool

import (
	"context"
	"fmt"
	"log"
	"runtime/debug"
	"sync"
	"sync/atomic"
)

// Pool 固定数量的工人从同一个有界队列取活。
type Pool struct {
	queue    chan func()
	stop     chan struct{}
	stopped  atomic.Bool
	stopOnce sync.Once
	workers  sync.WaitGroup
}

// New 起 workerCount 个工人（至少 1 个），队列至少和工人一样长。
func New(workerCount, queueCapacity int) *Pool {
	if workerCount < 1 {
		workerCount = 1
	}
	if queueCapacity < workerCount {
		queueCapacity = workerCount
	}
	pool := &Pool{
		queue: make(chan func(), queueCapacity),
		stop:  make(chan struct{}),
	}
	pool.workers.Add(workerCount)
	for index := 0; index < workerCount; index++ {
		go pool.run(index + 1)
	}
	return pool
}

// Submit 排一个活；队列满时等，已关停返回 false。
func (p *Pool) Submit(task func()) bool {
	if task == nil || p.stopped.Load() {
		return false
	}
	select {
	case p.queue <- task:
		return true
	case <-p.stop:
		return false
	}
}

func (p *Pool) run(workerID int) {
	defer p.workers.Done()
	for {
		select {
		case <-p.stop:
			return
		default:
		}
		select {
		case <-p.stop:
			return
		case task := <-p.queue:
			select {
			case <-p.stop:
				return
			default:
				p.runTask(workerID, task)
			}
		}
	}
}

func (p *Pool) runTask(workerID int, task func()) {
	defer func() {
		if recovered := recover(); recovered != nil {
			log.Printf("publish: worker %d recovered panic: %v\n%s", workerID, recovered, debug.Stack())
		}
	}()
	task()
}

// Shutdown 不再收新活、叫工人停下，等它们退出或 ctx 到期。
func (p *Pool) Shutdown(ctx context.Context) error {
	p.stopOnce.Do(func() {
		p.stopped.Store(true)
		close(p.stop)
	})
	done := make(chan struct{})
	go func() {
		p.workers.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return fmt.Errorf("worker pool shutdown: %w", ctx.Err())
	}
}
