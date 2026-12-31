package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"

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

// 通过以后才查出核对依据对不上的旧任务，管理员核对过后台再重跑要有出路：按原稿重写草稿、重新送审。
// 不能一直停在「发布中」，也不能拿旧的通过直接公开。
func TestContribHistoricalApprovalCanBeReviewedAgain(t *testing.T) {
	for _, format := range []string{"hex", "nd1"} {
		for _, edit := range []string{"title", "body", "missing"} {
			for _, decision := range []string{"approve", "return"} {
				t.Run(format+"/"+edit+"/"+decision, func(t *testing.T) {
					env := newContribTestEnv(t)
					p := env.p
					p.Stop()
					p.cards = nil
					old := historicalDraftFile(t, env, format, "resume", edit)
					get := func() contribJob {
						t.Helper()
						j, err := p.store.byID(old.ID)
						if err != nil {
							t.Fatal(err)
						}
						return j
					}
					p.Advance(old.ID)
					// 连排好的正文都没留下的，第一次重跑只重新排版，还要再核对一次才写草稿。
					reviews := 0
					for ; get().Stage == contribStageFailed && reviews < 3; reviews++ {
						if n := len(env.site.snapshot()); n != 1 {
							t.Fatalf("第 %d 次核对前不该写站，已写 %d 次", reviews+1, n)
						}
						if _, err := p.store.Update(old.ID, p.restartJob); err != nil {
							t.Fatal(err)
						}
						p.Advance(old.ID)
					}
					got, writes := get(), env.site.snapshot()
					if got.Stage != contribStageAwaitingReview || len(writes) != 2 {
						t.Fatalf("核对重跑 %d 次后应重新送审，阶段 %s，写站 %d 次，错误 %s", reviews, got.Stage, len(writes), got.Error)
					}
					if edit != "missing" && reviews != 1 {
						t.Fatalf("原稿还在的核对一次就够，实际 %d 次", reviews)
					}
					want, err := p.buildNews(got, foodtalks.PublishStatusDraft, contribReviewURLs(got))
					if err != nil || want.Content == "" {
						t.Fatalf("没有排好的原稿，错误 %v", err)
					}
					if w := writes[1]; w.ID != old.NewsID || w.PublishStatus != foodtalks.PublishStatusDraft || w.Title != "投稿原题" || w.Content != want.Content {
						t.Fatalf("应把同一篇草稿写回投稿原稿，编号 %d，状态 %d，标题 %q，正文 %q", w.ID, w.PublishStatus, w.Title, w.Content)
					}
					if _, err := p.approveWithName(old.ID, old.Version, old.CardBatch, "editor", ""); err == nil {
						t.Fatal("旧的通过不能沿用")
					}
					if decision == "return" {
						if _, err := p.returnForRevisionWithName(old.ID, got.Version, got.CardBatch, "请修改", "editor", ""); err != nil {
							t.Fatal(err)
						}
						if _, changed, err := p.store.submit(env.sub(t, 2, "投稿第二版")); err != nil || !changed {
							t.Fatalf("退回后应能交新版，错误 %v", err)
						}
						return
					}
					if _, err := p.approveWithName(old.ID, got.Version, got.CardBatch, "editor", ""); err != nil {
						t.Fatal(err)
					}
					p.Advance(old.ID)
					got, writes = get(), env.site.snapshot()
					if got.Stage != contribStagePublished || len(writes) != 3 || writes[2].ID != old.NewsID ||
						writes[2].PublishStatus != foodtalks.PublishStatusPublished || writes[2].Title != "投稿原题" {
						t.Fatalf("重新通过后应只公开一次，阶段 %s，写站 %d 次，错误 %s", got.Stage, len(writes), got.Error)
					}
				})
			}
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
			historicalDraftFile(t, r.env, "hex", "resume", "body")
			r.env.p.Advance(id)
			restart(t, r)
			edit(t, r)
		},
		"人工重跑写完没读回来，编辑又改": func(t *testing.T, r rollback) {
			historicalDraftFile(t, r.env, "hex", "resume", "body")
			r.env.p.Advance(id)
			restart(t, r)
			r.env.p.Advance(id)
			edit(t, r)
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
			// 不回退的照常走：核对一次就能重新送审，占位值不会把任务卡住。
			r.site.steady = true
			env.p.Advance(id)
			if job(t, r).Stage != contribStageAwaitingReview {
				restart(t, r)
				env.p.Advance(id)
			}
			if j = job(t, r); j.Stage != contribStageAwaitingReview || j.StagedVersion != j.Version || !j.hasDraftBaseline() {
				t.Fatalf("核对后应重新送审，阶段 %s，基准 %q，错误 %s", j.Stage, j.StagedFingerprint, j.Error)
			}
		})
	}
}

// 重跑不等于同意重写草稿。停在别的事上（图没转存成）的，人还不知道草稿怎么样了：依据能用就带着它接着核对，没人改过就直接公开；
// 依据本来就不能用的，先停下来说清楚，人看过再点一次，才按投稿原稿重写、重新送审。
func TestContribRetryAsksBeforeRewriting(t *testing.T) {
	for _, tc := range []struct {
		name, draft string // draft 旧任务的依据照哪份稿记的（historicalDraftFile）
		edited      bool   // 停下以后编辑改过后台
		asks        int    // 写站之前要停下来说几次
		stage       string
	}{
		{"没人改过", "same", false, 0, contribStagePublished},
		{"编辑改过", "same", true, 3, contribStageFailed},
		{"依据记的是改稿", "body", false, 1, contribStageAwaitingReview},
	} {
		for _, format := range []string{"hex", "nd1"} {
			t.Run(tc.name+"/"+format, func(t *testing.T) {
				env := newContribTestEnv(t)
				p, ctx := env.p, context.Background()
				p.Stop()
				p.cards = nil
				old := historicalDraftFile(t, env, format, "resume", tc.draft)
				if _, err := p.store.Update(old.ID, func(j *contribJob) {
					j.Stage, j.FailedStage, j.Error = contribStageFailed, contribStagePublishing, "要人看：图取回来的和交稿时记的不一样"
				}); err != nil {
					t.Fatal(err)
				}
				if tc.edited {
					if err := env.site.UpdateNews(ctx, foodtalks.News{ID: old.NewsID, Title: "编辑改题", Content: "<p>编辑又改</p>"}); err != nil {
						t.Fatal(err)
					}
				}
				writes := len(env.site.snapshot())
				rerun := func() (contribJob, int) {
					t.Helper()
					if _, err := p.store.Update(old.ID, p.restartJob); err != nil {
						t.Fatal(err)
					}
					p.Advance(old.ID)
					j, err := p.store.byID(old.ID)
					if err != nil {
						t.Fatal(err)
					}
					return j, len(env.site.snapshot()) - writes
				}
				got, wrote := rerun()
				for range tc.asks {
					if got.Stage != contribStageFailed || !strings.Contains(got.Error, "核对") || wrote != 0 {
						t.Fatalf("应先停下来说清楚、后台一个字不动，阶段 %s，写了 %d 次，提示 %q", got.Stage, wrote, got.Error)
					}
					got, wrote = rerun()
				}
				want := 1
				if tc.stage == contribStageFailed {
					want = 0
				}
				if got.Stage != tc.stage || wrote != want {
					t.Fatalf("应到 %s、写 %d 次，实际 %s、写了 %d 次，错误 %s", tc.stage, want, got.Stage, wrote, got.Error)
				}
			})
		}
	}
}

// 依据里记着写的是哪一篇。任务里的编号丢了，或变成了别的稿，重跑多少次都不写：既不盖别人的稿，也不另建一篇。编号修好就能接着走。
func TestContribWrongDraftIDNeverWrites(t *testing.T) {
	for _, step := range []string{contribStagePublishing, contribStageStaging} {
		for name, wrong := range map[string]int64{"编号丢了": 0, "变成别的稿": 2} {
			t.Run(step+"/"+name, func(t *testing.T) {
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
				setID := func(id int64) {
					t.Helper()
					if _, err := p.store.Update(job.ID, func(j *contribJob) { j.NewsID = id }); err != nil {
						t.Fatal(err)
					}
				}
				setID(wrong)
				if step == contribStagePublishing {
					_, err = p.approveWithName(job.ID, 1, first.CardBatch, "editor", "")
				} else if _, err = p.returnForRevisionWithName(job.ID, 1, first.CardBatch, "请修改", "editor", ""); err == nil {
					_, _, err = p.store.submit(env.sub(t, 2, "投稿第二版"))
				}
				if err != nil {
					t.Fatal(err)
				}
				rerun := func() contribJob {
					t.Helper()
					if _, err := p.store.Update(job.ID, p.restartJob); err != nil {
						t.Fatal(err)
					}
					return advance()
				}
				got := advance()
				for i := range 4 {
					if n := len(env.site.snapshot()); got.Stage != contribStageFailed || n != 2 {
						t.Fatalf("重跑 %d 次后，应还停着、没再写站，阶段 %s，多写 %d 次，提示 %q", i, got.Stage, n-2, got.Error)
					}
					got = rerun()
				}
				if !strings.Contains(got.Error, "编号") {
					t.Fatalf("没说清楚是编号对不上，提示 %q", got.Error)
				}
				setID(first.NewsID)
				want := contribStagePublished
				if step == contribStageStaging {
					want = contribStageAwaitingReview
				}
				got = rerun()
				writes := env.site.snapshot()
				if got.Stage != want || len(writes) != 3 || writes[2].ID != first.NewsID {
					t.Fatalf("编号修好应接着走，阶段 %s，写站 %d 次，错误 %s", got.Stage, len(writes), got.Error)
				}
			})
		}
	}
}
