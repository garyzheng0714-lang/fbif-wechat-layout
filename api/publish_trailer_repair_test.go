package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// leakPublishedTrailer 造一篇导流尾漏上了 FoodTalks 的已发布稿：本地正文和线上现稿都带着这段尾巴。
// live 可改线上现稿（比如编辑在后台改过的）。
func leakPublishedTrailer(t *testing.T, env *publishTestEnv, jobID int64, tail string, live func(*foodtalks.NewsDetail)) publishJob {
	t.Helper()
	job, _, err := env.store.UpdateIf(jobID, func(publishJob) bool { return true }, func(j *publishJob) {
		j.ContentHTML += tail
	})
	if err != nil {
		t.Fatal(err)
	}
	detail := foodtalks.NewsDetail{ID: job.FoodTalksNewsID, Title: job.Title, Content: job.ContentHTML}
	if live != nil {
		live(&detail)
	}
	env.ft.mu.Lock()
	if env.ft.newsByID == nil {
		env.ft.newsByID = map[int64]foodtalks.NewsDetail{}
	}
	env.ft.newsByID[job.FoodTalksNewsID] = detail
	env.ft.mu.Unlock()
	return job
}

func TestRepairPublishedWechatTrailerRewritesLiveArticle(t *testing.T) {
	env, job := newPublishedTestJob(t)
	leakPublishedTrailer(t, env, job.ID, `<p>* 本文为FBIF原创，欢迎转发朋友圈；</p><p>/ 更多文章 /</p><p>预览时标签不可点</p>`,
		func(live *foodtalks.NewsDetail) { live.Title = "编辑在后台改过的标题" })
	env.pipeline.render = func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
		if !isRepost {
			t.Fatal("已发布稿修复也必须按切尾渲染")
		}
		return successfulPublishRenderResult(testPublishRenderedHTML, testPublishResolvedRule()), nil
	}

	beforeCreate, beforeUpdate := env.ft.counts()
	got, err := env.pipeline.repairPublishedWechatTrailer(context.Background(), job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stage != publishStagePublished {
		t.Fatalf("修复不得改变生命周期，实际 %s", got.Stage)
	}
	if got.ContentVersion != job.ContentVersion {
		t.Fatalf("修复不得改 content_version：%d → %d", job.ContentVersion, got.ContentVersion)
	}
	if leak := publishHTMLWechatTrailerLeak(got.ContentHTML); leak != "" {
		t.Fatalf("本地正文仍含导流尾 %s", leak)
	}
	_, afterUpdate := env.ft.counts()
	if afterUpdate-beforeUpdate != 1 {
		t.Fatalf("应 PUT 覆盖线上正文一次，create 基线=%d update 增量=%d", beforeCreate, afterUpdate-beforeUpdate)
	}
	env.ft.mu.Lock()
	put := env.ft.lastPut
	env.ft.mu.Unlock()
	if leak := publishHTMLWechatTrailerLeak(put.Content); leak != "" {
		t.Fatalf("写进 FoodTalks 的正文仍含导流尾 %s", leak)
	}
	if put.Title != "编辑在后台改过的标题" {
		t.Fatalf("只改正文和目录，别的字段按线上现稿写回；标题被改成 %q", put.Title)
	}
	if got.SiteContentHash != publishRenderOutputHash(put.Content) || got.TrailerRepairState != "" || got.TrailerRepairIntentKey != "" {
		t.Fatalf("写成后要记下站上正文指纹、清掉意图：%+v", got.publishJobTrailerRepair)
	}

	report, err := env.pipeline.repairPublishedWechatTrailerLeaks(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if report.Matched != 0 {
		t.Fatalf("切干净后批量修复不应再命中：%+v", report)
	}
}

func TestRepairPublishedWechatTrailerRejectsUnstrippedRender(t *testing.T) {
	env, job := newPublishedTestJob(t)
	env.pipeline.render = func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
		leaked := testPublishRenderedHTML + `<p>欢迎转发朋友圈</p>`
		return successfulPublishRenderResult(leaked, testPublishResolvedRule()), nil
	}
	if _, err := env.pipeline.repairPublishedWechatTrailer(context.Background(), job.ID); err == nil || !strings.Contains(err.Error(), "导流尾") {
		t.Fatalf("重排仍带导流尾必须 fail closed：%v", err)
	}
}

func TestRepairPublishedWechatTrailerLeaksCoversMatchingJobs(t *testing.T) {
	env, job := newPublishedTestJob(t)
	leakPublishedTrailer(t, env, job.ID, `<p>欢迎转发朋友圈</p><p>/ 更多文章 /</p>`, nil)
	report, err := env.pipeline.repairPublishedWechatTrailerLeaks(context.Background(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if report.Matched != 1 || report.Repaired != 1 || report.Failed != 0 {
		t.Fatalf("批量修复应命中并修好泄漏稿：%+v", report)
	}
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if leak := publishHTMLWechatTrailerLeak(got.ContentHTML); leak != "" {
		t.Fatalf("批量修复后仍含导流尾 %s", leak)
	}
}

func TestRepairPublishedWechatTrailerHTTPRequiresAdminAndRewrites(t *testing.T) {
	env := newPublishTestEnv(t)
	env.ft.forbidPublish = false
	mux := newPublishTestMux(t, env)
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/jobs/1/repair-wechat-trailer", "", false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("无管理员令牌应 401，实际 %d", rec.Code)
	}
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "ou_reviewer", ""); err != nil {
		t.Fatal(err)
	}
	leakPublishedTrailer(t, env, job.ID, `<p>欢迎转发朋友圈</p>`, nil)
	rec := doPublishReq(mux, http.MethodPost, fmt.Sprintf("/api/publish/jobs/%d/repair-wechat-trailer", job.ID), "", true)
	if rec.Code != http.StatusOK {
		t.Fatalf("已发布泄漏稿应可修复，实际 %d body=%s", rec.Code, rec.Body.String())
	}
	got, err := env.store.ByID(job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if leak := publishHTMLWechatTrailerLeak(got.ContentHTML); leak != "" {
		t.Fatalf("HTTP 修复后仍含导流尾 %s", leak)
	}
}

// TestRepairPublishedWechatTrailerKeepsManualEdits 编辑在 FoodTalks 后台改过正文的，不拿重排的稿盖掉，说清为什么。
func TestRepairPublishedWechatTrailerKeepsManualEdits(t *testing.T) {
	env, job := newPublishedTestJob(t)
	leaked := leakPublishedTrailer(t, env, job.ID, `<p>欢迎转发朋友圈</p>`, func(live *foodtalks.NewsDetail) {
		live.Content += `<p>编辑在后台补的一段</p>`
	})
	_, beforeUpdate := env.ft.counts()
	_, err := env.pipeline.repairPublishedWechatTrailer(context.Background(), job.ID)
	if err == nil || !strings.Contains(err.Error(), "人工修改") {
		t.Fatalf("后台改过正文必须不覆盖并说明，实际 %v", err)
	}
	if _, afterUpdate := env.ft.counts(); afterUpdate != beforeUpdate {
		t.Fatalf("不覆盖就不能写 FoodTalks，PUT 多了 %d 次", afterUpdate-beforeUpdate)
	}
	got, _ := env.store.ByID(job.ID)
	if got.ContentHTML != leaked.ContentHTML || got.TrailerRepairIntentKey != "" {
		t.Fatalf("没写就不改本地、不落意图：%+v", got.publishJobTrailerRepair)
	}
}

// TestRepairPublishedWechatTrailerUncertainWriteNeedsReconciliation 写之前落意图；UpdateNews 结果不确定转人工对账、本地不改，
// 监控记一条待核对。人再点一次：线上已经是切好的，只记到本地、不再写。
func TestRepairPublishedWechatTrailerUncertainWriteNeedsReconciliation(t *testing.T) {
	env, job := newPublishedTestJob(t)
	leaked := leakPublishedTrailer(t, env, job.ID, `<p>欢迎转发朋友圈</p>`, nil)
	live := foodtalks.NewsDetail{ID: leaked.FoodTalksNewsID, Title: leaked.Title, Content: leaked.ContentHTML}
	var written []foodtalks.News
	updateErr := errors.New("connection reset after request sent")
	env.pipeline.foodTalks = func() (foodTalksAPI, error) {
		return trailerSiteStub{directFoodTalksStub: directFoodTalksStub{
			getNews: func(int64) (foodtalks.NewsDetail, error) { return live, nil },
		}, update: func(news foodtalks.News) error { written = append(written, news); return updateErr }}, nil
	}

	_, err := env.pipeline.repairPublishedWechatTrailer(context.Background(), job.ID)
	if err == nil || !strings.Contains(err.Error(), "结果不确定") {
		t.Fatalf("UpdateNews 断线要报结果不确定，实际 %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.TrailerRepairState != trailerRepairReconciliationRequired || got.TrailerRepairIntentKey == "" {
		t.Fatalf("结果不确定要转人工对账、留着意图：%+v", got.publishJobTrailerRepair)
	}
	if got.ContentHTML != leaked.ContentHTML {
		t.Fatal("没确认写成，本地正文不能先改")
	}
	if err := sourceResyncEligibility(got); err == nil || !strings.Contains(err.Error(), "切导流尾") {
		t.Fatalf("切尾待核对时不许更新到最新再改同一篇正文，实际 %v", err)
	}
	status := currentPublishMonitoring(env.store, false, publishLineFailures{}, time.Now().UTC())
	if status.ReconciliationRequired != 1 || !publishMonitoringHasIssue(status, "reconciliation_backlog:") {
		t.Fatalf("切尾待核对要进监控积压：%+v", status)
	}

	// 其实写进去了：人再点一次，读到线上已是切好的稿。
	live.Content, live.TOC = written[0].Content, written[0].TOC
	updateErr = nil
	got, err = env.pipeline.repairPublishedWechatTrailer(context.Background(), job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(written) != 1 {
		t.Fatalf("线上已切好就不再写，实际又写了 %d 次", len(written)-1)
	}
	if got.TrailerRepairState != "" || got.TrailerRepairIntentKey != "" || publishHTMLWechatTrailerLeak(got.ContentHTML) != "" ||
		got.SiteContentHash != publishRenderOutputHash(live.Content) {
		t.Fatalf("核对后要记到本地、清掉待核对：%+v", got.publishJobTrailerRepair)
	}
}

// FoodTalks 的整稿更新会把读现稿时的公开状态一并写回。模拟修复请求已经发出、下线请求先到。
func TestRepairPublishedWechatTrailerExcludesConcurrentActions(t *testing.T) {
	env, job := newPublishedTestJob(t)
	leaked := leakPublishedTrailer(t, env, job.ID, "<p>旧版文末内容</p>", nil)
	version := publishLifecycleCardVersion(leaked)
	live := foodtalks.NewsDetail{ID: leaked.FoodTalksNewsID, Title: leaked.Title, Content: leaked.ContentHTML, PublishStatus: foodtalks.PublishStatusPublished}
	check := func(state string) {
		t.Helper()
		current := mustJob(t, env, job.ID)
		if current.TrailerRepairState != state {
			t.Fatalf("修复状态 = %q，应为 %q", current.TrailerRepairState, state)
		}
		if action, _ := reviewBatchActionButton(current); action != nil || reviewCardUpdateLatestButton(current) != nil {
			t.Errorf("%s 时仍展示下线或更新按钮", state)
		}
		if slices.Contains(newPublishSyncJobSummary(current).AvailableActions, "unpublish") {
			t.Errorf("%s 时仍通知资讯订阅可以下线", state)
		}
		if _, err := env.pipeline.requestUnpublish(job.ID, "ou_reviewer", version); err == nil {
			t.Errorf("%s 时旧卡仍可下线", state)
		}
	}
	writes := 0
	env.pipeline.foodTalks = func() (foodTalksAPI, error) {
		return trailerSiteStub{directFoodTalksStub: directFoodTalksStub{
			getNews: func(int64) (foodtalks.NewsDetail, error) { return live, nil },
		}, update: func(news foodtalks.News) error {
			writes++
			if news.PublishStatus == foodtalks.PublishStatusOffline {
				live.PublishStatus = news.PublishStatus
				return nil
			}
			check(trailerRepairUpdating)
			live.Content, live.TOC, live.PublishStatus = news.Content, news.TOC, news.PublishStatus
			return errors.New("写完后断线")
		}}, nil
	}
	ctx := context.Background()
	if _, err := env.pipeline.repairPublishedWechatTrailer(ctx, job.ID); err == nil {
		t.Fatal("断线后必须先核对")
	}
	check(trailerRepairReconciliationRequired)
	if writes != 1 || mustJob(t, env, job.ID).Stage != publishStagePublished {
		t.Fatalf("修复期间写了 %d 次，线上公开状态=%d，本地阶段=%s", writes, live.PublishStatus, mustJob(t, env, job.ID).Stage)
	}
	confirmed, err := env.pipeline.repairPublishedWechatTrailer(ctx, job.ID)
	if err != nil || writes != 1 || reviewCardUpdateLatestButton(confirmed) == nil {
		t.Fatalf("核对已有结果应恢复操作且不重写，写了 %d 次，错误 %v", writes, err)
	}
	if _, err := env.pipeline.requestUnpublish(job.ID, "ou_reviewer", publishLifecycleCardVersion(confirmed)); err != nil {
		t.Fatal(err)
	}
	if writes != 2 || live.PublishStatus != foodtalks.PublishStatusOffline || mustJob(t, env, job.ID).Stage != publishStageOffline {
		t.Fatal("核对后应能正常下线，线上和本地一致")
	}
}

func TestPublishedEditsExcludeWritesOnlyOnSameSiteAndArticle(t *testing.T) {
	env, job := newPublishedTestJob(t)
	ctx := context.Background()
	p := env.pipeline
	ft := &seriesRepairStub{}
	second := liveNewsEdit{edit: func(*foodtalks.News, foodtalks.NewsDetail) (bool, error) { return false, nil }}
	_, wrote, err := p.editLiveNews(ctx, ft, job, liveNewsEdit{
		edit: func(*foodtalks.News, foodtalks.NewsDetail) (bool, error) {
			if _, err := p.requestUnpublish(job.ID, "ou_reviewer", publishLifecycleCardVersion(job)); !errors.Is(err, errLiveNewsBusy) {
				t.Errorf("整稿写回时允许下线或报错不明：%v", err)
			}
			if _, err := p.requestSourceResync(job.ID, "ou_reviewer", publishUpdateLatestCardVersion(job)); err == nil {
				t.Error("整稿写回时仍可更新到最新")
			}
			if _, err := p.repairNewsLinks(ctx, job.FoodTalksNewsID, false); !errors.Is(err, errLiveNewsBusy) {
				t.Errorf("补链接未拒绝同一篇稿的并发修改：%v", err)
			}
			for _, other := range []publishJob{
				{FoodTalksNewsID: job.FoodTalksNewsID, FoodTalksSite: foodTalksSiteTest},
				{FoodTalksNewsID: job.FoodTalksNewsID + 1, FoodTalksSite: job.FoodTalksSite},
			} {
				if _, _, err := p.editLiveNews(ctx, ft, other, second); err != nil {
					t.Errorf("误挡了另一站或另一篇稿：%v", err)
				}
			}
			return true, nil
		},
	})
	if err != nil || !wrote || len(ft.puts) != 1 {
		t.Fatalf("应只有原操作写回一次，实际 %d 次，错误 %v", len(ft.puts), err)
	}
	if _, _, err := p.editLiveNews(ctx, ft, job, second); err != nil {
		t.Fatalf("完成后没有恢复操作：%v", err)
	}
}

func TestPublishedEditsWaitForConfirmedContent(t *testing.T) {
	env, job := newPublishedTestJob(t)
	ctx := context.Background()
	seedSourceResyncLiveNews(t, env, job, "<p>Acme Inc。食品</p>")
	env.pipeline.fetch = func(context.Context, string) (publishFetchedArticle, error) {
		return publishFetchedArticle{Title: job.Title, Digest: "更新后的摘要"}, nil
	}
	_, before := env.ft.counts()
	for _, state := range []string{trailerRepairUpdating, trailerRepairReconciliationRequired} {
		if _, err := env.store.Update(job.ID, func(j *publishJob) { j.TrailerRepairState = state }); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pipeline.syncPublishedWechatMeta(ctx, job.ID); err == nil || !strings.Contains(err.Error(), "切导流尾") {
			t.Errorf("%s 时同步封面摘要：%v", state, err)
		}
		if _, err := env.pipeline.repairNewsLinks(ctx, job.FoodTalksNewsID, false); err == nil || !strings.Contains(err.Error(), "切导流尾") {
			t.Errorf("%s 时补链接：%v", state, err)
		}
		if _, err := env.pipeline.repairNewsLinks(ctx, job.FoodTalksNewsID, true); err != nil {
			t.Errorf("只预览不用等：%v", err)
		}
	}
	if _, after := env.ft.counts(); after != before {
		t.Errorf("修复结果未确认，又覆盖了 %d 次", after-before)
	}
}

// TestRepairPublishedWechatTrailerRejectedWriteIsNotUncertain FoodTalks 当场不认凭证：站上没动，不进对账，
// 也不记等凭证（这是人当场点的，原因回给他、换好凭证再点一次）。
func TestRepairPublishedWechatTrailerRejectedWriteIsNotUncertain(t *testing.T) {
	env, job := newPublishedTestJob(t)
	leaked := leakPublishedTrailer(t, env, job.ID, `<p>欢迎转发朋友圈</p>`, nil)
	env.ft.mu.Lock()
	env.ft.writeAuthFail = true
	env.ft.mu.Unlock()
	_, err := env.pipeline.repairPublishedWechatTrailer(context.Background(), job.ID)
	if err == nil || !strings.Contains(err.Error(), "再点一次") {
		t.Fatalf("凭证被拒要让人换好凭证再点，实际 %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.TrailerRepairState != "" || got.TrailerRepairIntentKey != "" || got.WaitingFoodTalksCredential || got.ContentHTML != leaked.ContentHTML {
		t.Fatalf("当场拒收：撤回意图、本地不改、不记等凭证：%+v waiting=%v", got.publishJobTrailerRepair, got.WaitingFoodTalksCredential)
	}
}

// TestRecoverTrailerRepairInWriteWindow 进程在 UpdateNews 中途断了：启动时转人工对账，不自动重放。
func TestRecoverTrailerRepairInWriteWindow(t *testing.T) {
	env, job := newPublishedTestJob(t)
	job, err := env.store.Update(job.ID, func(j *publishJob) {
		j.TrailerRepairState = trailerRepairUpdating
		j.TrailerRepairIntentKey = "foodtalks-trailer-repair:job-1:x"
	})
	if err != nil {
		t.Fatal(err)
	}
	_, beforeUpdate := env.ft.counts()
	env.pipeline.recoverTrailerRepair(job)
	got, _ := env.store.ByID(job.ID)
	if got.TrailerRepairState != trailerRepairReconciliationRequired {
		t.Fatalf("中断在写窗口里要转人工对账，实际 %q", got.TrailerRepairState)
	}
	if _, afterUpdate := env.ft.counts(); afterUpdate != beforeUpdate {
		t.Fatal("启动恢复不得重放 UpdateNews")
	}
}

// trailerSiteStub 读现稿照 directFoodTalksStub，UpdateNews 记下写了什么。
type trailerSiteStub struct {
	directFoodTalksStub
	update func(foodtalks.News) error
}

func (s trailerSiteStub) UpdateNews(_ context.Context, news foodtalks.News) error {
	return s.update(news)
}
