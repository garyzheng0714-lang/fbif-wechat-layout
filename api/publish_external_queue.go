package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"maps"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/plaintext"
)

type externalPreflightResult struct {
	target          externalAccount
	issues          []publishExternalIssue
	candidates      []publishExternalCoverCandidate
	autoCover       string
	captions        map[string]string
	captionsChanged bool
	images          map[string]string
	imagesChanged   bool
}

type externalQueuePlan struct {
	lanes          []publishExternalLane
	checked        []externalPreflightResult
	draftEditedAt  map[string]string
	queuedAccounts []string
	failures       []string
	fixNames       []string
}

// cardVersion 只有从卡片按钮点的才带（卡片上的分发版本，对不上就是旧卡、不推）；没有卡片的发起（管理员替人点、
// 改好后接着推、系统自动）传空、不核：卡片版本含别的号的进度，别的号正在发时它一直在变（2026-11-03 #338）。
func (p *publishPipeline) queueExternalDistribution(jobID int64, actor, cardVersion string, mode externalDistributionQueueMode, only map[string]bool) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	cfg, err := loadExternalTargets()
	if err != nil {
		return job, err
	}
	if err := validateExternalQueueRequest(job, cfg, actor, cardVersion, mode, only); err != nil {
		return job, err
	}
	snapshot, err := p.publishedNewsSnapshotForDistribution(context.Background(), job)
	if err != nil {
		return job, err
	}
	if err := externalDistributionEligibility(snapshot); err != nil {
		return job, externalDistributionIneligible(err)
	}
	chosen := externalDistributionTargetsFor(job, cfg, mode, only)
	if len(chosen) == 0 {
		return job, externalDistributionIneligible(errors.New(externalAlreadyQueuedText))
	}

	requestedAt := pipelineNow(p).Format(time.RFC3339)
	plan := p.buildExternalQueuePlan(job, snapshot, chosen, actor, requestedAt, mode)

	updated, swapped, err := p.commitExternalQueue(job, cfg, cardVersion, mode, requestedAt, plan)
	if err != nil {
		return job, err
	}
	if !swapped {
		if mode == externalQueueAuto {
			return updated, externalDistributionIneligible(errors.New("文章状态已变化或已提交过外部分发，自动外发跳过"))
		}
		return updated, errors.New("文章状态、内容版本或分发目标已变化，请使用最新卡片")
	}
	// 先让同一张卡进入“正在同步”状态，再启动外调；两个 outbox 的发送入口会
	// 串行并重读最新任务，即使 worker 更快完成也不会让旧卡覆盖终态。
	p.scheduleExternalDistributionCardUpdate(updated.ID)
	p.scheduleExternalReminder(updated.ID)
	if len(plan.fixNames) > 0 {
		p.spawnExternalWork(func() { p.prepareExternalDraftAssets(jobID) })
	}
	for _, accountID := range plan.queuedAccounts {
		accountID := accountID
		p.spawnExternalWork(func() { p.runExternalLane(jobID, accountID) })
	}
	if len(plan.queuedAccounts) == 0 {
		if len(plan.fixNames) > 0 && len(plan.failures) == 0 {
			return updated, fmt.Errorf("%w（%s）", errExternalLanesNeedFix, strings.Join(plan.fixNames, "；"))
		}
		return updated, fmt.Errorf("%w：%s", errExternalLanesNotQueued, strings.Join(append(plan.failures, plan.fixNames...), "；"))
	}
	return updated, nil
}

func validateExternalQueueRequest(job publishJob, cfg externalTargets, actor, cardVersion string, mode externalDistributionQueueMode, only map[string]bool) error {
	switch mode {
	case externalQueueReplaceReconcile:
		if !publishExternalDistributionCanReplaceReconcile(job) {
			return fmt.Errorf("只有对账中的已发布任务才能由管理员重发外部分发，当前为 %s/%s", job.Stage, externalDistributionSummaryState(job))
		}
	case externalQueueAutoRetry:
		if len(externalDistributionTargetsFor(job, cfg, mode, only)) == 0 {
			return externalDistributionIneligible(errors.New("没有要重推的平台"))
		}
	case externalQueueAuto:
		if len(cfg.autoTargets()) == 0 {
			return externalDistributionIneligible(errors.New("没有配置自动外发账号"))
		}
		if len(externalDistributionTargetsFor(job, cfg, mode, only)) == 0 {
			return externalDistributionIneligible(errors.New(externalAlreadyQueuedText))
		}
	default:
		if len(cfg.forJob(job)) == 0 {
			return externalDistributionNoTargets(job)
		}
		if len(externalDistributionTargetsFor(job, cfg, mode, nil)) == 0 {
			return errors.New(externalAlreadyQueuedText)
		}
	}
	if strings.TrimSpace(actor) == "" {
		return errors.New("外部分发必须由审核人从飞书卡片确认原创后发起")
	}
	if cardVersion != "" && !externalDistributionVersionMatches(cardVersion, job) {
		return errors.New("分发卡片已过期，请使用最新卡片")
	}
	if job.Stage != publishStagePublished {
		return externalDistributionIneligible(fmt.Errorf("只有已在 FoodTalks 发布的文章才能同步外部平台，当前阶段为 %s", job.Stage))
	}
	if !externalDistributionApprovalOK(job) {
		return externalDistributionIneligible(errors.New("文章缺少与当前内容版本匹配的审核通过记录，不能同步外部平台"))
	}
	return nil
}

func (p *publishPipeline) buildExternalQueuePlan(job, snapshot publishJob, chosen []externalAccount, actor, requestedAt string, mode externalDistributionQueueMode) externalQueuePlan {
	_, attributionSource, attributionEvidence := publishArticleProvenance(job)
	attribution := "original_human_confirmed: " + attributionEvidence
	if mode == externalQueueAuto {
		attribution = "original_auto_confirmed: " + attributionEvidence
	}
	plan := externalQueuePlan{
		lanes:         make([]publishExternalLane, 0, len(chosen)),
		draftEditedAt: map[string]string{},
	}
	for _, target := range chosen {
		p.planOneExternalTarget(&plan, job, snapshot, target, actor, requestedAt, attribution, attributionSource, mode)
	}
	return plan
}

func (p *publishPipeline) planOneExternalTarget(plan *externalQueuePlan, job, snapshot publishJob, target externalAccount, actor, requestedAt, attribution, attributionSource string, mode externalDistributionQueueMode) {
	old, hadOld := externalLaneFor(job, target.ID)
	retryFrozen := (mode == externalQueueCard || (mode == externalQueueAutoRetry && old.State == publishExternalDistributionFailed)) &&
		externalLaneDraftSaved(old) && !robotFrozenCaptionsOver(old, platformForAccount(target))
	if hadOld && old.Driver == externalDriverRobot && strings.TrimSpace(old.IntentKey) != "" &&
		(mode == externalQueueReplaceReconcile || retryFrozen) {
		lane, resendErr := robotResendFrozenLane(job.ID, old, actor, requestedAt)
		if resendErr != nil {
			plan.failures = append(plan.failures, target.label()+"："+resendErr.Error())
			return
		}
		continueExternalLane(&lane, old, mode, false)
		plan.queuedAccounts = append(plan.queuedAccounts, target.ID)
		plan.lanes = append(plan.lanes, lane)
		return
	}

	draft, _ := externalDraftFor(job, target.ID)
	plan.draftEditedAt[target.ID] = draft.EditedAt
	issues, candidates := externalPreflight(snapshot, target, draft)
	autoCover := ""
	if issue, ok := externalIssueFields(issues)[publishExternalIssueCover]; ok {
		if cover, fixed := p.autoUpscaleExternalCover(job.ID, draft, issue); fixed {
			draft.Candidates = addExternalCoverCandidates(draft.Candidates, []publishExternalCoverCandidate{cover})
			draft.CoverURL = cover.URL
			issues, candidates = externalPreflight(snapshot, target, draft)
			candidates = addExternalCoverCandidates(candidates, []publishExternalCoverCandidate{cover})
			autoCover = cover.URL
		}
	}
	result := externalPreflightResult{target: target, issues: issues, candidates: candidates, autoCover: autoCover}
	var base *distributionContent
	if len(issues) == 0 {
		fitted, fittedBase := p.fitExternalDraft(snapshot, platformForAccount(target), draft)
		result.captions, result.captionsChanged = fitted.Captions, !maps.Equal(fitted.Captions, draft.Captions)
		result.images, result.imagesChanged = fitted.Images, !maps.Equal(fitted.Images, draft.Images)
		draft, base = fitted, fittedBase
	}
	plan.checked = append(plan.checked, result)
	if len(issues) > 0 {
		plan.fixNames = append(plan.fixNames, target.label()+"："+externalIssueSummaryText(issues))
		return
	}

	lane := publishExternalLane{
		AccountID: target.ID, Name: target.label(), State: publishExternalDistributionQueued,
		RequestedBy: strings.TrimSpace(actor), RequestedAt: requestedAt,
		ContentHash: job.ContentHash, ContentVersion: job.ContentFrozenVersion,
		Attribution: attribution, Source: attributionSource, Driver: externalDriverRobot,
	}
	if lane.ContentVersion == 0 {
		lane.ContentVersion = job.ContentVersion
	}
	if hadOld {
		continueExternalLane(&lane, old, mode, true)
	}
	payloadJSON, platformTitle, buildErr := buildExternalLanePayload(snapshot, target, draft, base)
	if buildErr != nil {
		lane.State = publishExternalDistributionFailed
		lane.Error = plaintext.TruncateRunes(strings.Join(strings.Fields(buildErr.Error()), " "), 500)
		lane.Remark = lane.Error
		lane.CompletedAt = requestedAt
		plan.failures = append(plan.failures, target.label()+"："+lane.Error)
	} else {
		digest := sha256.Sum256(payloadJSON)
		lane.Title = platformTitle
		lane.PayloadJSON = string(payloadJSON)
		lane.PayloadHash = fmt.Sprintf("sha256:%x", digest[:])
		plan.queuedAccounts = append(plan.queuedAccounts, target.ID)
	}
	plan.lanes = append(plan.lanes, lane)
}

func (p *publishPipeline) commitExternalQueue(job publishJob, cfg externalTargets, cardVersion string, mode externalDistributionQueueMode, requestedAt string, plan externalQueuePlan) (publishJob, bool, error) {
	material := externalDraftMaterial(job)
	cardVersioned := cardVersion != ""
	return p.store.UpdateIf(job.ID, func(current publishJob) bool {
		if current.Stage != publishStagePublished || !externalDistributionApprovalOK(current) ||
			current.FoodTalksNewsID != job.FoodTalksNewsID || current.FoodTalksNewsID <= 0 {
			return false
		}
		if cardVersioned && !externalDistributionVersionMatches(cardVersion, current) {
			return false
		}
		for _, lane := range plan.lanes {
			target, ok := cfg.target(lane.AccountID)
			if !ok || !externalDistributionLaneEligible(current, target, cfg, mode) {
				return false
			}
		}
		for accountID, editedAt := range plan.draftEditedAt {
			if draft, _ := externalDraftFor(current, accountID); draft.EditedAt != editedAt {
				return false
			}
		}
		return true
	}, func(current *publishJob) {
		for _, lane := range plan.lanes {
			if i := externalLaneIndex(*current, lane.AccountID); i >= 0 {
				current.ExternalDistributionLanes[i] = lane
			} else {
				current.ExternalDistributionLanes = append(current.ExternalDistributionLanes, lane)
			}
		}
		for _, result := range plan.checked {
			if _, exists := externalDraftFor(*current, result.target.ID); exists || len(result.issues) > 0 || result.autoCover != "" || result.captionsChanged || result.imagesChanged {
				recordExternalPreflight(current, result.target, result.issues, result.candidates, material, requestedAt)
			}
			if result.captionsChanged {
				draft, _ := externalDraftFor(*current, result.target.ID)
				draft.Captions = result.captions
				setExternalDraft(current, draft)
			}
			if result.imagesChanged {
				draft, _ := externalDraftFor(*current, result.target.ID)
				draft.Images = result.images
				setExternalDraft(current, draft)
			}
			if result.autoCover != "" {
				draft, _ := externalDraftFor(*current, result.target.ID)
				draft.CoverURL = result.autoCover
				setExternalDraft(current, draft)
			}
		}
		noteExternalReminderProgress(current)
		if len(externalDistributionMissingAutoTargets(*current, cfg)) == 0 {
			current.ExternalDistributionAutoPending = ""
			current.ExternalDistributionAutoError = ""
		}
		enqueueExternalDistributionCardUpdate(current)
	})
}
