// Package jobline 快讯、投稿这类「一条任务一步步往前走」的线：一条线一个任务库（store.go）、
// 排队和到点再叫（queue.go），以及怎么往前走（这里）：
//   - Recover 启动时没送达的状态补推，没做完的接着做，排了重试的到点再叫；
//   - Advance 一步一步走到要等人、到头或排了重试为止；一次最多走几步各线自己定，免得两步来回打转；
//   - Fail 这一步没成：按这条线的退避再试，过了期限或是自己重试没用的错，落 failed 等人看；
//   - Retry 人点重跑，从没成的那一步接着做；
//   - NeedsPerson 监控里要找人的篇数（lineNeedsPerson 的口径）。
//
// 各线只给自己的那几步和规矩（Rules）；退避的数字只在 api/line_backoff.go 的 lineBackoff 这一张表。
package jobline

import (
	"errors"
	"time"

	"fbif-wechat-layout/api/internal/plaintext"
)

type Backoff []time.Duration

// after 已经连着没成 failures 次（不算这一次）时，这一次以后隔多久再试；用完了一直用最后一档。
func (b Backoff) After(failures int) time.Duration { return b[min(max(failures, 0), len(b)-1)] }

// lineStageFailed 两条线「落了失败、等人看」都叫 failed。
const lineStageFailed = "failed"

// View 推进要看的那几项。
type View struct {
	ID        int64
	Stage     string
	Failures  int
	RetryAt   string
	UpdatedAt string
	Terminal  bool
}

// Failure 这一次没成，记到任务上；retryAt 空就是交给人了。
type Failure struct {
	Stage, Err, RetryAt string
	At                  time.Time
}

const (
	// AlertAfterFailures 自己重试连着失败几次就找人（2026-12-03 用户定 3 次，不等 24 小时放弃）。
	AlertAfterFailures = 3
	// lineFailedAlertWindow 落了失败、等人看的，挂在告警里多久。
	lineFailedAlertWindow = 7 * 24 * time.Hour
)

// lineNeedsPerson 快讯、投稿「要找人」的同一个口径：落了失败等人看的（7 天内），加上还在自己重试、
// 已经连着失败 3 次的。告警里多出这一类，叫醒看门狗发卡片，只在变坏那一刻叫一次（publish_monitor_wake.go）。
func lineNeedsPerson(failed, done bool, failures int, updatedAt string, now time.Time) bool {
	if failed {
		updated, err := time.Parse(time.RFC3339, updatedAt)
		return err == nil && updated.After(now.Add(-lineFailedAlertWindow))
	}
	return !done && failures >= AlertAfterFailures
}

type Resume uint8

const (
	Skip      Resume = iota // 不动
	KickNow                 // 马上叫，不看排的重试时间
	ResumeJob               // 接着做；排了重试的到点再叫
)

type Rules[J any] struct {
	MaxSteps    int
	Backoff     Backoff
	GiveUpAfter time.Duration
	GiveUpFrom  func(job J, now time.Time) time.Time // 期限从哪一刻算起，各线不同
	NeedsPerson error                                // 自己重试没用、直接交给人的错
	View        func(J) View
	Load        func(id int64) (J, error)
	Resume      func(J) Resume
	Steps       func() func(J) (more bool, err error) // 每次 advance 拿一个新的，走一步；more=false 停下
	FailedStage func(stage string) string             // 记成哪一步没成（nil 就是当前这一步）
	Failed      func(j *J, f Failure)
	GaveUp      func(J)    // 落了 failed 以后（卡片换成失败的样子）
	Restart     func(j *J) // 人点重跑：回到没成的那一步
	NotFailed   func(J) string
	Logf        func(format string, args ...any)
}

type Runner[J any] struct {
	*jobRunner
	jobs  *Store[J]
	clock func() time.Time
	rules Rules[J]
}

func NewRunner[J any](concurrent int, jobs *Store[J], clock func() time.Time, rules Rules[J]) *Runner[J] {
	r := &Runner[J]{jobs: jobs, clock: clock, rules: rules}
	r.jobRunner = newJobRunner(concurrent, r.Advance)
	return r
}

// recover 启动时接着做没做完的，没送达的状态补推。
func (r *Runner[J]) Recover() {
	r.jobs.requeueStatusCallbacks()
	r.jobs.Callbacks.StartSending()
	jobs, err := r.jobs.List()
	if err != nil {
		r.rules.Logf("WARN 读%s失败：%v", r.jobs.Line.What, err)
		return
	}
	for _, j := range jobs {
		if r.jobs.readOnly(j) {
			continue
		}
		v := r.rules.View(j)
		switch r.rules.Resume(j) {
		case Skip:
			continue
		case ResumeJob:
			if at, err := time.Parse(time.RFC3339, v.RetryAt); err == nil && at.After(r.clock()) {
				r.ScheduleAt(v.ID, at)
				continue
			}
		}
		r.Kick(v.ID)
	}
}

// advance 一步一步走，直到要等人、到头、或排了重试。
func (r *Runner[J]) Advance(id int64) {
	step := r.rules.Steps()
	for range r.rules.MaxSteps {
		job, err := r.rules.Load(id)
		if err != nil {
			r.rules.Logf("WARN #%d %v", id, err)
			return
		}
		more, err := step(job)
		if err != nil {
			r.Fail(job, err)
			return
		}
		if !more {
			return
		}
	}
}

// fail 这一步没成：没到期限就按退避排下一次，到了或是自己重试没用的错就落 failed。
func (r *Runner[J]) Fail(job J, cause error) {
	v := r.rules.View(job)
	stage := v.Stage
	if r.rules.FailedStage != nil {
		stage = r.rules.FailedStage(stage)
	}
	now := r.clock()
	giveUp := errors.Is(cause, r.rules.NeedsPerson) || now.Sub(r.rules.GiveUpFrom(job, now)) >= r.rules.GiveUpAfter
	retryAt := now.Add(r.rules.Backoff.After(v.Failures))
	f := Failure{Stage: stage, Err: plaintext.TruncateRunes(cause.Error(), 500), At: now}
	if !giveUp {
		f.RetryAt = retryAt.UTC().Format(time.RFC3339)
	}
	updated, err := r.jobs.Update(v.ID, func(j *J) { r.rules.Failed(j, f) })
	if err != nil {
		r.rules.Logf("WARN #%d 记失败也没记上：%v（原因：%v）", v.ID, err, cause)
		return
	}
	r.rules.Logf("#%d %s 没成（第 %d 次）：%v", v.ID, stage, r.rules.View(updated).Failures, cause)
	if giveUp {
		r.rules.GaveUp(updated)
		return
	}
	r.ScheduleAt(v.ID, retryAt)
}

// retry 人点重跑：只有落了失败的能重跑。
func (r *Runner[J]) Retry(id int64) (J, error) {
	return r.RetryIf(id, func(J) error { return nil })
}

// RetryIf 同 Retry，另加一道核对，和改状态在同一把锁里做；没过就原样不动，把原因交回去。
func (r *Runner[J]) RetryIf(id int64, check func(J) error) (J, error) {
	var refused error
	updated, swapped, err := r.jobs.UpdateIf(id, func(j J) bool {
		if r.rules.View(j).Stage != lineStageFailed {
			refused = errors.New(r.rules.NotFailed(j))
		} else {
			refused = check(j)
		}
		return refused == nil
	}, r.rules.Restart)
	if err != nil {
		var zero J
		return zero, err
	}
	if !swapped {
		return updated, refused
	}
	r.Kick(id)
	return updated, nil
}

// needsPerson 要找人的篇数和这一刻的全部任务；读不出任务库算一篇。
func (r *Runner[J]) NeedsPerson(now time.Time) (int, []J) {
	jobs, err := r.jobs.List()
	if err != nil {
		return 1, nil
	}
	n := 0
	for _, j := range jobs {
		if r.jobs.readOnly(j) {
			continue
		}
		v := r.rules.View(j)
		if lineNeedsPerson(v.Stage == lineStageFailed, v.Terminal, v.Failures, v.UpdatedAt, now) {
			n++
		}
	}
	return n, jobs
}
