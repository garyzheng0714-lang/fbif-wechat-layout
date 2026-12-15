package main

import (
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestFlashAINoteByReviewerOnBothSites(t *testing.T) {
	for _, site := range []string{"", foodTalksSiteTest, foodTalksMain.name} {
		for actor, want := range map[string]string{"ou_editor": flashAINote, publishAutoPublishActor: flashAutoAINote} {
			j := flashJob{FoodTalksSite: site, ReviewedBy: actor, Draft: &flashDraft{Body: []string{"甲", "乙", flashAINote, flashAutoAINote}}}
			for range 2 {
				html := foodtalks.FlashHTML(j.publishedBody())
				if !strings.HasSuffix(html, "<p>"+want+"</p>") || strings.Count(html, "本文由 AI") != 1 || len(j.Draft.Body) != 4 {
					t.Fatalf("%s %s: %s", site, actor, html)
				}
			}
		}
	}
}

func TestFlashSitePinSurvivesChangeRetryAndLegacyCards(t *testing.T) {
	t.Setenv(flashFoodTalksTargetEnv, "test")
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	env := newFlashTestEnv(t)
	store := env.p.store
	j, _, err := store.create("first", "", "")
	if err != nil || j.FoodTalksSite != "test" {
		t.Fatal(j.FoodTalksSite, err)
	}
	t.Setenv(flashFoodTalksTargetEnv, "production")
	store = newFlashJobStore(store.Path)
	again, existing, err := store.create("first", "", "")
	if err != nil || !existing || again.FoodTalksSite != "test" {
		t.Fatal(again.FoodTalksSite, err)
	}
	site := &fakeFlashSite{fakeFlashStore: fakeFlashStore{flashGetFails: -1}}
	p := newFlashPipeline(store, foodTalksClients{})
	defer p.Stop()
	production := &fakeFlashSite{}
	p.site = func(key string) (foodTalksFlashAPI, error) {
		if key == foodTalksSiteTest {
			return site, nil
		}
		return production, nil
	}
	j, err = store.Update(j.ID, func(j *flashJob) {
		j.FoodTalksSite = ""
		j.Version = 1
		j.Draft = &flashDraft{Title: "旧稿", Body: []string{"正文"}}
		j.Checks = &flashChecks{Version: 1, Risk: riskcheck.Assessment{Level: riskcheck.LevelPass}}
		j.Stage = flashStageAwaitingReview
	})
	if err != nil || newFlashJobSummary(j).FoodTalksSite != "test" || !strings.Contains(j.siteName(), "测试") {
		t.Fatal(err)
	}
	if _, err = p.approve(j.ID, 1, "ou_editor"); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(3 * time.Second); p.Busy(j.ID) && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	j, err = store.ByID(j.ID)
	if err != nil || j.FlashID <= 0 || j.RetryAt == "" {
		t.Fatal("读回超时没有记下编号和重试", err)
	}
	site.mu.Lock()
	site.flashGetFails = 0
	site.mu.Unlock()
	if err = p.stepPublish(j); err != nil {
		t.Fatal(err)
	}
	j, err = store.ByID(j.ID)
	if err != nil || !strings.HasPrefix(j.FlashURL, foodTalksTestFrontURL) || len(production.created) != 0 || len(site.created) != 1 {
		t.Fatal(j.FlashURL, err)
	}
	fresh, _, _ := store.create("new", "", "")
	fresh, _ = store.Update(fresh.ID, func(j *flashJob) {
		j.Draft = &flashDraft{Title: "新稿", Body: []string{"另一段"}}
		j.Stage = flashStagePublishing
	})
	if fresh.FoodTalksSite != foodTalksMain.name || strings.Contains(fresh.siteName(), "测试") {
		t.Fatal("新稿没记正式站")
	}
	if err = p.stepPublish(fresh); err != nil {
		t.Fatal(err)
	}
	fresh, _ = store.ByID(fresh.ID)
	if !strings.HasPrefix(fresh.FlashURL, "https://www.foodtalks.cn/flash/") || len(production.created) != 1 {
		t.Fatal(fresh.FlashURL)
	}
}

func TestOpsReviewPermissionsBoundToSite(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_formal")
	t.Setenv(foodTalksAutoOpsChatEnv, "oc_ops")
	p := &publishPipeline{}
	test := publishJob{FoodTalksSite: foodTalksSiteTest, Flow: publishFlowAutoReprint, publishJobReviewCard: publishJobReviewCard{ReviewDeliveryChatIDs: []string{"oc_ops"}}}
	formal := test
	formal.FoodTalksSite = foodTalksSiteMain
	allowed := func(job publishJob, actor, chat string) bool {
		return p.articleCardAllowed(cardEvent{actor: actor, chat: chat}, job.cardTarget())
	}
	if !allowed(test, "ou_trial", "oc_ops") || allowed(formal, "ou_trial", "oc_ops") || !allowed(formal, "ou_formal", "oc_ops") || allowed(publishJob{}, "ou_trial", "oc_ops") || allowed(test, "ou_trial", "oc_forward") {
		t.Fatal("混合群审核权限未按任务隔离")
	}
}
