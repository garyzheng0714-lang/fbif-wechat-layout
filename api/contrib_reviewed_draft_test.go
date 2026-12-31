package main

import (
	"context"
	"errors"
	"reflect"
	"strings"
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

// 读到后台那篇以后，任务就存不下了。
type unsavedCopySite struct {
	*reviewedDraftSite
	store *contribJobStore
	dir   string
}

func (s unsavedCopySite) GetNews(ctx context.Context, id int64) (foodtalks.NewsDetail, error) {
	s.store.Path = s.dir
	return s.reviewedDraftSite.GetNews(ctx, id)
}

// 人核对过的重写不和旧值比，点的人又不一定看到了最新的改稿：盖之前把后台那篇整份留进任务，留不成就不写。
func TestContribReviewedRewriteKeepsDraftCopy(t *testing.T) {
	old := foodtalks.NewsDetail{
		ID: 31, PublishStatus: foodtalks.PublishStatusDraft, Title: "编辑改题", Content: "<p>编辑改稿</p>", Summary: "编辑改摘要",
	}
	env := newContribTestEnv(t)
	p := env.p
	site := &reviewedDraftSite{draft: old}
	p.site = func() (contribSiteAPI, error) { return site, nil }
	job, _, err := p.store.submit(env.sub(t, 1, "资讯"))
	if err != nil {
		t.Fatal(err)
	}
	review := func(j *contribJob) {
		j.Stage, j.FailedStage = contribStageFailed, contribStageStaging
		p.restartJob(j)
	}
	if job, err = p.store.Update(job.ID, func(j *contribJob) { j.NewsID, j.HTML = 31, "<p>投稿</p>"; review(j) }); err != nil {
		t.Fatal(err)
	}
	for range 3 { // 反复重跑，同样的只留一份
		if err := p.stepStage(job); err != nil {
			t.Fatal(err)
		}
		if job, err = p.store.Update(job.ID, review); err != nil {
			t.Fatal(err)
		}
	}
	if k := job.Overwritten; site.writes != 3 || len(k) != 2 || !reflect.DeepEqual(k[0], old) || k[1].Content != job.HTML {
		t.Fatalf("写了 %d 次，应留下编辑那份和自己写的那份，实际 %+v", site.writes, k)
	}

	site.draft = old
	p.site = func() (contribSiteAPI, error) { return unsavedCopySite{site, p.store, t.TempDir()}, nil }
	if err := p.stepStage(job); err == nil || site.writes != 3 || !reflect.DeepEqual(site.draft, old) {
		t.Fatalf("留不成底就不能写，错误 %v，共写 %d 次，正文 %q", err, site.writes, site.draft.Content)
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

// 只在建稿已完成、首次读回之前，改变同一篇稿的一项字段。
type firstDraftEcho struct {
	contribSiteAPI
	detail         foodtalks.NewsDetail
	change         func(*foodtalks.NewsDetail)
	creates, reads int
}

func (s *firstDraftEcho) CreateNews(_ context.Context, n foodtalks.News) (int64, error) {
	s.creates++
	s.detail = foodtalks.NewsDetail{ID: 31, PublishStatus: n.PublishStatus, Title: n.Title, Content: n.Content}
	return s.detail.ID, nil
}

func (s *firstDraftEcho) GetNews(_ context.Context, id int64) (foodtalks.NewsDetail, error) {
	s.reads++
	if id != s.detail.ID {
		return foodtalks.NewsDetail{}, errors.New("读回请求编号错误")
	}
	if s.change != nil && s.reads == 1 {
		s.change(&s.detail)
	}
	return s.detail, nil
}

func TestContribFirstDraftReadbackMatchesWrite(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*foodtalks.NewsDetail)
	}{
		{"原样回读", nil},
		{"同号改标题", func(d *foodtalks.NewsDetail) { d.Title += "（编辑修订）" }},
		{"同号改正文", func(d *foodtalks.NewsDetail) { d.Content += "<p>编辑补充</p>" }},
		{"同号变公开", func(d *foodtalks.NewsDetail) { d.PublishStatus = foodtalks.PublishStatusPublished }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newContribTestEnv(t)
			p := env.p
			site := &firstDraftEcho{change: tc.change}
			p.site = func() (contribSiteAPI, error) { return site, nil }
			job, _, err := p.store.submit(env.sub(t, 1, "投稿标题"))
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stepPrepare(job); err != nil {
				t.Fatal(err)
			}
			job, err = p.store.byID(job.ID)
			if err != nil {
				t.Fatal(err)
			}
			stageErr := p.stepStage(job)
			got, err := p.store.byID(job.ID)
			if err != nil {
				t.Fatal(err)
			}
			if site.creates != 1 || site.reads != 1 || got.NewsID != 31 {
				t.Fatalf("应只建一次并读回原编号，建 %d 读 %d 编号 %d", site.creates, site.reads, got.NewsID)
			}
			if tc.change == nil {
				if stageErr != nil || got.Stage != contribStageAwaitingReview || got.StagedVersion != got.Version ||
					got.StagedFingerprint != contribNewsDraftFingerprint(site.detail) {
					t.Fatalf("原样回读应保存基准并送审，阶段 %s 错误 %v", got.Stage, stageErr)
				}
				return
			}
			if !errors.Is(stageErr, errContribNeedsPerson) || got.Stage == contribStageAwaitingReview ||
				got.StagedVersion != 0 || got.hasDraftBaseline() || got.StagingIntentAt == "" {
				t.Fatalf("写后内容不符不得送审或采用读回稿作为基准，阶段 %s 版本 %d 已有基准 %t 错误 %v", got.Stage, got.StagedVersion, got.hasDraftBaseline(), stageErr)
			}
		})
	}
}

type changedDraftSite struct {
	*reviewedDraftSite
	edited foodtalks.NewsDetail
}

func (s *changedDraftSite) UpdateNews(ctx context.Context, n foodtalks.News) error {
	if err := s.reviewedDraftSite.UpdateNews(ctx, n); err != nil {
		return err
	}
	if s.writes == 1 {
		s.draft = s.edited
	}
	return nil
}

func TestContribUpdateReadbackNeedsFreshReview(t *testing.T) {
	for _, manual := range []bool{false, true} {
		name := "写后被还原为上版"
		if manual {
			name = "核对重试后又被改稿"
		}
		t.Run(name, func(t *testing.T) {
			env := newContribTestEnv(t)
			p := env.p
			prior := foodtalks.NewsDetail{ID: 31, Title: "资讯", Content: "上版正文", PublishStatus: foodtalks.PublishStatusDraft}
			site := &changedDraftSite{reviewedDraftSite: &reviewedDraftSite{draft: prior}, edited: prior}
			p.site = func() (contribSiteAPI, error) { return site, nil }
			// 先按原稿退回，再交新版。只留下第二版内容的旧任务已无法核对第一版。
			job, _, err := p.store.submit(env.sub(t, 1, prior.Title))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := p.store.Update(job.ID, func(j *contribJob) {
				j.Stage, j.HTML = contribStageReturned, prior.Content
				j.NewsID, j.StagedVersion, j.StagedFingerprint = prior.ID, j.Version, contribNewsDraftFingerprint(prior)
			}); err != nil {
				t.Fatal(err)
			}
			job, _, err = p.store.submit(env.sub(t, 2, prior.Title))
			if err != nil {
				t.Fatal(err)
			}
			review := func(p *contribPipeline, j *contribJob) {
				j.Stage, j.FailedStage = contribStageFailed, contribStageStaging
				p.restartJob(j)
			}
			job, err = p.store.Update(job.ID, func(j *contribJob) {
				j.Stage, j.HTML = contribStageStaging, "<p>新版正文</p>"
				if manual {
					site.edited.Content = "编辑修订"
					review(p, j)
				}
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stepStage(job); !errors.Is(err, errContribNeedsPerson) || site.reads != 2 || site.writes != 1 {
				t.Fatalf("写后回读不符应转人工，读 %d 写 %d，错误 %v", site.reads, site.writes, err)
			}

			// 失败回调尚未保存。新实例只能靠更新前落盘的状态保护改稿。
			next := &contribPipeline{store: p.store, now: p.now, site: p.site, line: p.line}
			got, err := next.store.byID(job.ID)
			if err != nil || got.Stage != contribStageStaging || got.StagedVersion != 1 ||
				got.NewsID != prior.ID || got.hasDraftBaseline() {
				t.Fatalf("不能将回读改稿当作新基准，阶段 %s 版本 %d，错误 %v", got.Stage, got.StagedVersion, err)
			}
			if err := next.stepStage(got); !errors.Is(err, errContribNeedsPerson) ||
				site.writes != 1 || site.draft.Content != site.edited.Content {
				t.Fatalf("重启不能覆盖改稿，累计写 %d 次，错误 %v", site.writes, err)
			}
			got, err = next.store.Update(job.ID, func(j *contribJob) { review(next, j) })
			if err != nil {
				t.Fatal(err)
			}
			if err := next.stepStage(got); err != nil {
				t.Fatal(err)
			}
			got, err = next.store.byID(job.ID)
			if err != nil || got.NewsID != prior.ID || site.writes != 2 || site.draft.Content != job.HTML ||
				got.Stage != contribStageAwaitingReview || got.StagedVersion != job.Version || got.DraftRetry != nil ||
				got.StagedFingerprint != contribNewsDraftFingerprint(site.draft) {
				t.Fatalf("重新核对后应只更新原稿一次并送审，阶段 %s，写 %d 次，错误 %v", got.Stage, site.writes, err)
			}
		})
	}
}

// rejectedUpdateSite 更新时报 err，请求没进到业务，站上一点没动。
type rejectedUpdateSite struct {
	contribSiteAPI
	err error
}

func (s *rejectedUpdateSite) UpdateNews(ctx context.Context, n foodtalks.News) error {
	if s.err != nil {
		return s.err
	}
	return s.contribSiteAPI.UpdateNews(ctx, n)
}

// 第二版更新被 FoodTalks 当场拒收（红线 26）：站上没动，凭证好了自己接着写。
// 等的时候编辑改过草稿，或者根本不知道写没写进去，照样停下等人。
func TestContribRejectedUpdateResumesByItself(t *testing.T) {
	for _, tc := range []struct {
		name    string
		cause   error
		edited  bool
		resumes bool
	}{
		{"凭证失效", foodtalks.ErrUnauthorized, false, true},
		{"网关拦下", foodtalks.ErrGatewayBlocked, false, true},
		{"等凭证时编辑又改过", foodtalks.ErrUnauthorized, true, false},
		{"没等到结果", errors.New("连接中断"), false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// 只手动推进，避免后台调度与断言竞争。
			env := newContribTestEnv(t)
			p, ctx := env.p, context.Background()
			p.Stop()
			p.cards = nil
			site := &rejectedUpdateSite{contribSiteAPI: env.site}
			p.site = func() (contribSiteAPI, error) { return site, nil }
			job, _, err := p.store.submit(env.sub(t, 1, "投稿原题"))
			if err != nil {
				t.Fatal(err)
			}
			advance := func() contribJob {
				t.Helper()
				p.Advance(job.ID)
				j, err := p.store.byID(job.ID)
				if err != nil {
					t.Fatal(err)
				}
				return j
			}
			first := advance()
			if _, err := p.returnForRevisionWithName(job.ID, 1, first.CardBatch, "请修改", "editor", ""); err != nil {
				t.Fatal(err)
			}
			if _, changed, err := p.store.submit(env.sub(t, 2, "投稿第二版")); err != nil || !changed {
				t.Fatalf("没收下第二版，错误 %v", err)
			}

			site.err = tc.cause
			if got := advance(); got.Stage != contribStageStaging || got.RetryAt == "" || !strings.Contains(got.Error, tc.cause.Error()) {
				t.Fatalf("没写成应记下原因、排好重试，阶段 %s，错误 %s", got.Stage, got.Error)
			}
			site.err = nil
			want := "投稿第二版"
			if !tc.resumes {
				want = "投稿原题"
			}
			if tc.edited {
				want = "编辑改题"
				if err := env.site.UpdateNews(ctx, foodtalks.News{ID: first.NewsID, Title: want, Content: "<p>编辑又改</p>"}); err != nil {
					t.Fatal(err)
				}
			}

			got := advance() // 到点自己重试
			d, err := env.site.GetNews(ctx, first.NewsID)
			if err != nil || d.Title != want || got.NewsID != first.NewsID {
				t.Fatalf("后台这篇应是「%s」，实际「%s」，编号 %d，错误 %v", want, d.Title, got.NewsID, err)
			}
			if tc.resumes {
				if got.Stage != contribStageAwaitingReview || got.StagedVersion != 2 || !got.matchesDraft(d) || got.checkDraftWrite() != nil {
					t.Fatalf("凭证好了应自己写完并送审，阶段 %s，错误 %s", got.Stage, got.Error)
				}
			} else if got.Stage != contribStageFailed || got.RetryAt != "" || !strings.Contains(got.Error, "核对") {
				t.Fatalf("应停下等人核对，阶段 %s，错误 %s", got.Stage, got.Error)
			}
		})
	}
}
