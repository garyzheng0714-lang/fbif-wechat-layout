package main

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestReprintBeginsReviewDuringImageTransfer(t *testing.T) {
	env := opsReprintEnv(t, riskcheck.LevelPass)
	var calls atomic.Int32
	started := make(chan struct{})
	images := env.pipeline.ossUpload
	env.pipeline.ossUpload = func(ctx context.Context, urls []string) (map[string]string, error) {
		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Error("图片转存时还没开始校对")
		}
		return images(ctx, urls)
	}
	env.pipeline.assessRisk = func(ctx context.Context, j publishJob) (riskcheck.Assessment, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		if j.Title == "" || riskcheck.BodyText(j.ContentHTML) == "" {
			t.Error("必须等到正文就绪才送审")
		}
		return opsTestRisk(riskcheck.LevelWarning), nil
	}
	j := opsSubmitReprint(t, env)
	if len(env.ossCalls) == 0 || calls.Load() != 1 || j.Stage != publishStageAwaitingReview || j.RiskLevel != riskcheck.LevelWarning {
		t.Fatalf("首次审稿须并行且只用一次判定，实际图转存 %d 次，检查 %d 次，阶段 %s，风险 %s", len(env.ossCalls), calls.Load(), j.Stage, j.RiskLevel)
	}
	if c, u := env.ft.counts(); c+u != 0 {
		t.Fatal("提前校对不能提前写稿")
	}
}

func TestReprintRetryOnlyRechecksUnfinishedWork(t *testing.T) {
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.pipeline.articleChecker = newArticleChecker()
	var calls atomic.Int32
	env.pipeline.assessRisk = func(ctx context.Context, j publishJob) (riskcheck.Assessment, error) {
		if calls.Add(1) == 1 {
			return riskcheck.Assessment{}, context.DeadlineExceeded
		}
		return opsTestRisk(riskcheck.LevelBlock), nil
	}
	j := opsSubmitReprint(t, env)
	req := siteEditorDraftPayload{Title: j.Title, ContentHTML: j.previewContent(), ReviewVersion: publishReviewCardVersion(j), SourceType: 1}
	editor := authUser{Name: "测试编辑"}
	check := func() siteEditorPrecheckResponse {
		pre, status, err := env.pipeline.precheckReprintEditor(t.Context(), j.ID, req, editor)
		if err != nil || status != 200 {
			t.Fatal(err, status)
		}
		return pre
	}
	if pre := check(); pre.ArticleCheck.Status != articleCheckFailed || calls.Load() != 1 {
		t.Fatal("普通打开不能反复触发超时的模型")
	}
	req.RetryRisk = true
	if pre := check(); pre.RiskLevel != riskcheck.LevelBlock || pre.CanPublish || calls.Load() != 2 {
		t.Fatal("明确重试要拿回新的阻断结论", pre, calls.Load())
	}
	req.RetryRisk = false
	if pre := check(); pre.RiskLevel != riskcheck.LevelBlock || pre.CanPublish || calls.Load() != 2 {
		t.Fatal("重开丢失了新结论", pre)
	}
	if current := mustJob(t, env, j.ID); current.ContentVersion != j.ContentVersion || current.RiskLevel != j.RiskLevel || current.Stage != publishStageAwaitingReview {
		t.Fatal("预检不能改稿或抢先批准")
	}
}

func TestReprintProofreadFailureVisibleAndRetriesOnlyProofread(t *testing.T) {
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.pipeline.articleChecker = newArticleChecker()
	var assess, proof atomic.Int32
	env.pipeline.assessRisk = func(ctx context.Context, j publishJob) (riskcheck.Assessment, error) {
		assess.Add(1)
		return articleCheckRisk(), nil
	}
	env.pipeline.proofreadVerify = func(context.Context, publishJob, string, []riskcheck.Item) (string, error) {
		if proof.Add(1) == 1 {
			return "", errors.New("unavailable")
		}
		return `{"findings":[]}`, nil
	}
	j := opsSubmitReprint(t, env)
	view := articleCheckViewFromJob(j)
	if proof.Load() != 1 || view.Status != articleCheckFailed || !strings.Contains(view.Error, "复核") || len(view.Issues)+len(view.Notes) == 0 {
		t.Fatalf("复核失败不能报完成，也不能丢失已有风险：%+v %d", view, proof.Load())
	}
	req := siteEditorDraftPayload{Title: j.Title, ContentHTML: j.previewContent(), SourceType: 1, ReviewVersion: publishReviewCardVersion(j), RetryRisk: true}
	for range 2 {
		pre, status, err := env.pipeline.precheckReprintEditor(t.Context(), j.ID, req, authUser{Name: "测试编辑"})
		if err != nil || status != 200 || pre.ArticleCheck.Status != articleCheckDone || assess.Load() != 1 || proof.Load() != 2 {
			t.Fatalf("只重试失败的复核：%v %d %+v 初检 %d 复核 %d", err, status, pre.ArticleCheck, assess.Load(), proof.Load())
		}
	}
}

func TestReprintPublishKeepsFormatAndCompanyWithoutReviewingAgain(t *testing.T) {
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.ft.forbidPublish = false
	env.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		return successfulPublishRenderResult(`<p>新茶趋势</p><p>示例茶厂推出新品。</p><img src="https://mmbiz.qpic.cn/a.jpg">`, testPublishResolvedRule()), nil
	}
	var calls atomic.Int32
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		calls.Add(1)
		return opsTestRisk(riskcheck.LevelPass), nil
	}
	first := opsSubmitReprint(t, env)
	j, ok, err := env.store.UpdateIf(first.ID, func(v publishJob) bool { return v.Stage == publishStageAwaitingReview }, func(v *publishJob) {
		v.CompanyOptions = []siteCompanyOption{{ID: 7, Name: "示例茶厂", Word: "示例茶厂", Primary: true, Count: 1, Code: "sample-tea"}}
		v.CoverURL = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/tea.png"
		v.ReprintNews.CoverImg = v.CoverURL
	})
	if err != nil || !ok {
		t.Fatalf("准备待审稿失败：%v %s %s", err, first.Stage, first.Error)
	}
	b := buildReprintBaseline(j)
	req := siteEditorDraftPayload{ReviewVersion: publishReviewCardVersion(j), Confirmed: true, Title: b.Title, Summary: b.Summary, CoverURL: b.CoverURL,
		Author: j.ReprintNews.Author, SourceType: b.SourceType, SourceName: b.SourceName, CategoryKey: b.CategoryKey, Tags: b.Tags,
		ContentHTML: strings.Replace(j.previewContent(), "<p>新茶趋势</p>", "<h2>新茶趋势</h2>", 1), CompanyIDs: []int64{7}}
	user := authUser{ID: "ou_reviewer", Name: "测试审核人"}
	pre, status, err := env.pipeline.precheckReprintEditor(t.Context(), j.ID, req, user)
	if err != nil || status != 200 || !pre.CanPublish || len(pre.CompanyIDs) != 1 {
		t.Fatalf("编辑预检失败：%v %d %+v", err, status, pre)
	}
	out, status, err := env.pipeline.publishReprintFromEditor(t.Context(), j.ID, req, authActor{user: user, ok: true}, user)
	if err != nil || status != 200 || out.Stage != publishStagePublished || out.ReviewedByName != user.Name || calls.Load() != 1 {
		t.Fatalf("确认需要沿用初检并保留审核人：%v %d %s %s 检查 %d 次", err, status, out.Stage, out.ReviewedByName, calls.Load())
	}
	got := out.ReprintNews
	if !strings.Contains(got.Content, "<h2>新茶趋势</h2>") || !strings.Contains(got.Content, "mc-company-link") || len(got.RelatedCompanyIDs) != 1 || got.RelatedCompanyIDs[0] != 7 || strings.Contains(got.Content, user.Name) {
		t.Fatalf("发布稿丢失编辑内容或多署名：%s %v", got.Content, got.RelatedCompanyIDs)
	}
}

func TestReprintAuthorComesFromRenderedCredit(t *testing.T) {
	for _, author := range []string{"示例作者", ""} {
		t.Run("署名"+author, func(t *testing.T) {
			env := opsReprintEnv(t, riskcheck.LevelPass)
			fetch := env.pipeline.fetch
			env.pipeline.fetch = func(ctx context.Context, url string) (publishFetchedArticle, error) {
				got, err := fetch(ctx, url)
				got.Byline = "欢迎每天来读"
				return got, err
			}
			env.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
				result := successfulPublishRenderResult(testPublishRenderedHTML, testPublishResolvedRule())
				result.OriginalAuthor = author
				return result, nil
			}
			enrich := env.pipeline.enrich
			env.pipeline.enrich = func(ctx context.Context, j publishJob) (publishEnrichment, error) {
				r, err := enrich(ctx, j)
				r.Author = "示例编审"
				return r, err
			}
			j := opsSubmitReprint(t, env)
			if j.Stage != publishStageAwaitingReview || j.ReprintNews == nil || j.Author != author || j.ReprintNews.Author != author {
				t.Fatalf("转载作者、待审定稿和文首署名须一致，不能拿宣传语或编审补作者：%q %q %s %s", author, j.Author, j.Stage, j.Error)
			}
		})
	}
}
