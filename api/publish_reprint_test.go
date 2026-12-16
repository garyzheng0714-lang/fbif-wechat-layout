package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const testReprintBody = `{"url":%q,"content_kind":"article","classification":"ordinary_confirmed","classifier_version":"test-v1"%s}`

// reprintTestEnv 测试站接 FoodTalks 桩，正式站一碰就判失败：自动转载的稿只能写测试站。
func newReprintTestEnv(t *testing.T) *publishTestEnv {
	t.Helper()
	t.Setenv(reprintFoodTalksTargetEnv, "")
	env := newPublishTestEnv(t)
	env.ft.keepTestDraft = true
	env.pipeline.testFoodTalks = func() (foodTalksAPI, error) { return newFoodTalksClientFromEnv() }
	env.pipeline.foodTalks = func() (foodTalksAPI, error) {
		t.Errorf("自动转载的稿碰了正式站")
		return nil, errors.New("正式站不该被碰")
	}
	env.pipeline.reviewMemberName = func(_ context.Context, _ publishJob, openID string) (string, error) {
		if openID == "ou_reviewer" {
			return "张三", nil
		}
		return "", nil
	}
	return env
}

func decodeSiteSyncJob(t *testing.T, body []byte) publishSyncJobSummary {
	t.Helper()
	var response struct {
		Job publishSyncJobSummary `json:"job"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("回包看不懂：%v %s", err, body)
	}
	return response.Job
}

// TestSiteSyncAutoReprintGoesToTestSite 带 flow=auto_reprint 的稿建在测试站、回包写明；同一篇不带 flow
// 照旧另建一单发正式站（去重按站点分开），写错的 flow 400。
func TestSiteSyncAutoReprintGoesToTestSite(t *testing.T) {
	env := newReprintTestEnv(t)
	mux := newPublishTestMux(t, env)

	rec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("自动转载提交 %d %s", rec.Code, rec.Body.String())
	}
	summary := decodeSiteSyncJob(t, rec.Body.Bytes())
	if summary.Flow != publishFlowAutoReprint || summary.FoodTalksSite != foodTalksSiteTest {
		t.Fatalf("回包要写明流程和站点：%+v", summary)
	}
	job, _ := env.store.ByID(summary.ID)
	if job.Stage != publishStageAwaitingReview || job.StagingTarget != "test" || job.FoodTalksNewsID <= 0 {
		t.Fatalf("测试站草稿没建好：stage=%s target=%s err=%s", job.Stage, job.StagingTarget, job.Error)
	}
	if job.AutoPublishEligible {
		t.Fatal("测试站的稿不能自动公开")
	}
	if sourceType, _ := siteSourceFor(job); sourceType != 1 {
		t.Fatal("自动转载一律算转载")
	}

	again := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	if again.Code != http.StatusOK || decodeSiteSyncJob(t, again.Body.Bytes()).ID != summary.ID {
		t.Fatalf("同一篇再交应回原单：%d %s", again.Code, again.Body.String())
	}

	if bad := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"reprint"`)); bad.Code != http.StatusBadRequest {
		t.Fatalf("写错的 flow 要 400，实际 %d", bad.Code)
	}

	// 不带 flow：和以前一样发正式站，不被测试站那单挡住。
	mainCalls := 0
	env.pipeline.foodTalks = func() (foodTalksAPI, error) { mainCalls++; return newFoodTalksClientFromEnv() }
	plain := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync", fmt.Sprintf(testReprintBody, testPublishSourceURL, ""))
	if plain.Code != http.StatusCreated {
		t.Fatalf("不带 flow 的同一篇应另建正式站的单：%d %s", plain.Code, plain.Body.String())
	}
	main := decodeSiteSyncJob(t, plain.Body.Bytes())
	if main.ID == summary.ID || main.Flow != "" || main.FoodTalksSite != "" || mainCalls == 0 {
		t.Fatalf("不带 flow 应走正式站：%+v mainCalls=%d", main, mainCalls)
	}
	if strings.Contains(plain.Body.String(), `"flow"`) || strings.Contains(plain.Body.String(), `"foodtalks_site"`) {
		t.Fatalf("不带 flow 的回包和以前一样，不多字段：%s", plain.Body.String())
	}
}

// TestReprintTargetProductionOnlyWhenExplicit 只有中台明写 production 才发正式站，写错、没写都是测试站。
func TestReprintTargetProductionOnlyWhenExplicit(t *testing.T) {
	for value, want := range map[string]string{"": foodTalksSiteTest, "prod": foodTalksSiteTest, "test": foodTalksSiteTest, "production": foodTalksSiteMain} {
		t.Setenv(reprintFoodTalksTargetEnv, value)
		if got := publishFlowSite(publishFlowAutoReprint); got != want {
			t.Fatalf("%s=%q 发到 %q，应为 %q", reprintFoodTalksTargetEnv, value, got, want)
		}
	}
	t.Setenv(reprintFoodTalksTargetEnv, "")
	if got := publishFlowSite(""); got != foodTalksSiteMain {
		t.Fatalf("普通稿必须照旧发正式站，实际 %q", got)
	}
}

// TestAutoReprintPublicizeSignsEditor 公开那一刻正文写上点通过的人的名字（第十五条：编辑真实姓名），
// 名字记在任务上；读不到名字就不公开。
func TestAutoReprintPublicizeSignsEditor(t *testing.T) {
	env := newReprintTestEnv(t)
	mux := newPublishTestMux(t, env)
	rec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	job := decodeSiteSyncJob(t, rec.Body.Bytes())
	env.ft.mu.Lock()
	env.ft.forbidPublish = false
	env.ft.mu.Unlock()
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "ou_reviewer", ""); err != nil {
		t.Fatalf("approve: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStagePublished || got.ReviewedByName != "张三" {
		t.Fatalf("应已公开并记下责任编辑：stage=%s name=%q err=%s", got.Stage, got.ReviewedByName, got.Error)
	}
	if !strings.HasPrefix(got.ArticleURL, foodTalksTestFrontURL+"/news/") {
		t.Fatalf("文章链接应在测试站：%s", got.ArticleURL)
	}
	env.ft.mu.Lock()
	content := env.ft.lastPut.Content
	env.ft.mu.Unlock()
	if !strings.Contains(content, "责任编辑：张三") {
		t.Fatalf("公开的正文缺责任编辑：%s", content)
	}
	if strings.Contains(got.ContentHTML, "责任编辑") {
		t.Fatal("责任编辑只在组装网站稿时加，不改审过的正文")
	}

	// 审核人不在群里：不公开、说清原因。
	env2 := newReprintTestEnv(t)
	mux2 := newPublishTestMux(t, env2)
	rec2 := doPublishServiceReq(mux2, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	job2 := decodeSiteSyncJob(t, rec2.Body.Bytes())
	env2.ft.mu.Lock()
	env2.ft.forbidPublish = true // 署不上名就不该有公开请求
	env2.ft.mu.Unlock()
	if _, err := env2.pipeline.reviewWithRiskVersion(context.Background(), job2.ID, publishReviewApprove, "ou_stranger", ""); err != nil {
		t.Fatalf("approve: %v", err)
	}
	failed, _ := env2.store.ByID(job2.ID)
	if failed.Stage == publishStagePublished || !strings.Contains(failed.Error, "责任编辑") {
		t.Fatalf("读不到名字不能公开：stage=%s err=%s", failed.Stage, failed.Error)
	}
}

func TestWithReprintEditorLineBeforeTip(t *testing.T) {
	tip := `<p style="text-align: justify;"><strong><span style="color: #01396a;"><em><span style="font-size: 14px;">提示：</span></em></span></strong></p><p>*本文为甲原创《乙》</p>`
	content := `<p>正文</p>` + reprintBlankLine + tip
	got := withReprintEditorLine(content, "张<三>")
	want := `<p>正文</p><p style="text-align: justify;"><span style="color: #7f7f7f; font-size: 14px;">责任编辑：张&lt;三&gt;</span></p>` + reprintBlankLine + tip
	if got != want {
		t.Fatalf("责任编辑应在提示前、空行前：\n%s", got)
	}
	if got := withReprintEditorLine(`<p>正文</p>`, "张三"); !strings.HasSuffix(got, "责任编辑：张三</span></p>") {
		t.Fatalf("没有提示段就放最后：%s", got)
	}
	if got := withReprintEditorLine(`<p>正文</p>`, " "); got != `<p>正文</p>` {
		t.Fatal("没名字不加")
	}
}

// TestTestSiteJobsSkipMainSiteFollowUps 测试站的稿不外发、不自动公开、不建首页轮播图、不进每周手改清单，
// 审核卡发网站自动运营群。
func TestTestSiteJobsSkipMainSiteFollowUps(t *testing.T) {
	job := publishJob{FoodTalksSite: foodTalksSiteTest, SourceName: "FBIF食品饮料创新",
		SourceURL: "https://mp.weixin.qq.com/s?__biz=" + homeBannerWechatBiz + "&mid=1&idx=1", Stage: publishStagePublished,
		FoodTalksNewsID: 9, ContentHTML: "<p>x</p>", PublishedAt: time.Now().UTC().Format(time.RFC3339), CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	if got := accountsForJob([]externalAccount{{ID: "rec1", Source: "FBIF食品饮料创新"}}, job); len(got) != 0 {
		t.Fatalf("测试站的稿不外发：%+v", got)
	}
	if _, ok := homeBannerHeadlineDay(job); ok {
		t.Fatal("测试站的稿不建首页轮播图")
	}
	if publishEditReportEligible(job, time.Now().Add(-time.Hour), time.Now().Add(time.Hour)) {
		t.Fatal("测试站的稿不进每周手改清单")
	}
	review := job
	review.Stage = publishStageAwaitingReview
	if publishAutoPublishEligible(&review, time.Now()) {
		t.Fatal("测试站的稿不自动公开")
	}

	t.Setenv(publishNotificationAppsEnv, `[{"id":"editor","name":"编辑应用","app_id":"cli_editor","app_secret":"secret"}]`)
	deliveryStore := newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	if err := deliveryStore.write(publishDeliverySettings{AppProfileID: "editor", ChatIDs: []string{"oc_article"}}); err != nil {
		t.Fatal(err)
	}
	p := &publishPipeline{deliverySettings: deliveryStore}
	t.Setenv(foodTalksAutoOpsChatEnv, "oc_auto_ops")
	pending := publishJob{FoodTalksSite: foodTalksSiteTest}
	p.enqueueReviewNotification(&pending)
	if pending.ReviewDeliveryAppID != "editor" || strings.Join(pending.ReviewDeliveryChatIDs, ",") != "oc_auto_ops" {
		t.Fatalf("测试站的卡发网站自动运营群：%+v", pending)
	}
	if !p.reviewChatAllowed("oc_auto_ops") {
		t.Fatal("网站自动运营群里要能点卡")
	}
	t.Setenv(foodTalksAutoOpsChatEnv, "")
	missing := publishJob{FoodTalksSite: foodTalksSiteTest}
	p.enqueueReviewNotification(&missing)
	if len(missing.ReviewDeliveryChatIDs) != 0 || !strings.Contains(missing.NotificationError, foodTalksAutoOpsChatEnv) {
		t.Fatalf("没配群不能落回文章审核群：chats=%v err=%q", missing.ReviewDeliveryChatIDs, missing.NotificationError)
	}
	if _, _, err := p.reviewDeliveryForJob(missing); !errors.Is(err, errTestSiteNoReviewChat) {
		t.Fatalf("发卡时也不能退回文章审核群：%v", err)
	}
	article := publishJob{}
	p.enqueueReviewNotification(&article)
	if strings.Join(article.ReviewDeliveryChatIDs, ",") != "oc_article" {
		t.Fatalf("正式站的稿照旧发文章审核群：%+v", article)
	}
	if title := reviewBatchCardTitleFor([]publishJob{article}); title != reviewBatchCardTitle {
		t.Fatalf("正式站的卡标题不变：%s", title)
	}
}

// TestSourceKeyDedupIsPerSite 同一篇在测试站发过，不挡正式站；同一站里照旧永久去重。
func TestSourceKeyDedupIsPerSite(t *testing.T) {
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	key := "site:https://mp.weixin.qq.com/s?__biz=A&mid=1&idx=1"
	test, created, err := store.createSeeded(key, "u", func(j *publishJob) { j.FoodTalksSite = foodTalksSiteTest })
	if err != nil || !created {
		t.Fatal(err)
	}
	main, created, err := store.createSeeded(key, "u", nil)
	if err != nil || !created || main.ID == test.ID {
		t.Fatalf("正式站应另建一单：%+v created=%v", main, created)
	}
	again, created, _ := store.createSeeded(key, "u", func(j *publishJob) { j.FoodTalksSite = foodTalksSiteTest })
	if created || again.ID != test.ID {
		t.Fatal("测试站同一篇只建一单")
	}
	other, _, _ := store.createSeeded("site:https://mp.weixin.qq.com/s/short", "u", func(j *publishJob) { j.FoodTalksSite = foodTalksSiteTest })
	if _, conflict, err := store.claimSourceAlias(other.ID, key); err != nil || conflict != test.ID {
		t.Fatalf("同站认领别名要撞上测试站那单：conflict=%d err=%v", conflict, err)
	}
	if n := countDuplicatePublishSourceKeys([]publishJob{test, main}); n != 0 {
		t.Fatalf("两个站各一单不算重复：%d", n)
	}
}

// TestPipelineReadsFoodTalksOnlyThroughSiteAPI 流水线取 FoodTalks 客户端只经 p.siteAPI(job)：直接调
// p.foodTalks() 会让测试站的稿写到正式站。
func TestPipelineReadsFoodTalksOnlyThroughSiteAPI(t *testing.T) {
	direct := regexp.MustCompile(`\bp\.(foodTalks|testFoodTalks)\(\)`)
	for _, file := range moduleGoSources(t) {
		if file == "foodtalks_site.go" {
			continue
		}
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if loc := direct.FindIndex(raw); loc != nil {
			t.Errorf("%s 直接调了 %s，改用 p.siteAPI(job)", file, raw[loc[0]:loc[1]])
		}
	}
}

func TestSiteAPIRoutesByJobSite(t *testing.T) {
	mainHit, testHit := 0, 0
	p := &publishPipeline{
		foodTalks:     func() (foodTalksAPI, error) { mainHit++; return nil, nil },
		testFoodTalks: func() (foodTalksAPI, error) { testHit++; return nil, nil },
	}
	_, _ = p.siteAPI(publishJob{})
	_, _ = p.siteAPI(publishJob{FoodTalksSite: foodTalksSiteTest})
	if mainHit != 1 || testHit != 1 {
		t.Fatalf("main=%d test=%d", mainHit, testHit)
	}
	if _, err := p.siteAPI(publishJob{FoodTalksSite: "staging"}); err == nil {
		t.Fatal("不认识的站点要报错，不能落到正式站")
	}
	if _, err := (&publishPipeline{foodTalks: p.foodTalks}).siteAPI(publishJob{FoodTalksSite: foodTalksSiteTest}); err == nil {
		t.Fatal("测试站没装就报错，不拿正式站顶")
	}
	t.Setenv(foodTalksTestTokenEnv, "")
	if _, err := foodTalksClientForSite(foodTalksSiteTest); !errors.Is(err, errFoodTalksTestNotConfigured) {
		t.Fatalf("测试站凭证缺了要报错：%v", err)
	}
	if err := publishStagingTargetMismatch(publishJob{FoodTalksSite: foodTalksSiteTest, FoodTalksNewsID: 1, StagingTarget: "test"}); err != nil {
		t.Fatalf("测试站草稿在测试站公开不该被环境守卫拦：%v", err)
	}
	t.Setenv("FOODTALKS_BASE_URL", "https://api-we-test.foodtalks.cn")
	if err := publishStagingTargetMismatch(publishJob{FoodTalksSite: foodTalksSiteTest, FoodTalksNewsID: 1, StagingTarget: "production"}); err == nil {
		t.Fatal("测试站的单记着正式站草稿，必须拦")
	}
}

// TestAutoReprintReviewCardIsOnePerArticle 自动转载一篇一张卡：2026-11-30 测试站十篇并进一张卡，
// 超过飞书 200 个组件，十篇的卡都没发出去。普通稿照旧同一天同一群合成一张。
func TestAutoReprintReviewCardIsOnePerArticle(t *testing.T) {
	env := newReprintTestEnv(t)
	now := time.Now().UTC().Format(time.RFC3339)
	seed := func(i int, flow string) publishJob {
		job, _, err := env.store.createSeeded(fmt.Sprintf("k-%s-%d", flow, i), fmt.Sprintf("https://mp.weixin.qq.com/s/%s%d", flow, i), func(j *publishJob) {
			j.Stage = publishStageAwaitingReview
			j.CreatedAt = now
			j.Flow = flow
			j.Title = fmt.Sprintf("第 %d 篇", i)
			j.ReviewDeliveryAppID = "default"
			j.ReviewDeliveryChatIDs = []string{"oc_same_chat"}
		})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	var reprints []publishJob
	for i := 0; i < 10; i++ {
		reprints = append(reprints, seed(i, publishFlowAutoReprint))
	}
	plainA, plainB := seed(1, ""), seed(2, "")
	for _, r := range reprints {
		batch, err := env.pipeline.reviewCardBatch(r)
		if err != nil || len(batch) != 1 || batch[0].ID != r.ID {
			t.Fatalf("自动转载 #%d 应自己一张卡：%d 篇 %v", r.ID, len(batch), err)
		}
		if n := feishucard.ElementCount(buildReviewBatchCard(batch)); n > feishucard.ElementLimit {
			t.Fatalf("一篇的卡也超了：%d", n)
		}
	}
	batch, err := env.pipeline.reviewCardBatch(plainA)
	if err != nil || len(batch) != 2 || batch[0].ID != plainA.ID || batch[1].ID != plainB.ID {
		t.Fatalf("普通稿照旧合卡、且不带上自动转载：%d 篇 %v", len(batch), err)
	}
}

// 自动转载待审核卡和快讯卡一样简单（用户 2026-11-30：「也改成一样简单的」）：发布、不发，旁边一个原文；
// 点不发就是驳回，卡上写不发。普通文章卡照旧，不多出不发。
func TestAutoReprintCardIsPublishSkipSource(t *testing.T) {
	env := newReprintTestEnv(t)
	seed := func(key, flow string) publishJob {
		job, _, err := env.store.createSeeded(key, "https://mp.weixin.qq.com/s/"+key, func(j *publishJob) {
			j.Stage = publishStageAwaitingReview
			j.Flow = flow
			j.Title = "转载稿"
			j.RiskLevel = riskcheck.LevelPass
			j.ReviewDeliveryAppID = "default"
			j.ReviewDeliveryChatIDs = []string{"oc_same_chat"}
		})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	reprint := seed("simple-reprint", publishFlowAutoReprint)
	raw, _ := json.Marshal(buildReviewBatchCard([]publishJob{reprint}))
	text := string(raw)
	for _, want := range []string{`"发布"`, `"不发"`, `"原文"`, `"type":"text"`, `"action":"` + feishuCardActionReject + `"`} {
		if !strings.Contains(text, want) {
			t.Fatalf("自动转载卡上缺 %s：%s", want, text)
		}
	}
	plain := seed("simple-plain", "")
	raw, _ = json.Marshal(buildReviewBatchCard([]publishJob{plain}))
	if strings.Contains(string(raw), `"不发"`) || strings.Contains(string(raw), `"action":"`+feishuCardActionReject+`"`) {
		t.Fatalf("普通文章卡不该多出不发：%s", raw)
	}

	out := env.pipeline.handleReviewDecisionCardAction(context.Background(), reprint, "ou_reviewer",
		reviewCardActionValue{Action: feishuCardActionReject, ReviewVersion: publishReviewCardVersion(reprint), Note: "没有食品行业相关信息"})
	if out.toastType != "success" || out.toastContent != "不发了" {
		t.Fatalf("点不发：%+v", out)
	}
	got, _ := env.store.ByID(reprint.ID)
	if got.Stage != publishStageRejected {
		t.Fatalf("不发要落 rejected：%s", got.Stage)
	}
	if label, _ := reviewBatchStatus(got); label != "不发" {
		t.Fatalf("卡上状态要写不发：%s", label)
	}
}
