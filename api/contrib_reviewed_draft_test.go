package main

import (
	"context"
	"errors"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

type reviewedDraftSite struct {
	contribSiteAPI
	draft                 foodtalks.NewsDetail
	reads, writes, failAt int
	readErr               error
}

func (s *reviewedDraftSite) GetNews(context.Context, int64) (foodtalks.NewsDetail, error) {
	s.reads++
	if s.reads == s.failAt {
		return foodtalks.NewsDetail{}, s.readErr
	}
	return s.draft, nil
}

func (s *reviewedDraftSite) UpdateNews(_ context.Context, n foodtalks.News) error {
	s.writes++
	s.draft = foodtalks.NewsDetail{ID: n.ID, PublishStatus: n.PublishStatus, Title: n.Title, Content: n.Content}
	return nil
}

func TestContribReviewedFirstDraftNeedsFreshReview(t *testing.T) {
	for _, tc := range []struct {
		name   string
		failAt int
	}{
		{"写前读失败", 1},
		{"写后读失败", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// 只入库，手动推进和读回任务，避免后台调度与断言竞争。
			env := newContribTestEnv(t)
			p := env.p
			site := &reviewedDraftSite{
				draft:  foodtalks.NewsDetail{ID: 31, PublishStatus: foodtalks.PublishStatusDraft, Content: "已核对"},
				failAt: tc.failAt, readErr: errors.New("读回中断"),
			}
			p.site = func() (contribSiteAPI, error) { return site, nil }
			job, _, err := p.store.submit(env.sub(t, 1, "资讯"))
			if err != nil {
				t.Fatal(err)
			}
			review := func(j *contribJob) {
				j.Stage, j.FailedStage = contribStageFailed, contribStageStaging
				p.restartJob(j)
			}
			job, err = p.store.Update(job.ID, func(j *contribJob) {
				j.NewsID, j.StagingIntentAt, j.HTML = 31, "2026-01-02T03:04:05Z", "<p>投稿</p>"
				review(j)
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stepStage(job); !errors.Is(err, site.readErr) || site.writes != tc.failAt-1 {
				t.Fatalf("未到达指定读回，错误 %v，更新 %d 次", err, site.writes)
			}
			site.draft.Content = "核对后又改过"
			reads, writes := site.reads, site.writes
			job, err = p.store.byID(job.ID)
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stepStage(job); !errors.Is(err, errContribNeedsPerson) ||
				site.reads != reads || site.writes != writes || site.draft.Content != "核对后又改过" {
				t.Fatalf("自动重试应转人工并保留改稿，错误 %v，读 %d 次，写 %d 次，正文 %q",
					err, site.reads-reads, site.writes-writes, site.draft.Content)
			}
			job, err = p.store.Update(job.ID, review)
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stepStage(job); err != nil {
				t.Fatal(err)
			}
			job, err = p.store.byID(job.ID)
			if err != nil {
				t.Fatal(err)
			}
			if site.writes != writes+1 || site.draft.ID != 31 || site.draft.Content != job.HTML ||
				job.NewsID != 31 || job.Stage != contribStageAwaitingReview || job.StagedVersion != job.Version ||
				job.StagedFingerprint != contribNewsDraftFingerprint(site.draft) {
				t.Fatalf("再次核对后应更新原草稿一次并保存基准，更新 %d 次，编号 %d，阶段 %s", site.writes-writes, job.NewsID, job.Stage)
			}
		})
	}
}

// 撤销核对和记录失败都没能保存时，任务文件仍停在刚核对过的状态。
func TestContribStoredDraftRetryNeedsNewReview(t *testing.T) {
	env := newContribTestEnv(t)
	store := env.p.store
	job, _, err := store.submit(env.sub(t, 1, "资讯"))
	if err != nil {
		t.Fatal(err)
	}
	job, err = store.Update(job.ID, func(j *contribJob) {
		j.NewsID, j.StagingIntentAt, j.HTML = 31, "2026-01-02T03:04:05Z", "<p>投稿</p>"
		j.Stage, j.FailedStage = contribStageFailed, contribStageStaging
		restartContrib(j)
	})
	if err != nil {
		t.Fatal(err)
	}

	// 新实例仅能取得上次成功保存的任务，不能继承上次人工核对的放行。
	site := &reviewedDraftSite{
		draft: foodtalks.NewsDetail{ID: 31, PublishStatus: foodtalks.PublishStatusDraft, Content: "核对后又改过"},
	}
	next := &contribPipeline{store: store, now: env.p.now, site: func() (contribSiteAPI, error) { return site, nil }}
	job, err = next.store.byID(job.ID)
	if err != nil || job.Stage != contribStageStaging || job.DraftRetry == nil {
		t.Fatalf("应能读到上次核对记录，阶段 %s，错误 %v", job.Stage, err)
	}
	if err := next.stepStage(job); !errors.Is(err, errContribNeedsPerson) ||
		site.reads != 0 || site.writes != 0 || site.draft.Content != "核对后又改过" {
		t.Fatalf("新实例必须重新核对，错误 %v，读 %d 次，写 %d 次，正文 %q", err, site.reads, site.writes, site.draft.Content)
	}
}
