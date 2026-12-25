package main

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func (p *publishPipeline) createHiddenNews(ctx context.Context, ft foodTalksAPI, job publishJob, news foodtalks.News, evidence reviewEvidence) (publishJob, error) {
	reprint := reprintOpsLine.owns(job)
	in := siteIntentCreate
	if reprint {
		in = reprintCreateIntent()
	}
	var newsID int64
	news.PublishStatus = foodtalks.PublishStatusDraft
	intentKey := fmt.Sprintf("foodtalks-create:job-%d", job.ID)
	intentJob, swapped, err := p.claimSiteIntent(in, job.ID, intentKey, p.now().UTC().Format(time.RFC3339),
		func(current publishJob) bool {
			if current.FoodTalksNewsID != 0 || current.StagingIntentKey != "" || current.ContentVersion != job.ContentVersion || current.ContentFrozenVersion != job.ContentVersion {
				return false
			}
			if reprint {
				return job.canCreateReprint(current)
			}
			return current.Stage == publishStageStaging
		}, func(j *publishJob) {
			j.FailedStage = ""
			if reprint {
				j.ReprintSourceID = news.SourceID
				j.DraftContentHash = publishRenderOutputHash(news.Content)
			}
		})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		if intentJob.StagingIntentKey == "" {
			return publishJob{}, errPublishContentSuperseded
		}
		return publishJob{}, fmt.Errorf("%w：任务当前阶段 %s，已存在 intent %q", errStagingOutcomeUncertain, intentJob.Stage, intentJob.StagingIntentKey)
	}

	createdTarget := foodTalksSiteTarget(job.FoodTalksSite)
	updated, settled, err := p.writeSite(siteWrite{
		in: in, jobID: job.ID, key: intentKey, retryRefusal: reprint,
		still: func(current publishJob) bool { return current.FoodTalksNewsID == 0 },
		call: func() error {
			newsID, err = ft.CreateNews(ctx, news)
			if err == nil && newsID <= 0 {
				return siteWriteUnsure(fmt.Sprintf("CreateNews 返回非正资讯 id=%d，无法建立幂等锚点；请在 FoodTalks 后台人工核对（intent=%s）", newsID, intentKey))
			}
			return err
		},
		unsure: func(err error) string {
			return fmt.Sprintf("CreateNews 请求结果不确定，禁止自动重试；请在 FoodTalks 后台按标题核对后人工对账（intent=%s）：%v", intentKey, err)
		},
		lost: func() string {
			return fmt.Sprintf("FoodTalks 已返回资讯 id=%d，但本地锚点落盘失败（intent=%s）", newsID, intentKey)
		},
		settle: func(j *publishJob) {
			j.FoodTalksNewsID = newsID
			j.StagingTarget = createdTarget
			j.DraftContentHash = publishRenderOutputHash(news.Content)
			if reprint {
				j.Stage = publishStagePublicizing
				return
			}
			j.flow().gradeAtEntry(j, evidence, pipelineNow(p))
			j.Stage = publishStageAwaitingReview
			j.FailedStage = ""
			j.Error = ""
			p.enqueueReviewNotification(j)
		},
		done: func(publishJob) bool { return false }, // 锚点没落上就等人对账，不猜别处落没落
	})
	if err == nil && !settled {
		err = errPublishContentSuperseded
	}
	return updated, err
}

// stagePublicize 翻公开：PUT 全量覆盖语义（契约 §7）——用与 staging 同一个 buildSiteNews
// 重建整份 News 再改 publishStatus=1，绝不能只传状态字段。
// ⚠️ 单向门（契约 §3）：发布过永远回不到草稿 0。本函数只能经 review(approve) 或
// 人工确认“上次未发布”后续跑到达。不可逆 sink 自身必须复核 approve +
// reviewed_at + 被审核的风险版本，不依赖上游调用者自律。
func (p *publishPipeline) stagePublicize(ctx context.Context, job publishJob) error {
	if job.StageRetries > 0 && !p.checkRecoveryAllowed(job) {
		return errors.New("自动恢复已过期或自动发布已关闭，请人工核对")
	}
	if job.FoodTalksNewsID == 0 && !reprintOpsLine.owns(job) {
		return errors.New("缺少 FoodTalks 资讯 id（草稿进站未完成），无法公开")
	}
	if !validPersistedPublishApproval(job) {
		return errors.New("公开授权无效：缺少 approve/reviewed_at，或审核的风险版本已变化")
	}
	if guardErr := publishStagingTargetMismatch(job); guardErr != nil {
		return guardErr
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		return err
	}
	autoReprint, stop, err := job.flow().beforePublicize(ctx, p, &job)
	if stop {
		return err
	}
	news, err := p.buildSiteNews(ctx, job, foodtalks.PublishStatusPublished)
	if err != nil {
		return err
	}
	// 同题防重硬闸（2026-08-14 用户裁定）：手工发布优先，站上已有同名已发布稿时
	// 绝不重复公开；查询失败同样 fail closed。此时尚未持久化公开意图，纯失败可重试。
	// 同题稿排队到这篇翻公开有结果，后一篇查重才看得见这一篇。
	editorStep(ctx, "checks")
	unlockTitle := reprintOpsLine.lockRelease(job.FoodTalksSite, autoReprint)
	defer unlockTitle()
	if stop, err := p.checkPublicizeGates(ctx, ft, job, autoReprint); stop || err != nil {
		return err
	}
	rulePackID, err := publishRulePackIDForJob(job)
	if err != nil {
		return err
	}
	hours, err := p.snapshotPublishLifecyclePolicy(rulePackID, publishResolvedRule{
		AccountID:  rulePackID,
		PresetID:   job.RulePresetID,
		Revision:   job.RuleRevision,
		ConfigHash: job.RuleConfigHash,
		Source:     "server",
	})
	if err != nil {
		return err
	}
	if reprintOpsLine.owns(job) && job.FoodTalksNewsID == 0 {
		editorStep(ctx, "draft")
		job, err = p.ensureReprintHiddenDraft(ctx, ft, job, &news)
		if err != nil {
			return err
		}
	}
	editorStep(ctx, "release")
	news.ID = job.FoodTalksNewsID
	intentKey := fmt.Sprintf("foodtalks-publicize:job-%d:%s", job.ID, job.ApprovedRiskVersion)
	claimed, swapped, err := p.claimSiteIntent(siteIntentPublicize, job.ID, intentKey, p.now().UTC().Format(time.RFC3339),
		func(current publishJob) bool {
			return !publishWorkersPaused() && job.publicizeAttempt().matches(current) && validPersistedPublishApproval(current) &&
				publishStagingTargetMismatch(current) == nil
		}, func(j *publishJob) {
			j.UnpublishWindowHours = hours
			if autoReprint {
				j.UnpublishWindowHours = autoReprintUnpublishHours
			}
			j.UnpublishPolicySet = true
			j.PublicationAction = publishPublicationActionPublish
			j.PublicationActor = strings.TrimSpace(j.ReviewedBy)
			j.PublicationActionAt = j.ReviewedAt
			if reprintOpsLine.owns(job) {
				j.ReprintSitePublishTime = news.PublishTime
			}
		})
	if err != nil {
		// WriteLocked 可能已 rename 成功但在目录 fsync 返错；不能把“可能已落意图”
		// 当成普通 failed 覆写。此时尚未外调，重启后 publicizing 可安全再 claim，
		// publicizing_updating 则按不确定态人工核对。
		return fmt.Errorf("%w：公开意图持久化结果不确定: %v", errPublicizeOutcomeUncertain, err)
	}
	if !swapped {
		if claimed.Stage == publishStagePublicizing && claimed.PublicizeIntentKey == "" &&
			!validPersistedPublishApproval(claimed) {
			return errors.New("公开授权在外调前失效，未发出 UpdateNews")
		}
		return fmt.Errorf("%w：任务当前阶段 %s，公开意图 %q 已被其他 worker 认领或授权已失效",
			errPublicizeOutcomeUncertain, claimed.Stage, claimed.PublicizeIntentKey)
	}

	publishedAt := pipelineNow(p)
	articleURL := publishJobFrontURL(job) + "/news/" + strconv.FormatInt(job.FoodTalksNewsID, 10)
	updated, settled, err := p.writeSite(siteWrite{
		in: siteIntentPublicize, jobID: job.ID, key: intentKey, retryRefusal: reprintOpsLine.owns(job),
		call: func() error { return ft.UpdateNews(ctx, news) },
		unsure: func(err error) string {
			return fmt.Sprintf("UpdateNews 请求结果不确定，不得盲目重试；请在 FoodTalks 前台/后台核对文章是否已公开后人工对账（intent=%s）：%v", intentKey, err)
		},
		lost: func() string {
			return fmt.Sprintf("FoodTalks 已返回公开成功，但本地终态落盘不确定；请人工核对（intent=%s）", intentKey)
		},
		settle: func(j *publishJob) {
			j.ArticleURL = articleURL
			if reprintOpsLine.owns(job) {
				j.SiteContentHash = publishRenderOutputHash(news.Content)
			}
			j.Stage = publishStagePublished
			j.FailedStage = ""
			j.Error = ""
			j.PublishedAt = publishedAt.Format(time.RFC3339)
			j.UnpublishWindowUntil = publishWindowUntil(publishedAt, j.UnpublishWindowHours)
			enqueuePublishNotification(j, publishNotificationPublished)
			markPublishedFollowUps(j, publishedAt)
		},
		done: func(latest publishJob) bool { return latest.Stage == publishStagePublished },
		// 审核卡照常显示公开没成：认领时改的下线窗口、发布动作退回认领前。
		release: func(j *publishJob) {
			j.UnpublishWindowHours = job.UnpublishWindowHours
			j.UnpublishPolicySet = job.UnpublishPolicySet
			j.PublicationAction = job.PublicationAction
			j.PublicationActor = job.PublicationActor
			j.PublicationActionAt = job.PublicationActionAt
		},
	})
	if err != nil || !settled {
		return err
	}
	p.schedulePublishNotification(job.ID)
	p.recordPublishedRepost(ctx, updated)
	p.kickPublishedFollowUps()
	return nil
}

func (p *publishPipeline) checkPublicizeGates(ctx context.Context, ft foodTalksAPI, job publishJob, autoReprint bool) (bool, error) {
	if !reprintOpsLine.owns(job) {
		if err := p.sitePublishDuplicateGate(ctx, job); err != nil {
			return true, err
		}
	}
	if reprintOpsLine.owns(job) {
		if stop, err := p.checkReprintRelease(ctx, job, ft); stop {
			return true, err
		}
		if autoReprint {
			if why := p.reprintReleaseProblem(job); why != "" {
				return true, p.returnReprint(job, machineReview{reviewHold, why}, nil)
			}
		}
	} else {
		match, err := p.catalog.lookup(ctx, job.FoodTalksSite, ft, newsCandidate(job), pipelineNow(p))
		if err != nil {
			return true, publishCheckUnavailable("FoodTalks 查重没完成，暂不公开：%w", err)
		}
		if match.found() && (job.CrossDuplicate == nil || *job.CrossDuplicate != match || match.sameText() || job.ReviewedBy == publishAutoPublishActor) {
			return true, p.holdDuplicate(job, match)
		}
	}
	if job.FoodTalksNewsID > 0 && (reprintOpsLine.owns(job) || job.StageRetries > 0) {
		if err := p.verifyRecoveryDraft(ctx, ft, job); err != nil {
			return true, err
		}
	}
	if job.StageRetries > 0 && (publishWorkersPaused() || !p.checkRecoveryAllowed(job)) {
		return true, errors.New("恢复期间发布已暂停或授权过期，请人工核对")
	}
	return false, nil
}

func (p *publishPipeline) ensureReprintHiddenDraft(ctx context.Context, ft foodTalksAPI, job publishJob, news *foodtalks.News) (publishJob, error) {
	if publishWorkersPaused() {
		return job, errPublishWorkersPaused
	}
	// 等站点锁或查重期间审批可能已变。新增来源也是写站，必须在第一次写之前检查。
	current, err := p.store.ByID(job.ID)
	if err != nil {
		return job, err
	}
	if !job.canCreateReprint(current) {
		return job, errPublishContentSuperseded
	}
	if publishJobOnMainSite(job) && job.ReviewedBy != publishAutoPublishActor {
		job, err = p.prepareReprintSiteMedia(ctx, ft, job, news)
		if err != nil {
			return job, err
		}
	}
	news.SourceID, err = reprintSourceID(ctx, ft, news.SourceName)
	if err != nil {
		return job, err
	}
	return p.createHiddenNews(ctx, ft, job, *news, reviewEvidence{})
}

func validPersistedPublishApproval(job publishJob) bool {
	if validPublishedSourceResyncApproval(job) {
		return true
	}
	riskAllows := riskcheck.AllowsManualApprove(job.RiskLevel) ||
		(job.ReviewForced && job.RiskLevel == riskcheck.LevelBlock)
	if job.ReviewAction != publishReviewApprove || strings.TrimSpace(job.ReviewedAt) == "" ||
		!riskAllows || strings.TrimSpace(job.ApprovedRiskVersion) == "" ||
		!publishContentVersionReadyForReview(job) {
		return false
	}
	current := publishReviewCardVersion(job)
	return feishucard.TokenMatches(current, job.ApprovedRiskVersion)
}

// publishJobReview 审核结论（publishJob 内嵌，JSON 平铺），reviewWithRiskVersion 写。
type publishJobReview struct {
	ReviewedBy string `json:"reviewed_by,omitempty"` // 审核人 open_id（飞书卡片回调 operator；HTTP 审核为空）
	// ReviewedByName 记录审核人真名或系统审批的配置名称，仅供后台追溯。
	ReviewedByName      string `json:"reviewed_by_name,omitempty"`
	ReviewedAt          string `json:"reviewed_at,omitempty"`           // 审核时刻（RFC3339 UTC）
	ReviewAction        string `json:"review_action,omitempty"`         // approve / reject；publicizing 恢复的授权凭据
	ReviewForced        bool   `json:"review_forced,omitempty"`         // 阻断级风险下的强制发布（2026-08-07 用户裁定），终态卡与留痕据此标注
	ApprovedRiskVersion string `json:"approved_risk_version,omitempty"` // approve 当刻与风险快照绑定的摘要
}

// 两个提交按钮各自取值，不能把驳回框里的文字记成发布理由。
type reviewNotes struct {
	group    bool // 仅 stageReprint 初次检查通过时传入，不从 HTTP 或卡片参数读取
	approval string
	refusal  reviewRefusal
}

// reviewWithRiskVersion 人审动作核心：HTTP 端点（登录角色门）、飞书卡片回调（token+
// reviewer 白名单门）与自动发布共用这一个函数——仅 awaiting_review 可操作；approve 只持久化
// publicizing intent 并排队后台 worker，不在请求内等待 FoodTalks。reviewedBy 是审核人留痕（卡片回调传
// operator.open_id，HTTP 端点传空），落 reviewed_by/reviewed_at 进终态卡与任务存储。
// reject 置终态 rejected——文章留在 FoodTalks 草稿态本就不可见，不额外动它，
// 且终态校验保证 reject 后不可再 approve。
// 卡片上看到的风险版本纳入同一次存储 CAS，消除“先读版本、后审核”的 TOCTOU。expectedRiskVersion
// 为空表示后台人工操作管理端明确审批 CAS 当刻的最新风险快照；两条路径都会持久化该版本。
func (p *publishPipeline) reviewWithRiskVersion(_ context.Context, jobID int64, action, reviewedBy, expectedRiskVersion string, input ...reviewNotes) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	if action != publishReviewApprove && action != publishReviewReject && action != publishReviewForceApprove {
		job, err := p.store.ByID(jobID)
		if err != nil {
			return publishJob{}, err
		}
		return job, fmt.Errorf("未知审核动作 %q（支持 approve / reject / force_approve）", action)
	}
	// 强制发布归一为 approve 流程；force 只放宽「阻断级不可通过」这一条，
	// 版本比对、内容冻结、环境守卫等其余闸门全部保持不变。
	force := action == publishReviewForceApprove
	if force {
		action = publishReviewApprove
	}
	var notes reviewNotes
	if len(input) == 1 {
		notes = input[0]
	}
	reviewedAt := p.now().UTC().Format(time.RFC3339)
	switch action {
	case publishReviewApprove:
		versionMismatch := false
		job, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
			currentVersion := publishReviewCardVersion(current)
			if notes.group && (!reprintOpsLine.owns(current) || !current.groupMayPublish(opsReprint, pipelineNow(p)) ||
				current.Group.Actor != reviewedBy || current.RiskLevel != riskcheck.LevelPass || current.ReviewedAt != "" ||
				current.ContentVersion != 1 || expectedRiskVersion == "" || current.FoodTalksNewsID != 0 || force) {
				return false
			}
			if expectedRiskVersion != "" && !feishucard.TokenMatches(expectedRiskVersion, currentVersion) {
				versionMismatch = true
				return false
			}
			if !current.flow().mayReview(p, current, reviewedBy, expectedRiskVersion) {
				return false
			}
			if reviewedBy == publishAutoPublishActor && !current.systemMayApprove() {
				return false // 系统只批这一次进审核时就有资格的稿；之间重排过、再进审核的等人点
			}
			riskAllows := riskcheck.AllowsManualApprove(current.RiskLevel) ||
				(force && (current.RiskLevel == riskcheck.LevelBlock || current.ReprintPolicyBlock != "" || current.MachineReview == reviewBlock))
			if !force && current.ReprintPolicyBlock != "" {
				return false
			}
			return current.Stage == publishStageAwaitingReview && (current.FoodTalksNewsID > 0 || reprintOpsLine.owns(current) && current.ReprintNews != nil) &&
				publishStagingTargetMismatch(current) == nil &&
				riskAllows && currentVersion != "" &&
				publishContentVersionReadyForReview(current)
		}, func(j *publishJob) {
			j.Stage = publishStagePublicizing
			j.FailedStage = ""
			j.Error = ""
			j.ReviewedBy = reviewedBy
			j.ReviewedAt = reviewedAt
			j.ReviewAction = publishReviewApprove
			j.GroupApproved = notes.group
			j.flow().onApprove(j, reviewedBy, reviewedAt)
			if reprintOpsLine.owns(*j) && reviewedBy != publishAutoPublishActor {
				if force {
					reason := strings.TrimSpace(notes.approval)
					if reason == "" {
						reason = strings.TrimSpace(j.ReprintPolicyBlock)
					}
					if reason == "" && j.RiskLevel == riskcheck.LevelBlock {
						reason = "无视风险阻断强制发布"
					}
					j.History = append(j.History, opsAction{Action: publishReviewForceApprove, By: reviewedBy, At: reviewedAt, Reason: reason})
				} else if notes.approval != "" {
					j.History = append(j.History, opsAction{Action: publishReviewApprove, By: reviewedBy, At: reviewedAt, Reason: notes.approval})
				}
			}
			j.ReviewForced = force && (j.RiskLevel == riskcheck.LevelBlock || j.ReprintPolicyBlock != "" || j.MachineReview == reviewBlock)
			j.ApprovedRiskVersion = publishReviewCardVersion(*j)
			j.PublicizeIntentKey = ""
			j.PublicizeIntentAt = ""
			cancelPublishNotification(j)
		})
		if err != nil {
			return publishJob{}, err
		}
		if !swapped {
			if versionMismatch {
				return job, errors.New("审核卡已过期：风险结论在点击期间发生变化，请使用最新卡片")
			}
			if guardErr := publishStagingTargetMismatch(job); guardErr != nil {
				return job, guardErr
			}
			if !riskcheck.LevelKnown(job.RiskLevel) {
				return job, fmt.Errorf("任务尚无有效风险结论（risk_level=%q），为防止漏审已禁止发布；请先完成风险检查", job.RiskLevel)
			}
			if job.ReprintPolicyBlock != "" {
				return job, errors.New("任务命中转载限制，普通「通过」不可用；确需发布请使用卡片上的「强制发布」并确认后果自负")
			}
			if job.RiskLevel == riskcheck.LevelBlock {
				return job, errors.New("任务风险级别为 block，普通「通过」不可用；确需发布请使用卡片上的「强制发布」，或驳回后人工处理风险")
			}
			if !publishContentVersionReadyForReview(job) {
				return job, errors.New("任务正文版本尚未冻结或有更高权威内容待处理，禁止按旧版本发布")
			}
			return job, fmt.Errorf("任务当前阶段（%s）无法通过：仅待审核且草稿已进站的任务可发布", job.Stage)
		}
		// 回调/HTTP 请求只负责持久化 approve intent；不可逆 PUT 由后台推进器执行，
		// 从而保证飞书 3 秒窗口内立即返回。PUT 结果不确定时进人工对账态。
		if !notes.group {
			p.spawn(func() { p.runJob(jobID) })
		}
		return job, nil
	case publishReviewReject:
		return p.rejectWithRiskVersion(jobID, reviewedBy, "", expectedRiskVersion, notes.refusal)
	}
	return p.store.ByID(jobID)
}

func (p *publishPipeline) rejectWithRiskVersion(jobID int64, reviewedBy, reviewedByName, expectedRiskVersion string, r reviewRefusal) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	reviewedAt := p.now().UTC().Format(time.RFC3339)
	r.note = strings.Join(strings.Fields(r.note), " ")
	actorName := strings.TrimSpace(reviewedByName)
	job, swapped, err := p.store.UpdateIf(jobID, func(j publishJob) bool {
		return reviewedBy != publishStaleCleanupActor && j.Stage == publishStageAwaitingReview &&
			j.flow().rejectVersionOK(j, expectedRiskVersion) && (!reprintOpsLine.owns(j) || j.Group != nil || r.validNote())
	}, func(j *publishJob) {
		j.rejectReview(reviewedBy, reviewedAt, optionalReason([]string{r.code}), r.note)
		if actorName != "" {
			j.ReviewedByName = actorName
		}
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		if job.Stage == publishStageAwaitingReview && reprintOpsLine.owns(job) && job.Group == nil && !r.validNote() {
			return job, errReprintNote
		}
		return job, fmt.Errorf("任务当前阶段（%s）无法驳回：仅待审核任务可驳回", job.Stage)
	}
	p.schedulePublishNotification(job.ID)
	return p.store.ByID(jobID)
}

// 人点不发和系统关卡分别在写锁里核对资格，决定、操作记录、改卡通知和回执一起落盘。
func (j *publishJob) rejectReview(by, at, reason, note string) {
	j.flow().onReject(j, by, at, reason)
	if reprintOpsLine.owns(*j) {
		j.RejectNote = note
	}
	j.Stage = publishStageRejected
	j.FailedStage = ""
	j.Error = ""
	j.ReviewedBy = by
	j.ReviewedAt = at
	j.ReviewAction = publishReviewReject
	j.ApprovedRiskVersion = ""
	if by == publishStaleCleanupActor && j.NotificationState == publishNotificationStateExpired {
		return // 之前已收到飞书的过期答复，不再排队改卡。
	}
	enqueuePublishNotification(j, publishNotificationRejected)
}

// retry failed 任务从 failed_stage 续跑（异步推进）。publicizing 只有在尚未落
// PublicizeIntentKey（确定未外调）且审批风险版本仍匹配时可重试；已进入
// publicizing_updating / reconciliation 的任务不经本入口。
