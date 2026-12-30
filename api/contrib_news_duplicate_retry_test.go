package main

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// 只替换远端的在架列表。查重、换批和审批沿用真实流程。
type contribRetryMatchSite struct {
	contribSiteAPI
	results [4]int64
	lookups atomic.Int32
	wrongID atomic.Int32
}

func (s *contribRetryMatchSite) liveRows(_ context.Context, title string, _ time.Time) ([]siteCandidate, error) {
	i := s.lookups.Add(1) - 1
	if i >= int32(len(s.results)) {
		return nil, errors.New("查重次数超过预期")
	}
	return []siteCandidate{{siteRef: siteRef{ID: s.results[i]}, title: title, body: "与投稿内容不同的另一篇稿件"}}, nil
}

func (s *contribRetryMatchSite) GetNews(ctx context.Context, id int64) (foodtalks.NewsDetail, error) {
	d, err := s.contribSiteAPI.GetNews(ctx, id)
	if err == nil && s.lookups.Load() == 2 {
		d.ID++
		s.wrongID.Add(1)
	}
	return d, err
}

func TestContribNewsDuplicateRetry(t *testing.T) {
	env := newContribTestEnv(t)
	site := &contribRetryMatchSite{contribSiteAPI: env.site, results: [4]int64{88, 88, 89, 89}}
	p := env.p
	front := foodTalksSiteFrontURL(p.line.site.key)
	a := siteMatch{Kind: siteMatchSameTitle, Link: front + "/news/88"}
	b := siteMatch{Kind: siteMatchSameTitle, Link: front + "/news/89"}
	p.site = func() (contribSiteAPI, error) { return site, nil }
	sub, _, err := p.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	first := waitContribStage(t, p, sub.ID, contribStageAwaitingReview)
	if first.NewsID == 88 || first.NewsID == 89 {
		t.Fatal("撞稿编号必须区别于投稿本身")
	}
	checkBatch := func(j contribJob, hit int64, batch int, want siteMatch) {
		t.Helper()
		if j.Stage != contribStageAwaitingReview || j.CardBatch != batch || j.Duplicate == nil || *j.Duplicate != want ||
			j.CardMessageID != first.CardMessageID || j.NewsID != first.NewsID || j.StagedFingerprint != first.StagedFingerprint || j.PublishIntent != "" ||
			j.ArticleURL != "" || j.PublishedAt != "" || len(env.site.snapshot()) != 1 {
			t.Fatalf("命中 %d 应进入第 %d 批，得到批次 %d，阶段 %s，公开写入 %d 次", hit, batch, j.CardBatch, j.Stage, len(env.site.snapshot())-1)
		}
	}

	approveNextContribNewsBatch(t, p, sub, first)
	second := waitContribStage(t, p, sub.ID, contribStageAwaitingReview)
	checkBatch(second, 88, 2, a)
	// 再查仍是 88，写前读回同文异号。不能登记意图，也不能丢掉刚审过的命中。
	approveNextContribNewsBatch(t, p, first, second)
	failed := waitContribStage(t, p, sub.ID, contribStageFailed)
	if site.lookups.Load() != 2 || site.wrongID.Load() != 1 || failed.FailedStage != contribStagePublishing ||
		failed.Duplicate == nil || *failed.Duplicate != a || failed.CardBatch != 2 || failed.PublishIntent != "" ||
		failed.StagedFingerprint != first.StagedFingerprint || len(env.site.snapshot()) != 1 {
		t.Fatal("错号时未停在第二批或改变了草稿依据")
	}

	// 失败任务已停下，手动推进重跑。命中从 88 变为 89，第二批的通过不能沿用。
	retry, err := p.store.Update(sub.ID, restartContrib)
	if err != nil {
		t.Fatal(err)
	}
	if retry.Stage != contribStagePublishing || retry.Duplicate == nil || *retry.Duplicate != a ||
		retry.CardBatch != 2 || retry.NewsID != first.NewsID || retry.StagedFingerprint != first.StagedFingerprint {
		t.Fatal("重跑丢失了原稿或上一批命中")
	}
	if err := p.stepPublish(retry); err != nil {
		t.Fatal(err)
	}
	third, err := p.store.byID(sub.ID)
	if err != nil {
		t.Fatal(err)
	}
	checkBatch(third, 89, 3, b)
	p.stepCard(third)
	third, err = p.store.byID(sub.ID)
	if err != nil {
		t.Fatal(err)
	}
	checkBatch(third, 89, 3, b)
	approveNextContribNewsBatch(t, p, retry, third)
	done := waitContribStage(t, p, sub.ID, contribStagePublished)
	writes := env.site.snapshot()
	if len(writes) != 2 || writes[1].ID != first.NewsID || writes[1].PublishStatus != foodtalks.PublishStatusPublished ||
		site.lookups.Load() != 4 || done.CardBatch != 3 || done.ArticleURL == "" || done.PublishedAt == "" ||
		done.PublishIntent == "" || done.StagedFingerprint != done.PublishIntent || len(done.Returns) != 0 {
		t.Fatal("第三批确认 89 后应只公开一次，不能再次换批或留下旧批退回记录")
	}
	t.Logf("88、88 错号、重跑 89、89，查重 %d 次，批次 %d→%d→%d，旧批通过和退回均被拒，公开 %d 次",
		site.lookups.Load(), first.CardBatch, second.CardBatch, done.CardBatch, len(writes)-1)
}
