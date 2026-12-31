package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 按历史文件格式生成真实的旧值，不调用当前版本的指纹函数。
func historicalDraftFingerprint(d foodtalks.NewsDetail, format string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d\x00%s\x00%s", d.PublishStatus, d.Title, d.Content)))
	if format == "hex" {
		return hex.EncodeToString(sum[:])
	}
	return fmt.Sprintf("nd1:%016x:", d.ID) + base64.RawURLEncoding.EncodeToString(sum[:])
}

// 旧任务把写后读回的改稿当成基准。先写旧文件，再让任务库重新读取，不能依赖新建稿逻辑。
func historicalDraftFile(t *testing.T, env *contribTestEnv, format, path, edit string) contribJob {
	t.Helper()
	p := env.p
	sub := env.sub(t, 1, " 投稿原题 ")
	j := contribJob{
		ID: 1, DraftID: sub.DraftID, Version: sub.Version, Hash: sub.Hash, Member: sub.Member,
		Content: sub.Content, Images: sub.Images, Videos: sub.Videos, CreatedAt: p.store.stamp(),
		StagedVersion: 1, Stage: contribStagePublishing, CardBatch: 1, CardVersion: 1,
		HTML: "<p>投稿原文</p>", Risk: &riskcheck.Assessment{},
	}
	// 自动摘要的规则 2026-12-03 改过，更早的任务存的整套指纹，现在重算对不上。不能拿当前算法补一个对得上的。
	j.FinalHash = "sha256:" + strings.Repeat("0", 64)
	n, err := p.buildNews(j, foodtalks.PublishStatusDraft, contribReviewURLs(j))
	if err != nil {
		t.Fatal(err)
	}
	switch edit {
	case "title":
		n.Title = "编辑改题"
	case "body":
		n.Content = "<p>编辑改稿</p>"
	case "missing":
		j.HTML, j.FinalHash = "", ""
	case "same":
	default:
		t.Fatal(edit)
	}
	j.NewsID, err = env.site.CreateNews(context.Background(), n)
	if err != nil {
		t.Fatal(err)
	}
	d, err := env.site.GetNews(context.Background(), j.NewsID)
	if err != nil {
		t.Fatal(err)
	}
	j.StagedFingerprint = historicalDraftFingerprint(d, format)
	switch path {
	case "approval":
		j.Stage = contribStageAwaitingReview
	case "resume":
		j.ReviewedBy, j.ReviewedAt = "editor", p.store.stamp()
	case "revision":
		j.Stage = contribStageReturned
	case "swapped":
		// 老进程已换成第二版，恰好与后台改稿相同。它不能证明第一版写过什么。
		j.Version, j.Stage = 2, contribStageStaging
		j.Content.Title, j.HTML = d.Title, d.Content
	default:
		t.Fatal(path)
	}
	raw, err := json.Marshal(contribJobDocument{NextID: 2, Jobs: []contribJob{j}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p.store.Path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	got, err := p.store.byID(j.ID)
	if err != nil || got.StagedFingerprint != j.StagedFingerprint || got.Stage != j.Stage || got.NewsID != j.NewsID {
		t.Fatalf("未读回历史文件，阶段 %s，错误 %v", got.Stage, err)
	}
	return got
}

func TestContribHistoricalDraft(t *testing.T) {
	for _, format := range []string{"hex", "nd1"} {
		for _, path := range []string{"approval", "resume", "revision", "swapped"} {
			for _, edit := range []string{"title", "body", "missing", "same"} {
				t.Run(format+"/"+path+"/"+edit, func(t *testing.T) {
					env := newContribTestEnv(t)
					p := env.p
					// 只在本测试手动推进，避免审批后异步推进与断言竞争。
					p.Stop()
					p.cards = nil
					old := historicalDraftFile(t, env, format, path, edit)
					switch path {
					case "approval":
						if _, err := p.approveWithName(old.ID, old.Version, old.CardBatch, "editor", ""); err != nil {
							t.Fatal(err)
						}
					case "revision":
						if _, changed, err := p.store.submit(env.sub(t, 2, "投稿第二版")); err != nil || !changed {
							t.Fatalf("未收下新版，错误 %v", err)
						}
					}
					p.Advance(old.ID)
					got, err := p.store.byID(old.ID)
					if err != nil {
						t.Fatal(err)
					}
					writes := env.site.snapshot()
					if edit == "same" && path != "swapped" {
						want := contribStagePublished
						if path == "revision" {
							want = contribStageAwaitingReview
						}
						if got.Stage != want || len(writes) != 2 || writes[1].ID != old.NewsID ||
							(path == "revision" && (got.StagedVersion != 2 || writes[1].Title != "投稿第二版")) {
							t.Fatalf("原稿应沿用同号继续，阶段 %s，写入 %d 次，错误 %s", got.Stage, len(writes), got.Error)
						}
						return
					}
					if got.Stage != contribStageFailed || got.RetryAt != "" || !strings.Contains(got.Error, "核对") ||
						got.NewsID != old.NewsID || got.PublishIntent != "" ||
						len(writes) != 1 {
						t.Fatalf("应保留历史草稿并提示人工核对，阶段 %s，额外写入 %d 次，提示 %q", got.Stage, len(writes)-1, got.Error)
					}
				})
			}
		}
	}
}

// 通过以后才查出核对依据对不上的旧任务要有出路，不能一直停在「发布中」。公开那步怎么重跑都不动后台草稿：只退回待审核，
// 旧的通过作废，再通过还是停下。不留后台改动的，退给投稿人重交一版，写草稿前停下来核对一次，点了重跑才写，写完重新送审。
func TestContribHistoricalApprovalCanBeReviewedAgain(t *testing.T) {
	for _, format := range []string{"hex", "nd1"} {
		for _, edit := range []string{"title", "body", "missing"} {
			t.Run(format+"/"+edit, func(t *testing.T) {
				env := newContribTestEnv(t)
				p := env.p
				p.Stop()
				p.cards = nil
				job := historicalDraftFile(t, env, format, "resume", edit)
				newsID := job.NewsID
				advance := func(stage, says string, writes int) {
					t.Helper()
					p.Advance(job.ID)
					var err error
					if job, err = p.store.byID(job.ID); err != nil {
						t.Fatal(err)
					}
					if n := len(env.site.snapshot()); job.Stage != stage || n != writes || !strings.Contains(job.Error, says) {
						t.Fatalf("应到 %s、共写站 %d 次，实际 %s、%d 次，提示 %q", stage, writes, job.Stage, n, job.Error)
					}
				}
				retry := func() {
					t.Helper()
					if _, err := p.Retry(job.ID); err != nil {
						t.Fatal(err)
					}
				}
				approve := func(batch int) error {
					_, err := p.approveWithName(job.ID, job.Version, batch, "editor", "")
					return err
				}

				advance(contribStageFailed, "退给投稿人", 1)
				for range 2 {
					voided := job.CardBatch
					retry()
					advance(contribStageAwaitingReview, "", 1)
					if approve(voided) == nil {
						t.Fatal("旧的通过不能沿用")
					}
					if err := approve(job.CardBatch); err != nil {
						t.Fatal(err)
					}
					advance(contribStageFailed, "退给投稿人", 1)
				}
				retry()
				advance(contribStageAwaitingReview, "", 1)
				if _, err := p.returnForRevisionWithName(job.ID, job.Version, job.CardBatch, "请重新交一版", "editor", ""); err != nil {
					t.Fatal(err)
				}
				if _, changed, err := p.store.submit(env.sub(t, 2, "投稿第二版")); err != nil || !changed {
					t.Fatalf("退回后应能交新版，错误 %v", err)
				}
				advance(contribStageFailed, "核对", 1)
				retry()
				advance(contribStageAwaitingReview, "", 2)
				want, err := p.buildNews(job, foodtalks.PublishStatusDraft, contribReviewURLs(job))
				if err != nil || want.Content == "" {
					t.Fatalf("没有排好的第二版，错误 %v", err)
				}
				if w := env.site.snapshot()[1]; w.ID != newsID || w.PublishStatus != foodtalks.PublishStatusDraft || w.Title != "投稿第二版" || w.Content != want.Content {
					t.Fatalf("应把第二版写进同一篇草稿，编号 %d，状态 %d，标题 %q，正文 %q", w.ID, w.PublishStatus, w.Title, w.Content)
				}
				if err := approve(job.CardBatch); err != nil {
					t.Fatal(err)
				}
				advance(contribStagePublished, "", 3)
				if w := env.site.snapshot()[2]; w.ID != newsID || w.PublishStatus != foodtalks.PublishStatusPublished || w.Title != "投稿第二版" {
					t.Fatalf("应公开同一篇的第二版，编号 %d，状态 %d，标题 %q", w.ID, w.PublishStatus, w.Title)
				}
			})
		}
	}
}

// lostReadbackSite 每次写成功以后，紧接着的那次读回都中断。
type lostReadbackSite struct {
	contribSiteAPI
	steady, lost bool
}

func (s *lostReadbackSite) CreateNews(ctx context.Context, n foodtalks.News) (int64, error) {
	id, err := s.contribSiteAPI.CreateNews(ctx, n)
	s.lost = err == nil && !s.steady
	return id, err
}

func (s *lostReadbackSite) UpdateNews(ctx context.Context, n foodtalks.News) error {
	err := s.contribSiteAPI.UpdateNews(ctx, n)
	s.lost = err == nil && !s.steady
	return err
}

func (s *lostReadbackSite) GetNews(ctx context.Context, id int64) (foodtalks.NewsDetail, error) {
	if s.lost {
		s.lost = false
		return foodtalks.NewsDetail{}, errors.New("读回中断")
	}
	return s.contribSiteAPI.GetNews(ctx, id)
}

// 回退到旧版时，旧版启动会自己接着跑。它写之前只看任务里的基准：留空就直接写，和后台一致也写。这里照旧版的规则判断，
// 不调用现在的核对函数：没核对过或正在写的草稿，留下的值都必须让旧版停下，不能盖掉编辑在后台的改稿。
func TestContribUnconfirmedDraftSurvivesRollback(t *testing.T) {
	type rollback struct {
		env  *contribTestEnv
		site *lostReadbackSite
	}
	ctx, id := context.Background(), int64(1)
	job := func(t *testing.T, r rollback) contribJob {
		t.Helper()
		j, err := r.env.p.store.byID(id)
		if err != nil {
			t.Fatal(err)
		}
		return j
	}
	submit := func(t *testing.T, r rollback, version int, title string) {
		t.Helper()
		if _, changed, err := r.env.p.store.submit(r.env.sub(t, version, title)); err != nil || !changed {
			t.Fatalf("没收下第 %d 版，错误 %v", version, err)
		}
	}
	restart := func(t *testing.T, r rollback) {
		t.Helper()
		if j := job(t, r); j.Stage != contribStageFailed {
			t.Fatalf("应停下等人核对，阶段 %s，错误 %s", j.Stage, j.Error)
		}
		if _, err := r.env.p.store.Update(id, r.env.p.restartJob); err != nil {
			t.Fatal(err)
		}
	}
	giveBack := func(t *testing.T, r rollback) {
		t.Helper()
		j := job(t, r)
		if _, err := r.env.p.returnForRevisionWithName(id, j.Version, j.CardBatch, "请修改", "editor", ""); err != nil {
			t.Fatal(err)
		}
	}
	edit := func(t *testing.T, r rollback) {
		t.Helper()
		if err := r.env.site.UpdateNews(ctx, foodtalks.News{ID: job(t, r).NewsID, Title: "编辑改题", Content: "<p>编辑又改</p>"}); err != nil {
			t.Fatal(err)
		}
	}
	for name, prepare := range map[string]func(*testing.T, rollback){
		"首次写完没读回来，编辑又改": func(t *testing.T, r rollback) {
			submit(t, r, 1, "投稿原题")
			r.env.p.Advance(id)
			edit(t, r)
		},
		"人工重跑还没写，编辑又改": func(t *testing.T, r rollback) {
			historicalDraftFile(t, r.env, "hex", "swapped", "body")
			r.env.p.Advance(id)
			restart(t, r)
			edit(t, r)
		},
		"人工重跑写完没读回来，编辑又改": func(t *testing.T, r rollback) {
			historicalDraftFile(t, r.env, "hex", "swapped", "body")
			r.env.p.Advance(id)
			restart(t, r)
			r.env.p.Advance(id)
			edit(t, r)
		},
		"旧稿早被改过，公开前停下，重跑退回待审核": func(t *testing.T, r rollback) {
			historicalDraftFile(t, r.env, "hex", "resume", "body")
			r.env.p.Advance(id)
			restart(t, r)
		},
		"旧稿早被改过，刚点通过": func(t *testing.T, r rollback) {
			j := historicalDraftFile(t, r.env, "nd1", "approval", "body")
			if _, err := r.env.p.approveWithName(id, j.Version, j.CardBatch, "editor", ""); err != nil {
				t.Fatal(err)
			}
		},
		"旧稿早被改过，退回后刚收第二版": func(t *testing.T, r rollback) {
			historicalDraftFile(t, r.env, "hex", "revision", "title")
			submit(t, r, 2, "投稿第二版")
		},
		"第二版写完没读回来，编辑改回第一版": func(t *testing.T, r rollback) {
			r.site.steady = true
			submit(t, r, 1, "投稿原题")
			r.env.p.Advance(id)
			first, err := r.env.site.GetNews(ctx, job(t, r).NewsID)
			if err != nil {
				t.Fatal(err)
			}
			giveBack(t, r)
			submit(t, r, 2, "投稿第二版")
			r.site.steady = false
			r.env.p.Advance(id)
			if err := r.env.site.UpdateNews(ctx, foodtalks.News{ID: first.ID, Title: first.Title, Content: first.Content}); err != nil {
				t.Fatal(err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			env := newContribTestEnv(t)
			env.p.Stop()
			env.p.cards = nil
			r := rollback{env, &lostReadbackSite{contribSiteAPI: env.site}}
			env.p.site = func() (contribSiteAPI, error) { return r.site, nil }
			prepare(t, r)
			j := job(t, r)
			d, err := env.site.GetNews(ctx, j.NewsID)
			if err != nil {
				t.Fatal(err)
			}
			if fp := j.StagedFingerprint; fp == "" || fp == historicalDraftFingerprint(d, "hex") || fp == historicalDraftFingerprint(d, "nd1") {
				t.Fatalf("这时回退，旧版会盖掉后台现在的内容，阶段 %s，基准 %q", j.Stage, fp)
			}
			// 不回退的照常走，占位值不会把任务卡住：停下的点重跑，退回待审核还没有依据的退给投稿人重交，总能重新送审。
			r.site.steady = true
			env.p.Advance(id)
			for range 3 {
				if j = job(t, r); j.Stage == contribStageAwaitingReview && j.hasDraftBaseline() {
					break
				}
				if j.Stage == contribStageAwaitingReview {
					giveBack(t, r)
					submit(t, r, j.Version+1, "投稿新一版")
				} else {
					restart(t, r)
				}
				env.p.Advance(id)
			}
			if j = job(t, r); j.Stage != contribStageAwaitingReview || j.StagedVersion != j.Version || !j.hasDraftBaseline() {
				t.Fatalf("应能重新送审，阶段 %s，基准 %q，错误 %s", j.Stage, j.StagedFingerprint, j.Error)
			}
		})
	}
}

// 公开那步停下的，点重跑不等于同意重写草稿：点的人可能还看着没刷新的旧页面，不知道草稿出了事。依据能用就带着它接着核对，
// 没人改过直接公开，改过就一直停；依据不能用的只退回待审核，别人拿旧页面再点几次也不写。
func TestContribPublishRetryNeverRewritesDraft(t *testing.T) {
	for _, tc := range []struct {
		name, draft string // draft 旧任务的依据照哪份稿记的（historicalDraftFile）
		edited      bool   // 停下以后编辑改过后台
		stage       string
		writes      int
	}{
		{"没人改过", "same", false, contribStagePublished, 1},
		{"编辑改过", "same", true, contribStageFailed, 0},
		{"依据记的是改稿", "body", false, contribStageAwaitingReview, 0},
	} {
		for _, format := range []string{"hex", "nd1"} {
			t.Run(tc.name+"/"+format, func(t *testing.T) {
				env := newContribTestEnv(t)
				p := env.p
				p.Stop()
				p.cards = nil
				old := historicalDraftFile(t, env, format, "resume", tc.draft)
				if _, err := p.store.Update(old.ID, func(j *contribJob) {
					j.Stage, j.FailedStage, j.Error = contribStageFailed, contribStagePublishing, "要人看：图取回来的和交稿时记的不一样"
				}); err != nil {
					t.Fatal(err)
				}
				if tc.edited {
					if err := env.site.UpdateNews(context.Background(), foodtalks.News{ID: old.NewsID, Title: "编辑改题", Content: "<p>编辑又改</p>"}); err != nil {
						t.Fatal(err)
					}
				}
				before := len(env.site.snapshot())
				for click := 1; click <= 3; click++ {
					if _, err := p.Retry(old.ID); err != nil && click == 1 {
						t.Fatal(err)
					}
					p.Advance(old.ID)
					if n := len(env.site.snapshot()) - before; n != tc.writes {
						t.Fatalf("第 %d 次点重跑后应共写站 %d 次，实际 %d 次", click, tc.writes, n)
					}
				}
				got, err := p.store.byID(old.ID)
				if err != nil {
					t.Fatal(err)
				}
				if got.Stage != tc.stage || (tc.stage == contribStageFailed && !strings.Contains(got.Error, "核对")) {
					t.Fatalf("应到 %s，实际 %s，提示 %q", tc.stage, got.Stage, got.Error)
				}
			})
		}
	}
}

// brokenReply 正文写出去之前先做一件事，回错就是连接断了。sent 是缓冲里剩下那点送出去的结果，短响应断了只有这时才知道。
type brokenReply struct {
	*httptest.ResponseRecorder
	before func() error
	sent   error
}

func (w brokenReply) FlushError() error { return w.sent }

func (w brokenReply) Write(b []byte) (int, error) {
	if err := w.before(); err != nil {
		return 0, err
	}
	return w.ResponseRecorder.Write(b)
}

// 停在写草稿那步的，重跑会重写草稿，只认看过这次失败的人。乙看过一次就没再刷新，这期间甲处理过，稿件换了版或又写过一次，
// 编辑也改了后台：乙点几次都不能写，刷新的响应断了、只要了响应头、还在路上也一样。重新看过再点才写，只写一次，写之前把编辑那份留底。
func TestContribStaleRetryNeverRewritesDraft(t *testing.T) {
	const tok = "contrib-stale-retry-token-0123456789"
	const approved, revised, rewritten = "公开没成，后来换了版", "写草稿没成，后来换了版", "同一版又写过一次"
	t.Setenv(contribLineTest.tokenEnv, tok)
	t.Setenv(publishAdminServiceTokenEnv, testPublishAdminToken)
	caller := encodeAdminCaller(contribAdminCaller{ID: "FJY632B9P3E:on_b", CompanyCode: contribAdminCompanyCode, Departments: []string{contribMediaDeptName}})
	for _, in := range []struct {
		name, look, retry string
		handler           func(*contribPipeline) http.Handler
	}{
		{"审稿后台", "/api/contrib/v1/admin/submissions", "/api/contrib/v1/admin/submissions/d_test/retry", contribHandler},
		{"技术接口", "/api/publish/contrib-jobs/test/1", "/api/publish/contrib-jobs/test/1/retry", func(p *contribPipeline) http.Handler {
			mux := http.NewServeMux()
			registerContribRoutes(mux, &publishPipeline{contrib: contribLines{p}}, nil)
			return mux
		}},
	} {
		for meanwhile, path := range map[string]string{approved: "resume", revised: "revision", rewritten: "swapped"} {
			t.Run(in.name+"/"+meanwhile, func(t *testing.T) {
				env := newContribTestEnv(t)
				p := env.p
				p.Stop()
				p.cards = nil
				p.admin = newContribAdminService(t.TempDir(), nil, p.now)
				at := time.Now() // 几次失败记在同一秒，也要分得开
				p.now = func() time.Time { return at }
				site := &lostReadbackSite{contribSiteAPI: env.site, steady: true}
				p.site = func() (contribSiteAPI, error) { return site, nil }
				handler := in.handler(p)

				job := historicalDraftFile(t, env, "hex", path, "body")
				advance := func(stage string) {
					t.Helper()
					p.Advance(job.ID)
					var err error
					if job, err = p.store.byID(job.ID); err != nil || job.Stage != stage {
						t.Fatalf("应到 %s，实际 %s，提示 %q，错误 %v", stage, job.Stage, job.Error, err)
					}
				}
				revise := func() {
					t.Helper()
					if _, changed, err := p.store.submit(env.sub(t, job.Version+1, "投稿新一版")); err != nil || !changed {
						t.Fatalf("没收下新一版，错误 %v", err)
					}
				}
				request := func(w http.ResponseWriter, method, path string) {
					req := httptest.NewRequest(method, path, nil)
					req.Header.Set(contribTokenHeader, tok)
					req.Header.Set(contribAdminUserHeader, caller)
					req.Header.Set(publishAdminServiceHeader, testPublishAdminToken)
					handler.ServeHTTP(w, req)
				}
				send := func(method, path string, want int) {
					t.Helper()
					w := httptest.NewRecorder()
					request(w, method, path)
					if w.Code != want {
						t.Fatalf("%s %s 应回 %d，实际 %d：%s", method, path, want, w.Code, w.Body)
					}
				}

				if meanwhile == revised {
					revise()
				}
				advance(contribStageFailed)
				if meanwhile != approved {
					send(http.MethodPost, in.retry, http.StatusConflict) // 从没看过
				}
				send(http.MethodGet, in.look, http.StatusOK)

				// 甲核对过后台，点了重跑。
				site.steady = meanwhile != rewritten
				if _, err := p.Retry(job.ID); err != nil {
					t.Fatal(err)
				}
				if meanwhile == rewritten {
					advance(contribStageStaging) // 写进去了，读回中断
				} else {
					advance(contribStageAwaitingReview)
					if _, err := p.returnForRevisionWithName(job.ID, job.Version, job.CardBatch, "请重新交一版", "editor", ""); err != nil {
						t.Fatal(err)
					}
					revise()
				}
				site.steady = true
				if err := env.site.UpdateNews(context.Background(), foodtalks.News{ID: job.NewsID, Title: "编辑改题", Content: "<p>编辑又改</p>"}); err != nil {
					t.Fatal(err)
				}
				before := len(env.site.snapshot())
				advance(contribStageFailed)

				refused := 0
				refuse := func() error {
					t.Helper()
					send(http.MethodPost, in.retry, http.StatusConflict)
					advance(contribStageFailed)
					refused++
					return nil
				}
				_ = refuse()
				broken := errors.New("连接断了")
				request(brokenReply{httptest.NewRecorder(), func() error { return broken }, nil}, http.MethodGet, in.look)
				_ = refuse()
				request(brokenReply{httptest.NewRecorder(), func() error { return nil }, broken}, http.MethodGet, in.look)
				_ = refuse()
				request(httptest.NewRecorder(), http.MethodHead, in.look)
				_ = refuse()
				request(brokenReply{httptest.NewRecorder(), refuse, nil}, http.MethodGet, in.look)
				if refused != 5 {
					t.Fatalf("应分别在刷新前、刷新断了、断在最后一下、只要了响应头、响应还在路上时各点一次，实际点了 %d 次", refused)
				}
				if n := len(env.site.snapshot()) - before; n != 0 {
					t.Fatalf("旧页面点重跑不该写站，实际写了 %d 次", n)
				}
				send(http.MethodGet, in.look, http.StatusOK)
				send(http.MethodPost, in.retry, http.StatusOK)
				advance(contribStageAwaitingReview)
				if n := len(env.site.snapshot()) - before; n != 1 {
					t.Fatalf("重新看过再点，应写站 1 次，实际 %d 次", n)
				}
				if k := job.Overwritten; len(k) == 0 || k[len(k)-1].Title != "编辑改题" || k[len(k)-1].Content != "<p>编辑又改</p>" {
					t.Fatalf("盖掉的编辑改稿没留底：%+v", k)
				}
			})
		}
	}
}

// 依据里记着写的是哪一篇。任务里的编号丢了，或变成了别的稿，重跑多少次都不写：既不盖别人的稿，也不另建一篇。编号修好就能接着走。
func TestContribWrongDraftIDNeverWrites(t *testing.T) {
	// 编号在哪一刻坏的。旧格式的依据本身不带编号，收新版时另记的那份才带。
	const beforeApproval, beforeReturn, oldFormatReturn, oldFormatRevised = "通过前", "退回前", "旧格式依据退回前", "旧格式依据收新版后"
	for _, when := range []string{beforeApproval, beforeReturn, oldFormatReturn, oldFormatRevised} {
		for name, wrong := range map[string]int64{"编号丢了": 0, "变成别的稿": 2} {
			if when == oldFormatReturn && wrong != 0 {
				continue // 旧格式认不出换了编号，靠读回那篇的标题正文对不上停下
			}
			t.Run(when+"/"+name, func(t *testing.T) {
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
				first := advance()
				if other, err := env.site.CreateNews(ctx, foodtalks.News{Title: "别人的稿", Content: "<p>别人的正文</p>"}); err != nil || other != 2 || first.NewsID != 1 {
					t.Fatalf("两篇草稿没建好，编号 %d、%d，错误 %v", first.NewsID, other, err)
				}
				change := func(f func(*contribJob)) {
					t.Helper()
					if _, err := p.store.Update(job.ID, f); err != nil {
						t.Fatal(err)
					}
				}
				setID := func(id int64) { t.Helper(); change(func(j *contribJob) { j.NewsID = id }) }
				retry := func() {
					t.Helper()
					if _, err := p.Retry(job.ID); err != nil {
						t.Fatal(err)
					}
				}
				revise := func() {
					t.Helper()
					if _, err := p.returnForRevisionWithName(job.ID, 1, first.CardBatch, "请修改", "editor", ""); err != nil {
						t.Fatal(err)
					}
					if _, changed, err := p.store.submit(env.sub(t, 2, "投稿第二版")); err != nil || !changed {
						t.Fatalf("没收下第二版，错误 %v", err)
					}
				}
				want := contribStageAwaitingReview
				switch when {
				case beforeApproval:
					want = contribStagePublished
					setID(wrong)
					if _, err := p.approveWithName(job.ID, 1, first.CardBatch, "editor", ""); err != nil {
						t.Fatal(err)
					}
				case beforeReturn:
					setID(wrong)
					revise()
				case oldFormatReturn, oldFormatRevised:
					d, err := env.site.GetNews(ctx, first.NewsID)
					if err != nil {
						t.Fatal(err)
					}
					change(func(j *contribJob) { j.StagedFingerprint = historicalDraftFingerprint(d, "hex") })
					if when == oldFormatReturn {
						setID(wrong)
					}
					revise()
					setID(wrong)
				}
				got := advance()
				for i := range 4 {
					if n := len(env.site.snapshot()); got.Stage != contribStageFailed || n != 2 {
						t.Fatalf("重跑 %d 次后，应还停着、没再写站，阶段 %s，多写 %d 次，提示 %q", i, got.Stage, n-2, got.Error)
					}
					retry()
					got = advance()
				}
				if !strings.Contains(got.Error, "编号") {
					t.Fatalf("没说清楚是编号对不上，提示 %q", got.Error)
				}
				setID(first.NewsID)
				retry()
				got = advance()
				writes := env.site.snapshot()
				if got.Stage != want || len(writes) != 3 || writes[2].ID != first.NewsID {
					t.Fatalf("编号修好应接着走，阶段 %s，写站 %d 次，错误 %s", got.Stage, len(writes), got.Error)
				}
			})
		}
	}
}
