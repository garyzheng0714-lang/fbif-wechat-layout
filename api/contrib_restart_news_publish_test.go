package main

import (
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
