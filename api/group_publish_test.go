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
	"sync/atomic"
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
	destinations, patchIDs         []string
	replyParents                   []string
	msgDest                        map[string]string
	removed, external, failInfo    bool
	failSends, failOpsSends        int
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
	env := &groupFixture{publishTestEnv: opsReprintEnv(t, riskcheck.LevelPass), flash: newFlashTestEnv(t), msgDest: map[string]string{}}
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
			if err := json.NewDecoder(r.Body).Decode(&m); err != nil || m["msg_type"] != "interactive" || (m["receive_id"] != "oc_flash_test" && m["receive_id"] != "oc_editors" && m["receive_id"] != "ou_editor") || m["uuid"] == "" {
				t.Errorf("群里只发卡，且有唯一消息键 %v", m)
			}
			if (m["receive_id"] == "ou_editor") != (r.URL.Query().Get("receive_id_type") == "open_id") {
				t.Error("私聊回执必须用发件人身份，群聊必须使用群号")
			}
			env.sendIDs = append(env.sendIDs, m["uuid"])
			if env.failSends > 0 || (m["receive_id"] == "oc_flash_test" && env.failOpsSends > 0) {
				if m["receive_id"] == "oc_flash_test" && env.failOpsSends > 0 {
					env.failOpsSends--
				} else {
					env.failSends--
				}
				http.Error(w, "temporary", http.StatusServiceUnavailable)
				return
			}
			env.sent = append(env.sent, m["content"])
			env.destinations = append(env.destinations, m["receive_id"])
			fmt.Fprintf(w, `{"code":0,"data":{"message_id":"om_card_%d"}}`, len(env.sent))
		case "/open-apis/im/v1/images":
			fmt.Fprint(w, `{"code":0,"data":{"image_key":"img_unit"}}`)
		case "/open-apis/im/v1/chats/oc_flash_test":
			fmt.Fprint(w, `{"code":0,"data":{"external":true,"name":"运营群","tenant_key":"home"}}`)
		case "/open-apis/im/v1/chats/oc_editors":
			if env.failInfo {
				fmt.Fprint(w, `{"code":0,"data":{}}`)
			} else {
				fmt.Fprintf(w, `{"code":0,"data":{"external":%t,"tenant_key":"home","name":"编辑部"}}`, env.external)
			}
		case "/open-apis/im/v1/chats/oc_outside":
			fmt.Fprint(w, `{"code":0,"data":{"external":true,"tenant_key":"home"}}`)
		case "/open-apis/im/v1/chats/oc_other_org":
			fmt.Fprint(w, `{"code":0,"data":{"external":false,"tenant_key":"elsewhere"}}`)
		case "/open-apis/im/v1/chats/oc_flash_test/members":
			if env.removed {
				fmt.Fprint(w, `{"code":0,"data":{"items":[],"has_more":false}}`)
			} else {
				fmt.Fprint(w, `{"code":0,"data":{"items":[{"member_id":"ou_reporter","tenant_key":"home","name":"选稿人"},{"member_id":"ou_editor","tenant_key":"home","name":"小林"},{"member_id":"ou_partner","tenant_key":"elsewhere","name":"合作方"}],"has_more":false}}`)
			}
		case "/open-apis/im/v1/messages/om_card_1", "/open-apis/im/v1/messages/om_card_2", "/open-apis/im/v1/messages/om_card_3":
			var m map[string]string
			if r.Method != http.MethodPatch || json.NewDecoder(r.Body).Decode(&m) != nil {
				t.Errorf("更新卡片错误")
			}
			env.patched = append(env.patched, m["content"])
			env.patchIDs = append(env.patchIDs, filepath.Base(r.URL.Path))
			fmt.Fprint(w, `{"code":0}`)
		default:
			if strings.HasPrefix(r.URL.Path, "/open-apis/im/v1/messages/") && strings.HasSuffix(r.URL.Path, "/reply") {
				parentID := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/open-apis/im/v1/messages/"), "/reply")
				var m map[string]any
				if err := json.NewDecoder(r.Body).Decode(&m); err != nil || m["msg_type"] != "interactive" || m["reply_in_thread"] != false || fmt.Sprint(m["uuid"]) == "" {
					t.Errorf("引用回复卡片参数错误 %v", m)
				}
				env.sendIDs = append(env.sendIDs, fmt.Sprint(m["uuid"]))
				if env.failSends > 0 {
					env.failSends--
					http.Error(w, "temporary", http.StatusServiceUnavailable)
					return
				}
				env.sent = append(env.sent, fmt.Sprint(m["content"]))
				env.replyParents = append(env.replyParents, parentID)
				env.destinations = append(env.destinations, env.msgDest[parentID])
				fmt.Fprintf(w, `{"code":0,"data":{"message_id":"om_card_%d"}}`, len(env.sent))
				return
			}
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
	e.receiveIn(t, "oc_flash_test", id, operator, body)
}

func (e *groupFixture) receiveIn(t *testing.T, chat, id, operator, body string) {
	t.Helper()
	content, _ := json.Marshal(map[string]string{"text": "@_user_1 " + body})
	raw := fmt.Sprintf(`{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_test"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":%q}},"message":{"chat_id":"oc_flash_test","chat_type":"group","message_id":%q,"message_type":"text","create_time":"%d","mentions":[{"key":"@_user_1","id":{"open_id":"ou_bot"}}],"content":%q}}}`, operator, id, time.Now().UnixMilli(), string(content))
	var event larkim.P2MessageReceiveV1
	if err := json.Unmarshal([]byte(raw), &event); err != nil {
		t.Fatal(err)
	}
	event.Event.Message.ChatId = &chat
	if chat == "oc_direct" {
		*event.Event.Message.ChatType = "p2p"
		event.Event.Message.Mentions = nil
		data, _ := json.Marshal(map[string]string{"text": body})
		*event.Event.Message.Content = string(data)
		e.mu.Lock()
		e.msgDest[id] = operator
		e.mu.Unlock()
	} else {
		e.mu.Lock()
		e.msgDest[id] = chat
		e.mu.Unlock()
	}
	if err := e.pipeline.group.receive(context.Background(), &event); err != nil {
		t.Fatal(err)
	}
}

func (e *groupFixture) latestCard(id string) string {
	e.mu.Lock()
	defer e.mu.Unlock()
	for i := len(e.patchIDs) - 1; i >= 0; i-- {
		if e.patchIDs[i] == id {
			return e.patched[i]
		}
	}
	var idx int
	if _, err := fmt.Sscanf(id, "om_card_%d", &idx); err == nil && idx >= 1 && idx <= len(e.sent) {
		return e.sent[idx-1]
	}
	return ""
}

func (e *groupFixture) latestCardForDest(dest string) (string, string) {
	e.mu.Lock()
	var cardID string
	for i := len(e.destinations) - 1; i >= 0; i-- {
		if e.destinations[i] == dest {
			cardID = fmt.Sprintf("om_card_%d", i+1)
			break
		}
	}
	e.mu.Unlock()
	if cardID == "" {
		return "", ""
	}
	return cardID, e.latestCard(cardID)
}

func (e *groupFixture) choose(t *testing.T, actor, chat, card, kind string) *callback.CardActionTriggerResponse {
	t.Helper()
	click := wsCardEvent(actor, map[string]any{"action": groupintake.ChooseAction, "message": "om_cmd", "kind": kind})
	click.Event.Context = &callback.Context{OpenChatID: chat, OpenMessageID: card}
	res, err := feishuWSCardActionHandler(e.pipeline)(context.Background(), click)
	if err != nil || res.Toast == nil {
		t.Fatalf("按钮回包异常 %v %v", res, err)
	}
	return res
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
	if len(env.sent) != 1 || len(env.replyParents) != 1 || env.replyParents[0] != "om_cmd" || !strings.Contains(env.sent[0], "快讯处理中") {
		t.Fatalf("首张卡应引用原消息并显示实时进度 %v %+v", env.replyParents, env.sent)
	}
	finalCard := env.latestCard("om_card_1")
	if len(env.patched) == 0 || !strings.Contains(finalCard, j.FlashURL) || strings.Contains(finalCard, flashCardActionApprove) || strings.Contains(finalCard, "ou_reviewer") {
		t.Fatalf("原卡应原位更新为已发布卡 %s", finalCard)
	}
	if len(env.flash.site.created) != 1 || !strings.Contains(env.flash.site.created[0].Content, flashAutoAINote) {
		t.Fatal("重复发布或标注错误")
	}
	env.receive(t, "om_repeat", "ou_reviewer", testPublishSourceURL+" 快讯")
	if len(env.sent) != 2 || !strings.Contains(env.latestCard("om_card_2"), j.FlashURL) || len(env.flash.site.created) != 1 {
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
	if len(env.sent) != 1 || len(env.replyParents) != 1 || env.replyParents[0] != "om_cmd" || !strings.Contains(env.sent[0], "转载处理中") {
		t.Fatalf("首张卡应引用原消息并显示实时进度 %v %s", env.replyParents, env.sent)
	}
	finalCard := env.latestCard("om_card_1")
	if len(env.patched) == 0 || !strings.Contains(finalCard, j.ArticleURL) || !strings.Contains(finalCard, "转载已发布") || strings.Contains(finalCard, "ou_reviewer") {
		t.Fatalf("原卡应原位更新为已发布卡 %s", finalCard)
	}
	env.receive(t, "om_again", "ou_reviewer", "https://mp.weixin.qq.com/s/Short123 文章")
	if a, b := env.ft.counts(); a != 1 || b != 1 || len(env.sent) != 2 || !strings.Contains(env.latestCard("om_card_2"), j.ArticleURL) {
		t.Fatalf("重复发布 %d %d %d", a, b, len(env.sent))
	}
}

// 群里明确说“转载”通常会直接发稿。即使风险通过，公司补选也不能代替出处核对。
func TestGroupReprintTimeoutKeepsCompanyForHumanReview(t *testing.T) {
	env := newGroupFixture(t)
	p := env.pipeline
	fetch := p.fetch
	p.fetch = func(ctx context.Context, url string) (publishFetchedArticle, error) {
		a, err := fetch(ctx, url)
		a.Title, a.SourceName = "娃哈哈巢湖工厂已正式关停，绝大多数员工签了0.6N离职补偿协议", "蓝鲸新闻"
		return a, err
	}
	p.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		const body = "<p>据报道，娃哈哈巢湖工厂已关停。</p><p>工厂一直在生产娃哈哈产品。</p>"
		html := strings.Replace(testPublishRenderedHTML, "<p>正文</p>", body, 1)
		return successfulPublishRenderResult(html, testPublishResolvedRule()), nil
	}
	var calls atomic.Int32
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if task := r.Header.Get("X-FBIF-Task"); task != "reprint-vision" {
			t.Errorf("转载预填走错了中台用途 %q", task)
		}
		http.Error(w, "timeout", http.StatusGatewayTimeout)
	}))
	t.Cleanup(hub.Close)
	t.Setenv("HUB_MODEL_URL", hub.URL+"/api/model/v1")
	t.Setenv("HUB_MODEL_KEY", "synthetic")
	p.enrich = aiEnrichArticle
	env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/company/companies/search" || r.URL.Query().Get("keyword") != "娃哈哈" {
			return false
		}
		fmt.Fprint(w, `{"code":0,"data":{"records":[{"id":113,"cnName":"杭州娃哈哈集团有限公司","shortCnName":"娃哈哈,娃哈哈集团","urlCode":"Wahaha"}]}}`)
		return true
	}

	env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 转载")
	j := mustJob(t, env.publishTestEnv, 1)
	if j.RiskLevel != riskcheck.LevelPass || j.Stage != publishStageAwaitingReview || j.MachineReview != reviewHold ||
		j.GroupApproved || j.ReprintSourceChecked || !strings.Contains(env.latestCard(j.ReviewCardMsgID), "出处还没核实") {
		t.Fatalf("预填超时应留待人工核对出处，阶段 %s，风险 %s，原因 %q", j.Stage, j.RiskLevel, j.MachineReviewReason)
	}
	editor := authUser{Name: "测试编辑"}
	draft := p.buildReprintEditorResponse(j, editor)
	req := siteEditorDraftPayload{ReviewVersion: draft.ReviewVersion, Title: draft.Title, ContentHTML: draft.ContentHTML}
	pre, status, err := p.precheckReprintEditor(t.Context(), j.ID, req, editor)
	if err != nil || status != http.StatusOK {
		t.Fatalf("待审稿预检失败 %d %v", status, err)
	}
	links := strings.Count(draft.ContentHTML, "mc-company-link")
	if len(pre.CompanyIDs) != 1 || pre.CompanyIDs[0] != 113 || links != 1 || !strings.Contains(draft.ContentHTML, ">娃哈哈</a>巢湖工厂") {
		t.Errorf("编辑打开待审稿应选中娃哈哈并只链接首次提及，实际公司编号 %v，链接 %d 处", pre.CompanyIDs, links)
	}
	if creates, updates := env.ft.counts(); creates+updates != 0 || calls.Load() != 1 || len(env.sent) != 1 {
		t.Errorf("预填 %d 次，审核卡 %d 张，写稿 %d 次", calls.Load(), len(env.sent), creates+updates)
	}
	t.Logf("风险 %s，%s，编辑器公司编号 %v，链接 %d 处", j.RiskLevel, j.MachineReviewReason, pre.CompanyIDs, links)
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
			// 正式环境把交稿排到后台。先验点击回包，再用原测试调度跑完这一次交稿。
			spawn := env.pipeline.spawn
			var queued []func()
			env.pipeline.spawn = func(f func()) { queued = append(queued, f) }
			chosen := env.choose(t, "ou_reviewer", "oc_flash_test", "om_card_1", kind)
			if chosen.Card == nil {
				t.Fatal("点选类型应立即原位返回第 1 步进度卡")
			}
			env.pipeline.spawn = spawn
			if len(queued) != 1 || env.lookups != 0 || env.fetchCalls != 0 {
				t.Fatalf("回包时只应排队一次，排队 %d，快讯 %d，文章 %d", len(queued), env.lookups, env.fetchCalls)
			}
			queued[0]()
			if kind == opsFlash {
				j := waitFlashStage(t, env.flash.p, 1, flashStagePublished)
				if j.ReviewedBy != "ou_reviewer" || j.Group.Sender != "ou_sender" {
					t.Fatal("应记录实际点选人")
				}
			} else if j, _ := env.store.ByID(1); j.Stage != publishStagePublished || j.ReviewedBy != "ou_reviewer" || j.Group.Sender != "ou_sender" {
				t.Fatalf("文章未发布 %s %s", j.Stage, j.MachineReviewReason)
			}
			env.choose(t, "ou_reviewer", "oc_flash_test", "om_card_1", opsFlash)
			if len(env.sent) != 1 || len(env.patched) == 0 || !strings.Contains(env.latestCard("om_card_1"), "打开官网") || env.lookups+env.fetchCalls != 1 {
				t.Fatalf("应始终只更新原卡不发重复卡 %d %d %d %d", len(env.sent), len(env.patched), env.lookups, env.fetchCalls)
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
	for _, tc := range []struct{ level, action string }{
		{riskcheck.LevelWarning, flashCardActionApprove},
		{riskcheck.LevelBlock, flashCardActionForceApprove},
	} {
		t.Run(tc.level, func(t *testing.T) {
			env := newGroupFixture(t)
			env.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
				return opsTestRisk(tc.level), nil
			}
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 快讯")
			j := waitFlashStage(t, env.flash.p, 1, flashStageAwaitingReview)
			finalCard := env.latestCard("om_card_1")
			if len(env.flash.site.created) != 0 || j.GroupApproved || len(env.sent) != 1 || strings.Contains(finalCard, siteFeedbackActionBasis) ||
				!strings.Contains(finalCard, `"`+tc.action+`"`) {
				t.Fatalf("风险卡状态错误 %s %s %d %s", j.Stage, j.MachineReviewReason, len(env.sent), finalCard)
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
					return reprintPermission{Action: "block", Category: "banned", Reason: "命中禁转名单：新京报（付费）", Aliases: map[string]string{"测试": "测试"}}, nil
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
			finalCard := env.latestCard("om_card_1")
			if a, b := env.ft.counts(); err != nil || j.GroupApproved || a+b != 0 || len(env.sent) != 1 || j.ReviewCardMsgID == "" {
				t.Fatalf("结果卡有误 %v stage=%s err=%s cards=%d state=%s %s", err, j.Stage, j.Error, len(env.sent), j.NotificationState, j.NotificationError)
			}
			if why == "duplicate" && !strings.Contains(finalCard, "/news/88002") {
				t.Fatal("没有返回已有链接")
			}
			if why == "denied" && (j.Stage != publishStageAwaitingReview || !strings.Contains(finalCard, "命中禁转名单：新京报（付费）") || !strings.Contains(finalCard, feishuCardActionForceApprove)) {
				t.Fatalf("禁转拦截卡须留待审、写清原因并带强制发布 %s %s", j.Stage, finalCard)
			}
			if why == "warning" && j.Stage != publishStageAwaitingReview {
				t.Fatal("警告需人核对")
			}
		})
	}
}

func TestGroupOnlyOpsKeepsOriginalPermissions(t *testing.T) {
	e := newGroupFixture(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	e.receive(t, "om_cmd", "ou_partner", testPublishSourceURL+" 快讯")
	j := waitFlashStage(t, e.flash.p, 1, flashStagePublished)
	finalCard := e.latestCard("om_card_1")
	if !j.GroupApproved || len(e.sent) != 1 || e.destinations[0] != "oc_flash_test" || !strings.Contains(finalCard, "来自运营群") || !strings.Contains(finalCard, "合作方交稿") {
		t.Fatalf("运营群应保持原权限，只收一张注明发稿人的结果卡 %v %s", e.destinations, finalCard)
	}
}

func TestGroupDirectEarlyFailureBoundToOps(t *testing.T) {
	e := newGroupFixture(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		return publishRenderResult{}, errors.New("内部处理失败")
	}
	e.receiveIn(t, "oc_direct", "om_cmd", "ou_editor", testPublishSourceURL+" 转载")
	j, err := e.store.ByID(1)
	if err != nil || j.Stage != publishStageFailed || j.cardTarget().sentTo != "oc_flash_test" || j.GroupReplyID != "om_card_1" || j.ReviewCardMsgID != "om_card_2" {
		t.Fatalf("进入审核前失败也必须绑定运营群 %v %s %v %v reply=%s review=%s", err, j.Stage, j.ReviewDeliveryChatIDs, e.destinations, j.GroupReplyID, j.ReviewCardMsgID)
	}
	e.receiveIn(t, "oc_direct", "om_repeat", "ou_editor", testPublishSourceURL+" 转载")
	if len(e.sent) != 3 || e.destinations[0] != "ou_editor" || e.destinations[1] != "oc_flash_test" || e.destinations[2] != "ou_editor" {
		t.Fatalf("重复交稿不应再给运营群发卡 %v", e.destinations)
	}
	for _, card := range []string{e.latestCard("om_card_1"), e.latestCard("om_card_3")} {
		if strings.Contains(card, reprintEditorURL(1)) || strings.Contains(card, "内部处理失败") || strings.Contains(card, "小林") || strings.Contains(card, "callback") {
			t.Fatalf("私聊早失败回执不应含内部错误或审核内容 %s", card)
		}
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
	if len(env.sent) != 1 || !strings.Contains(env.latestCard("om_card_1"), link) {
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
			// 首次进度卡与失败回执均遇到飞书 503，验证只重试回卡而不重复抓原文。
			env.failSends = 2
			env.receive(t, "om_cmd", "ou_reviewer", testPublishSourceURL+" 文章")
			if retry == nil || len(env.sent) != 0 || calls != 1 {
				t.Fatalf("回卡失败应只安排补卡 retry=%v sent=%d calls=%d", retry != nil, len(env.sent), calls)
			}
			if restart {
				p.group.inbox = groupintake.NewInbox(env.store.Path)
				p.group.recover()
			} else {
				retry()
			}
			p.group.recover()
			if calls != 1 || len(env.sent) != 1 || !strings.Contains(env.sent[0], "文章没有提交") || len(env.sendIDs) != 3 || env.sendIDs[0] != env.sendIDs[2] {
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
	if strings.Contains(card, "private") || !strings.Contains(card, "https://mp.weixin.qq.com/s/Slug_1") || !strings.Contains(card, "转载文章") {
		t.Fatal("卡片未用干净的原文链接")
	}
}

func TestGroupIgnoresMessagesWithoutLink(t *testing.T) {
	env := newGroupFixture(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	// 运营群里直接回复机器人卡片反馈问题（自动带 @机器人 但没有链接），以及私聊无链接消息，均不应回复“没有提交”。
	env.receive(t, "om_fb_1", "ou_editor", "这篇没有识别公司库")
	env.receive(t, "om_fb_2", "ou_editor", "这篇没有识别作者和编辑加到文章前")
	env.receive(t, "om_fb_3", "ou_editor", "快讯")
	env.receiveIn(t, "oc_direct", "om_dm_1", "ou_editor", "这篇没有识别公司库")
	if len(env.sent) != 0 || env.botReads != 0 || env.lookups != 0 || env.fetchCalls != 0 {
		t.Fatalf("未带链接的消息不应回复或触发外部调用：sent=%d botReads=%d lookups=%d fetch=%d cards=%v",
			len(env.sent), env.botReads, env.lookups, env.fetchCalls, env.sent)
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
			if fault == "lost" && (j.Stage != flashStageFailed || !strings.Contains(env.latestCard("om_card_1"), "不要重复发布") || strings.Contains(env.latestCard("om_card_1"), flashCardRetry)) {
				t.Fatal("结果未知时应明确提醒，不能给再次发布的按钮")
			}
		})
	}
}

func TestGroupInternalChatFollowsOpsMembers(t *testing.T) {
	for _, kind := range []string{"文章", "快讯"} {
		t.Run(kind, func(t *testing.T) {
			e := newGroupFixture(t)
			e.ft.forbidPublish = false
			e.pipeline.reviewMemberName = e.pipeline.lookupReviewMemberName
			t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
			body := testPublishSourceURL + " " + kind
			e.receiveIn(t, "oc_outside", "om_external", "ou_editor", body)
			e.receiveIn(t, "oc_other_org", "om_elsewhere", "ou_partner", body)
			e.receiveIn(t, "oc_editors", "om_partner", "ou_partner", body)
			e.receiveIn(t, "oc_editors", "om_nonmember", "ou_nonmember", body)
			e.receiveIn(t, "oc_editors", "om_onlylisted", "ou_reviewer", body)
			e.failInfo = true
			e.receiveIn(t, "oc_editors", "om_unknown", "ou_editor", body)
			e.failInfo = false
			if len(e.sent) != 0 || e.lookups+e.fetchCalls != 0 {
				t.Fatal("外部群、群属性不明或非运营群成员不应触发交稿或发卡")
			}
			e.receiveIn(t, "oc_editors", "om_new", "ou_editor", body)
			if e.lookups+e.fetchCalls != 1 {
				t.Fatal("内部群运营成员的发送没有受理")
			}
			var link string
			if kind == "快讯" {
				j := waitFlashStage(t, e.flash.p, 1, flashStagePublished)
				if j.ReviewedBy != "ou_editor" || !j.GroupApproved {
					t.Fatal("快讯没有使用发稿人权限")
				}
				link = j.FlashURL
			} else {
				j, err := e.store.ByID(1)
				if err != nil || j.Stage != publishStagePublished || j.ReviewedBy != "ou_editor" || !j.GroupApproved {
					t.Fatalf("文章没发出 %s %s %s", j.Stage, j.Error, j.MachineReviewReason)
				}
				link = j.ArticleURL
			}
			_, opsCard := e.latestCardForDest("oc_flash_test")
			_, editorCard := e.latestCardForDest("oc_editors")
			if link == "" || len(e.sent) != 2 || !strings.Contains(opsCard, "编辑部") || !strings.Contains(opsCard, "小林") || !strings.Contains(opsCard, link) || !strings.Contains(editorCard, link) || !strings.Contains(editorCard, "已发布") || strings.Contains(editorCard, "callback") || strings.Contains(editorCard, "ou_editor") || strings.Contains(editorCard, "小林") {
				t.Fatalf("发起群只应看到已发布的只读卡 %v ops=%s editors=%s", e.destinations, opsCard, editorCard)
			}
			e.receive(t, "om_again", "ou_editor", body)
			if len(e.sent) != 3 || e.destinations[2] != "oc_flash_test" || !strings.Contains(e.latestCard("om_card_3"), link) {
				t.Fatal("跨群重投未认回原稿")
			}
			a, b := e.ft.counts()
			if len(e.flash.site.created)+a != 1 || b > 1 {
				t.Fatal("跨群重复公开")
			}
		})
	}
}

func TestGroupDirectAndOpsNotification(t *testing.T) {
	for _, kind := range []string{"转载", "快讯"} {
		for _, choose := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/choice=%v", kind, choose), func(t *testing.T) {
				e := newGroupFixture(t)
				e.ft.forbidPublish = false
				e.pipeline.reviewMemberName = e.pipeline.lookupReviewMemberName
				t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
				body := testPublishSourceURL + " " + kind
				e.receiveIn(t, "oc_direct", "om_foreign", "ou_partner", body)
				e.receiveIn(t, "oc_direct", "om_nonmember", "ou_nonmember", body)
				if choose {
					body = testPublishSourceURL
				}
				e.receiveIn(t, "oc_direct", "om_cmd", "ou_editor", body)
				if choose {
					if len(e.sent) != 1 || e.destinations[0] != "ou_editor" || !strings.Contains(e.sent[0], groupintake.ChooseAction) {
						t.Fatal("私聊只发链接应只回本人选择卡")
					}
					line := opsReprint
					if kind == "快讯" {
						line = opsFlash
					}
					e.choose(t, "ou_reporter", "oc_direct", "om_card_1", line)
					e.choose(t, "ou_editor", "oc_editors", "om_card_1", line)
					if e.lookups+e.fetchCalls != 0 {
						t.Fatal("他人或转发不能代选")
					}
					e.choose(t, "ou_editor", "oc_direct", "om_card_1", line)
				}
				e.receiveIn(t, "oc_direct", "om_cmd", "ou_editor", body)
				var link string
				if kind == "快讯" {
					j := waitFlashStage(t, e.flash.p, 1, flashStagePublished)
					link = j.FlashURL
				} else {
					j, err := e.store.ByID(1)
					if err != nil || j.Stage != publishStagePublished {
						t.Fatalf("转载未发出 %v %s %s", err, j.Stage, j.Error)
					}
					link = j.ArticleURL
				}
				if link == "" || len(e.sent) != 2 || e.sendIDs[0] == e.sendIDs[1] || e.lookups+e.fetchCalls != 1 {
					t.Fatalf("私聊发稿应只发一篇、两处各一张卡 %v", e.destinations)
				}
				opsID, opsCard := e.latestCardForDest("oc_flash_test")
				dmID, replyCard := e.latestCardForDest("ou_editor")
				if opsID == "" || dmID != "om_card_1" || len(e.patched) == 0 {
					t.Fatalf("私聊原卡没有原位更新 ops=%s dm=%s patched=%d", opsID, dmID, len(e.patched))
				}
				if !strings.Contains(opsCard, "机器人私聊") || !strings.Contains(opsCard, "小林") || !strings.Contains(opsCard, link) || !strings.Contains(replyCard, link) || strings.Contains(replyCard, "callback") || strings.Contains(replyCard, "ou_editor") || strings.Contains(replyCard, "小林") {
					t.Fatalf("私聊与运营群回卡错误 %v ops=%s dm=%s", e.destinations, opsCard, replyCard)
				}
			})
		}
	}
}

func TestGroupCrossChatChoiceAndReview(t *testing.T) {
	for _, kind := range []string{opsReprint, opsFlash} {
		t.Run(kind, func(t *testing.T) {
			e := newGroupFixture(t)
			t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
			e.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
				return opsTestRisk(riskcheck.LevelWarning), nil
			}
			e.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
				return opsTestRisk(riskcheck.LevelWarning), nil
			}
			e.receiveIn(t, "oc_editors", "om_cmd", "ou_reporter", testPublishSourceURL)
			if len(e.sent) != 1 || e.destinations[0] != "oc_editors" {
				t.Fatal("选择卡没回发起群")
			}
			e.choose(t, "ou_nonmember", "oc_editors", "om_card_1", kind)
			e.choose(t, "ou_editor", "oc_flash_test", "om_card_1", kind)
			e.choose(t, "ou_editor", "oc_editors", "om_forwarded", kind)
			e.external = true
			e.choose(t, "ou_editor", "oc_editors", "om_card_1", kind)
			e.external = false
			if e.lookups+e.fetchCalls != 0 {
				t.Fatal("跨群、复制卡、转外部群或无权选择被受理")
			}
			e.choose(t, "ou_editor", "oc_editors", "om_card_1", kind)
			if e.lookups+e.fetchCalls != 1 {
				t.Fatal("选择未受理")
			}
			if kind == opsFlash {
				j := waitFlashStage(t, e.flash.p, 1, flashStageAwaitingReview)
				if j.CardChatID != "oc_flash_test" || j.CardMessageID != "om_card_2" || j.Group.Actor != "ou_editor" {
					t.Fatal("快讯审核卡投错群")
				}
			} else {
				j, _ := e.store.ByID(1)
				if j.Stage != publishStageAwaitingReview || j.cardTarget().sentTo != "oc_flash_test" || j.ReviewCardMsgID != "om_card_2" || j.Group.Actor != "ou_editor" {
					t.Fatalf("文章审核卡投错群 %v %s %s", j.ReviewDeliveryChatIDs, j.ReviewCardMsgID, j.NotificationError)
				}
			}
			action := flashCardActionApprove
			if kind == opsReprint {
				action = reprintEditorURL(1)
			}
			opsCard := e.latestCard("om_card_2")
			editorsCard := e.latestCard("om_card_1")
			if len(e.sent) != 2 || e.destinations[1] != "oc_flash_test" || !strings.Contains(opsCard, action) || !strings.Contains(editorsCard, "运营群") || strings.Contains(editorsCard, "callback") || strings.Contains(editorsCard, "publish_job") || e.sendIDs[0] == e.sendIDs[1] {
				t.Fatalf("运营群审核，原群只更新进度 %v %v editors=%s", e.destinations, e.patchIDs, editorsCard)
			}
			if !strings.Contains(opsCard, "选稿人交稿") || !strings.Contains(opsCard, "小林确认") || strings.Contains(editorsCard, "小林") {
				t.Fatal("不同的交稿和确认人只在运营群标注")
			}
			e.ft.forbidPublish = false
			if kind == opsFlash {
				click := cardEvent{actor: "ou_reviewer", chat: "oc_editors", messageID: "om_card_1", value: json.RawMessage(`{"action":"flash_approve","flash_id":1,"version":1}`)}
				for _, chat := range []string{"oc_editors", "oc_flash_test"} {
					click.chat = chat
					if out, _ := e.flash.p.cardAction(click, e.pipeline.flashCardAllowed); out.toastType != "error" {
						t.Fatal("非运营群原卡通过审核")
					}
				}
				click.messageID = "om_card_2"
				if out, _ := e.flash.p.cardAction(click, e.pipeline.flashCardAllowed); out.toastType != "success" {
					t.Fatal(out.toastContent)
				}
				waitFlashStage(t, e.flash.p, 1, flashStagePublished)
			} else {
				j, _ := e.store.ByID(1)
				if _, err := e.pipeline.reviewWithRiskVersion(t.Context(), 1, publishReviewApprove, "ou_reviewer", publishReviewCardVersion(j)); err != nil {
					t.Fatal(err)
				}
			}
			if len(e.sent) != 2 || !strings.Contains(e.latestCard("om_card_1"), "已发布") || !strings.Contains(e.latestCard("om_card_2"), "已发布") || strings.Contains(e.latestCard("om_card_1"), "小林") || !strings.Contains(e.latestCard("om_card_2"), "小林确认") {
				t.Fatalf("人工通过后只更新原来的两张卡 %v %v", e.destinations, e.patchIDs)
			}
		})
	}
}

func TestGroupCrossChatRevocation(t *testing.T) {
	for _, kind := range []string{"快讯", "转载"} {
		for _, reason := range []string{"removed", "external", "unknown", "direct-removed"} {
			t.Run(kind+"/"+reason, func(t *testing.T) {
				e := newGroupFixture(t)
				t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
				e.pipeline.reviewMemberName = func(context.Context, publishJob, string) (string, error) { return "小林", nil }
				revoke := func() (riskcheck.Assessment, error) {
					e.mu.Lock()
					defer e.mu.Unlock()
					switch reason {
					case "external":
						e.external = true
					case "unknown":
						e.failInfo = true
					default:
						e.removed = true
					}
					return opsTestRisk(riskcheck.LevelPass), nil
				}
				e.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) { return revoke() }
				e.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) { return revoke() }
				chat := "oc_editors"
				if reason == "direct-removed" {
					chat = "oc_direct"
				}
				e.receiveIn(t, chat, "om_cmd", "ou_editor", testPublishSourceURL+" "+kind)
				if kind == "快讯" {
					waitFlashStage(t, e.flash.p, 1, flashStageAwaitingReview)
				} else if j, err := e.store.ByID(1); err != nil || j.Stage != publishStageAwaitingReview || j.GroupApproved {
					t.Fatalf("转载没有回到人审 %v %s %s", err, j.Stage, j.Error)
				}
				opsID, _ := e.latestCardForDest("oc_flash_test")
				if a, b := e.ft.counts(); a+b+len(e.flash.site.created) != 0 || opsID == "" {
					t.Fatalf("授权撤销后应仅交运营审核 %v", e.destinations)
				}
				// 群转外部或无法确认内部群时，绝不再把待审结果更新到原发起群。
				if reason == "unknown" || reason == "external" {
					if strings.Contains(e.latestCard("om_card_1"), "已交运营群") {
						t.Fatal("无法确认内部群后仍更新了原群回执")
					}
				}
			})
		}
	}
}

func TestGroupFlashPartialDeliveryAndRejection(t *testing.T) {
	e := newGroupFixture(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	e.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return opsTestRisk(riskcheck.LevelWarning), nil
	}
	e.failOpsSends = 1
	e.receiveIn(t, "oc_direct", "om_cmd", "ou_editor", testPublishSourceURL+" 快讯")
	j := waitFlashStage(t, e.flash.p, 1, flashStageAwaitingReview)
	if !j.pendingGroupCard() || j.GroupReplyID != "om_card_1" || j.CardMessageID != "" || len(e.sent) != 1 {
		t.Fatalf("运营群失败也要回私聊 %s %s %v", j.GroupReplyID, j.CardMessageID, e.destinations)
	}
	e.flash.p.Kick(1)
	j = waitFlashStage(t, e.flash.p, 1, flashStageAwaitingReview)
	if j.CardMessageID != "om_card_2" || len(e.sent) != 2 || e.lookups != 1 || e.sourceReads != 1 {
		t.Fatalf("补卡应复用私聊回执，不重新交稿 %v", e.destinations)
	}
	if _, err := e.flash.p.reject(1, j.Version, "ou_editor"); err != nil {
		t.Fatal(err)
	}
	waitFlashStage(t, e.flash.p, 1, flashStageRejected)
	if len(e.sent) != 2 || !strings.Contains(e.latestCard("om_card_1"), "未发布") {
		t.Fatal("人工不发后私聊仍停留在待审")
	}
}

func TestGroupReprintBlacklistInterceptAndForcePublish(t *testing.T) {
	for _, chat := range []string{"oc_flash_test", "oc_direct"} {
		t.Run(chat, func(t *testing.T) {
			e := newGroupFixture(t)
			e.ft.forbidPublish = false
			e.pipeline.reviewMemberName = e.pipeline.lookupReviewMemberName
			t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
			e.pipeline.checkReprint = func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
				return reprintPermission{
					Action:   "block",
					Category: "banned",
					Reason:   "命中禁转名单：新京报（付费）",
					Aliases:  map[string]string{"新京报": "新京报"},
				}, nil
			}
			e.receiveIn(t, chat, "om_cmd", "ou_editor", testPublishSourceURL+" 转载")
			j, err := e.store.ByID(1)
			if err != nil || j.Stage != publishStageAwaitingReview || j.GroupApproved || j.ReprintPolicyBlock != "命中禁转名单：新京报（付费）" {
				t.Fatalf("命中黑名单应停在待审拦截态 %v stage=%s block=%q", err, j.Stage, j.ReprintPolicyBlock)
			}
			if len(e.replyParents) == 0 || e.replyParents[0] != "om_cmd" {
				t.Fatalf("未引用回复原消息 %v", e.replyParents)
			}
			cardID := "om_card_1"
			card := e.latestCard(cardID)
			for _, want := range []string{"转载已拦截", "命中禁转名单：新京报（付费）", "强制发布", "后果由你自行承担", feishuCardActionForceApprove} {
				if !strings.Contains(card, want) {
					t.Fatalf("拦截卡缺少 %q: %s", want, card)
				}
			}
			// 普通 approve 必须被拦下，只允许走带确认弹窗的 force_approve。
			if _, err := e.pipeline.reviewWithRiskVersion(t.Context(), 1, publishReviewApprove, "ou_editor", publishReviewCardVersion(j)); err == nil {
				t.Fatal("命中转载限制时普通通过不应放行")
			}
			// 私聊卡片被他人点击必须拒绝。
			if chat == "oc_direct" {
				otherClick := wsCardEvent("ou_reporter", map[string]any{
					"action": feishuCardActionForceApprove, "job_id": 1, "review_version": publishReviewCardVersion(j),
				})
				otherClick.Event.Context = &callback.Context{OpenChatID: chat, OpenMessageID: cardID}
				res, _ := feishuWSCardActionHandler(e.pipeline)(context.Background(), otherClick)
				if res.Toast == nil || res.Toast.Type != "error" {
					t.Fatalf("他人不应能操作私聊拦截卡 %+v", res)
				}
			}
			// 本人确认「强制发布」后，绕过黑名单闸门发布成功并同步更新原卡与运营群卡。
			click := wsCardEvent("ou_editor", map[string]any{
				"action": feishuCardActionForceApprove, "job_id": 1, "review_version": publishReviewCardVersion(j),
			})
			click.Event.Context = &callback.Context{OpenChatID: chat, OpenMessageID: cardID}
			res, err := feishuWSCardActionHandler(e.pipeline)(context.Background(), click)
			if err != nil || res.Toast == nil || res.Toast.Type != "success" || res.Card == nil {
				t.Fatalf("强制发布回调异常 %v %+v", err, res)
			}
			published, err := e.store.ByID(1)
			if err != nil || published.Stage != publishStagePublished || !published.ReviewForced || published.ArticleURL == "" {
				t.Fatalf("强制发布未完成 %v stage=%s forced=%v err=%s", err, published.Stage, published.ReviewForced, published.Error)
			}
			if !strings.Contains(e.latestCard(cardID), "转载已发布") || !strings.Contains(e.latestCard(cardID), "强制发布") {
				t.Fatalf("强制发布后卡片未更新为已发布 %s", e.latestCard(cardID))
			}
		})
	}
}

func TestGroupReprintRiskBlockAndForcePublish(t *testing.T) {
	e := newGroupFixture(t)
	e.ft.forbidPublish = false
	e.pipeline.reviewMemberName = e.pipeline.lookupReviewMemberName
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	e.pipeline.checkReprint = func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
		return reprintPermission{Action: "block", Category: "banned", Reason: "命中禁转名单：新京报（付费）", Aliases: map[string]string{"新京报": "新京报"}}, nil
	}
	e.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{
			Level:    riskcheck.LevelBlock,
			Headline: "标题将拟处罚写成已处罚",
			Items:    []riskcheck.Item{{Category: riskcheck.CategoryFactual, Level: riskcheck.LevelBlock, Certainty: riskcheck.CertaintyConfirmed, Reason: "原文为事先告知书", Evidence: "拟决定罚款230万元"}},
		}, nil
	}
	e.receiveIn(t, "oc_flash_test", "om_cmd", "ou_editor", testPublishSourceURL+" 转载")
	j, err := e.store.ByID(1)
	if err != nil || j.Stage != publishStageAwaitingReview {
		t.Fatalf("双重拦截应停待审 %v %s", err, j.Stage)
	}
	card := e.latestCard("om_card_1")
	for _, want := range []string{"命中禁转名单：新京报（付费）", "原文为事先告知书", "强制发布"} {
		if !strings.Contains(card, want) {
			t.Fatalf("双重拦截卡片不能吞掉任何一方原因，缺 %q: %s", want, card)
		}
	}
	if _, err := e.pipeline.reviewWithRiskVersion(t.Context(), 1, publishReviewForceApprove, "ou_editor", publishReviewCardVersion(j)); err != nil {
		t.Fatalf("强制发布失败: %v", err)
	}
	final, _ := e.store.ByID(1)
	if final.Stage != publishStagePublished || !final.ReviewForced {
		t.Fatalf("双重拦截强制发布未成功 %s forced=%v err=%s", final.Stage, final.ReviewForced, final.Error)
	}
}

func TestGroupFlashRiskBlockForcePublishFromDirectAndOps(t *testing.T) {
	for _, chat := range []string{"oc_flash_test", "oc_direct"} {
		t.Run(chat, func(t *testing.T) {
			e := newGroupFixture(t)
			t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
			e.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
				return opsTestRisk(riskcheck.LevelBlock), nil
			}
			e.receiveIn(t, chat, "om_cmd", "ou_editor", testPublishSourceURL+" 快讯")
			j := waitFlashStage(t, e.flash.p, 1, flashStageAwaitingReview)
			cardID := "om_card_1"
			card := e.latestCard(cardID)
			if !strings.Contains(card, flashCardActionForceApprove) || !strings.Contains(card, "后果由你自行承担") {
				t.Fatalf("高风险快讯缺少强制发布确认入口 %s", card)
			}
			// 普通 approve 拒绝
			if _, err := e.flash.p.approve(1, j.Version, "ou_editor"); err == nil {
				t.Fatal("高风险快讯普通通过不应放行")
			}
			click := wsCardEvent("ou_editor", map[string]any{"action": flashCardActionForceApprove, "flash_id": 1, "version": j.Version})
			click.Event.Context = &callback.Context{OpenChatID: chat, OpenMessageID: cardID}
			res, err := feishuWSCardActionHandler(e.pipeline)(context.Background(), click)
			if err != nil || res.Toast == nil || res.Toast.Type != "success" {
				t.Fatalf("高风险快讯强制发布回调失败 %v %+v", err, res)
			}
			pub := waitFlashStage(t, e.flash.p, 1, flashStagePublished)
			if !pub.FlashForced || pub.FlashURL == "" {
				t.Fatalf("高风险快讯强制发布未落终态 %+v", pub)
			}
		})
	}
}

func TestGroupReprintMediaFailureRollsBackToAwaitingReview(t *testing.T) {
	e := newGroupFixture(t)
	e.ft.forbidPublish = false
	e.pipeline.reviewMemberName = e.pipeline.lookupReviewMemberName
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	e.pipeline.reprintMediaFetch = func(context.Context, string) ([]byte, error) {
		return nil, errors.New("OSS 临时拉图失败")
	}
	e.receiveIn(t, "oc_flash_test", "om_cmd", "ou_editor", testPublishSourceURL+" 转载")
	j, err := e.store.ByID(1)
	if err != nil {
		t.Fatal(err)
	}
	if j.Stage != publishStageAwaitingReview || j.GroupApproved {
		t.Fatalf("群直发转存图片失败应退回待审而非死在 failed: stage=%s groupApproved=%v err=%s", j.Stage, j.GroupApproved, j.Error)
	}
}

func TestGroupFlashStaleCleanupSyncsCrossChatReceipt(t *testing.T) {
	e := newGroupFixture(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	e.flash.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return opsTestRisk(riskcheck.LevelWarning), nil
	}
	e.receiveIn(t, "oc_direct", "om_cmd", "ou_editor", testPublishSourceURL+" 快讯")
	j := waitFlashStage(t, e.flash.p, 1, flashStageAwaitingReview)
	// 模拟超时清理关闭该快讯，验证私聊回执卡也同步关闭。
	now := e.flash.p.now().UTC().Format(time.RFC3339)
	updated, err := e.flash.p.store.Update(j.ID, func(cur *flashJob) {
		cur.Stage = flashStageRejected
		cur.ReviewedBy = publishStaleCleanupActor
		cur.ReviewedAt = now
		cur.CardUpdateState = publishNotificationStatePending
	})
	if err != nil {
		t.Fatal(err)
	}
	e.flash.p.refreshCard(updated)
	dmCard := e.latestCard("om_card_1")
	if !strings.Contains(dmCard, "已关闭") && !strings.Contains(dmCard, "无人处理") {
		t.Fatalf("超时清理后私聊回执卡未同步关闭 %s", dmCard)
	}
}
