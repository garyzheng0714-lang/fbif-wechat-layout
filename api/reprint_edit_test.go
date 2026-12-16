package main

import (
	"context"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestReprintEditsNeedNewReview(t *testing.T) {
	for _, action := range []string{"recheck_reprint", publishReviewApprove} {
		t.Run(action, func(t *testing.T) {
			opsEnv(t)
			e := opsReprintEnv(t, riskcheck.LevelPass)
			j := opsSubmitReprint(t, e)
			ver := publishReviewCardVersion(j)
			if !strings.Contains(cardJSON(t, buildReviewBatchCard([]publishJob{j})), "改好重审") {
				t.Error("测试站自动转载缺少改好重审入口")
			}
			kind, name := siteSourceFor(j)
			live := foodtalks.NewsDetail{SourceType: kind, SourceName: name, ID: j.FoodTalksNewsID, Title: j.Title, Author: j.Author, CoverImg: "https://cdn.example.com/editor.jpg", Summary: "编辑补充了摘要", Content: "<p>编辑修改正文</p>" + j.ContentHTML, TOC: "目录", PublishStatus: foodtalks.PublishStatusDraft}
			e.ft.newsByID = map[int64]foodtalks.NewsDetail{live.ID: live}
			out := e.pipeline.handleReviewDecisionCardAction(t.Context(), j, "ou_reviewer", reviewCardActionValue{Action: action, ReviewVersion: ver})
			cur := mustJob(t, e, j.ID)
			if out.toastType == "error" || cur.Stage != publishStageAwaitingReview || cur.ContentHTML != live.Content || cur.Summary != live.Summary || cur.AutoPublishEligible || cur.ReviewedBy != "" || cur.ApprovedRiskVersion != "" || publishReviewCardVersion(cur) == ver || len(e.ft.updateIDs) != 0 {
				t.Fatalf("改稿必须重审且不能覆盖或发布 %s %s %s", cur.Stage, cur.Error, out.toastContent)
			}
			if reviewSquareCoverURL(t.Context(), cur, nil) != live.CoverImg {
				t.Fatal("不应再回原文取旧封面")
			}
			if _, err := e.pipeline.reviewWithRiskVersion(t.Context(), j.ID, publishReviewApprove, "ou_reviewer", ver); err == nil {
				t.Fatal("旧卡不应通过")
			}
			e.ft.forbidPublish = false
			if _, err := e.pipeline.reviewWithRiskVersion(t.Context(), j.ID, publishReviewApprove, "ou_reviewer", publishReviewCardVersion(cur)); err != nil {
				t.Fatal(err)
			}
			done := mustJob(t, e, j.ID)
			if done.Stage != publishStagePublished || len(e.ft.updateIDs) != 1 || e.ft.lastPut.Content != withReprintEditorLine(live.Content, "张三") || e.ft.lastPut.Summary != live.Summary || e.ft.lastPut.TOC != live.TOC || done.SiteContentHash != publishRenderOutputHash(e.ft.lastPut.Content) {
				t.Fatalf("人工确认后应发改过的版本 %s %s %s", done.Stage, done.Error, done.MachineReviewReason)
			}
		})
	}
}

func TestReprintRepairPreservesStatusAndEdits(t *testing.T) {
	for _, stage := range []string{publishStageAwaitingReview, publishStagePublished} {
		t.Run(stage, func(t *testing.T) {
			opsEnv(t)
			e := opsReprintEnv(t, riskcheck.LevelPass)
			j := opsSubmitReprint(t, e)
			live := e.ft.newsByID[j.FoodTalksNewsID]
			if stage == publishStagePublished {
				e.ft.forbidPublish = false
				var err error
				_, err = e.pipeline.reviewWithRiskVersion(t.Context(), j.ID, publishReviewApprove, "ou_reviewer", publishReviewCardVersion(j))
				j = mustJob(t, e, j.ID)
				if err != nil || j.Stage != stage {
					t.Fatal(err, j.Stage)
				}
				live.Content = e.ft.lastPut.Content
				live.PublishStatus = foodtalks.PublishStatusPublished
				j, err = e.store.Update(j.ID, func(cur *publishJob) { cur.SiteContentHash = "" })
				if err != nil {
					t.Fatal(err)
				}
			}
			e.pipeline.render = func(_ context.Context, _, _, _ string, _ bool) (publishRenderResult, error) {
				return successfulPublishRenderResult("<p>修正版</p>"+testPublishRenderedHTML, testPublishResolvedRule()), nil
			}
			before := len(e.ft.updateIDs)
			for _, field := range []string{"title", "html", "state", "id", "source", "banned"} {
				edited := live
				switch field {
				case "title":
					edited.Title += "（修改）"
				case "html":
					edited.Content += " "
				case "state":
					edited.PublishStatus = 1 - live.PublishStatus
				case "id":
					edited.ID++
				case "source":
					edited.SourceName = "新来源"
				case "banned":
					edited.IsBanned = 1
				}
				e.ft.newsByID[live.ID] = edited
				if _, err := e.pipeline.repairWechatTrailer(t.Context(), j.ID, live.ID, stage); err == nil || len(e.ft.updateIDs) != before {
					t.Fatalf("不能覆盖 %s", field)
				}
			}
			e.ft.newsByID[live.ID] = live
			if _, err := e.pipeline.repairWechatTrailer(t.Context(), j.ID, live.ID+1, stage); err == nil {
				t.Fatal("错误目标")
			}
			if stage == publishStageAwaitingReview {
				if _, err := e.pipeline.repairPublishedWechatTrailer(t.Context(), j.ID); err == nil {
					t.Fatal("普通入口不得改草稿")
				}
			}
			next, err := e.pipeline.repairWechatTrailer(t.Context(), j.ID, live.ID, stage)
			if err != nil {
				t.Fatal(err)
			}
			if next.Stage != j.Stage || next.ArticleURL != j.ArticleURL || next.PublishedAt != j.PublishedAt || len(e.ft.updateIDs) != before+1 || e.ft.updateIDs[before] != live.ID || e.ft.lastPut.PublishStatus != live.PublishStatus || !strings.Contains(e.ft.lastPut.Content, "修正版") {
				t.Fatal("只能原地更新排版，不能更改状态、链接、时间")
			}
			if stage == publishStageAwaitingReview && (next.DraftContentHash != publishRenderOutputHash(e.ft.lastPut.Content) || next.AutoPublishEligible || next.SiteContentHash != "" || publishReviewCardVersion(next) == publishReviewCardVersion(j)) {
				t.Fatal("修复后应以新版本等待确认")
			}
			if stage == publishStagePublished && strings.Count(e.ft.lastPut.Content, "责任编辑：张三") != 1 {
				t.Fatal("保留责任编辑")
			}
		})
	}
}
