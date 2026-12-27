// queue.go — 快讯、客户投稿这类「一条任务一步步往前走」的线共用的排队器：同一条任务同时只跑一份，
// 正在跑时又被叫就等这一步走完再看一眼；最多同时跑 n 条；到点重试用定时器，不轮询。

package jobline

import (
	"sync"
	"time"
)

type jobRunner struct {
	step func(id int64) // 让这一条往前走，直到要等人、到头、或排了重试

	mu      sync.Mutex
	running map[int64]bool
	again   map[int64]bool
	timers  map[int64]*time.Timer
	slots   chan struct{}
	stopped bool
}

func newJobRunner(concurrent int, step func(id int64)) *jobRunner {
	return &jobRunner{step: step, running: map[int64]bool{}, again: map[int64]bool{},
		timers: map[int64]*time.Timer{}, slots: make(chan struct{}, concurrent)}
}

// kick 让这一条往前走；正在走就等它这一步走完再看一眼。
func (r *jobRunner) Kick(id int64) {
	r.mu.Lock()
	if r.stopped {
		r.mu.Unlock()
		return
	}
	if r.running[id] {
		r.again[id] = true
		r.mu.Unlock()
		return
	}
	r.running[id] = true
	r.mu.Unlock()
	go func() {
		for {
			r.slots <- struct{}{}
			r.step(id)
			<-r.slots
			r.mu.Lock()
			if r.again[id] && !r.stopped {
				delete(r.again, id)
				r.mu.Unlock()
				continue
			}
			delete(r.running, id)
			r.mu.Unlock()
			return
		}
	}()
}

// scheduleAt 到点再叫一次；同一条只留最新的一个定时。
func (r *jobRunner) ScheduleAt(id int64, at time.Time) {
	r.scheduleWithTimer(id, at, time.AfterFunc)
}

func (r *jobRunner) scheduleWithTimer(id int64, at time.Time, afterFunc func(time.Duration, func()) *time.Timer) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped {
		return
	}
	if t := r.timers[id]; t != nil {
		t.Stop()
	}
	var timer *time.Timer
	timer = afterFunc(time.Until(at), func() {
		r.mu.Lock()
		// Stop 无法撤回已经启动的回调。改期后，旧回调不能删除新定时或唤醒任务。
		if r.timers[id] != timer {
			r.mu.Unlock()
			return
		}
		delete(r.timers, id)
		r.mu.Unlock()
		r.Kick(id)
	})
	r.timers[id] = timer
}

func (r *jobRunner) Stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.stopped = true
	for id, t := range r.timers {
		t.Stop()
		delete(r.timers, id)
	}
}

// busy 这一条正在跑（测试等它停下用）。
func (r *jobRunner) Busy(id int64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.running[id]
}

// scheduled 这一条排了到点再叫（测试看有没有排重试用）。
func (r *jobRunner) Scheduled(id int64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.timers[id] != nil
}
