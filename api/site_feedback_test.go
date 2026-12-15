package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	larkevent "github.com/larksuite/oapi-sdk-go/v3/event"
	"github.com/larksuite/oapi-sdk-go/v3/event/dispatcher/callback"

	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const feedbackTestSecret = "whsec-feedback-test"

type feedbackHit struct {
	path, id, ts, sig string
	raw               []byte
	body              map[string]any
}

// fakeSiteFeedback 资讯订阅那一头：验签、按 webhook-id 去重，同一人同一稿只留最新意见，不同人各记各的。
type fakeSiteFeedback struct {
	t     *testing.T
	srv   *httptest.Server
	mu    sync.Mutex
	hits  []feedbackHit
	seen  map[string]bool
	votes map[string]string
	reply func(n int, h feedbackHit, w http.ResponseWriter, r *http.Request)
}

func newFakeSiteFeedback(t *testing.T) *fakeSiteFeedback {
	f := &fakeSiteFeedback{t: t, seen: map[string]bool{}, votes: map[string]string{}}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		h := feedbackHit{path: r.URL.Path, id: r.Header.Get("webhook-id"), ts: r.Header.Get("webhook-timestamp"), sig: r.Header.Get("webhook-signature"), raw: raw}
		_ = json.Unmarshal(raw, &h.body)
		f.mu.Lock()
		f.hits = append(f.hits, h)
		n := len(f.hits)
		f.mu.Unlock()
		if r.URL.Path != siteFeedbackPath {
			w.WriteHeader(http.StatusTeapot)
			return
		}
		ts, _ := strconv.ParseInt(h.ts, 10, 64)
		if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" || h.sig != outbound.SignWebhook([]byte(feedbackTestSecret), h.id, ts, raw) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if f.reply != nil {
			f.reply(n, h, w, r)
			return
		}
		f.save(h)
		if h.body["action"] == siteFeedbackActionBasis {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"basis":"首次披露，原文给出了具体销量"}`))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *fakeSiteFeedback) save(h feedbackHit) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.seen[h.id] {
		return
	}
	f.seen[h.id] = true
	if h.body["action"] == siteFeedbackActionOpinion {
		key := strings.Join([]string{h.body["actor"].(string), h.body["line"].(string), strconv.FormatFloat(h.body["job_id"].(float64), 'f', -1, 64)}, "/")
		f.votes[key] = h.body["opinion"].(string)
	}
}

func (f *fakeSiteFeedback) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.hits)
}

func (f *fakeSiteFeedback) last() feedbackHit {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.hits[len(f.hits)-1]
}

type feedbackTestEnv struct {
	p                *publishPipeline
	feed             *fakeSiteFeedback
	flashes          map[string]flashJob
	reprints         map[string]publishJob
	flashPath, jPath string
}

func feedbackEnv(t *testing.T) *feedbackTestEnv {
	t.Helper()
	opsEnv(t)
	for _, key := range []string{deploymentWritesPausedEnv, "FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS"} {
		t.Setenv(key, "")
		_ = os.Unsetenv(key)
	}
	t.Setenv(foodTalksAutoOpsChatEnv, "oc_ops")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer")
	t.Setenv(publishSyncServiceTokenEnv, feedbackTestSecret)
	feed := newFakeSiteFeedback(t)
	t.Setenv("FOODTALKS_FEED_BASE_URL", feed.srv.URL)
	delays, budget := siteFeedbackRetryDelays, siteFeedbackBudget
	siteFeedbackRetryDelays = []time.Duration{10 * time.Millisecond, 20 * time.Millisecond}
	t.Cleanup(func() { siteFeedbackRetryDelays, siteFeedbackBudget = delays, budget })

	dir := t.TempDir()
	env := &feedbackTestEnv{feed: feed, flashes: map[string]flashJob{}, reprints: map[string]publishJob{},
		flashPath: filepath.Join(dir, "flash-jobs.json"), jPath: filepath.Join(dir, "publish-jobs.json")}
	flashes := newFlashJobStore(env.flashPath)
	jobs := newPublishJobStore(env.jPath)
	env.p = &publishPipeline{store: jobs, flash: &flashPipeline{store: flashes, now: time.Now}}
	stamp := time.Now().UTC().Format(time.RFC3339)
	for _, seed := range []struct {
		name, site, stage, chat string
		auto                    bool
	}{
		{"待审", "test", flashStageAwaitingReview, "oc_ops", false},
		{"自动发布", "test", flashStagePublished, "oc_ops", true},
		{"正式站", foodTalksMain.name, flashStageAwaitingReview, "oc_ops", false},
		{"人工发布", "test", flashStagePublished, "oc_ops", false},
		{"别的群", "test", flashStageAwaitingReview, "oc_other", false},
		{"已下线", "test", flashStageOffline, "oc_ops", true},
	} {
		j, _, err := flashes.create("feedback-"+seed.name, "https://example.com/"+seed.name, "")
		if err != nil {
			t.Fatal(err)
		}
		j, _, err = flashes.UpdateIf(j.ID, func(flashJob) bool { return true }, func(j *flashJob) {
			j.FoodTalksSite, j.Stage, j.Version, j.CardChatID, j.CardMessageID, j.AutoIntake = seed.site, seed.stage, 1, seed.chat, "om_flash", true
			j.Draft = &flashDraft{Title: "快讯" + seed.name, Body: []string{"正文"}}
			if seed.stage == flashStagePublished || seed.stage == flashStageOffline {
				j.FlashID, j.FlashURL, j.PublishedAt = 900+j.ID, "https://test.foodtalks.cn/flash/1", stamp
			}
			if seed.auto {
				j.AutoApprovedAt, j.AutoPublished, j.AutoPublishedAt, j.ReviewedBy = stamp, true, stamp, publishAutoPublishActor
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		env.flashes[seed.name] = j
	}
	for _, seed := range []struct {
		name, flow, site, stage string
		auto                    bool
	}{
		{"待审", publishFlowAutoReprint, foodTalksSiteTest, publishStageAwaitingReview, false},
		{"自动发布", publishFlowAutoReprint, foodTalksSiteTest, publishStagePublished, true},
		{"正式站", publishFlowAutoReprint, foodTalksSiteMain, publishStageAwaitingReview, false},
		{"普通文章", "", foodTalksSiteTest, publishStageAwaitingReview, false},
	} {
		j, _, err := jobs.createSeeded("wx:feedback-"+seed.name, "https://mp.weixin.qq.com/s/"+seed.name, func(j *publishJob) {
			j.Flow, j.FoodTalksSite, j.Stage, j.Title = seed.flow, seed.site, seed.stage, "转载"+seed.name
			j.RiskLevel, j.ReviewDeliveryChatIDs, j.ReviewCardMsgID = riskcheck.LevelPass, []string{"oc_ops"}, "om_reprint"
			if seed.auto {
				j.AutoApprovedAt, j.AutoPublished, j.AutoPublishedAt, j.ReviewedBy = stamp, true, stamp, publishAutoPublishActor
				j.ArticleURL = "https://test.foodtalks.cn/news/1"
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		// 建单时自动发布开关开着（AutoIntake），才是测试站自动来源的稿。
		if j, _, err = jobs.UpdateIf(j.ID, func(publishJob) bool { return true }, func(j *publishJob) { j.AutoIntake = true }); err != nil {
			t.Fatal(err)
		}
		env.reprints[seed.name] = j
	}
	if v := flashFeedbackVersion(env.flashes["待审"]); v == "" || flashFeedbackVersion(env.flashes["自动发布"]) == "" || reprintFeedbackVersion(env.reprints["待审"]) == "" || reprintFeedbackVersion(env.reprints["自动发布"]) == "" {
		t.Fatal("测试稿应在反馈范围内")
	}
	return env
}

func (env *feedbackTestEnv) storeBytes(t *testing.T) []byte {
	t.Helper()
	a, err := os.ReadFile(env.flashPath)
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(env.jPath)
	if err != nil {
		t.Fatal(err)
	}
	return append(append(a, 0), b...)
}

func feedbackValue(action, line string, id int64, version string) json.RawMessage {
	raw, _ := json.Marshal(map[string]any{"action": action, "line": line, "job_id": id, "version": version})
	return raw
}

func (env *feedbackTestEnv) click(actor, chat, eventID string, value json.RawMessage, form map[string]any) reviewCardOutcome {
	out, handled := env.p.siteFeedbackCardAction(context.Background(), cardEvent{actor: actor, chat: chat, value: value, form: form, eventID: eventID})
	if !handled {
		return reviewCardOutcome{toastType: "unhandled"}
	}
	return out
}

func flashOpinion(id int64, opinion, note string) map[string]any {
	return map[string]any{siteFeedbackFieldName("opinion", opsFlash, id): opinion, siteFeedbackFieldName("note", opsFlash, id): note}
}

// 两种飞书通路都接：Webhook 和长连接点同一类按钮，交出去的请求体一样，只回 toast、不带卡，稿件一个字节都不变。
func TestSiteFeedbackBothTransports(t *testing.T) {
	env := feedbackEnv(t)
	t.Setenv("FEISHU_VERIFICATION_TOKEN", "vt-test")
	before := env.storeBytes(t)
	flash := env.flashes["待审"]
	created := time.Now().Add(-3 * time.Second)

	mux := http.NewServeMux()
	registerFeishuCardCallbackRoute(mux, env.p)
	payload := map[string]any{
		"schema": "2.0",
		"header": map[string]any{"event_id": "evt-webhook-1", "event_type": "card.action.trigger", "token": "vt-test", "create_time": strconv.FormatInt(created.UnixMilli(), 10)},
		"event": map[string]any{
			"token":    "c-webhook-token",
			"operator": map[string]any{"open_id": "ou_reviewer"},
			"context":  map[string]any{"open_chat_id": "oc_ops"},
			"action": map[string]any{
				"value":      map[string]any{"action": siteFeedbackActionOpinion, "line": opsFlash, "job_id": flash.ID, "version": flashFeedbackVersion(flash)},
				"form_value": flashOpinion(flash.ID, "ordinary", "  每月例行披露，\n没有新变化  "),
			},
		},
	}
	raw, _ := json.Marshal(payload)
	post := func() map[string]any {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/feishu/card-callback", bytes.NewReader(raw)))
		var resp map[string]any
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &resp) != nil {
			t.Fatalf("回调 %d %s", rec.Code, rec.Body.String())
		}
		return resp
	}
	resp := post()
	if toast := resp["toast"].(map[string]any); toast["type"] != "success" || toast["content"] != "意见已保存" || resp["card"] != nil {
		t.Fatalf("Webhook 回包 %v", resp)
	}
	first := env.feed.last()
	want := map[string]any{"action": "ops_feedback", "site": "test", "line": "flash", "job_id": float64(flash.ID), "version": flashFeedbackVersion(flash),
		"actor": "ou_reviewer", "opinion": "ordinary", "note": "每月例行披露，\n没有新变化", "occurred_at": time.UnixMilli(created.UnixMilli()).UTC().Format(time.RFC3339Nano)}
	if len(first.body) != len(want) {
		t.Fatalf("请求体多了或少了字段 %s", first.raw)
	}
	for k, v := range want {
		if first.body[k] != v {
			t.Fatalf("%s=%v，应为 %v（%s）", k, first.body[k], v, first.raw)
		}
	}
	if !strings.HasPrefix(first.id, "layout-feedback-") || strings.Contains(first.id, "evt-webhook-1") || strings.Contains(string(first.raw), "evt-webhook-1") || strings.Contains(string(first.raw), "c-webhook-token") {
		t.Fatalf("webhook-id 或请求体带了明文事件编号 %s %s", first.id, first.raw)
	}
	// 同一事件飞书重送：同一个 webhook-id、一字不差的请求体，资讯订阅只记一次。
	post()
	again := env.feed.last()
	env.feed.mu.Lock()
	seen := len(env.feed.seen)
	env.feed.mu.Unlock()
	if env.feed.count() != 2 || again.id != first.id || !bytes.Equal(again.raw, first.raw) || seen != 1 {
		t.Fatalf("重送不幂等 %s %s", again.id, again.raw)
	}

	reprint := env.reprints["自动发布"]
	handler := feishuWSCardActionHandler(env.p)
	event := &callback.CardActionTriggerEvent{
		EventV2Base: &larkevent.EventV2Base{Header: &larkevent.EventHeader{EventID: "evt-ws-1", CreateTime: strconv.FormatInt(created.UnixMicro(), 10)}},
		Event: &callback.CardActionTriggerRequest{
			Token:    "c-ws-token",
			Operator: &callback.Operator{OpenID: "ou_reviewer"},
			Context:  &callback.Context{OpenChatID: "oc_ops"},
			Action: &callback.CallBackAction{
				Value:     map[string]any{"action": siteFeedbackActionOpinion, "line": opsReprint, "job_id": float64(reprint.ID), "version": reprintFeedbackVersion(reprint)},
				FormValue: map[string]any{siteFeedbackFieldName("opinion", opsReprint, reprint.ID): []any{"advert"}},
			},
		},
	}
	wsResp, err := handler(context.Background(), event)
	if err != nil || wsResp.Toast == nil || wsResp.Toast.Type != "success" || wsResp.Card != nil {
		t.Fatalf("长连接回包 %+v %v", wsResp, err)
	}
	ws := env.feed.last()
	if ws.body["line"] != "reprint" || ws.body["opinion"] != "advert" || ws.body["version"] != reprintFeedbackVersion(reprint) || ws.body["note"] != nil || ws.id == first.id {
		t.Fatalf("长连接请求体 %s", ws.raw)
	}
	if ws.body["occurred_at"] != time.UnixMicro(created.UnixMicro()).UTC().Format(time.RFC3339Nano) {
		t.Fatalf("长连接事件时间 %s", ws.raw)
	}
	// 长连接缺事件编号时用回调凭证的哈希，照样稳定。
	event.EventV2Base = nil
	if r, _ := handler(context.Background(), event); r.Toast.Type != "success" || env.feed.last().id == ws.id || strings.Contains(env.feed.last().id, "c-ws-token") {
		t.Fatalf("凭证兜底 %+v %s", r.Toast, env.feed.last().id)
	}
	if !bytes.Equal(before, env.storeBytes(t)) {
		t.Fatal("提意见改动了任务库")
	}
}

func TestSiteFeedbackPrivatePreview(t *testing.T) {
	env := feedbackEnv(t)
	before := env.storeBytes(t)
	ws := feishuWSCardActionHandler(env.p)
	ev := &callback.CardActionTriggerEvent{Event: &callback.CardActionTriggerRequest{
		Operator: &callback.Operator{OpenID: "ou_preview"},
		Context:  &callback.Context{OpenChatID: "oc_private"},
		Action:   &callback.CallBackAction{Tag: "button"},
	}}
	action := ev.Event.Action
	action.Value = map[string]any{"action": "ops_preview_basis", "basis": "月度披露，销量同比增长"}
	reply, err := ws(t.Context(), ev)
	if err != nil || reply.Toast == nil || reply.Card != nil || reply.Toast.Type != "info" || !strings.Contains(reply.Toast.Content, "月度披露") {
		t.Fatalf("演示依据 %v %+v", err, reply)
	}
	action.Value, action.Name = nil, "ops_preview_submit_flash"
	action.FormValue = flashOpinion(0, "ordinary", "理由不应回显")
	reply, err = ws(t.Context(), ev)
	if err != nil || reply.Toast == nil || reply.Card != nil || reply.Toast.Type != "success" || !strings.Contains(reply.Toast.Content, "不算热点") ||
		!strings.Contains(reply.Toast.Content, "不计入统计") || strings.Contains(reply.Toast.Content, "理由不应回显") {
		t.Fatalf("演示反馈 %v %+v", err, reply)
	}
	t.Setenv("FEISHU_VERIFICATION_TOKEN", "vt-test")
	mux := http.NewServeMux()
	registerFeishuCardCallbackRoute(mux, env.p)
	check := func(opinion, want string) {
		t.Helper()
		action.FormValue = flashOpinion(0, opinion, "")
		body, _ := json.Marshal(map[string]any{"header": map[string]string{"event_type": "card.action.trigger", "token": "vt-test"}, "event": ev.Event})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("POST", "/api/feishu/card-callback", bytes.NewReader(body)))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("演示结果 %d %s", rec.Code, rec.Body.String())
		}
	}
	check("digest", "只够简报")
	check("advert", "error")
	// 私聊只允许试用专用样卡，不能借样卡评价实际稿件。
	f := env.flashes["待审"]
	if out := env.click("ou_reviewer", "oc_private", "evt", feedbackValue(siteFeedbackActionOpinion, opsFlash, f.ID, flashFeedbackVersion(f)), flashOpinion(f.ID, "ordinary", "")); out.toastType != "error" {
		t.Fatal("私聊接受了真实反馈")
	}
	if env.feed.count() != 0 || !bytes.Equal(before, env.storeBytes(t)) {
		t.Fatal("样卡读写了资讯订阅或改变了真实任务")
	}
}

func TestSiteFeedbackJobIdentity(t *testing.T) {
	env := feedbackEnv(t)
	f := env.flashes["待审"]
	v := feedbackValue(siteFeedbackActionOpinion, opsFlash, f.ID, flashFeedbackVersion(f))
	form := flashOpinion(f.ID, "right", "")
	// 小数不能被截成相邻的有效任务号。
	num := strconv.FormatInt(f.ID, 10)
	fraction := bytes.Replace(v, []byte(`"job_id":`+num), []byte(`"job_id":`+num+".5"), 1)
	if out := env.click("ou_reviewer", "oc_ops", "bad-job", fraction, form); out.toastType != "error" || env.feed.count() != 0 {
		t.Fatalf("非法编号交给了资讯订阅 %+v", out)
	}
	asString := bytes.Replace(v, []byte(`"job_id":`+num), []byte(`"job_id":"`+num+`"`), 1)
	if out := env.click("ou_reviewer", "oc_ops", "same-event", asString, form); out.toastType != "success" {
		t.Fatal(out)
	}
	first := env.feed.last().id
	// 飞书事件编号才是一次点击的标识。内容串到另一篇也必须用同一编号，让接收端拒绝冲突。
	r := env.reprints["待审"]
	env.click("ou_reviewer", "oc_ops", "same-event", feedbackValue(siteFeedbackActionOpinion, opsReprint, r.ID, reprintFeedbackVersion(r)),
		map[string]any{siteFeedbackFieldName("opinion", opsReprint, r.ID): "right"})
	if env.feed.count() != 2 || env.feed.last().id != first {
		t.Fatal("一次点击对应了多个事件编号")
	}
}

// 用户改评价、多人各评各的：每次点击是新的 webhook-id，资讯订阅那边同一人只留最新、不同人互不覆盖。
func TestSiteFeedbackRevoteAndIndependentReviewers(t *testing.T) {
	env := feedbackEnv(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	flash := env.flashes["自动发布"]
	v := feedbackValue(siteFeedbackActionOpinion, opsFlash, flash.ID, flashFeedbackVersion(flash))
	for i, step := range []struct{ actor, opinion string }{{"ou_reviewer", "right"}, {"ou_member", "not_flash"}, {"ou_reviewer", "digest"}} {
		if out := env.click(step.actor, "oc_ops", "evt-vote-"+strconv.Itoa(i), v, flashOpinion(flash.ID, step.opinion, "")); out.toastType != "success" {
			t.Fatalf("第 %d 次 %+v", i, out)
		}
	}
	key := "/flash/" + strconv.FormatInt(flash.ID, 10)
	if env.feed.votes["ou_reviewer"+key] != "digest" || env.feed.votes["ou_member"+key] != "not_flash" || len(env.feed.seen) != 3 {
		t.Fatalf("改评或多人记录不对 %v", env.feed.votes)
	}
}

// 越权、旧版本、混站、混线、暂停写入、缺事件编号：一律不发请求、明确失败。
func TestSiteFeedbackRejectsWithoutCalling(t *testing.T) {
	env := feedbackEnv(t)
	before := env.storeBytes(t)
	f, fa := env.flashes["待审"], env.flashes["自动发布"]
	r := env.reprints["待审"]
	fv, rv := flashFeedbackVersion(f), reprintFeedbackVersion(r)
	opinion := flashOpinion(f.ID, "right", "")
	cases := []struct {
		name, actor, chat, event string
		value                    json.RawMessage
		form                     map[string]any
		paused, members          bool
		want                     string
	}{
		{"不在名单的人", "ou_stranger", "oc_ops", "e1", feedbackValue("ops_feedback", "flash", f.ID, fv), opinion, false, false, "审核资格"},
		{"群成员模式下转发到别的群", "ou_member", "oc_forward", "e2", feedbackValue("ops_feedback", "flash", f.ID, fv), opinion, false, true, "审核资格"},
		{"审核人在别的群点转发卡", "ou_reviewer", "oc_forward", "e3", feedbackValue("ops_feedback", "flash", f.ID, fv), opinion, false, false, "审核资格"},
		{"卡发在别的群", "ou_reviewer", "oc_ops", "e4", feedbackValue("ops_feedback", "flash", env.flashes["别的群"].ID, flashFeedbackVersion(env.flashes["别的群"])), flashOpinion(env.flashes["别的群"].ID, "right", ""), false, false, "审核资格"},
		{"open_id 不合法", "ou bad", "oc_ops", "e5", feedbackValue("ops_feedback", "flash", f.ID, fv), opinion, false, false, "认不出"},
		{"旧版本", "ou_reviewer", "oc_ops", "e6", feedbackValue("ops_feedback", "flash", f.ID, "0"), opinion, false, false, "卡片已更新"},
		{"正式站快讯", "ou_reviewer", "oc_ops", "e7", feedbackValue("ops_feedback", "flash", env.flashes["正式站"].ID, "1"), flashOpinion(env.flashes["正式站"].ID, "right", ""), false, false, "反馈范围"},
		{"正式站快讯群成员", "ou_member", "oc_ops", "e8", feedbackValue("ops_feedback", "flash", env.flashes["正式站"].ID, "1"), flashOpinion(env.flashes["正式站"].ID, "right", ""), false, true, "审核资格"},
		{"正式站转载", "ou_reviewer", "oc_ops", "e9", feedbackValue("ops_feedback", "reprint", env.reprints["正式站"].ID, publishReviewCardVersion(env.reprints["正式站"])), map[string]any{siteFeedbackFieldName("opinion", "reprint", env.reprints["正式站"].ID): "right"}, false, false, "反馈范围"},
		{"普通文章", "ou_reviewer", "oc_ops", "e10", feedbackValue("ops_feedback", "reprint", env.reprints["普通文章"].ID, publishReviewCardVersion(env.reprints["普通文章"])), map[string]any{siteFeedbackFieldName("opinion", "reprint", env.reprints["普通文章"].ID): "right"}, false, false, "反馈范围"},
		{"人工发布的快讯", "ou_reviewer", "oc_ops", "e11", feedbackValue("ops_feedback", "flash", env.flashes["人工发布"].ID, "1"), flashOpinion(env.flashes["人工发布"].ID, "right", ""), false, false, "反馈范围"},
		{"快讯编号拿去当转载", "ou_reviewer", "oc_ops", "e12", feedbackValue("ops_feedback", "reprint", f.ID, fv), map[string]any{siteFeedbackFieldName("opinion", "reprint", f.ID): "right"}, false, false, "卡片已更新"},
		{"转载版本拿去当快讯", "ou_reviewer", "oc_ops", "e13", feedbackValue("ops_feedback", "flash", r.ID, rv), flashOpinion(r.ID, "right", ""), false, false, "卡片已更新"},
		{"不认识的线", "ou_reviewer", "oc_ops", "e14", feedbackValue("ops_feedback", "article", f.ID, fv), opinion, false, false, "不完整"},
		{"缺版本", "ou_reviewer", "oc_ops", "e15", feedbackValue("ops_feedback", "flash", f.ID, ""), opinion, false, false, "不完整"},
		{"暂停写入", "ou_reviewer", "oc_ops", "e16", feedbackValue("ops_feedback", "flash", f.ID, fv), opinion, true, false, "系统正在更新"},
		{"缺事件编号", "ou_reviewer", "oc_ops", "", feedbackValue("ops_feedback", "flash", f.ID, fv), opinion, false, false, "编号"},
		{"待审稿不能当补报锚点", "ou_reviewer", "oc_ops", "e17", feedbackValue("ops_missed", "flash", f.ID, fv), map[string]any{siteFeedbackFieldName("opinion", "flash", f.ID): "flash", siteFeedbackFieldName("url", "flash", f.ID): "https://example.com/x"}, false, false, "补报要从"},
		{"补报锚点版本过期", "ou_reviewer", "oc_ops", "e18", feedbackValue("ops_missed", "flash", fa.ID, "9"), map[string]any{siteFeedbackFieldName("opinion", "flash", fa.ID): "flash", siteFeedbackFieldName("url", "flash", fa.ID): "https://example.com/x"}, false, false, "卡片已更新"},
		{"看依据也要权限", "ou_stranger", "oc_ops", "e19", feedbackValue("ops_basis", "flash", f.ID, fv), nil, false, false, "审核资格"},
		{"已下线的快讯不再收意见", "ou_reviewer", "oc_ops", "e20", feedbackValue("ops_feedback", "flash", env.flashes["已下线"].ID, "1"), flashOpinion(env.flashes["已下线"].ID, "right", ""), false, false, "反馈范围"},
		{"补报锚点是人工发布的", "ou_reviewer", "oc_ops", "e21", feedbackValue("ops_missed", "flash", env.flashes["人工发布"].ID, "1"), map[string]any{siteFeedbackFieldName("opinion", "flash", env.flashes["人工发布"].ID): "flash", siteFeedbackFieldName("url", "flash", env.flashes["人工发布"].ID): "https://example.com/x"}, false, false, "补报要从"},
		{"补报锚点是正式站", "ou_reviewer", "oc_ops", "e22", feedbackValue("ops_missed", "reprint", env.reprints["正式站"].ID, publishReviewCardVersion(env.reprints["正式站"])), map[string]any{siteFeedbackFieldName("opinion", "reprint", env.reprints["正式站"].ID): "flash", siteFeedbackFieldName("url", "reprint", env.reprints["正式站"].ID): "https://example.com/x"}, false, false, "反馈范围"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv(deploymentWritesPausedEnv, map[bool]string{true: "1"}[tc.paused])
			t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", map[bool]string{true: "1"}[tc.members])
			out := env.click(tc.actor, tc.chat, tc.event, tc.value, tc.form)
			if out.toastType != "error" || !strings.Contains(out.toastContent, tc.want) || out.card != nil {
				t.Fatalf("%+v，应含 %q", out, tc.want)
			}
		})
	}
	if env.feed.count() != 0 {
		t.Fatalf("拒掉的点击不该发请求，发了 %d 次", env.feed.count())
	}
	if !bytes.Equal(before, env.storeBytes(t)) {
		t.Fatal("拒掉的点击改动了任务库")
	}
}

// 表单校验：意见按线认，补报只认三种、要 http(s) 原文链接，说明最多 300 字；不合格不发请求。
func TestSiteFeedbackFormValidation(t *testing.T) {
	env := feedbackEnv(t)
	f, fa, ra := env.flashes["待审"], env.flashes["自动发布"], env.reprints["自动发布"]
	fv, fav, rav := flashFeedbackVersion(f), flashFeedbackVersion(fa), reprintFeedbackVersion(ra)
	field := func(kind, line string, id int64) string { return siteFeedbackFieldName(kind, line, id) }
	bad := []struct {
		name  string
		value json.RawMessage
		form  map[string]any
		want  string
	}{
		{"没选意见", feedbackValue("ops_feedback", "flash", f.ID, fv), nil, "请先选"},
		{"转载的选项拿到快讯", feedbackValue("ops_feedback", "flash", f.ID, fv), flashOpinion(f.ID, "advert", ""), "已失效"},
		{"快讯的选项拿到转载", feedbackValue("ops_feedback", "reprint", ra.ID, rav), map[string]any{field("opinion", "reprint", ra.ID): "digest"}, "已失效"},
		{"补报选项点了提意见", feedbackValue("ops_feedback", "flash", f.ID, fv), flashOpinion(f.ID, "hot", ""), "补报按钮"},
		{"提意见带了链接", feedbackValue("ops_feedback", "flash", f.ID, fv), map[string]any{field("opinion", "flash", f.ID): "right", field("url", "flash", f.ID): "https://example.com"}, "补报按钮"},
		{"说明超 300 字", feedbackValue("ops_feedback", "flash", f.ID, fv), flashOpinion(f.ID, "other", strings.Repeat("字", 301)), "300 字"},
		{"字段名对不上这一篇", feedbackValue("ops_feedback", "flash", f.ID, fv), flashOpinion(fa.ID, "right", ""), "请先选"},
		{"补报选了普通意见", feedbackValue("ops_missed", "flash", fa.ID, fav), map[string]any{field("opinion", "flash", fa.ID): "right", field("url", "flash", fa.ID): "https://example.com/a"}, "补报请选"},
		{"补报没贴链接", feedbackValue("ops_missed", "flash", fa.ID, fav), map[string]any{field("opinion", "flash", fa.ID): "hot"}, "原文链接"},
		{"补报 ftp 链接", feedbackValue("ops_missed", "reprint", ra.ID, rav), map[string]any{field("opinion", "reprint", ra.ID): "reprint", field("url", "reprint", ra.ID): "ftp://example.com/a"}, "http"},
		{"补报两个链接", feedbackValue("ops_missed", "reprint", ra.ID, rav), map[string]any{field("opinion", "reprint", ra.ID): "reprint", field("url", "reprint", ra.ID): "https://a.com https://b.com"}, "空格"},
		{"补报链接超长", feedbackValue("ops_missed", "reprint", ra.ID, rav), map[string]any{field("opinion", "reprint", ra.ID): "reprint", field("url", "reprint", ra.ID): "https://example.com/" + strings.Repeat("a", 2030)}, "太长"},
		{"补报链接带账号", feedbackValue("ops_missed", "reprint", ra.ID, rav), map[string]any{field("opinion", "reprint", ra.ID): "reprint", field("url", "reprint", ra.ID): "https://u:p@example.com/a"}, "http"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			if out := env.click("ou_reviewer", "oc_ops", "evt-"+tc.name, tc.value, tc.form); out.toastType != "error" || !strings.Contains(out.toastContent, tc.want) {
				t.Fatalf("%+v，应含 %q", out, tc.want)
			}
		})
	}
	if env.feed.count() != 0 {
		t.Fatalf("不合格的表单发了 %d 次请求", env.feed.count())
	}
	okURL := "https://mp.weixin.qq.com/s/" + strings.Repeat("a", 2048-len("https://mp.weixin.qq.com/s/"))
	out := env.click("ou_reviewer", "oc_ops", "evt-missed", feedbackValue("ops_missed", "reprint", ra.ID, rav),
		map[string]any{field("opinion", "reprint", ra.ID): "reprint", field("url", "reprint", ra.ID): " " + okURL + " ", field("note", "reprint", ra.ID): strings.Repeat("字", 300)})
	got := env.feed.last().body
	if out.toastType != "success" || out.toastContent != "补报已保存" || got["action"] != "ops_missed" || got["url"] != okURL || got["opinion"] != "reprint" || got["job_id"] != float64(ra.ID) || got["version"] != rav {
		t.Fatalf("补报 %+v %v", out, got)
	}
	// 清单发出后锚点被下线：补报只借它验身份，照样能交。
	off := env.flashes["已下线"]
	if out := env.click("ou_reviewer", "oc_ops", "evt-missed-offline", feedbackValue("ops_missed", "flash", off.ID, "1"),
		map[string]any{field("opinion", "flash", off.ID): "flash", field("url", "flash", off.ID): "https://example.com/off"}); out.toastType != "success" || env.feed.last().body["job_id"] != float64(off.ID) {
		t.Fatalf("锚点下线后补报 %+v", out)
	}
	out = env.click("ou_reviewer", "oc_ops", "evt-missed-flash", feedbackValue("ops_missed", "flash", fa.ID, fav),
		map[string]any{field("opinion", "flash", fa.ID): "hot", field("url", "flash", fa.ID): "http://example.com/hot"})
	if out.toastType != "success" || env.feed.last().body["line"] != "flash" || env.feed.last().body["note"] != nil {
		t.Fatalf("快讯补报 %+v %s", out, env.feed.last().raw)
	}
}

// 入选依据只读：不要表单、不改任何东西，资讯订阅给多少显示多少（最多 100 字），回包看不懂就明说读不到。
func TestSiteFeedbackBasisReadOnly(t *testing.T) {
	env := feedbackEnv(t)
	before := env.storeBytes(t)
	f := env.flashes["待审"]
	v := feedbackValue("ops_basis", "flash", f.ID, flashFeedbackVersion(f))
	out := env.click("ou_reviewer", "oc_ops", "evt-basis", v, map[string]any{"opinion_flash_1": "ignored"})
	got := env.feed.last().body
	if out.toastType != "info" || out.toastContent != "入选依据：首次披露，原文给出了具体销量" || out.card != nil || got["opinion"] != nil || got["note"] != nil || got["url"] != nil || got["action"] != "ops_basis" {
		t.Fatalf("入选依据 %+v %v", out, got)
	}
	for _, tc := range []struct {
		status     int
		body, want string
	}{
		{200, `{"basis":"` + strings.Repeat("长", 120) + `"}`, "入选依据：" + strings.Repeat("长", 100)},
		{200, `{"basis":""}`, "入选依据：暂无说明"},
		{200, `{"why":"x"}`, "暂时读不到入选依据"},
		{200, `<html>`, "暂时读不到入选依据"},
		{204, ``, "暂时读不到入选依据"},
		{404, `{"error":"no job"}`, "找不到这篇稿"},
	} {
		env.feed.reply = func(_ int, _ feedbackHit, w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(tc.status)
			_, _ = w.Write([]byte(tc.body))
		}
		if out := env.click("ou_reviewer", "oc_ops", "evt-basis-"+tc.body, v, nil); !strings.Contains(out.toastContent, tc.want) || (tc.status != 200 || strings.Contains(tc.want, "读不到")) != (out.toastType == "error") {
			t.Fatalf("%d %s → %+v", tc.status, tc.body, out)
		}
	}
	if !bytes.Equal(before, env.storeBytes(t)) {
		t.Fatal("看入选依据改动了任务库")
	}
}

// 资讯订阅回什么就如实说：204 才算存上；4xx 一次就停；3xx 不跟；短暂故障同 ID 有限次重试；超时明确失败。
func TestSiteFeedbackServerOutcomes(t *testing.T) {
	env := feedbackEnv(t)
	before := env.storeBytes(t)
	f := env.flashes["待审"]
	v := feedbackValue(siteFeedbackActionOpinion, opsFlash, f.ID, flashFeedbackVersion(f))
	form := flashOpinion(f.ID, "edit", "标题要改")
	for _, tc := range []struct {
		name     string
		statuses []int
		attempts int
		toast    string
		want     string
	}{
		{"存上了", []int{204}, 1, "success", "意见已保存"},
		{"200 不算存上", []int{200}, 1, "error", "暂时没保存上"},
		{"400", []int{400}, 1, "error", "没通过检查"},
		{"401", []int{401}, 1, "error", "验签没通过"},
		{"404", []int{404}, 1, "error", "找不到这篇稿"},
		{"409", []int{409}, 1, "error", "状态变了"},
		{"302 不跟", []int{302}, 1, "error", "地址不对"},
		{"503 后好了", []int{503, 204}, 2, "success", "意见已保存"},
		{"429 后好了", []int{429, 502, 204}, 3, "success", "意见已保存"},
		{"一直 503", []int{503, 503, 503, 503}, 3, "error", "暂时没保存上"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			start := env.feed.count()
			env.feed.reply = func(n int, _ feedbackHit, w http.ResponseWriter, _ *http.Request) {
				status := tc.statuses[min(n-start, len(tc.statuses))-1]
				if status == 302 {
					w.Header().Set("Location", "/elsewhere")
				}
				w.WriteHeader(status)
				_, _ = w.Write([]byte(`{"echo":"ou_reviewer 标题要改"}`))
			}
			out := env.click("ou_reviewer", "oc_ops", "evt-"+tc.name, v, form)
			if out.toastType != tc.toast || !strings.Contains(out.toastContent, tc.want) || strings.Contains(out.toastContent, "ou_reviewer") {
				t.Fatalf("%+v", out)
			}
			if got := env.feed.count() - start; got != tc.attempts {
				t.Fatalf("发了 %d 次，应为 %d", got, tc.attempts)
			}
			env.feed.mu.Lock()
			hits := env.feed.hits[start:]
			env.feed.mu.Unlock()
			for _, h := range hits {
				if h.id != hits[0].id || !bytes.Equal(h.raw, hits[0].raw) {
					t.Fatalf("重试换了 ID 或请求体 %s %s", h.id, h.raw)
				}
			}
		})
	}
	env.feed.mu.Lock()
	for _, h := range env.feed.hits {
		if h.path != siteFeedbackPath {
			t.Fatalf("跟了重定向去 %s", h.path)
		}
	}
	env.feed.mu.Unlock()

	// 对方迟迟不回：在时限里明确失败，不说「已受理」。
	siteFeedbackBudget = 300 * time.Millisecond
	env.feed.reply = func(_ int, _ feedbackHit, w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
		}
		w.WriteHeader(http.StatusNoContent)
	}
	start := time.Now()
	out := env.click("ou_reviewer", "oc_ops", "evt-slow", v, form)
	if elapsed := time.Since(start); elapsed > time.Second || out.toastType != "error" || !strings.Contains(out.toastContent, "无法确认是否已保存") {
		t.Fatalf("超时 %v %+v", elapsed, out)
	}
	// 资讯订阅连不上。
	env.feed.srv.Close()
	if out := env.click("ou_reviewer", "oc_ops", "evt-down", v, form); out.toastType != "error" || !strings.Contains(out.toastContent, "无法确认是否已保存") {
		t.Fatalf("连不上 %+v", out)
	}
	// 钥匙或地址没配好：不发、直说。
	t.Setenv(publishSyncServiceTokenEnv, "")
	if out := env.click("ou_reviewer", "oc_ops", "evt-nokey", v, form); out.toastType != "error" || !strings.Contains(out.toastContent, "没配置好") {
		t.Fatalf("缺钥匙 %+v", out)
	}
	if !bytes.Equal(before, env.storeBytes(t)) {
		t.Fatal("提意见改动了任务库")
	}
}

// 反馈和发布、不发、下线严格隔离：反馈按钮漏进审核核心也只回失败，不碰任务；审核按钮不会被当成反馈。
func TestSiteFeedbackIsolatedFromReview(t *testing.T) {
	env := feedbackEnv(t)
	before := env.storeBytes(t)
	f := env.flashes["自动发布"]
	for _, action := range []string{siteFeedbackActionOpinion, siteFeedbackActionMissed, siteFeedbackActionBasis} {
		out := env.p.routeCardAction(context.Background(), cardEvent{actor: "ou_reviewer", chat: "oc_ops", value: feedbackValue(action, opsFlash, f.ID, flashFeedbackVersion(f)), form: flashOpinion(f.ID, "right", "")})
		if out.toastType != "error" || out.card != nil {
			t.Fatalf("%s 漏进审核核心 %+v", action, out)
		}
	}
	for _, raw := range []string{`{"action":"flash_unpublish","flash_id":2,"version":1}`, `{"action":"approve","job_id":1}`, `{"action":"ops_resume","line":"flash","job_id":2}`, `{"action":"ops_feedbackx"}`, `not json`} {
		if _, handled := env.p.siteFeedbackCardAction(context.Background(), cardEvent{actor: "ou_reviewer", chat: "oc_ops", value: json.RawMessage(raw), eventID: "e"}); handled {
			t.Fatalf("%s 被当成反馈", raw)
		}
	}
	if env.feed.count() != 0 || !bytes.Equal(before, env.storeBytes(t)) {
		t.Fatal("隔离失败")
	}
}

func TestSiteFeedbackOccurredAt(t *testing.T) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	at := now.Add(-1500 * time.Millisecond)
	for raw, want := range map[string]string{
		strconv.FormatInt(at.Unix(), 10):      at.Truncate(time.Second).Format(time.RFC3339Nano),
		strconv.FormatInt(at.UnixMilli(), 10): at.Format(time.RFC3339Nano),
		strconv.FormatInt(at.UnixMicro(), 10): at.Format(time.RFC3339Nano),
		strconv.FormatInt(at.UnixNano(), 10):  at.Format(time.RFC3339Nano),
		"":                                    now.Format(time.RFC3339Nano),
		"abc":                                 now.Format(time.RFC3339Nano),
		strconv.FormatInt(now.Add(-48*time.Hour).UnixMilli(), 10): now.Format(time.RFC3339Nano),
		strconv.FormatInt(now.Add(time.Hour).UnixMilli(), 10):     now.Format(time.RFC3339Nano),
	} {
		if got := siteFeedbackOccurredAt(raw, now); got != want {
			t.Fatalf("%q → %s，应为 %s", raw, got, want)
		}
	}
}
