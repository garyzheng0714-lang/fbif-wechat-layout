package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
)

// 只在查重、回读草稿的只读调用处标记。重复命中、审核不通过和写入结果不确定均不带这个标记。
var errPublishCheckUnavailable = errors.New("发布前核对暂时不可用")

func publishCheckUnavailable(format string, cause error) error {
	return publishTransientError{errPublishCheckUnavailable, fmt.Errorf(format, cause)}
}

// 定时器只保留版本和审批标识，不把整篇正文、图片和审核卡留在内存里。
type publicizeAttempt struct {
	id, newsID, version                                   int64
	site, target, approval, reviewedAt, reviewer, retryAt string
	tries                                                 int
}

func (j publishJob) publicizeAttempt() publicizeAttempt {
	return publicizeAttempt{
		id: j.ID, newsID: j.FoodTalksNewsID, version: j.ContentVersion,
		site: j.FoodTalksSite, target: j.StagingTarget, approval: j.ApprovedRiskVersion,
		reviewedAt: j.ReviewedAt, reviewer: j.ReviewedBy, retryAt: j.CheckRetryAt, tries: j.StageRetries,
	}
}

// clearPublicizeRetries 离开 publicizing 就清掉发布前核对的重试次数和时刻，下次再进来从头算。
func clearPublicizeRetries(j *publishJob, was publishJob) {
	if was.Stage == publishStagePublicizing && j.Stage != was.Stage {
		j.StageRetries, j.CheckRetryAt = 0, ""
	}
}

func (a publicizeAttempt) matches(current publishJob) bool {
	return current.Stage == publishStagePublicizing && current.PublicizeIntentKey == "" && a == current.publicizeAttempt()
}

func (p *publishPipeline) checkRecoveryAllowed(job publishJob) bool {
	if job.ReviewedBy == publishAutoPublishActor {
		return !job.reviewedInOpsChat() && job.systemMayApprove() &&
			p.autoPublishEnabled() && withinAutoPublishAge(job.CreatedAt, pipelineNow(p))
	}
	// 人审的时效从本人点通过开始，不能因为多试了几次而一直延期。
	return withinAutoPublishAge(job.ReviewedAt, pipelineNow(p))
}

func (p *publishPipeline) schedulePublishCheck(job publishJob, cause error) bool {
	if p.retryStageLater == nil || !errors.Is(cause, errPublishCheckUnavailable) ||
		foodTalksRejectedBeforeWrite(cause) || job.PublicizeIntentKey != "" || !validPersistedPublishApproval(job) ||
		!p.checkRecoveryAllowed(job) || publishWorkersPaused() {
		return false
	}
	delay := publishStageRetryDelays[min(job.StageRetries, len(publishStageRetryDelays)-1)]
	at := pipelineNow(p).Add(delay).UTC().Format(time.RFC3339Nano)
	waiting, swapped, err := p.store.UpdateIf(job.ID, func(cur publishJob) bool {
		return job.publicizeAttempt().matches(cur) && validPersistedPublishApproval(cur) && publishStagingTargetMismatch(cur) == nil
	}, func(cur *publishJob) {
		cur.StageRetries++
		cur.CheckRetryAt = at
		cur.Error = fmt.Sprintf("发布前核对没完成，%s后自动再试（第 %d 次）：%s", publishRetryDelayText(delay), cur.StageRetries, plaintext.TruncateRunes(cause.Error(), 320))
	})
	if err != nil {
		log.Printf("publish: job %d 保存查重重试失败: %v", job.ID, err)
		return false
	}
	if swapped {
		attempt := waiting.publicizeAttempt()
		p.retryStageLater(delay, func() { p.resumePublishCheck(attempt) })
	}
	return true
}

// 计时器到点或服务换版后只认领一次。重启时立即试，避免修好后还得等人点重试。
func (p *publishPipeline) resumePublishCheck(waiting publicizeAttempt) {
	if publishWorkersPaused() || waiting.retryAt == "" {
		return
	}
	p.spawn(func() {
		if publishWorkersPaused() {
			return
		}
		_, ok, err := p.store.UpdateIf(waiting.id, waiting.matches, func(cur *publishJob) { cur.CheckRetryAt = "" })
		if err != nil {
			log.Printf("publish: job %d 认领查重重试失败: %v", waiting.id, err)
			return
		}
		if ok {
			p.runJob(waiting.id)
		}
	})
}

// 等待期间编辑可能已在 FoodTalks 直接发稿、下线或改稿。已发的只对账，手改不覆盖。
func (p *publishPipeline) verifyRecoveryDraft(ctx context.Context, ft foodTalksAPI, job publishJob) error {
	if reprintOpsLine.owns(job) && job.FoodTalksNewsID == 0 {
		return nil
	}
	live, err := ft.GetNews(ctx, job.FoodTalksNewsID)
	if err != nil {
		return publishCheckUnavailable("恢复前读取 FoodTalks 草稿失败：%w", err)
	}
	if live.ID != job.FoodTalksNewsID || live.IsBanned != 0 {
		return errors.New("FoodTalks 草稿编号不符或已下架，未自动发布")
	}
	if live.PublishStatus == foodtalks.PublishStatusPublished {
		if reprintOpsLine.owns(job) {
			return errors.New("这篇资讯已公开，请先核对，未重复发布")
		}
		if _, err := p.ackManualCMSPublication(ctx, job.ID); err != nil {
			return publishCheckUnavailable("核对后台已发布稿失败：%w", err)
		}
		return errPublishContentSuperseded
	}
	if live.PublishStatus != foodtalks.PublishStatusDraft || live.Title != job.Title || live.CoverImg != reprintExpectedCover(job) ||
		live.Author != strings.TrimSpace(job.Author) || live.Summary != job.Summary ||
		foodTalksManualContentChanged(live.Content, job.ContentHTML, job.DraftContentHash) {
		return errors.New("FoodTalks 的草稿已变化，未自动覆盖，请人工核对")
	}
	return nil
}
