package main

import (
	"context"
	"errors"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// 首次出卡和查重后重新送审都只认最新批次。旧页面不能通过，也不能退回。
func approveNextContribNewsBatch(t *testing.T, p *contribPipeline, prev, next contribJob) {
	t.Helper()
	if next.ID != prev.ID || next.Version != prev.Version || next.Stage != contribStageAwaitingReview ||
		next.CardBatch != prev.CardBatch+1 || next.PublishIntent != "" {
		t.Fatalf("同版送审应只增加一批，原批次 %d，当前 %d，状态 %s", prev.CardBatch, next.CardBatch, next.Stage)
	}
	if prev.Stage == contribStagePublishing {
		if next.Duplicate == nil || !next.Duplicate.found() || (prev.Duplicate != nil && *prev.Duplicate == *next.Duplicate) ||
			next.NewsID != prev.NewsID || next.StagedVersion != prev.StagedVersion || next.StagedFingerprint != prev.StagedFingerprint {
			t.Fatal("查重重新送审时应记下新撞稿并沿用已核对的原稿")
		}
	}
	if _, err := p.approveWithName(prev.ID, prev.Version, prev.CardBatch, "old", "旧页面"); err == nil {
		t.Fatal("上一批次仍能通过")
	}
	if _, err := p.returnForRevisionWithName(prev.ID, prev.Version, prev.CardBatch, "修改", "old", "旧页面"); err == nil {
		t.Fatal("上一批次仍能退回")
	}
	approved, err := p.approveWithName(next.ID, next.Version, next.CardBatch, "editor", "编辑")
	if err != nil {
		t.Fatal(err)
	}
	if approved.Stage != contribStagePublishing || approved.CardBatch != next.CardBatch ||
		approved.ReviewedBy != "editor" || approved.StagedFingerprint != next.StagedFingerprint ||
		(next.Duplicate != nil && (approved.Duplicate == nil || *approved.Duplicate != *next.Duplicate)) {
		t.Fatal("本批审批没有按原草稿进入发布")
	}
}

type retryContribNewsReader struct {
	contribSiteAPI
	change func(*foodtalks.NewsDetail)
}

func (r retryContribNewsReader) GetNews(ctx context.Context, id int64) (foodtalks.NewsDetail, error) {
	d, err := r.contribSiteAPI.GetNews(ctx, id)
	if err == nil && r.change != nil {
		r.change(&d)
	}
	return d, err
}

func TestContribNewsRetryRechecksApprovedDraft(t *testing.T) {
	env := newContribTestEnv(t)
	submitted, _, err := env.p.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	review := waitContribStage(t, env.p, submitted.ID, contribStageAwaitingReview)
	site := retryContribNewsReader{contribSiteAPI: env.site}
	env.p.site = func() (contribSiteAPI, error) { return site, nil }
	site.change = func(d *foodtalks.NewsDetail) { d.Content += "后台改稿" }
	approveNextContribNewsBatch(t, env.p, submitted, review)
	failed := waitContribStage(t, env.p, review.ID, contribStageFailed)
	if failed.FailedStage != contribStagePublishing || failed.PublishIntent != "" ||
		failed.StagedFingerprint == "" || failed.StagedFingerprint != review.StagedFingerprint {
		t.Fatal("公开前的改稿应停下，保留草稿基准且不登记公开意图")
	}

	// 后续手动推进，避免重跑和后台调度同时写稿。
	retry, err := env.p.store.Update(failed.ID, restartContrib)
	if err != nil {
		t.Fatal(err)
	}
	if retry.Stage != contribStagePublishing || retry.StagedFingerprint != review.StagedFingerprint ||
		retry.NewsID != review.NewsID || retry.CardBatch != review.CardBatch || retry.PublishIntent != "" {
		t.Fatalf("重跑应保留稿号、草稿基准和审批批次，得到稿号 %d，基准长度 %d，批次 %d",
			retry.NewsID, len(retry.StagedFingerprint), retry.CardBatch)
	}
	for _, tc := range []struct {
		name   string
		change func(*foodtalks.NewsDetail)
	}{
		{"同文换号", func(d *foodtalks.NewsDetail) { d.ID++ }},
		{"同号改稿", func(d *foodtalks.NewsDetail) { d.Title += "改" }},
		{"后台已公开", func(d *foodtalks.NewsDetail) { d.PublishStatus = foodtalks.PublishStatusPublished }},
	} {
		site.change = tc.change
		if err := env.p.stepPublish(retry); !errors.Is(err, errContribNeedsPerson) {
			t.Fatalf("%s应停下核对，得到 %v", tc.name, err)
		}
		got, err := env.p.store.byID(retry.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(env.site.snapshot()) != 1 || got.PublishIntent != "" || got.ArticleURL != "" || got.PublishedAt != "" ||
			got.StagedFingerprint != review.StagedFingerprint || got.CardBatch != review.CardBatch {
			t.Fatalf("%s不应写入、认领公开结果或更改原批次", tc.name)
		}
	}
	site.change = nil
	if err := env.p.stepPublish(retry); err != nil {
		t.Fatal(err)
	}
	got, err := env.p.store.byID(retry.ID)
	if err != nil {
		t.Fatal(err)
	}
	writes := env.site.snapshot()
	if len(writes) != 2 || writes[1].ID != review.NewsID || writes[1].PublishStatus != foodtalks.PublishStatusPublished ||
		got.Stage != contribStagePublished || got.ArticleURL == "" || got.PublishedAt == "" ||
		got.PublishIntent == "" || got.StagedFingerprint != got.PublishIntent || got.CardBatch != review.CardBatch {
		t.Fatal("恢复原稿后只应公开一次，并按本次意图记回执")
	}
}
