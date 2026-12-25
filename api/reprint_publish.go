package main

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// 转载待审时只有本地定稿。错别字复核与文章线共用，结果和风险项同卡展示。
func (p *publishPipeline) stageReprint(ctx context.Context, job publishJob, news foodtalks.News, evidence reviewEvidence) error {
	proof := p.reprintProofread(ctx, job)
	updated, swapped, err := p.store.UpdateIf(job.ID, func(cur publishJob) bool {
		return cur.Stage == publishStageStaging && cur.ContentVersion == job.ContentVersion && cur.ContentFrozenVersion == job.ContentVersion &&
			cur.FoodTalksNewsID == job.FoodTalksNewsID && cur.ContentHTML == job.ContentHTML && publishReviewCardVersion(cur) == publishReviewCardVersion(job)
	}, func(j *publishJob) {
		j.ReprintNews = &news
		j.ProofreadReminder = proof
		j.ReprintPolicyBlock = evidence.prohibited
		if j.Group != nil && (reprintProofIncomplete(*j) || len(proof.Findings) > 0) {
			evidence.problem = "校对有待核实的内容，请确认后再发"
		}
		j.flow().gradeAtEntry(j, evidence, pipelineNow(p))
		j.Stage, j.FailedStage, j.Error = publishStageAwaitingReview, "", ""
		p.enqueueReviewNotification(j)
	})
	if err != nil {
		return err
	}
	if !swapped {
		return errPublishContentSuperseded
	}
	if updated.groupMayPublish(opsReprint, pipelineNow(p)) {
		// 复用原有版本核对与审核落盘。仍在本次 worker 内，下一步才能写入 FoodTalks。
		if _, approveErr := p.reviewWithRiskVersion(ctx, updated.ID, publishReviewApprove, updated.Group.Actor, publishReviewCardVersion(updated), reviewNotes{group: true}); approveErr == nil {
			return nil
		}
	}
	updated.flow().firstReviewCard(p, updated)
	return nil
}

// 仅在审批、查重、授权复核都通过且持有同站写锁时调用。读不到来源时不猜测它是否已存在。
func reprintSourceID(ctx context.Context, ft foodTalksAPI, name string) (int64, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, errors.New("缺少转载来源，请先核实出处")
	}
	tags, err := ft.ListTagsByType(ctx, foodtalks.TagTypeArticleSource, name)
	if err != nil {
		return 0, fmt.Errorf("未能核对转载来源：%w", err)
	}
	if id := foodtalks.MatchSourceID(tags, name); id > 0 {
		return id, nil
	}
	id, err := ft.CreateTagByName(ctx, foodtalks.TagTypeArticleSource, name)
	if err != nil {
		return 0, fmt.Errorf("未能添加转载来源：%w", err)
	}
	if id <= 0 {
		return 0, errors.New("没有收到转载来源编号，请核对来源")
	}
	return id, nil
}

func (j publishJob) canCreateReprint(current publishJob) bool {
	return !publishWorkersPaused() && j.publicizeAttempt().matches(current) &&
		validPersistedPublishApproval(current) && current.ReviewedByName == j.ReviewedByName &&
		current.StagingIntentKey == "" && !current.retiredOps()
}

var errReprintRefused = errors.New("FoodTalks 退回转载稿")

// 转载建稿时已经批准，拒收须回到发布步骤，不能退回发卡前。
func reprintCreateIntent() siteIntent {
	in := siteIntentCreate
	in.from = publishStagePublicizing
	in.failedNote, in.unsureNote = publishNotificationPublicizeFailed, publishNotificationPublicizeUncertain
	return in
}
