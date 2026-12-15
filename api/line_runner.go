package main

// line_runner.go — 快讯、投稿这类线怎么往前走（排队、到点再叫在 job_runner.go）：
//   - recover 启动时没送达的状态补推，没做完的接着做，排了重试的到点再叫；
//   - advance 一步一步走到要等人、到头或排了重试为止；一次最多走几步各线自己定，免得两步来回打转；
//   - fail 这一步没成：按这条线的退避再试，过了期限或是自己重试没用的错，落 failed 等人看；
//   - retry 人点重跑，从没成的那一步接着做；
//   - needsPerson 监控里要找人的篇数（lineNeedsPerson 的口径）。
// 各线只给自己的那几步和规矩（lineRules）；退避的数字只在 lineBackoff 这一张表。

import (
	"errors"
	"time"
)

type backoff []time.Duration

// after 已经连着没成 failures 次（不算这一次）时，这一次以后隔多久再试；用完了一直用最后一档。
func (b backoff) after(failures int) time.Duration { return b[min(max(failures, 0), len(b)-1)] }

// lineBackoff 各线没成以后隔多久再试，一行一条线。
var lineBackoff = struct{ flash, contrib, spotcheck, homeBanner backoff }{
	flash:      backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute},
	contrib:    backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute},
	spotcheck:  backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}, // 自动发布抽查清单没生成成
	homeBanner: backoff{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}, // 首页轮播图没建成
}

// lineStageFailed 两条线「落了失败、等人看」都叫 failed。
const lineStageFailed = "failed"

// lineJobView 推进要看的那几项。
type lineJobView struct {
	id        int64
	stage     string
	failures  int
	retryAt   string
	updatedAt string
	terminal  bool
}

// lineFailure 这一次没成，记到任务上；retryAt 空就是交给人了。
type lineFailure struct {
	stage, err, retryAt string
	at                  time.Time
}

type lineResume uint8

const (
	lineSkip      lineResume = iota // 不动
	lineKickNow                     // 马上叫，不看排的重试时间
	lineResumeJob                   // 接着做；排了重试的到点再叫
)

type lineRules[J any] struct {
	maxSteps    int
	backoff     backoff
	giveUpAfter time.Duration
	giveUpFrom  func(job J, now time.Time) time.Time // 期限从哪一刻算起，各线不同
	needsPerson error                                // 自己重试没用、直接交给人的错
	view        func(J) lineJobView
	load        func(id int64) (J, error)
	resume      func(J) lineResume
	steps       func() func(J) (more bool, err error) // 每次 advance 拿一个新的，走一步；more=false 停下
	failedStage func(stage string) string             // 记成哪一步没成（nil 就是当前这一步）
	failed      func(j *J, f lineFailure)
	gaveUp      func(J)    // 落了 failed 以后（卡片换成失败的样子）
	restart     func(j *J) // 人点重跑：回到没成的那一步
	notFailed   func(J) string
	logf        func(format string, args ...any)
}

type lineRunner[J any] struct {
	*jobRunner
	jobs  *lineStore[J]
	clock func() time.Time
	rules lineRules[J]
}

func newLineRunner[J any](concurrent int, jobs *lineStore[J], clock func() time.Time, rules lineRules[J]) *lineRunner[J] {
	r := &lineRunner[J]{jobs: jobs, clock: clock, rules: rules}
	r.jobRunner = newJobRunner(concurrent, r.advance)
	return r
}

// recover 启动时接着做没做完的，没送达的状态补推。
func (r *lineRunner[J]) recover() {
	r.jobs.requeueStatusCallbacks()
	r.jobs.callbacks.startSending()
	jobs, err := r.jobs.list()
	if err != nil {
		r.rules.logf("WARN 读%s失败：%v", r.jobs.line.what, err)
		return
	}
	for _, j := range jobs {
		v := r.rules.view(j)
		switch r.rules.resume(j) {
		case lineSkip:
			continue
		case lineResumeJob:
			if at, err := time.Parse(time.RFC3339, v.retryAt); err == nil && at.After(r.clock()) {
				r.scheduleAt(v.id, at)
				continue
			}
		}
		r.kick(v.id)
	}
}

// advance 一步一步走，直到要等人、到头、或排了重试。
func (r *lineRunner[J]) advance(id int64) {
	step := r.rules.steps()
	for range r.rules.maxSteps {
		job, err := r.rules.load(id)
		if err != nil {
			r.rules.logf("WARN #%d %v", id, err)
			return
		}
		more, err := step(job)
		if err != nil {
			r.fail(job, err)
			return
		}
		if !more {
			return
		}
	}
}

// fail 这一步没成：没到期限就按退避排下一次，到了或是自己重试没用的错就落 failed。
func (r *lineRunner[J]) fail(job J, cause error) {
	v := r.rules.view(job)
	stage := v.stage
	if r.rules.failedStage != nil {
		stage = r.rules.failedStage(stage)
	}
	now := r.clock()
	giveUp := errors.Is(cause, r.rules.needsPerson) || now.Sub(r.rules.giveUpFrom(job, now)) >= r.rules.giveUpAfter
	retryAt := now.Add(r.rules.backoff.after(v.failures))
	f := lineFailure{stage: stage, err: truncateRunes(cause.Error(), 500), at: now}
	if !giveUp {
		f.retryAt = retryAt.UTC().Format(time.RFC3339)
	}
	updated, err := r.jobs.update(v.id, func(j *J) { r.rules.failed(j, f) })
	if err != nil {
		r.rules.logf("WARN #%d 记失败也没记上：%v（原因：%v）", v.id, err, cause)
		return
	}
	r.rules.logf("#%d %s 没成（第 %d 次）：%v", v.id, stage, r.rules.view(updated).failures, cause)
	if giveUp {
		r.rules.gaveUp(updated)
		return
	}
	r.scheduleAt(v.id, retryAt)
}

// retry 人点重跑：只有落了失败的能重跑。
func (r *lineRunner[J]) retry(id int64) (J, error) {
	updated, swapped, err := r.jobs.updateIf(id, func(j J) bool { return r.rules.view(j).stage == lineStageFailed }, r.rules.restart)
	if err != nil {
		var zero J
		return zero, err
	}
	if !swapped {
		return updated, errors.New(r.rules.notFailed(updated))
	}
	r.kick(id)
	return updated, nil
}

// needsPerson 要找人的篇数和这一刻的全部任务；读不出任务库算一篇。
func (r *lineRunner[J]) needsPerson(now time.Time) (int, []J) {
	jobs, err := r.jobs.list()
	if err != nil {
		return 1, nil
	}
	n := 0
	for _, j := range jobs {
		v := r.rules.view(j)
		if lineNeedsPerson(v.stage == lineStageFailed, v.terminal, v.failures, v.updatedAt, now) {
			n++
		}
	}
	return n, jobs
}
