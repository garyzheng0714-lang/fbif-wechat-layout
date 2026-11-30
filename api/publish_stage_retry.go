package main

import (
	"errors"
	"fmt"
	"log"
	"time"
)

// errPublishMirrorTransient 搬图里可能过一会儿就好的失败：转存上游不可达、微信图这一下没取到。
// 原文没有封面这类重试也没用的失败不带它，照旧当场落 failed。
var errPublishMirrorTransient = errors.New("图片转存暂时失败")

// errPublishRenderUnavailable 排版服务这一下没回成：连不上或回 5xx。排版服务读规则要回头问本服务，
// 本服务重启那半分钟它回 503（2026-11-30 中台改配置重启，#419 #420 落 failed 等人重试）。
var errPublishRenderUnavailable = errors.New("排版服务暂时不可用")

// publishTransientError 给原因打上「过一会儿再试」的记号，报出来的字照旧只有原因本身。
type publishTransientError struct {
	kind  error
	cause error
}

func (e publishTransientError) Error() string        { return e.cause.Error() }
func (e publishTransientError) Is(target error) bool { return target == e.kind }
func (e publishTransientError) Unwrap() error        { return e.cause }

func publishMirrorTransient(format string, args ...any) error {
	return publishTransientError{errPublishMirrorTransient, fmt.Errorf(format, args...)}
}

func publishRenderUnavailable(format string, args ...any) error {
	return publishTransientError{errPublishRenderUnavailable, fmt.Errorf(format, args...)}
}

// publishStageRetryDelays 搬图、排版这一下没成，第几次自动再试前等多久。微信图偶尔打不开很正常
// （2026-10-18 #296：3 张 mmbiz 图当场转存失败，事后重下都是 200），一次判死只会让任务挂着
// 等人。最长一次等 15 分钟，任务停在这一步不超过监控的 20 分钟「处理卡住」线；
// 五次都不行（约 46 分钟）才落 failed 交人。
var publishStageRetryDelays = []time.Duration{
	1 * time.Minute,
	5 * time.Minute,
	10 * time.Minute,
	15 * time.Minute,
	15 * time.Minute,
}

// publishStageRetryLabel 这一步的这次失败能不能过一会儿自己再试；能就回这一步的叫法。
func publishStageRetryLabel(stage string, err error) string {
	switch {
	case stage == publishStageMirroring && errors.Is(err, errPublishMirrorTransient):
		return "搬图"
	case stage == publishStageRendering && errors.Is(err, errPublishRenderUnavailable):
		return "排版"
	}
	return ""
}

// scheduleStageRetry 把这次失败记成「等会儿再试」，任务留在这一步；
// 返回 false 表示这次失败不该自己再试、次数用完或没装调度器，调用方照常落 failed。
func (p *publishPipeline) scheduleStageRetry(job publishJob, cause error) bool {
	label := publishStageRetryLabel(job.Stage, cause)
	if p.retryStageLater == nil || label == "" {
		return false
	}
	stage := job.Stage
	var delay time.Duration
	updated, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
		return current.Stage == stage && current.ContentVersion == job.ContentVersion &&
			current.PendingContentHash == "" && current.StageRetries < len(publishStageRetryDelays)
	}, func(j *publishJob) {
		delay = publishStageRetryDelays[j.StageRetries]
		j.StageRetries++
		j.Error = fmt.Sprintf("%s没成功，%s后自动再试（第 %d/%d 次）：%s",
			label, publishRetryDelayText(delay), j.StageRetries, len(publishStageRetryDelays), cause.Error())
	})
	if err != nil {
		log.Printf("publish: job %d 记录%s自动重试失败: %v", job.ID, label, err)
		return false
	}
	if !swapped {
		return false
	}
	log.Printf("publish: job %d %s失败，%s 后第 %d 次自动重试: %v", job.ID, label, delay, updated.StageRetries, cause)
	jobID, version, attempt := job.ID, updated.ContentVersion, updated.StageRetries
	p.retryStageLater(delay, func() {
		if publishWorkersPaused() {
			return
		}
		// 期间人工处理过、内容换过版本或已被别的 worker 续跑，就不再插手。
		current, err := p.store.byID(jobID)
		if err != nil || current.Stage != stage || current.ContentVersion != version || current.StageRetries != attempt {
			return
		}
		p.spawn(func() { p.runJob(jobID) })
	})
	return true
}

func publishRetryDelayText(d time.Duration) string {
	if d >= time.Minute && d%time.Minute == 0 {
		return fmt.Sprintf("%d 分钟", int(d/time.Minute))
	}
	return d.String()
}
