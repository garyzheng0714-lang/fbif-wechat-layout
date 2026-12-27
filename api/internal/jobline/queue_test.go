package jobline

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestScheduleAtIgnoresReplacedCallback(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := make(chan int64, 3)
		r := newJobRunner(1, func(id int64) { calls <- id })
		defer r.Stop()

		// 旧定时已触发，Stop 不能撤回。先让改期完成，再放行旧回调。
		started, resume := make(chan struct{}), make(chan struct{})
		hold := func(d time.Duration, fire func()) *time.Timer {
			return time.AfterFunc(d, func() {
				close(started)
				<-resume
				fire()
			})
		}
		r.scheduleWithTimer(7, time.Now().Add(time.Second), hold)
		<-started
		r.ScheduleAt(7, time.Now().Add(time.Second))
		close(resume)
		synctest.Wait()
		if !r.Scheduled(7) || len(calls) != 0 {
			t.Fatalf("旧回调影响了新定时：scheduled=%v calls=%d", r.Scheduled(7), len(calls))
		}

		// 再改一次，第二个定时仍应能被取消。
		r.ScheduleAt(7, time.Now().Add(2*time.Second))
		time.Sleep(time.Second)
		synctest.Wait()
		if !r.Scheduled(7) || len(calls) != 0 {
			t.Fatalf("改期前提前唤醒：%d", len(calls))
		}
		time.Sleep(time.Second)
		synctest.Wait()
		if r.Scheduled(7) || len(calls) != 1 {
			t.Fatalf("只应在最后的时间唤醒一次：%d", len(calls))
		}
		if id := <-calls; id != 7 {
			t.Fatalf("唤醒的任务号不对：%d", id)
		}
	})
}

func TestScheduleAtReplacedWhileRunning(t *testing.T) {
	for _, tc := range []struct {
		name                  string
		kickBefore, kickAfter bool
	}{
		{name: "只收到旧定时"},
		{name: "主动唤醒在先", kickBefore: true},
		{name: "主动唤醒在后", kickAfter: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				started, resume := make(chan struct{}), make(chan struct{})
				calls := make(chan struct{}, 4)
				var r *jobRunner
				r = newJobRunner(1, func(id int64) {
					calls <- struct{}{}
					if len(calls) == 1 {
						close(started)
						<-resume
						// 当前步骤失败，另排一次重试。
						r.ScheduleAt(id, time.Now().Add(4*time.Second))
					}
				})
				defer r.Stop()
				r.ScheduleAt(7, time.Now().Add(time.Second))
				r.Kick(7)
				<-started
				if tc.kickBefore {
					r.Kick(7)
				}
				time.Sleep(time.Second)
				synctest.Wait()
				if tc.kickAfter {
					r.Kick(7)
				}
				close(resume)
				synctest.Wait()

				want := 1
				if tc.kickBefore || tc.kickAfter {
					want++
				}
				if !r.Scheduled(7) || len(calls) != want {
					t.Fatalf("改期应取消旧定时并保留主动唤醒，执行了 %d 次，预期 %d", len(calls), want)
				}
				time.Sleep(4 * time.Second)
				synctest.Wait()
				if r.Scheduled(7) || len(calls) != want+1 {
					t.Fatalf("新重试只应增加一次执行，执行了 %d 次", len(calls))
				}
			})
		})
	}
}

func TestScheduleAtReplacedWhileWaitingForSlot(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started, release := make(chan struct{}), make(chan struct{})
		calls := make(chan int64, 2)
		r := newJobRunner(1, func(id int64) {
			if id == 1 {
				close(started)
				<-release
				return
			}
			calls <- id
		})
		defer r.Stop()
		r.Kick(1)
		<-started
		r.ScheduleAt(7, time.Now().Add(time.Second))
		time.Sleep(time.Second)
		synctest.Wait()
		r.ScheduleAt(7, time.Now().Add(time.Second))
		close(release)
		synctest.Wait()
		if !r.Scheduled(7) || len(calls) != 0 {
			t.Fatal("等候执行时已改期，旧定时不应抢先执行")
		}
		time.Sleep(time.Second)
		synctest.Wait()
		if r.Scheduled(7) || len(calls) != 1 || <-calls != 7 {
			t.Fatal("只有新定时应唤醒任务一次")
		}
	})
}

func TestStopPreservesAcceptedKickBehindReplacedTimer(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started, release := make(chan struct{}), make(chan struct{})
		calls := make(chan int64, 4)
		r := newJobRunner(1, func(id int64) {
			if id == 1 {
				close(started)
				<-release
				return
			}
			calls <- id
		})
		r.Kick(1)
		<-started
		r.ScheduleAt(7, time.Now().Add(time.Second))
		time.Sleep(time.Second)
		synctest.Wait()
		waiting := r.Busy(7)
		r.ScheduleAt(7, time.Now().Add(4*time.Second))
		r.Kick(7)
		r.Stop()
		r.Kick(8)
		r.ScheduleAt(9, time.Now().Add(time.Second))
		close(release)
		time.Sleep(5 * time.Second)
		synctest.Wait()

		if !waiting || len(calls) != 1 || <-calls != 7 {
			t.Fatalf("停机前的主动唤醒应执行一次，停机后的请求应被拒绝，旧定时已入队=%v", waiting)
		}
		if r.Scheduled(7) || r.Scheduled(9) || r.Busy(7) {
			t.Fatal("停机后仍有定时或排队任务")
		}
	})
}

func TestStopDoesNotRepeatStartedStep(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started, release := make(chan struct{}), make(chan struct{})
		calls := make(chan struct{}, 2)
		r := newJobRunner(1, func(id int64) {
			calls <- struct{}{}
			if len(calls) == 1 {
				close(started)
				<-release
			}
		})
		r.Kick(7)
		<-started
		r.Kick(7)
		r.Stop()
		close(release)
		synctest.Wait()
		if len(calls) != 1 || r.Busy(7) {
			t.Fatal("停机后不应重跑已经开始的步骤")
		}
	})
}
