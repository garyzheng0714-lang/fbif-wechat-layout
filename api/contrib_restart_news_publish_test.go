package main

import (
	"context"
	"errors"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestRestartContribNewsPublishKeepsDraftAndIntent(t *testing.T) {
	draft := foodtalks.NewsDetail{PublishStatus: foodtalks.PublishStatusDraft, Title: "资讯", Content: "草稿"}
	fingerprint := contribNewsFingerprint(draft)
	var j contribJob
	j.Stage, j.FailedStage = contribStageFailed, contribStagePublishing
	j.NewsID, j.Version, j.StagedVersion = 73, 2, 2
	j.StagedFingerprint = fingerprint
	if j.flash() {
		t.Fatal("测试需要资讯投稿")
	}
	t.Run("公开前失败", func(t *testing.T) {
		retry := j
		restartContrib(&retry)
		if retry.Stage != contribStagePublishing || retry.NewsID != j.NewsID ||
			retry.StagedFingerprint != fingerprint || retry.PublishIntent != "" {
			t.Fatalf("重跑丢失了草稿基准或改变了公开意图，阶段 %s，编号 %d，指纹 %q，意图 %q", retry.Stage, retry.NewsID, retry.StagedFingerprint, retry.PublishIntent)
		}
	})
	t.Run("上次公开结果待确认", func(t *testing.T) {
		retry := j
		published := draft
		published.PublishStatus = foodtalks.PublishStatusPublished
		intent := contribNewsFingerprint(published)
		retry.PublishIntent = intent
		restartContrib(&retry)
		if retry.Stage != contribStagePublishing || retry.NewsID != j.NewsID ||
			retry.StagedFingerprint != fingerprint || retry.PublishIntent != intent {
			t.Fatalf("认回前必须保留草稿基准和公开意图，阶段 %s，编号 %d，指纹 %q，意图 %q", retry.Stage, retry.NewsID, retry.StagedFingerprint, retry.PublishIntent)
		}
	})
}

type restartDraftReader struct {
	contribSiteAPI
	detail foodtalks.NewsDetail
}

func (r restartDraftReader) GetNews(context.Context, int64) (foodtalks.NewsDetail, error) {
	return r.detail, nil
}

func TestCheckUntouchedRequiresRequestedNewsID(t *testing.T) {
	var reader restartDraftReader
	reader.detail.ID = 73
	reader.detail.PublishStatus = foodtalks.PublishStatusDraft
	reader.detail.Title = "相同标题"
	reader.detail.Content = "相同正文"
	var j contribJob
	j.NewsID = 73
	j.StagedFingerprint = contribNewsFingerprint(reader.detail)
	var pipeline contribPipeline
	if err := pipeline.checkUntouched(context.Background(), reader, j); err != nil {
		t.Fatal(err)
	}
	reader.detail.ID = 74
	if err := pipeline.checkUntouched(context.Background(), reader, j); !errors.Is(err, errContribNeedsPerson) {
		t.Fatalf("读回另一篇同内容资讯，应停止写入并转人工核对，得到 %v", err)
	}
}

func TestContribDraftRejectsWrongNewsBeforeFingerprint(t *testing.T) {
	env := newContribTestEnv(t)
	site := restartDraftReader{contribSiteAPI: env.site}
	site.detail.ID = 74
	site.detail.PublishStatus = foodtalks.PublishStatusDraft
	env.p.site = func() (contribSiteAPI, error) { return site, nil }
	job, _, err := env.p.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageFailed)
	if job.NewsID != 1 || job.StagedFingerprint != "" || job.StagedVersion != 0 || env.cards.sentCount() != 0 {
		t.Fatalf("不得用另一篇的读回结果送审，编号 %d，版本 %d，指纹 %q，卡片 %d", job.NewsID, job.StagedVersion, job.StagedFingerprint, env.cards.sentCount())
	}
}
