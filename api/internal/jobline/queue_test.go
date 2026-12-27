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
