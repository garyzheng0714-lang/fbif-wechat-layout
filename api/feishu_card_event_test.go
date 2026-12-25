package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/larksuite/oapi-sdk-go/v3/event/dispatcher/callback"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/groupintake"
)

// cardRouteClaimed 这个 action 由 cardRoutes 的第几行接；都不认（文章审核卡）回 -1。
func cardRouteClaimed(action string) int {
	for i, route := range (&publishPipeline{}).cardRoutes() {
		if route.claims(action) {
			return i
		}
	}
	return -1
}

// 路由按动作分流。文章操作不在这张表里，由文章审核卡处理。
func TestCardRoutesByAction(t *testing.T) {
	routes := (&publishPipeline{}).cardRoutes()
	for action, want := range map[string]int{
		siteFeedbackActionOpinion: 0,
		siteFeedbackActionMissed:  0,
		siteFeedbackActionBasis:   0,
		opsResumeAction:           1,
		flashCardActionApprove:    2,
		flashCardActionEdit:       2,
		contribCardActionApprove:  3,
		contribCardActionReturn:   3,
		groupintake.ChooseAction:  4,
		feishuCardActionApprove:   -1,
		feishuCardActionUnpublish: -1,
		"ops_resumex":             -1,
		"":                        -1,
	} {
		if got := cardRouteClaimed(action); got != want {
			t.Errorf("%q 归第 %d 行，应是第 %d 行", action, got, want)
		}
	}
	// 意见和旧投稿回调只拒绝，不执行业务。其余路由必须验权。
	for i, route := range routes {
		if route.claims(contribCardActionApprove) || route.claims(siteFeedbackActionOpinion) {
			out, handled := route.handle(cardEvent{}, nil)
			if !handled || out.toastType != "error" || out.card != nil {
				t.Errorf("第 %d 行只应拒绝操作并提示", i)
			}
		} else if route.may == nil {
			t.Errorf("第 %d 行没写谁能点", i)
		}
	}
}

// 两种飞书通路（Webhook、长连接）解成同一个 cardEvent、走同一个 cardClick：同一次点击回同样的提示和卡。
func TestCardClickSameForWebhookAndWS(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer")
	t.Setenv(foodTalksAutoOpsChatEnv, "oc_ops")
	env := newPublishTestEnv(t)
	env.pipeline.flash = newFlashTestEnv(t).p
	clicks := map[string]struct {
		actor, chat string
		value       map[string]any
		form        map[string]any
	}{
		"空按钮":      {actor: "ou_reviewer"},
		"文章卡找不到稿":  {actor: "ou_reviewer", value: map[string]any{"action": feishuCardActionApprove, "job_id": float64(999)}},
		"文章卡没权限":   {actor: "ou_stranger", chat: "oc_other", value: map[string]any{"action": feishuCardActionApprove, "job_id": float64(1)}},
		"快讯卡没写编号":  {actor: "ou_reviewer", chat: "oc_ops", value: map[string]any{"action": flashCardActionApprove}},
		"快讯卡找不到":   {actor: "ou_reviewer", chat: "oc_ops", value: map[string]any{"action": flashCardActionApprove, "flash_id": float64(7), "version": float64(1)}},
		"投稿旧卡没写线名": {actor: "ou_reviewer", chat: "oc_ops", value: map[string]any{"action": contribCardActionApprove, "contrib_id": float64(1)}},
		"恢复不在运营群":  {actor: "ou_reviewer", chat: "oc_other", value: map[string]any{"action": opsResumeAction, "line": opsFlash, "job_id": float64(1), "paused_at": "2026-12-13T10:00:00Z"}},
		"提意见读不懂":   {actor: "ou_reviewer", chat: "oc_ops", value: map[string]any{"action": siteFeedbackActionOpinion}, form: map[string]any{"x": "y"}},
	}
	for name, c := range clicks {
		var payload feishuCardCallbackPayload
		payload.Event.Operator.OpenID, payload.Event.Context.OpenChatID = c.actor, c.chat
		payload.Event.Action.FormValue = c.form
		if c.value != nil {
			payload.Event.Action.Value, _ = json.Marshal(c.value)
		}
		webhook := env.pipeline.handleReviewCardAction(httptest.NewRequest("POST", "/api/feishu/card-callback", nil), payload)

		event := wsCardEvent(c.actor, c.value)
		event.Event.Context = &callback.Context{OpenChatID: c.chat}
		event.Event.Action.FormValue = c.form
		resp, err := feishuWSCardActionHandler(env.pipeline)(context.Background(), event)
		if err != nil {
			t.Fatalf("%s：长连接不该回 error：%v", name, err)
		}
		ws := map[string]any{"toast": map[string]any{"type": resp.Toast.Type, "content": resp.Toast.Content}}
		if resp.Card != nil {
			ws["card"] = map[string]any{"type": resp.Card.Type, "data": resp.Card.Data}
		}
		if !reflect.DeepEqual(webhook, ws) {
			t.Errorf("%s：两种通路回的不一样\nwebhook=%v\nws=%v", name, webhook, ws)
		}
		if toast, _ := webhook["toast"].(map[string]any); toast["type"] != "error" {
			t.Errorf("%s：应回失败提示，实际 %v", name, webhook)
		}
	}
}

// 快讯卡原位改没成：过了飞书 14 天可改期限的不再排重试（红线 34），别的错过一会儿再改。
func TestFlashCardUpdateExpiredNotRetried(t *testing.T) {
	for name, c := range map[string]struct {
		err   error
		retry bool
	}{
		"过期":   {feishu.ErrMessageExpired, false},
		"暂时没成": {errors.New("暂时没连上"), true},
	} {
		env := newFlashTestEnv(t)
		job := oldFlash(1)
		job.AutoIntake = true
		if err := env.p.store.WriteLocked(flashJobDocument{Jobs: []flashJob{job}}); err != nil {
			t.Fatal(err)
		}
		env.p.cards = &failingCleanupCards{env.cards, c.err}
		env.p.stepCard(job)
		scheduled := env.p.Scheduled(job.ID)
		if scheduled != c.retry {
			t.Errorf("%s：排了重试=%v，应是 %v", name, scheduled, c.retry)
		}
		if got, _ := env.p.store.ByID(job.ID); got.CardMessageID != job.CardMessageID || env.cards.sentCount() != 0 {
			t.Errorf("%s：改卡没成不该补发新卡", name)
		}
	}
}
