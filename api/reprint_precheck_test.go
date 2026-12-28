package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 两个首包都晚于 120 秒。用虚拟时钟跑正常转载入口，不缩短实际超时配置。
func TestReprintSlowPrefillAndRiskReachReviewTogether(t *testing.T) {
	env := opsReprintEnv(t, riskcheck.LevelPass)
	p := env.pipeline
	p.assessRisk, p.enrich = aiAssessPublishRisk, aiEnrichArticle
	p.coverImgKey = func(context.Context, string) (string, error) { return "img_test", nil }
	p.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		// 只提及一次，不能靠标题和词频兜底掩盖预填失败。
		html := strings.Replace(testPublishRenderedHTML, "<p>正文</p>", "<p>据蓝鲸新闻，娃哈哈巢湖工厂已关停。</p>", 1)
		return successfulPublishRenderResult(html, testPublishResolvedRule()), nil
	}
	site := &struct {
		companySearchStub
		reprintRevisionReader
	}{}
	site.byKeyword = map[string][]foodtalks.Company{
		"娃哈哈": {{ID: 113, CnName: "杭州娃哈哈集团有限公司", ShortCnName: "娃哈哈", URLCode: "Wahaha"}},
	}
	p.foodTalks = func() (foodTalksAPI, error) { return site, nil }
	t.Setenv(publishSyncServiceTokenEnv, "") // 虚拟时钟内不发起资讯订阅回查。
	t.Setenv("HUB_MODEL_URL", "http://127.0.0.1:3199/api/model/v1")
	t.Setenv("HUB_MODEL_KEY", "synthetic")
	original := aiHTTPClient
	t.Cleanup(func() { aiHTTPClient = original })
	var risk, prefill atomic.Int32
	aiHTTPClient = &http.Client{Transport: ftStubRoundTripper(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		var answer string
		var delay time.Duration
		switch task := r.Header.Get("X-FBIF-Task"); task {
		case "reprint":
			risk.Add(1)
			delay, answer = 232*time.Second, `{"level":"pass","headline":"未发现问题","items":[]}`
		case "reprint-vision":
			prefill.Add(1)
			delay, answer = 294*time.Second, `{"source_name":"蓝鲸新闻","company_subjects":["娃哈哈"]}`
		default:
			return nil, fmt.Errorf("非预期的中台任务 %q", task)
		}
		select {
		case <-r.Context().Done():
			return nil, r.Context().Err()
		case <-time.After(delay):
		}
		body := fmt.Sprintf(`{"output":[{"content":[{"type":"output_text","text":%q}]}]}`, answer)
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		submitted, _, err := p.submitSiteURL(t.Context(), testPublishSourceURL, sitePublishRulePackID, "ordinary_confirmed", "test", "", publishFlowAutoReprint, nil)
		if err != nil {
			t.Fatal(err)
		}
		j := mustJob(t, env, submitted.ID)
		if j.Stage != publishStageAwaitingReview || j.RiskLevel != riskcheck.LevelPass || !j.ReprintSourceChecked || j.AISource != "蓝鲸新闻" {
			t.Errorf("待审稿应同时有风险结论和出处，实际阶段 %s，风险 %s，出处 %q，已核对 %t", j.Stage, j.RiskLevel, j.AISource, j.ReprintSourceChecked)
		}
		if j.ReprintNews == nil || !slices.Equal(j.ReprintNews.RelatedCompanyIDs, []int64{113}) || strings.Count(j.ReprintNews.Content, "/company/Wahaha") != 1 {
			t.Fatal("待审稿必须关联娃哈哈，正文只链接一次")
		}
		if j.ReviewCardMsgID == "" {
			t.Error("缺少待审卡")
		}
		if elapsed := time.Since(start); elapsed > 295*time.Second || risk.Load() != 1 || prefill.Load() != 1 {
			t.Fatalf("检查与预填应并行且各一次，实际耗时 %s，检查 %d 次，预填 %d 次", elapsed, risk.Load(), prefill.Load())
		}
		t.Logf("模拟用时 %s，风险 %s，出处 %s，已关联公司 %v，检查和预填各一次", time.Since(start), j.RiskLevel, j.AISource, j.ReprintNews.RelatedCompanyIDs)
	})
}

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
