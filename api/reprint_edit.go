package main

import (
	"context"
	"errors"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

const recheckReprint = "recheck_reprint"

func (j publishJob) editableTestReprint() bool {
	return reprintOpsLine.owns(j) && j.FoodTalksSite == foodTalksSiteTest && j.draftOnTestSite() && j.FoodTalksNewsID > 0
}

func reprintFieldsMatch(j publishJob, live foodtalks.NewsDetail) bool {
	kind, source := siteSourceFor(j)
	return live.Title == j.Title && live.Author == strings.TrimSpace(j.Author) && live.CoverImg == j.CoverURL &&
		live.Summary == j.Summary && live.SourceType == kind && live.SourceName == source
}

// 读取网站上已经保存的草稿。重审入口不具备发布权限，发布入口也不能沿用改稿前的同意。
func (p *publishPipeline) syncReprintDraft(ctx context.Context, ft foodTalksAPI, j publishJob) (foodtalks.NewsDetail, bool, error) {
	live, err := ft.GetNews(ctx, j.FoodTalksNewsID)
	if err != nil {
		return live, false, publishCheckUnavailable("读取测试站草稿失败，未覆盖：%w", err)
	}
	if live.ID != j.FoodTalksNewsID || live.IsBanned != 0 {
		return live, false, errors.New("测试站资讯编号不符或已经下线，未写入")
	}
	if live.PublishStatus == foodtalks.PublishStatusPublished && j.Stage == publishStagePublicizing {
		if _, err := p.ackManualCMSPublication(ctx, j.ID); err != nil {
			return live, false, err
		}
		return live, false, errPublishContentSuperseded
	}
	if live.PublishStatus != foodtalks.PublishStatusDraft {
		return live, false, errors.New("测试站稿件已不是草稿，未写入")
	}
	if reprintFieldsMatch(j, live) && publishRenderOutputHash(live.Content) == j.DraftContentHash {
		return live, false, nil
	}
	src, name := siteSourceFor(j)
	if live.SourceType != src || live.SourceName != name {
		return live, false, errors.New("来源已变更，请先核实转载授权并恢复原出处")
	}
	if strings.TrimSpace(live.Title) == "" || siteBody(live.Content) == "" || publishHTMLWechatTrailerLeak(live.Content) != "" {
		return live, false, errors.New("请检查测试站标题、正文和原公众号导流内容，修改后再重审")
	}
	_, ok, err := p.store.UpdateIf(j.ID, func(cur publishJob) bool {
		if publishWorkersPaused() || !cur.editableTestReprint() || cur.TrailerRepairState != "" || cur.FoodTalksNewsID != j.FoodTalksNewsID || cur.DraftContentHash != j.DraftContentHash {
			return false
		}
		if j.Stage == publishStagePublicizing {
			return j.publicizeAttempt().matches(cur)
		}
		return cur.Stage == publishStageAwaitingReview && cur.Stage == j.Stage && publishReviewCardVersion(cur) == publishReviewCardVersion(j)
	}, func(cur *publishJob) {
		if cur.CoverURL != live.CoverImg {
			cur.ReviewCoverImgKey, cur.ReviewThumbImgKey = "", ""
		}
		cur.Title, cur.ContentHTML, cur.Summary, cur.Author, cur.CoverURL = live.Title, live.Content, live.Summary, live.Author, live.CoverImg
		cur.DraftContentHash = publishRenderOutputHash(live.Content)
		cur.ReprintCMSEdited = true
		cur.ContentVersion++
		freezePublishContent(cur, pipelineNow(p))
		cur.Stage = publishStageAssessingReview
		cur.publishJobReview = publishJobReview{}
		cur.AutoPublishEligible = false
		cur.CrossDuplicate = nil
		cur.RiskLevel, cur.RiskHeadline, cur.RiskNotes, cur.RiskRaw = "", "", "", ""
		cur.RiskItems = nil
		cur.machineReview = machineReview{reviewHold, "测试站后台已改稿，请预览新版本后人工确认"}
		cancelPublishNotification(cur)
	})
	if err != nil {
		return live, false, err
	}
	if !ok {
		return live, false, errPublishContentSuperseded
	}
	return live, true, nil
}

func (p *publishPipeline) recheckEditedReprint(ctx context.Context, j publishJob) reviewCardOutcome {
	if publishWorkersPaused() || !j.editableTestReprint() || j.TrailerRepairState != "" || j.Stage != publishStageAwaitingReview || j.MachineReview == reviewBlock || publishReviewCardVersion(j) == "" {
		return reviewCardOutcome{toastType: "error", toastContent: "只能重审测试站待审转载稿，请核对当前状态"}
	}
	ft, err := p.siteAPI(j)
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: "暂时无法连接测试站，请稍后重试"}
	}
	readCtx, cancel := context.WithTimeout(ctx, 1700*time.Millisecond)
	defer cancel()
	_, changed, err := p.syncReprintDraft(readCtx, ft, j)
	if err != nil {
		if errors.Is(err, errPublishCheckUnavailable) {
			return reviewCardOutcome{toastType: "error", toastContent: "未读到测试站现稿，请确认已保存后重试"}
		}
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	if !changed {
		return reviewCardOutcome{toastType: "info", toastContent: "未检测到改动，请先在测试站后台保存草稿。未发布。"}
	}
	p.spawn(func() { p.runJob(j.ID) })
	return reviewCardOutcome{toastType: "success", toastContent: "已读取改稿，检查后请在原卡预览并重新确认。未发布。"}
}
