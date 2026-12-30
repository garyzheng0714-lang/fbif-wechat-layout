package main

import (
	"errors"
	"fmt"
	"log"
	"strconv"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func (p *publishPipeline) retry(jobID int64) (publishJob, error) {
	return p.retryVersion(jobID, "")
}
func (p *publishPipeline) retryVersion(jobID int64, expected string) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	if current, loadErr := p.store.ByID(jobID); loadErr == nil && publishRetryRestages(current) {
		return p.restageCurrentAndRerender(jobID)
	}
	var target string
	job, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		if current.retiredOps() || expected != "" && (!reprintCardRetryable(current) || !reviewCardVersionMatches(expected, current)) {
			return false
		}
		next, blocked := publishRetryTarget(current, pipelineNow(p))
		target = next
		return blocked == ""
	}, func(j *publishJob) {
		j.Stage = target
		j.FailedStage = ""
		j.Error = ""
		j.StageRetries = 0
		j.WaitingFoodTalksCredential = false
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		return job, fmt.Errorf("任务当前阶段（%s）或授权状态无法重试：仅可安全续跑的 failed 任务可重试", job.Stage)
	}
	p.spawn(func() { p.runJob(jobID) })
	return job, nil
}

// recoverJobs 扫描进程重启时遗留的活跃阶段。纯计算/幂等 PUT 阶段可续跑；
// staging_creating 可能已在网站建文，必须转人工核对；publicizing 只有持久化了
// approve + reviewed_at + 匹配的风险版本且尚未落 PUT intent 才能恢复。
// publicizing_updating 表示崩溃可能发生在外调窗口，必须转人工对账。
func (p *publishPipeline) recoverJobs() {
	if publishWorkersPaused() {
		log.Printf("publish: workers paused，跳过启动恢复扫描")
		return
	}
	jobs, err := p.store.All()
	if err != nil {
		log.Printf("publish: 启动恢复扫描失败: %v", err)
		return
	}
	features := publishFeatures()
	for _, f := range features {
		if f.recoverBegin != nil {
			f.recoverBegin(p)
		}
	}
	for _, job := range jobs {
		if job.retiredOps() || !p.recoverPublishFeatures(features, job) {
			continue
		}
		switch job.Stage {
		case publishStageCreated, publishStageFetching, publishStageRendering,
			publishStageMirroring, publishStageEnriching, publishStageAssessing, publishStageAssessingReview:
			p.spawn(func() { p.runJob(job.ID) })
		case publishStageStaging:
			if job.StagingIntentKey != "" && job.FoodTalksNewsID == 0 {
				p.markStagingReconciliation(job.ID, "任务在 staging 留有 CreateNews intent，无法确认外部结果，启动时禁止自动重发")
				continue
			}
			if !riskcheck.LevelKnown(job.RiskLevel) {
				p.queueRiskBackfill(job.ID, publishStageStaging)
				continue
			}
			p.spawn(func() { p.runJob(job.ID) })
		case publishStageAwaitingReview:
			if !riskcheck.LevelKnown(job.RiskLevel) {
				p.queueRiskBackfill(job.ID, publishStageAwaitingReview)
			}
		case publishStageStagingCreating:
			if reprintOpsLine.owns(job) {
				p.markSiteReconciliation(reprintCreateIntent(), job.ID, job.StagingIntentKey, "建稿时服务中断，请先核对")
				continue
			}
			p.markStagingReconciliation(job.ID, "进程在 CreateNews 调用窗口中断，外部结果不确定，启动时禁止自动重发")
		case publishStageFailed:
			if (job.FailedStage == publishStageStaging || reprintOpsLine.owns(job)) && job.StagingIntentKey != "" && job.FoodTalksNewsID == 0 {
				p.markStagingReconciliation(job.ID, "staging intent 已落盘但任务记录为 failed，无法确认外部结果，禁止自动重发")
			}
		case publishStagePublicizing:
			if reprintOpsLine.owns(job) && job.FoodTalksNewsID == 0 && job.StagingIntentKey != "" {
				p.markSiteReconciliation(reprintCreateIntent(), job.ID, job.StagingIntentKey, "上次建稿结果不明，请核对")
				continue
			}
			if validPersistedPublishApproval(job) && job.PublicizeIntentKey == "" {
				if job.CheckRetryAt != "" {
					p.resumePublishCheck(job.publicizeAttempt())
				} else {
					p.spawn(func() { p.runJob(job.ID) })
				}
				continue
			}
			_, _, updateErr := p.store.UpdateIf(job.ID, func(current publishJob) bool {
				return current.Stage == publishStagePublicizing &&
					(!validPersistedPublishApproval(current) || current.PublicizeIntentKey != "")
			}, func(j *publishJob) {
				j.Error = "publicizing 缺少已持久化的 approve/reviewed_at/审批风险版本，或风险已变化，启动时拒绝自动公开"
			})
			if updateErr != nil {
				log.Printf("publish: job %d 记录不安全 publicizing 状态失败: %v", job.ID, updateErr)
			}
		case publishStagePublicizingUpdating:
			p.markSiteReconciliation(siteIntentPublicize, job.ID, job.PublicizeIntentKey,
				"进程在不可逆 UpdateNews 调用窗口中断，外部结果不确定，启动时禁止自动重放")
		case publishStageUnpublishing:
			if publishUnpublishWindowOpen(job, pipelineNow(p)) && job.UnpublishIntentKey == "" {
				p.spawn(func() { p.runJob(job.ID) })
			}
		case publishStageUnpublishingUpdating:
			p.markSiteReconciliation(siteIntentUnpublish, job.ID, job.UnpublishIntentKey,
				"进程在下线 UpdateNews 调用窗口中断，外部结果不确定，启动时禁止自动重放")
		case publishStageRepublishing:
			if validPersistedPublishApproval(job) && job.RepublishIntentKey == "" {
				p.spawn(func() { p.runJob(job.ID) })
			}
		case publishStageRepublishingUpdating:
			p.markSiteReconciliation(siteIntentRepublish, job.ID, job.RepublishIntentKey,
				"进程在重新发布 UpdateNews 调用窗口中断，外部结果不确定，启动时禁止自动重放")
		}
	}
	for _, f := range features {
		if f.recoverEnd != nil {
			f.recoverEnd(p)
		}
	}
}

func (p *publishPipeline) recoverPublishFeatures(features []publishFeature, job publishJob) bool {
	for _, f := range features {
		if f.recoverJob != nil && !f.recoverJob(p, job) {
			return false
		}
	}
	return true
}

func (p *publishPipeline) queueRiskBackfill(jobID int64, expectedStage string) {
	targetStage := publishStageAssessing
	if expectedStage == publishStageAwaitingReview {
		targetStage = publishStageAssessingReview
	}
	_, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.Stage == expectedStage && !riskcheck.LevelKnown(current.RiskLevel) &&
			(current.StagingIntentKey == "" || current.FoodTalksNewsID > 0)
	}, func(j *publishJob) {
		j.Stage = targetStage
		j.Error = ""
		j.FailedStage = ""
	})
	if err != nil {
		log.Printf("publish: job %d 历史风险补检排队失败: %v", jobID, err)
		return
	}
	if swapped {
		p.spawn(func() { p.runJob(jobID) })
	}
}

// 普通稿在途时仍可绑定已找到的稿件。只有转入人工核对后才能确认未建并清除意图。
func canReconcileOrdinaryCreate(stage string, confirmNotCreated bool) bool {
	return stage == publishStageReconciliationRequired ||
		(stage == publishStageStagingCreating && !confirmNotCreated)
}

func (p *publishPipeline) markStagingReconciliation(jobID int64, reason string) {
	_, _, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return (current.Stage == publishStageStagingCreating || current.Stage == publishStageStaging ||
			(current.Stage == publishStageFailed && current.FailedStage == publishStageStaging)) &&
			current.StagingIntentKey != "" && current.FoodTalksNewsID == 0
	}, func(j *publishJob) {
		j.Stage = publishStageReconciliationRequired
		j.Error = reason + fmt.Sprintf("（intent=%s）", j.StagingIntentKey)
	})
	if err != nil {
		log.Printf("publish: job %d 转人工 reconciliation 失败: %v", jobID, err)
	}
}

// reconcileStaging 是不确定 CreateNews 的人工收口：
//   - newsID>0：运营已在 FoodTalks 后台找到实际草稿，绑定锚点后进入待审；
//   - confirmNotCreated=true：运营确认后台没有该文，才允许清 intent 并重新 POST。
//
// 两种选择都走存储 CAS，重复/并发处理只有一个胜出。
func (p *publishPipeline) reconcileStaging(jobID, newsID int64, confirmNotCreated bool) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	if (newsID > 0) == confirmNotCreated {
		return publishJob{}, errors.New("必须且只能选择 foodtalks_news_id 或 confirm_not_created")
	}
	job, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		if reprintOpsLine.owns(current) {
			return current.Stage == publishStageReconciliationRequired && validPersistedPublishApproval(current) && current.FoodTalksNewsID == 0 && currentFoodTalksTarget() == foodTalksMain.name
		}
		return canReconcileOrdinaryCreate(current.Stage, confirmNotCreated)
	}, func(j *publishJob) {
		j.Error = ""
		j.FailedStage = ""
		if reprintOpsLine.owns(*j) {
			j.Stage = publishStagePublicizing
			if newsID > 0 {
				j.FoodTalksNewsID, j.StagingTarget = newsID, foodTalksMain.name
			} else {
				j.StagingIntentKey, j.StagingIntentAt = "", ""
			}
			return
		}
		if newsID > 0 {
			j.FoodTalksNewsID = newsID
			if riskcheck.LevelKnown(j.RiskLevel) {
				j.Stage = publishStageAwaitingReview
				p.enqueueReviewNotification(j)
			} else {
				j.Stage = publishStageAssessingReview
			}
			return
		}
		j.StagingIntentKey = ""
		j.StagingIntentAt = ""
		if riskcheck.LevelKnown(j.RiskLevel) {
			j.Stage = publishStageStaging
		} else {
			j.Stage = publishStageAssessing
		}
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		return job, fmt.Errorf("任务当前阶段（%s）不需要 CreateNews 对账", job.Stage)
	}
	if job.Stage == publishStagePublicizing || job.Stage == publishStageAssessing || job.Stage == publishStageAssessingReview {
		p.spawn(func() { p.runJob(jobID) })
		if latest, loadErr := p.store.ByID(jobID); loadErr == nil {
			job = latest
		}
	} else if newsID > 0 {
		p.schedulePublishNotification(job.ID)
	} else {
		p.spawn(func() { p.runJob(jobID) })
	}
	return job, nil
}

// reconcilePublicize 是不可逆 PUT 结果不确定时的人工收口：运营必须先在
// FoodTalks 前台/后台核对，然后明确二选一——已公开则只补本地终态，
// 未公开才允许清掉旧 intent 并发起一次新 PUT。
func (p *publishPipeline) reconcilePublicize(jobID int64, confirmPublished, confirmNotPublished bool) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	if confirmPublished == confirmNotPublished {
		return publishJob{}, errors.New("必须且只能选择 confirm_published 或 confirm_not_published")
	}
	job, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.Stage == publishStagePublicizeReconciliationRequired &&
			current.PublicizeIntentKey != "" && validPersistedPublishApproval(current)
	}, func(j *publishJob) {
		j.Error = ""
		j.FailedStage = ""
		if confirmPublished {
			j.ArticleURL = publishJobFrontURL(*j) + "/news/" + strconv.FormatInt(j.FoodTalksNewsID, 10)
			j.Stage = publishStagePublished
			enqueuePublishNotification(j, publishNotificationPublished)
			markPublishedFollowUps(j, pipelineNow(p))
			return
		}
		j.Stage = publishStagePublicizing
		j.PublicizeIntentKey = ""
		j.PublicizeIntentAt = ""
		cancelPublishNotification(j)
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		return job, fmt.Errorf("任务当前阶段（%s）或审批版本不允许公开结果对账", job.Stage)
	}
	if confirmPublished {
		p.schedulePublishNotification(job.ID)
		p.kickPublishedFollowUps()
		return job, nil
	}
	p.spawn(func() { p.runJob(jobID) })
	if latest, loadErr := p.store.ByID(jobID); loadErr == nil {
		job = latest
	}
	return job, nil
}

// submitWithRulePackAndMetadataContext source_key 永久幂等建单：任意阶段（含终态）同源任务都返回原单，绝不再建文。
