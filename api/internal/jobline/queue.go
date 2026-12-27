// queue.go — 快讯、客户投稿这类「一条任务一步步往前走」的线共用的排队器：同一条任务同时只跑一份，
// 正在跑时又被叫就等这一步走完再看一眼；最多同时跑 n 条；到点重试用定时器，不轮询。

package jobline

import (
	"sync"
	"time"
)

// 主动唤醒与到期重试可以合并。重试改期时，主动唤醒仍然有效。
type jobWake struct {
	direct bool
	timer  *time.Timer
}

type jobRunner struct {
	step func(id int64) // 让这一条往前走，直到要等人、到头、或排了重试

	mu      sync.Mutex
	running map[int64]bool
	again   map[int64]jobWake
	timers  map[int64]*time.Timer
	slots   chan struct{}
	stopped bool
}

func newJobRunner(concurrent int, step func(id int64)) *jobRunner {
	return &jobRunner{step: step, running: map[int64]bool{}, again: map[int64]jobWake{},
		timers: map[int64]*time.Timer{}, slots: make(chan struct{}, concurrent)}
}

// kick 让这一条往前走；正在走就等它这一步走完再看一眼。
func (r *jobRunner) Kick(id int64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.kickLocked(id, nil)
}

func (r *jobRunner) kickLocked(id int64, timer *time.Timer) {
	if r.stopped {
		return
	}
	wake := r.again[id]
	if timer == nil {
		wake.direct = true
	} else {
		wake.timer = timer
	}
	if r.running[id] {
		r.again[id] = wake
		return
	}
	r.running[id] = true
	go func() {
		for {
			r.slots <- struct{}{}
			claimed := r.claim(id, wake)
			if claimed {
				r.step(id)
			}
			<-r.slots
			r.mu.Lock()
			next, ok := r.again[id]
			delete(r.again, id)
			// 失效定时没执行过这一步。停机前已受理的主动唤醒仍要执行一次。
			if ok && (!r.stopped || (!claimed && next.direct)) {
				wake = next
				r.mu.Unlock()
				continue
			}
			delete(r.running, id)
			r.mu.Unlock()
			return
		}
	}()
}

// 等当前步骤或并发名额期间可能又改了重试时间。拿到名额才认领仍有效的定时。
func (r *jobRunner) claim(id int64, wake jobWake) bool {
	if wake.timer == nil {
		return wake.direct
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.timers[id] != wake.timer {
		return wake.direct
	}
	delete(r.timers, id)
	return true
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
		defer r.mu.Unlock()
		// Stop 无法撤回已启动的回调。旧回调也不能覆盖正在等待的新版重试。
		if r.timers[id] == timer {
			r.kickLocked(id, timer)
		}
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
