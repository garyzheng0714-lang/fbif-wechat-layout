package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/riskcheck"
	"github.com/larksuite/oapi-sdk-go/v3/event/dispatcher/callback"
	larkim "github.com/larksuite/oapi-sdk-go/v3/service/im/v1"
)

// 本机接收真实飞书 SDK 的事件结构，调用模拟的飞书、资讯订阅和 FoodTalks。
type groupFixture struct {
	*publishTestEnv
	flash                          *flashTestEnv
	mu                             sync.Mutex
	sent, patched                  []string
	failSends                      int
	sendIDs                        []string
	lookups, sourceReads, botReads int
}

func newGroupFixture(t *testing.T) *groupFixture {
	t.Helper()
	stubFeishuCoverDownload(t, map[string][]byte{"https://oss.example.com/a.jpg": testPNGBytesForSeed("a")})
	opsEnv(t)
	t.Setenv("FEISHU_APP_ID", "cli_test")
	t.Setenv("FEISHU_APP_SECRET", "local")
	t.Setenv(publishNotificationAppsEnv, "")
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "0")
	t.Setenv(publishSyncServiceTokenEnv, "unit")
	env := &groupFixture{publishTestEnv: opsReprintEnv(t, riskcheck.LevelPass), flash: newFlashTestEnv(t)}
	p := env.pipeline
	p.flash = env.flash.p
	p.flash.source = fetchFlashSource
	p.deliverySettings = newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	p.flash.cards = p.opsChatCards(foodTalksAutoOpsChatID())
	fetch := p.fetch
	p.fetch = func(ctx context.Context, url string) (publishFetchedArticle, error) {
		a, err := fetch(ctx, url)
		a.ArticlePage = true
		a.CanonicalURL = testPublishSourceURL
		return a, err
	}
	app, ok := defaultFeishuNotificationApp()
	if !ok {
		t.Fatal("no app")
	}
	p.group = newGroupPublisher(p, app)
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		env.mu.Lock()
		defer env.mu.Unlock()
		if r.URL.Path == siteFeedbackPath {
			// 旧的普通选稿在审核卡上会查依据，使用 Webhook 签名，与原文接口鉴权不同。
			http.NotFound(w, r)
			return
		}
		if r.Header.Get(publishSyncServiceHeader) != "unit" || r.Method != http.MethodPost {
			t.Error("资讯订阅请求未带原有鉴权")
		}
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch r.URL.Path {
		case "/api/internal/flash-intake":
			if len(body) != 1 || !strings.HasPrefix(body["url"], "https://mp.weixin.qq.com/s") {
				t.Errorf("只能交链接 %+v", body)
			}
			env.lookups++
			_ = json.NewEncoder(w).Encode(map[string]string{"article_id": "wx1-local", "url": testPublishSourceURL})
		case flashSourcePath:
			if len(body) != 1 || body["article_id"] != "wx1-local" {
				t.Errorf("只可按编号取稿 %+v", body)
			}
			env.sourceReads++
			doc := flashTestSource("wx1-local")
			doc.Article.URL = testPublishSourceURL
			doc.Event, doc.Judgment = nil, nil
			_ = json.NewEncoder(w).Encode(doc)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(feed.Close)
	t.Setenv("FOODTALKS_FEED_BASE_URL", feed.URL)
	bot := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		env.mu.Lock()
		defer env.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			fmt.Fprint(w, `{"code":0,"tenant_access_token":"local-only","expire":7000}`)
		case "/open-apis/bot/v3/info":
			env.botReads++
			fmt.Fprint(w, `{"code":0,"bot":{"open_id":"ou_bot"}}`)
		case "/open-apis/im/v1/messages":
			var m map[string]string
			if err := json.NewDecoder(r.Body).Decode(&m); err != nil || m["msg_type"] != "interactive" || m["receive_id"] != "oc_flash_test" || m["uuid"] == "" {
				t.Errorf("群里只发卡，且有唯一消息键 %v", m)
			}
			env.sendIDs = append(env.sendIDs, m["uuid"])
			if env.failSends > 0 {
				env.failSends--
				http.Error(w, "temporary", http.StatusServiceUnavailable)
				return
			}
			env.sent = append(env.sent, m["content"])
			fmt.Fprintf(w, `{"code":0,"data":{"message_id":"om_card_%d"}}`, len(env.sent))
		case "/open-apis/im/v1/images":
			fmt.Fprint(w, `{"code":0,"data":{"image_key":"img_unit"}}`)
		case "/open-apis/im/v1/chats/oc_flash_test/members":
			fmt.Fprint(w, `{"code":0,"data":{"items":[],"has_more":false}}`)
		case "/open-apis/im/v1/messages/om_card_1":
			var m map[string]string
			if r.Method != http.MethodPatch || json.NewDecoder(r.Body).Decode(&m) != nil {
				t.Errorf("更新卡片错误")
			}
			env.patched = append(env.patched, m["content"])
			fmt.Fprint(w, `{"code":0}`)
		default:
			t.Errorf("意外飞书请求 %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(bot.Close)
	p.group.bot.BaseURL = bot.URL
	return env
}

func (e *groupFixture) receive(t *testing.T, id, operator, body string) {
	t.Helper()
	content, _ := json.Marshal(map[string]string{"text": "@_user_1 " + body})
	raw := fmt.Sprintf(`{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_test"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":%q}},"message":{"chat_id":"oc_flash_test","chat_type":"group","message_id":%q,"message_type":"text","create_time":"%d","mentions":[{"key":"@_user_1","id":{"open_id":"ou_bot"}}],"content":%q}}}`, operator, id, time.Now().UnixMilli(), string(content))
	var event larkim.P2MessageReceiveV1
	if err := json.Unmarshal([]byte(raw), &event); err != nil {
		t.Fatal(err)
	}
	if err := e.pipeline.group.receive(context.Background(), &event); err != nil {
		t.Fatal(err)
	}
}

func (e *groupFixture) choose(t *testing.T, actor, chat, card, kind string) {
	t.Helper()
	click := wsCardEvent(actor, map[string]any{"action": groupintake.ChooseAction, "message": "om_cmd", "kind": kind})
	click.Event.Context = &callback.Context{OpenChatID: chat, OpenMessageID: card}
	res, err := feishuWSCardActionHandler(e.pipeline)(context.Background(), click)
	if err != nil || res.Card != nil || res.Toast == nil {
		t.Fatalf("按钮回包异常 %v %v", res, err)
	}
}

func TestGroupReprintsNeverCountTowardsSubscriptions(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv("SITE_OWN_ACCOUNTS", "示例自有号")
	p := env.pipeline
	p.repostSources = newPublishRepostSourceStore(filepath.Join(t.TempDir(), "repost.json"))
	p.subscribeFeedWechatArticle = func(_ context.Context, _, _ string) error {
		t.Error("群内单篇稿触发了公众号订阅")
		return nil
	}
	for i := 1; i <= repostSubscribeThreshold; i++ {
		job := publishJob{ID: int64(i), Title: "报道", SourceName: "示例自有号",
			BlocksJSON:        `[{"k":"txt","text":"来源：示例原号"}]`,
			OriginalSourceURL: fmt.Sprintf("https://mp.weixin.qq.com/s?__biz=ABC&idx=1&mid=%d", i)}
		job.Group = &groupintake.Origin{MessageID: fmt.Sprintf("om_group_%d", i)}
		if !publishJobIsOwnAccountRepost(job) {
			t.Fatal("样稿应能触发原有转载计数")
		}
		p.recordPublishedRepost(t.Context(), job)
	}
	if _, found, err := p.repostSources.byKey("示例原号"); err != nil || found {
		t.Fatalf("临时稿不应记入订阅计数 found=%v err=%v", found, err)
	}
}

func TestGroupFlashNoSecondConfirmation(t *testing.T) {
	env := newGroupFixture(t)
	for range 2 {
		env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 快讯")
	}
	j := waitFlashStage(t, env.flash.p, 1, flashStagePublished)
	if !j.GroupApproved || j.ReviewedBy != "ou_reviewer" || j.AutoPublished || j.AutoIntake || j.ReviewedAt == "" || j.PublishAttempts != 1 || j.CardMessageID != "om_card_1" || j.ReviewEnteredAt != "" || j.CardUpdateState != "" || j.FlashURL == "" || env.lookups != 1 || env.sourceReads != 1 || env.botReads != 1 {
		t.Fatalf("快讯状态错误 %+v %s %q %d %d", j.opsRecord, j.Stage, j.CardMessageID, env.lookups, env.sourceReads)
	}
	if len(env.sent) != 1 || len(env.patched) != 0 || !strings.Contains(env.sent[0], j.FlashURL) || strings.Contains(env.sent[0], flashCardActionApprove) || strings.Contains(env.sent[0], "ou_reviewer") {
		t.Fatalf("只应有已发布卡 %+v", env.sent)
	}
	if len(env.flash.site.created) != 1 || !strings.Contains(env.flash.site.created[0].Content, flashAutoAINote) {
		t.Fatal("重复发布或标注错误")
	}
	env.receive(t, "om_repeat", "ou_reviewer", testPublishSourceURL+" 快讯")
	if len(env.sent) != 2 || !strings.Contains(env.sent[1], j.FlashURL) || len(env.flash.site.created) != 1 {
		t.Fatal("未认回已发布的快讯")
	}
}

func TestGroupReprintNoSecondConfirmation(t *testing.T) {
	env := newGroupFixture(t)
	env.ft.forbidPublish = false
	env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 文章")
	j, err := env.store.ByID(1)
	if err != nil || j.Stage != publishStagePublished || !j.GroupApproved || j.AutoIntake || j.AutoPublished || !validPersistedPublishApproval(j) || j.ReviewedBy != "ou_reviewer" || j.ReviewedByName == "" || j.ReviewCardMsgID != "om_card_1" || j.ArticleURL == "" {
		t.Fatalf("文章状态错误 %v %s %s %+v author=%q v=%d auth=%t card=%s %s", err, j.Stage, j.Error, j.opsRecord, j.ReviewedByName, j.ContentVersion, validPersistedPublishApproval(j), j.ReviewCardMsgID, j.NotificationError)
	}
	if len(env.sent) != 1 || len(env.patched) != 0 || !strings.Contains(env.sent[0], j.ArticleURL) || strings.Contains(env.sent[0], "ou_reviewer") {
		t.Fatalf("只应有已发布卡 %s", env.sent)
	}
	env.receive(t, "om_again", "ou_reviewer", "https://mp.weixin.qq.com/s/Short123 文章")
	if a, b := env.ft.counts(); a != 1 || b != 1 || len(env.sent) != 2 || !strings.Contains(env.sent[1], j.ArticleURL) {
		t.Fatalf("重复发布 %d %d %d", a, b, len(env.sent))
	}
}

func TestGroupChoiceUpdatesOnlyOriginalCard(t *testing.T) {
	for _, kind := range []string{opsFlash, opsReprint} {
		t.Run(kind, func(t *testing.T) {
			env := newGroupFixture(t)
			env.ft.forbidPublish = false
			t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_sender,ou_reviewer")
			env.receive(t, "om_denied", "ou_no_rights", testPublishSourceURL+" 快讯")
			env.receive(t, "om_cmd", "ou_sender", testPublishSourceURL)
			env.choose(t, "ou_no_rights", "oc_flash_test", "om_card_1", kind)
			env.choose(t, "ou_reviewer", "oc_outside", "om_card_1", kind)
			env.choose(t, "ou_reviewer", "oc_flash_test", "om_forwarded", kind)
			if len(env.sent) != 1 || env.lookups != 0 || env.fetchCalls != 0 || !strings.Contains(env.sent[0], groupintake.ChooseAction) {
				t.Fatal("选择前不应交稿")
			}
			env.choose(t, "ou_reviewer", "oc_flash_test", "om_card_1", kind)
			if kind == opsFlash {
				j := waitFlashStage(t, env.flash.p, 1, flashStagePublished)
				if j.ReviewedBy != "ou_reviewer" || j.Group.Sender != "ou_sender" {
					t.Fatal("应记录实际点选人")
				}
			} else if j, _ := env.store.ByID(1); j.Stage != publishStagePublished || j.ReviewedBy != "ou_reviewer" || j.Group.Sender != "ou_sender" {
				t.Fatalf("文章未发布 %s %s", j.Stage, j.MachineReviewReason)
			}
			env.choose(t, "ou_reviewer", "oc_flash_test", "om_card_1", opsFlash)
			if len(env.sent) != 1 || len(env.patched) != 1 || !strings.Contains(env.patched[0], "打开官网") || env.lookups+env.fetchCalls != 1 {
				t.Fatalf("只更新一次原卡 %d %d %d %d", len(env.sent), len(env.patched), env.lookups, env.fetchCalls)
			}
		})
	}
}

func TestGroupReprintRechecksRights(t *testing.T) {
	env := newGroupFixture(t)
	env.pipeline.checkReprint = func(_ context.Context, in reprintPolicyRequest) (reprintPermission, error) {
		if in.Fresh {
			return reprintPermission{}, errors.New("名单连接失败")
		}
		return reprintPermission{Action: "allow", Reason: "可转载", Aliases: map[string]string{"示例": "示例"}}, nil
	}
	env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 文章")
	j, err := env.store.ByID(1)
	if a, b := env.ft.counts(); err != nil || j.Stage != publishStageAwaitingReview || j.GroupApproved || j.MachineReview != reviewHold || a+b != 0 || len(env.sent) != 1 {
		t.Fatalf("名单异常应留给人审 %v %s %+v %d %d", err, j.Stage, j.opsRecord, a, b)
	}
}

func TestGroupFlashHoldsAndBlocks(t *testing.T) {
	for _, tc := range []struct{ level, stage string }{
		{riskcheck.LevelWarning, flashStageAwaitingReview}, {riskcheck.LevelBlock, flashStageSkipped},
	} {
		t.Run(tc.level, func(t *testing.T) {
			env := newGroupFixture(t)
			env.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
				return opsTestRisk(tc.level), nil
			}
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 快讯")
			j := waitFlashStage(t, env.flash.p, 1, tc.stage)
			if len(env.flash.site.created) != 0 || j.GroupApproved || len(env.sent) != 1 || strings.Contains(env.sent[0], siteFeedbackActionBasis) ||
				strings.Contains(env.sent[0], flashCardActionApprove) != (tc.stage == flashStageAwaitingReview) {
				t.Fatalf("风险卡状态错误 %s %s %d", j.Stage, j.MachineReviewReason, len(env.sent))
			}
			env.flash.p.recover()
			if env.flash.p.Busy(j.ID) || len(env.sent) != 1 {
				t.Fatal("重启不应重发或补批")
			}
		})
	}
}

func TestGroupArticleClosureStillReturnsCard(t *testing.T) {
	for _, why := range []string{"duplicate", "denied", "prepare-failed", "warning"} {
		t.Run(why, func(t *testing.T) {
			env := newGroupFixture(t)
			switch why {
			case "duplicate":
				env.ft.searchRecords = []foodtalks.NewsListItem{{ID: 88002, Title: "测试标题", PublishStatus: foodtalks.PublishStatusPublished, PublishTime: time.Now().In(beijing.Zone).Add(-time.Hour).Format("2006-01-02 15:04:05")}}
			case "denied":
				env.pipeline.checkReprint = func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
					return reprintPermission{Action: "block", Reason: "未取得转载授权", Aliases: map[string]string{"测试": "测试"}}, nil
				}
			case "prepare-failed":
				env.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
					return publishRenderResult{}, errors.New("无法生成正文")
				}
			case "warning":
				env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
					return opsTestRisk(riskcheck.LevelWarning), nil
				}
			}
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 文章")
			j, err := env.store.ByID(1)
			if a, b := env.ft.counts(); err != nil || j.GroupApproved || a+b != 0 || len(env.sent) != 1 || j.ReviewCardMsgID == "" {
				t.Fatalf("结果卡有误 %v stage=%s err=%s cards=%d state=%s %s", err, j.Stage, j.Error, len(env.sent), j.NotificationState, j.NotificationError)
			}
			if why == "duplicate" && !strings.Contains(env.sent[0], "/news/88002") {
				t.Fatal("没有返回已有链接")
			}
			if why == "denied" && !strings.Contains(env.sent[0], "未取得转载授权") {
				t.Fatalf("没写清拒绝原因 %s", env.sent[0])
			}
			if why == "warning" && j.Stage != publishStageAwaitingReview {
				t.Fatal("警告需人核对")
			}
		})
	}
}

func TestGroupNeverApprovesExistingSubmission(t *testing.T) {
	env := newGroupFixture(t)
	job, _, err := env.pipeline.submitWithRulePackAndMetadataContext(context.Background(), testPublishSourceURL, sitePublishRulePackID, "ordinary_confirmed", "test", "", publishFlowAutoReprint)
	if err != nil {
		t.Fatal(err)
	}
	env.receive(t, "om_article", "ou_reviewer", testPublishSourceURL+" 文章")
	j, err := env.store.ByID(job.ID)
	if err != nil || j.Stage != publishStageAwaitingReview || j.Group != nil || j.GroupApproved {
		t.Fatalf("旧文章被放行 %+v %s", j.opsRecord, j.Stage)
	}
	f, _, err := env.flash.p.store.create("wx1-local", testPublishSourceURL, "")
	if err != nil {
		t.Fatal(err)
	}
	env.receive(t, "om_flash", "ou_reviewer", testPublishSourceURL+" 快讯")
	f, err = env.flash.p.store.ByID(f.ID)
	if err != nil || f.Stage != flashStageQueued || f.Group != nil || env.sourceReads != 0 {
		t.Fatalf("旧快讯被放行 %+v %s", f.opsRecord, f.Stage)
	}
}

func TestGroupFlashChecksPendingReprints(t *testing.T) {
	env := newGroupFixture(t)
	connectSiteCatalog(env.pipeline)
	key, _ := normalizeSiteSourceKey(testPublishSourceURL)
	_, _, err := env.store.createSeeded(key, testPublishSourceURL, func(j *publishJob) {
		j.Flow, j.Stage, j.Title = publishFlowAutoReprint, publishStageAwaitingReview, "待审的文章"
	})
	if err != nil {
		t.Fatal(err)
	}
	env.receive(t, "om_cmd", "ou_reviewer", "https://mp.weixin.qq.com/s/SameArticle 快讯")
	job := waitFlashStage(t, env.flash.p, 1, flashStageSkipped)
	if job.GroupApproved || job.DuplicateOf == "" || len(env.flash.site.created) != 0 || len(env.sent) != 1 {
		t.Fatalf("待审的文章被再次当作快讯发布 %+v", job.opsRecord)
	}
}

func TestGroupReleaseNeedsCurrentPermissionAndSource(t *testing.T) {
	for _, reason := range []string{"source", "reviewer", "spec"} {
		t.Run(reason, func(t *testing.T) {
			env := newGroupFixture(t)
			stage := flashStageAwaitingReview
			switch reason {
			case "source":
				stage = flashStageSkipped
				env.flash.p.source = func(context.Context, string) (flashSourceDoc, error) {
					doc := flashTestSource("another")
					doc.Article.URL = testPublishSourceURL
					return doc, nil
				}
			case "reviewer":
				env.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
					t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_someone_else")
					return opsTestRisk(riskcheck.LevelPass), nil
				}
			case "spec":
				env.flash.p.spec = func(context.Context) (flashSpec, error) {
					return flashSpec{Revision: 123, Text: "旧版", Stale: "读取失败"}, nil
				}
			}
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 快讯")
			job := waitFlashStage(t, env.flash.p, 1, stage)
			if job.GroupApproved || len(env.flash.site.created) != 0 || len(env.sent) != 1 {
				t.Fatalf("交稿后有条件变动，不能直接发布 %+v", job.opsRecord)
			}
		})
	}
}

func TestGroupFlashDoesNotBorrowAnotherArticleID(t *testing.T) {
	for _, link := range []string{testPublishSourceURL, "https://mp.weixin.qq.com/s/SameArticle"} {
		env := newGroupFixture(t)
		env.receive(t, "om_temporary", "ou_reviewer", "https://mp.weixin.qq.com/s/SameArticle 快讯")
		group := waitFlashStage(t, env.flash.p, 1, flashStagePublished)
		for n := range 2 {
			job, old, err := env.flash.p.store.create("later-public", link, "")
			if err != nil || old != (n == 1) || job.ID == group.ID || job.Group != nil || job.ArticleID != "later-public" || job.DuplicateOf != group.FlashURL || job.Stage != flashStageSkipped {
				t.Fatalf("已发临时稿不能替另一编号回执或再次发布 %v %s %d %s", err, job.Stage, job.ID, job.ArticleID)
			}
		}
		if len(env.flash.site.created) != 1 || len(env.sent) != 1 {
			t.Fatal("选稿再次触发了公开或发卡")
		}
	}
}

func TestGroupReturnsPublishedLinkFromOtherFlow(t *testing.T) {
	env := newGroupFixture(t)
	key, _ := normalizeSiteSourceKey(testPublishSourceURL)
	const link = "https://www.foodtalks.cn/news/832"
	_, _, err := env.store.createSeeded(key, testPublishSourceURL, func(j *publishJob) {
		j.Stage, j.Title, j.ArticleURL, j.FoodTalksNewsID = publishStagePublished, "已发布稿", link, 832
	})
	if err != nil {
		t.Fatal(err)
	}
	env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 文章")
	if len(env.sent) != 1 || !strings.Contains(env.sent[0], link) {
		t.Fatal("没有认回已公开原稿")
	}
}

func TestGroupReplyRetryDoesNotResubmit(t *testing.T) {
	for _, restart := range []bool{false, true} {
		t.Run(fmt.Sprintf("restart=%v", restart), func(t *testing.T) {
			env := newGroupFixture(t)
			p := env.pipeline
			var retry func()
			p.retryNotification = func(_ time.Duration, f func()) { retry = f }
			calls := 0
			p.fetch = func(context.Context, string) (publishFetchedArticle, error) {
				calls++
				return publishFetchedArticle{}, errors.New("无法取原文")
			}
			env.failSends = 1
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 文章")
			if retry == nil || len(env.sent) != 0 || calls != 1 {
				t.Fatal("回卡失败应只安排补卡")
			}
			if restart {
				p.group.inbox = groupintake.NewInbox(env.store.Path)
				p.group.recover()
			} else {
				retry()
			}
			p.group.recover()
			if calls != 1 || len(env.sent) != 1 || !strings.Contains(env.sent[0], "文章没有提交") || len(env.sendIDs) != 2 || env.sendIDs[0] != env.sendIDs[1] {
				t.Fatalf("重复交稿或漏回结果：取原文 %d 次，发卡 %d 次，成功 %d 次", calls, len(env.sendIDs), len(env.sent))
			}
		})
	}
}

func TestGroupOnlyAcceptsUnambiguousOriginalLinks(t *testing.T) {
	env := newGroupFixture(t)
	for i, raw := range []string{
		"https://mp.weixin.qq.com/s/..", "https://mp.weixin.qq.com/s/%2e%2e",
		"https://mp.weixin.qq.com/s/slug)", "https://mp.weixin.qq.com/s?mid=1&idx=2&__biz=ABC&mid=2",
		"https://mp.weixin.qq.com/s?mid=1&idx=2&__biz=ABC&sn=abc&sn=other",
		"https://mp.weixin.qq.com/s?mid=1&idx=2&__biz=ABC&sn=abc)", "https://mp.weixin.qq.com/s?mid=word&idx=2&__biz=ABC",
	} {
		env.receive(t, fmt.Sprintf("om_bad%d", i), "ou_reviewer", raw+" 快讯")
		if env.lookups != 0 || len(env.sent) != i+1 {
			t.Fatalf("歧义链接被提交 %s", raw)
		}
	}
	env.receive(t, "om_options", "ou_reviewer", "http://mp.weixin.qq.com/s/Slug_1?scene=1&token=private#wechat_redirect")
	card := env.sent[len(env.sent)-1]
	if strings.Contains(card, "private") || !strings.Contains(card, "https://mp.weixin.qq.com/s/Slug_1") || !strings.Contains(card, "发文章") {
		t.Fatal("卡片未用干净的原文链接")
	}
}

func TestGroupFlashUncertainWriteNeverCreatesTwice(t *testing.T) {
	for _, fault := range []string{"created", "lost"} {
		t.Run(fault, func(t *testing.T) {
			env := newGroupFixture(t)
			env.flash.site.flashFault = fault
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 快讯")
			j := waitFlashStage(t, env.flash.p, 1, flashStagePublishing)
			if j.PublishAttempts != 1 || j.RetryAt == "" {
				t.Fatalf("缺少意图或重试记录 %d %s", j.PublishAttempts, j.RetryAt)
			}
			env.flash.p.Advance(j.ID)
			j, _ = env.flash.p.store.ByID(j.ID)
			if (j.Stage == flashStagePublished) != (fault == "created") || len(env.flash.site.created) != 1 || len(env.sent) != 1 {
				t.Fatalf("不确定写入未正确认领 %s %d %s", j.Stage, len(env.flash.site.created), j.Error)
			}
			if fault == "lost" && (j.Stage != flashStageFailed || !strings.Contains(env.sent[0], "不要重复发布") || strings.Contains(env.sent[0], flashCardRetry)) {
				t.Fatal("结果未知时应明确提醒，不能给再次发布的按钮")
			}
		})
	}
}
