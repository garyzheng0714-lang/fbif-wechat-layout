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

// 在本机桩模拟正式站。任何测试站调用都失败。
func newReprintTestEnv(t *testing.T) *publishTestEnv {
	t.Helper()
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	env.ft.keepTestDraft = true
	env.pipeline.testFoodTalks = func() (foodTalksAPI, error) {
		t.Error("转载不能碰测试站")
		return nil, errors.New("测试站已下线")
	}
	connectSiteCatalog(env.pipeline)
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

func TestSiteSyncAutoReprintGoesToProduction(t *testing.T) {
	env := newReprintTestEnv(t)
	mux := newPublishTestMux(t, env)

	rec := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	if rec.Code != http.StatusCreated {
		t.Fatalf("自动转载提交 %d %s", rec.Code, rec.Body.String())
	}
	summary := decodeSiteSyncJob(t, rec.Body.Bytes())
	if summary.Flow != publishFlowAutoReprint || summary.FoodTalksSite != foodTalksMain.name {
		t.Fatalf("回包要写明流程和站点：%+v", summary)
	}
	job, _ := env.store.ByID(summary.ID)
	if job.Stage != publishStageAwaitingReview || job.StagingTarget != "" || job.FoodTalksNewsID != 0 || job.ReprintNews == nil {
		t.Fatalf("待审时只能有本地定稿：stage=%s target=%s err=%s", job.Stage, job.StagingTarget, job.Error)
	}
	if job.AutoPublishEligible {
		t.Fatal("没有开关不能自动公开")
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

	// 普通稿的应答仍省略流程和站点。
	plain := doPublishServiceReq(mux, http.MethodPost, "/api/publish/site-sync", fmt.Sprintf(testReprintBody, strings.Replace(testPublishSourceURL, "idx=1", "idx=2", 1), ""))
	if plain.Code != http.StatusCreated || strings.Contains(plain.Body.String(), `"flow"`) || strings.Contains(plain.Body.String(), `"foodtalks_site"`) {
		t.Fatalf("普通稿回包变化：%s", plain.Body.String())
	}
}

func TestReprintAlwaysProduction(t *testing.T) {
	for _, value := range []string{"", "prod", "test", "production"} {
		t.Setenv("REPRINT_FOODTALKS_TARGET", value)
		env := newReprintTestEnv(t)
		j := opsSubmitReprint(t, env)
		if j.FoodTalksSite != foodTalksSiteMain || newPublishSyncJobSummary(j).FoodTalksSite != "production" {
			t.Fatalf("站点被旧配置 %q 影响", value)
		}
	}
}

// 审核实名只留在任务，隐藏稿和公开稿都不附加审核人。
func assertReviewerPrivate(t *testing.T, ft *ftStub, name string) {
	t.Helper()
	ft.mu.Lock()
	defer ft.mu.Unlock()
	for step, content := range map[string]string{"隐藏稿": ft.lastCreateContent, "公开稿": ft.lastPut.Content} {
		if content == "" || strings.Contains(content, "责任编辑") || strings.Contains(content, name) {
			t.Fatalf("%s正文为空或泄露了审核署名: %s", step, content)
		}
	}
}

func TestAutoReprintPublicizeRecordsReviewer(t *testing.T) {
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
		t.Fatalf("应已公开并记下审核人：stage=%s name=%q err=%s", got.Stage, got.ReviewedByName, got.Error)
	}
	if !strings.HasPrefix(got.ArticleURL, siteFrontURL()+"/news/") {
		t.Fatalf("文章链接应在正式站：%s", got.ArticleURL)
	}
	assertReviewerPrivate(t, env.ft, "张三")
	if strings.Contains(got.ContentHTML, "责任编辑") {
		t.Fatal("不能给审过的正文补审核人署名")
	}

	// 审核人不在群里：不公开、说清原因。
	env2 := newReprintTestEnv(t)
	mux2 := newPublishTestMux(t, env2)
	rec2 := doPublishServiceReq(mux2, http.MethodPost, "/api/publish/site-sync",
		fmt.Sprintf(testReprintBody, testPublishSourceURL, `,"flow":"auto_reprint"`))
	job2 := decodeSiteSyncJob(t, rec2.Body.Bytes())
	env2.ft.mu.Lock()
	env2.ft.forbidPublish = true // 缺实名就不该有公开请求
	env2.ft.mu.Unlock()
	if _, err := env2.pipeline.reviewWithRiskVersion(context.Background(), job2.ID, publishReviewApprove, "ou_stranger", ""); err != nil {
		t.Fatalf("approve: %v", err)
	}
	failed, _ := env2.store.ByID(job2.ID)
	if failed.Stage == publishStagePublished || !strings.Contains(failed.Error, "审核人") {
		t.Fatalf("读不到名字不能公开：stage=%s err=%s", failed.Stage, failed.Error)
	}
}

func TestStripReprintEditorLine(t *testing.T) {
	tip := `<p style="text-align: justify;"><strong><span style="color: #01396a;"><em><span style="font-size: 14px;">提示：</span></em></span></strong></p><p>*本文为甲原创《乙》</p>`
	body := `<p>责任编辑：这是采访中提到的岗位</p><p>正文</p>`
	credit := `<p style="text-align: justify;"><span style="color: #7f7f7f; font-size: 14px;">责任编辑：张&lt;三&gt;</span></p>`
	for _, footer := range []string{"", reprintBlankLine + tip, `<section data-block-id="footer">声明</section>`} {
		for _, line := range []string{"", credit, `<p><strong>责任编辑: </strong>甲</p>`} {
			if got := stripReprintEditorLine(body + line + footer); got != body+footer {
				t.Fatalf("只清文末单独的审核署名，不改正文、空行和拖尾：%s", got)
			}
		}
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
	if _, _, err := p.reviewDeliveryForJob(missing); !errors.Is(err, errOpsNoReviewChat) {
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
	for _, want := range []string{"去排版工具查看", "查看原文", reprintEditorURL(reprint.ID)} {
		if !strings.Contains(text, want) {
			t.Fatalf("自动转载通知卡上缺 %s：%s", want, text)
		}
	}
	for _, forbidden := range []string{`"ops_approve_note_`, `"ops_reject_note_`, `"action":"` + feishuCardActionReject + `"`} {
		if strings.Contains(text, forbidden) {
			t.Fatalf("自动转载通知卡不应再放群内操作表单 %s：%s", forbidden, text)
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
	if label := buildReviewCardForCurrentState(got)["header"].(map[string]any)["title"].(map[string]any)["content"]; label != "转载已不发" {
		t.Fatalf("卡上状态要写转载已不发：%v", label)
	}
}
