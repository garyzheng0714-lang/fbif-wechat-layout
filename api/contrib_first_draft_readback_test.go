package main

import (
	"context"
	"errors"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

type contribFirstReadbackSite struct {
	contribSiteAPI
	draft foodtalks.NewsDetail
	reads int
}

func (s *contribFirstReadbackSite) GetNews(_ context.Context, id int64) (foodtalks.NewsDetail, error) {
	s.reads++
	d := s.draft
	d.ID = id
	return d, nil
}

func TestContribFirstReadbackMissingBaselineNeedsReview(t *testing.T) {
	var j contribJob
	j.Stage, j.Version, j.NewsID = contribStageStaging, 1, 31
	j.StagingIntentAt = "2026-01-02T03:04:05Z"
	site := &contribFirstReadbackSite{draft: foodtalks.NewsDetail{
		Title: "资讯", Content: "后台人工改稿", PublishStatus: foodtalks.PublishStatusDraft,
	}}
	p := &contribPipeline{}
	ctx := context.Background()
	if _, err := p.checkUntouched(ctx, site, j); !errors.Is(err, errContribNeedsPerson) {
		t.Errorf("未读回过的草稿应转人工，得到 %v", err)
	}

	// 管理员核对后点重跑，仍须经过正常的站点读回。
	j.Stage, j.FailedStage = contribStageFailed, contribStageStaging
	restartContrib(&j)
	if j.Stage != contribStageStaging || j.NewsID != 31 || j.StagingIntentAt != "" {
		t.Fatalf("人工重跑应沿用已核对的草稿，阶段 %s，编号 %d，意图 %q", j.Stage, j.NewsID, j.StagingIntentAt)
	}
	reads := site.reads
	if _, err := p.checkUntouched(ctx, site, j); err != nil || site.reads != reads+1 {
		t.Fatalf("人工重跑未正常核对现有草稿，读回次数 %d，错误 %v", site.reads-reads, err)
	}
}
