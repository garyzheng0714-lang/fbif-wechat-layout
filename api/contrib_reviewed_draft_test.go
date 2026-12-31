package main

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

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
		name           string
		failAt, writes int
	}{
		{"写前读失败", 1, 0},
		{"紧贴写入再读失败", 2, 0},
		{"写后读失败", 3, 1},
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
			if err := p.stepStage(job); !errors.Is(err, site.readErr) || site.writes != tc.writes {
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
			if err := p.stepStage(job); !errors.Is(err, errContribNeedsPerson) || site.reads != 3 || site.writes != 1 {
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

// rejectedUpdateSite 更新时报 err，请求没进到业务，站上一点没动。readAt 不是零时，改成在第几次读回报错。
type rejectedUpdateSite struct {
	contribSiteAPI
	err           error
	reads, readAt int
}

func (s *rejectedUpdateSite) GetNews(ctx context.Context, id int64) (foodtalks.NewsDetail, error) {
	if s.reads++; s.err != nil && s.reads == s.readAt {
		return foodtalks.NewsDetail{}, s.err
	}
	return s.contribSiteAPI.GetNews(ctx, id)
}

func (s *rejectedUpdateSite) UpdateNews(ctx context.Context, n foodtalks.News) error {
	if s.err != nil && s.readAt == 0 {
		return s.err
	}
	return s.contribSiteAPI.UpdateNews(ctx, n)
}

// 写第二版草稿、点通过后公开，都一样。被 FoodTalks 当场拒收（红线 26），或者写入前没读回来：站上没动，好了自己接着写，只写一次。
// 等的时候编辑改过草稿，或者根本不知道写没写进去，照样停下等人。
func TestContribRejectedUpdateResumesByItself(t *testing.T) {
	for _, tc := range []struct {
		name    string
		cause   error
		readAt  int
		edited  bool
		resumes bool
	}{
		{"凭证失效", foodtalks.ErrUnauthorized, 0, false, true},
		{"网关拦下", foodtalks.ErrGatewayBlocked, 0, false, true},
		{"等凭证时编辑又改过", foodtalks.ErrUnauthorized, 0, true, false},
		{"没等到结果", errors.New("连接中断"), 0, false, false},
		{"核对时没读回来", errors.New("连接中断"), 1, false, true},
		{"紧贴写入没读回来", errors.New("连接中断"), 2, false, true},
		{"紧贴写入没读回来，编辑又改过", errors.New("连接中断"), 2, true, false},
	} {
		for _, publish := range []bool{false, true} {
			name, title, stage, done := "写第二版，"+tc.name, "投稿第二版", contribStageStaging, contribStageAwaitingReview
			if publish {
				name, title, stage, done = "公开，"+tc.name, "投稿原题", contribStagePublishing, contribStagePublished
			}
			t.Run(name, func(t *testing.T) {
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
				if publish {
					_, err = p.approveWithName(job.ID, 1, first.CardBatch, "editor", "")
				} else if _, err = p.returnForRevisionWithName(job.ID, 1, first.CardBatch, "请修改", "editor", ""); err == nil {
					_, _, err = p.store.submit(env.sub(t, 2, title))
				}
				if err != nil {
					t.Fatal(err)
				}

				site.err, site.reads, site.readAt = tc.cause, 0, tc.readAt
				if got := advance(); got.Stage != stage || got.RetryAt == "" || !strings.Contains(got.Error, tc.cause.Error()) {
					t.Fatalf("没写成应记下原因、排好重试，阶段 %s，错误 %s", got.Stage, got.Error)
				}
				site.err = nil
				want, writes := title, 2
				switch {
				case tc.edited:
					want = "编辑改题"
					if err := env.site.UpdateNews(ctx, foodtalks.News{ID: first.NewsID, Title: want, Content: "<p>编辑又改</p>"}); err != nil {
						t.Fatal(err)
					}
				case !tc.resumes:
					want, writes = "投稿原题", 1
				}

				got := advance() // 到点自己重试
				d, err := env.site.GetNews(ctx, first.NewsID)
				if n := len(env.site.snapshot()); err != nil || d.Title != want || n != writes || got.NewsID != first.NewsID ||
					(d.PublishStatus == foodtalks.PublishStatusPublished) != (publish && tc.resumes) {
					t.Fatalf("后台这篇应是「%s」、共写 %d 次，实际「%s」、写 %d 次，公开状态 %d，编号 %d，错误 %v", want, writes, d.Title, n, d.PublishStatus, got.NewsID, err)
				}
				if tc.resumes {
					if got.Stage != done || got.StagedVersion != got.Version || !got.matchesDraft(d) || got.checkDraftWrite() != nil {
						t.Fatalf("好了应自己写完，阶段 %s，错误 %s", got.Stage, got.Error)
					}
				} else if got.Stage != contribStageFailed || got.RetryAt != "" || !strings.Contains(got.Error, "核对") {
					t.Fatalf("应停下等人核对，阶段 %s，错误 %s", got.Stage, got.Error)
				}
			})
		}
	}
}

// 核对、留底、登记意图、收回执都要落盘。不管编辑正好赶在哪一次落盘时又动了稿，他那份要么还在站上，要么在留底里。
// 只改标题、只改正文、直接在后台点了发布，动哪一处都算。
// 因此停下的，依据和意图都像没写过一样。人重新核对再点，写草稿的才写一次、留底是他最后存的那份，已经公开和停在公开那步的还是不盖。
func TestContribEditWhileSavingIsKept(t *testing.T) {
	same := func(a, b foodtalks.NewsDetail) bool {
		return a.PublishStatus == b.PublishStatus && a.Title == b.Title && a.Content == b.Content
	}
	run := func(t *testing.T, path string, change func(*foodtalks.News), nth int) bool {
		// 只手动推进，避免后台调度与断言竞争。
		env := newContribTestEnv(t)
		p, ctx := env.p, context.Background()
		p.Stop()
		p.cards = nil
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
		onSite := func() foodtalks.NewsDetail {
			t.Helper()
			d, err := env.site.GetNews(ctx, job.NewsID)
			if err != nil {
				t.Fatal(err)
			}
			return d
		}
		edit := func(change func(*foodtalks.News)) foodtalks.NewsDetail {
			t.Helper()
			d := onSite()
			n := foodtalks.News{ID: d.ID, Title: d.Title, Content: d.Content, PublishStatus: d.PublishStatus}
			change(&n)
			if err := env.site.UpdateNews(ctx, n); err != nil {
				t.Fatal(err)
			}
			return onSite()
		}
		job = advance()
		if path == "公开" {
			_, err = p.approveWithName(job.ID, 1, job.CardBatch, "editor", "")
		} else if _, err = p.returnForRevisionWithName(job.ID, 1, job.CardBatch, "请修改", "editor", ""); err == nil {
			_, _, err = p.store.submit(env.sub(t, 2, "投稿第二版"))
		}
		if path == "人工重跑" {
			edit(func(n *foodtalks.News) { n.Title, n.Content = "编辑改题", "<p>编辑改稿</p>" })
			advance()
			_, err = p.Retry(job.ID)
		}
		if err != nil {
			t.Fatal(err)
		}

		left := nth
		var edited foodtalks.NewsDetail
		p.store.OnWrite(func() {
			if left--; left == 0 {
				edited = edit(change)
			}
		})
		got := advance()
		p.store.OnWrite(nil)
		if left > 0 { // 这一步落盘不到 nth 次，都试过了
			return false
		}
		kept := func(j contribJob) bool {
			n := len(j.Overwritten)
			return n > 0 && same(j.Overwritten[n-1], edited)
		}
		if d := onSite(); !same(d, edited) && !kept(got) {
			t.Fatalf("第 %d 次落盘时编辑那份没了，站上是「%s」（状态 %d），留底 %d 份，阶段 %s", nth, d.Title, d.PublishStatus, len(got.Overwritten), got.Stage)
		}
		if got.Stage != contribStageFailed {
			return true
		}
		if got.RetryAt != "" || got.PublishIntent != "" || !strings.Contains(got.Error, errContribNeedsPerson.Error()) ||
			(path != "人工重跑" && (got.StagedFingerprint != job.StagedFingerprint || got.checkDraftWrite() != nil)) {
			t.Fatalf("第 %d 次落盘没写过站，应停下等人、依据还在，提示 %q，依据 %q，意图 %q", nth, got.Error, got.StagedFingerprint, got.PublishIntent)
		}

		writes := len(env.site.snapshot())
		if _, err := p.Retry(job.ID); err != nil {
			t.Fatal(err)
		}
		got = advance()
		d := onSite()
		writes = len(env.site.snapshot()) - writes
		if path == "公开" || edited.PublishStatus == foodtalks.PublishStatusPublished {
			if got.Stage != contribStageFailed || writes != 0 || !same(d, edited) {
				t.Fatalf("第 %d 次落盘：重跑不能盖掉编辑那份，阶段 %s，写了 %d 次，站上是「%s」（状态 %d）", nth, got.Stage, writes, d.Title, d.PublishStatus)
			}
		} else if got.Stage != contribStageAwaitingReview || writes != 1 || d.Title != "投稿第二版" || !kept(got) {
			t.Fatalf("第 %d 次落盘：重新核对后应写一次第二版、留底是编辑最后那份，阶段 %s，写了 %d 次，站上是「%s」，留底 %d 份", nth, got.Stage, writes, d.Title, len(got.Overwritten))
		}
		return true
	}
	for _, path := range []string{"正常换版", "人工重跑", "公开"} {
		for name, change := range map[string]func(*foodtalks.News){
			"改标题":  func(n *foodtalks.News) { n.Title = "编辑又改题" },
			"改正文":  func(n *foodtalks.News) { n.Content = "<p>编辑又改稿</p>" },
			"直接发布": func(n *foodtalks.News) { n.PublishStatus = foodtalks.PublishStatusPublished },
		} {
			t.Run(path+"/"+name, func(t *testing.T) {
				nth := 1
				for ; run(t, path, change, nth); nth++ {
				}
				if nth <= 3 { // 至少有写站前、写站后各一次，再加核对前或留底
					t.Fatalf("只试到 %d 次落盘，钩子没挂上", nth-1)
				}
			})
		}
	}
}

// midwayDraftSite 建稿或写稿以后，回执还没收，先做一件事。err 不空时当场回错，站上没动。
type midwayDraftSite struct {
	contribSiteAPI
	err   error
	after func()
}

func (s *midwayDraftSite) CreateNews(ctx context.Context, n foodtalks.News) (int64, error) {
	if s.err != nil {
		return 0, s.err
	}
	defer s.after()
	return s.contribSiteAPI.CreateNews(ctx, n)
}

func (s *midwayDraftSite) UpdateNews(ctx context.Context, n foodtalks.News) error {
	defer s.after()
	return s.contribSiteAPI.UpdateNews(ctx, n)
}

// 写草稿先登记，写完站再收回执，两次都只认自己那份任务。中途任务被别处改过，没写的就不写，写完的也不记成写好了，停下等人核对。
func TestContribJobChangedMidwayStopsDraftWrite(t *testing.T) {
	const elsewhere = "别处记的"
	changes := map[string]func(*contribJob){
		"退回了":     func(j *contribJob) { j.Stage = contribStageReturned },
		"换成别的投稿":  func(j *contribJob) { j.DraftID += elsewhere },
		"换了版":     func(j *contribJob) { j.Version++ },
		"编号变了":    func(j *contribJob) { j.NewsID += 7 },
		"写过的版变了":  func(j *contribJob) { j.StagedVersion += 7 },
		"依据变了":    func(j *contribJob) { j.StagedFingerprint = elsewhere },
		"旧版依据变了":  func(j *contribJob) { j.PreviousDraft = &contribDraftBaseline{Fingerprint: elsewhere} },
		"旧版依据没了":  func(j *contribJob) { j.PreviousDraft = nil },
		"别处登记了写入": func(j *contribJob) { j.DraftWriteID = elsewhere },
		"别处登记了建稿": func(j *contribJob) { j.StagingIntentAt = elsewhere },
		"有人点了重跑":  func(j *contribJob) { j.DraftRetry = &contribDraftRetry{ReviewedAt: elsewhere} },
	}
	for _, update := range []bool{false, true} {
		for _, written := range []bool{false, true} {
			for name, change := range changes {
				if name == "旧版依据没了" && !update || name == "别处登记了建稿" && written {
					continue // 建稿本来就没有旧版依据，写站以后也不看建稿意图
				}
				t.Run(fmt.Sprintf("更新=%v/写过站=%v/%s", update, written, name), func(t *testing.T) {
					// 只手动推进，避免后台调度与断言竞争。
					env := newContribTestEnv(t)
					p := env.p
					p.Stop()
					p.cards = nil
					job, _, err := p.store.submit(env.sub(t, 1, "投稿原题"))
					if err != nil {
						t.Fatal(err)
					}
					if update {
						p.Advance(job.ID)
						if job, err = p.store.byID(job.ID); err == nil {
							_, err = p.returnForRevisionWithName(job.ID, 1, job.CardBatch, "请修改", "editor", "")
						}
						if err == nil {
							_, _, err = p.store.submit(env.sub(t, 2, "投稿第二版"))
						}
						if err != nil {
							t.Fatal(err)
						}
					}
					changed := 0
					midway := func() {
						if j, err := p.store.byID(job.ID); err != nil || changed > 0 || j.Stage != contribStageStaging {
							return
						}
						changed++
						if _, err := p.store.Update(job.ID, change); err != nil {
							t.Error(err)
						}
					}
					site := &midwayDraftSite{contribSiteAPI: env.site, after: func() {}}
					p.site = func() (contribSiteAPI, error) {
						if !written {
							midway()
						}
						return site, nil
					}
					want := 0
					if written {
						site.after, want = midway, 1
					}
					before := len(env.site.snapshot())
					p.Advance(job.ID)
					got, err := p.store.byID(job.ID)
					if err != nil || changed != 1 {
						t.Fatalf("应在中途改一次任务，实际 %d 次，错误 %v", changed, err)
					}
					if n := len(env.site.snapshot()) - before; n != want || got.Stage == contribStageAwaitingReview ||
						(want > 0 && got.Stage == contribStageFailed && !strings.Contains(got.Error, errContribNeedsPerson.Error())) {
						t.Fatalf("应写站 %d 次、不记成写好了，实际写 %d 次，阶段 %s，提示 %q", want, n, got.Stage, got.Error)
					}
				})
			}
		}
	}
}

// 建草稿被当场拒收，站上没建成：撤回意图，凭证好了自己接着建，只建一篇。没等到结果的不知道建没建成，停下等人，不再建。
func TestContribRejectedCreateResumesByItself(t *testing.T) {
	for cause, resumes := range map[error]bool{foodtalks.ErrUnauthorized: true, foodtalks.ErrGatewayBlocked: true, errors.New("连接中断"): false} {
		t.Run(cause.Error(), func(t *testing.T) {
			env := newContribTestEnv(t)
			p := env.p
			p.Stop()
			p.cards = nil
			site := &midwayDraftSite{contribSiteAPI: env.site, err: cause, after: func() {}}
			p.site = func() (contribSiteAPI, error) { return site, nil }
			job, _, err := p.store.submit(env.sub(t, 1, "投稿原题"))
			if err != nil {
				t.Fatal(err)
			}
			for range 2 { // 第二次是到点自己重试，凭证已经好了
				p.Advance(job.ID)
				if job, err = p.store.byID(job.ID); err != nil {
					t.Fatal(err)
				}
				if site.err != nil && (job.NewsID != 0 || (job.RetryAt != "") != resumes || !strings.Contains(job.Error, cause.Error())) {
					t.Fatalf("没建成应记下原因、自己重试=%v，阶段 %s，编号 %d，错误 %s", resumes, job.Stage, job.NewsID, job.Error)
				}
				site.err = nil
			}
			want, writes := contribStageFailed, 0
			if resumes {
				want, writes = contribStageAwaitingReview, 1
			}
			if n := len(env.site.snapshot()); job.Stage != want || n != writes {
				t.Fatalf("应到 %s、建 %d 篇，实际 %s、建 %d 篇，错误 %s", want, writes, job.Stage, n, job.Error)
			}
		})
	}
}

// longDraftSite 记下最后一次读回和写入各在什么时候。
type longDraftSite struct {
	contribSiteAPI
	draft       foodtalks.NewsDetail
	read, wrote time.Time
}

func (s *longDraftSite) GetNews(context.Context, int64) (foodtalks.NewsDetail, error) {
	d := s.draft
	d.Content = strings.Clone(d.Content) // 真站每次读回都是新的一份
	s.read = time.Now()
	return d, nil
}

func (s *longDraftSite) UpdateNews(context.Context, foodtalks.News) error {
	s.wrote = time.Now()
	return nil
}

// 长稿算一遍指纹要好几毫秒，编辑正好在这时保存就会被盖掉，所以紧贴写入那次读回以后只比原文。
// 和同一台机器算一遍指纹比，各取十轮里最快的，机器忙也不会误报。
func TestOverwriteDraftWritesRightAfterReading(t *testing.T) {
	site := &longDraftSite{draft: foodtalks.NewsDetail{ID: 31, Title: "长稿", Content: strings.Repeat("<p>正文</p>", 120_000)}}
	gap, digest := time.Hour, time.Hour
	for range 10 {
		if _, err := overwriteDraft(context.Background(), site, site.draft, foodtalks.News{ID: 31}); err != nil {
			t.Fatal(err)
		}
		gap = min(gap, site.wrote.Sub(site.read))
		start := time.Now()
		contribNewsFingerprint(site.draft)
		digest = min(digest, time.Since(start))
	}
	if gap >= digest {
		t.Fatalf("读回到写入隔了 %v，够算一遍指纹了（%v）", gap, digest)
	}
}
