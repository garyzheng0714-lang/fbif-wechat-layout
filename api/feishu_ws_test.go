package main

// feishu_ws_test.go — 飞书长连接模式测试（2026-07-10 升级）。
// 长连接客户端本身（SDK 建连/重连）薄到无需测；这里锁的是本仓自己的两段：
//   1. 事件体 → cardEvent（cardEventFromWS）：open_id 取位、
//      value map 重编码、job_id 数字/字符串两形态、空事件不 panic；
//   2. 长连接事件驱动共用业务段（feishuWSCardActionHandler → cardClick）
//      与 Webhook 走同一个 review 核心——审核语义不因传输层换轨而漂移。
// 全程 httptest 桩（publishTestEnv），不连真实飞书。

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"

	"github.com/larksuite/oapi-sdk-go/v3/event/dispatcher/callback"
)

func wsCardEvent(openID string, value map[string]interface{}) *callback.CardActionTriggerEvent {
	return &callback.CardActionTriggerEvent{
		Event: &callback.CardActionTriggerRequest{
			Operator: &callback.Operator{OpenID: openID},
			Action:   &callback.CallBackAction{Value: value},
		},
	}
}

// TestCardEventFromWS 事件体 → cardEvent：open_id 与 action.value 必须
// 原样到位（value 经 map 重编码后仍能被 Webhook 同款解析消费——数字 job_id 是
// float64、字符串 job_id 原样，两形态都由 coerceFeishuJobID 兜住）。
func TestCardEventFromWS(t *testing.T) {
	event := wsCardEvent("ou_ws_reviewer", map[string]interface{}{
		"action": "approve", "job_id": float64(7),
	})
	ev := cardEventFromWS(event)
	openID, rawValue := ev.actor, ev.value
	if openID != "ou_ws_reviewer" {
		t.Fatalf("open_id 应为 ou_ws_reviewer，实际 %q", openID)
	}
	var value struct {
		Action string `json:"action"`
		JobID  any    `json:"job_id"`
	}
	if err := json.Unmarshal(rawValue, &value); err != nil {
		t.Fatalf("重编码后的 value 应可解析：%v（raw=%s）", err, rawValue)
	}
	if value.Action != feishuCardActionApprove {
		t.Fatalf("action 应为 approve，实际 %q", value.Action)
	}
	if got := coerceFeishuJobID(value.JobID); got != 7 {
		t.Fatalf("数字 job_id 应解析为 7，实际 %d", got)
	}

	// 字符串形态 job_id（飞书回调两形态之一）同样要通。
	rawStr := cardEventFromWS(wsCardEvent("ou_x", map[string]interface{}{
		"action": "reject", "job_id": "42",
	})).value
	if err := json.Unmarshal(rawStr, &value); err != nil {
		t.Fatalf("字符串 job_id 的 value 应可解析：%v", err)
	}
	if got := coerceFeishuJobID(value.JobID); got != 42 {
		t.Fatalf("字符串 job_id 应解析为 42，实际 %d", got)
	}
}

// TestCardEventFromWSEmpty 空/残缺事件不 panic，返回空参——业务段随后回
// 「按钮数据不完整」toast，而不是长连接协程崩掉。
func TestCardEventFromWSEmpty(t *testing.T) {
	for name, event := range map[string]*callback.CardActionTriggerEvent{
		"nil 事件":     nil,
		"nil Event":  {},
		"nil Action": {Event: &callback.CardActionTriggerRequest{Operator: &callback.Operator{OpenID: "ou_a"}}},
		"nil Value":  {Event: &callback.CardActionTriggerRequest{Action: &callback.CallBackAction{}}},
		"全空 Request": {Event: &callback.CardActionTriggerRequest{}},
	} {
		ev := cardEventFromWS(event)
		openID, rawValue := ev.actor, ev.value
		if len(rawValue) > 0 {
			t.Fatalf("%s：应返回空 value，实际 %s", name, rawValue)
		}
		if name == "nil Action" && openID != "ou_a" {
			t.Fatalf("operator 在场时 open_id 仍应取到，实际 %q", openID)
		}
	}
	// 空参进业务段 → error toast「按钮数据不完整」，不触发任何审核动作。
	env := newPublishTestEnv(t)
	out := env.pipeline.routeCardAction(context.Background(), cardEvent{})
	if out.toastType != "error" || out.card != nil {
		t.Fatalf("空参应回 error toast 且不带卡片，实际 %+v", out)
	}
}

// TestFeishuWSCardActionApprove 长连接事件驱动与 Webhook 同一个 review 核心：
// approve 事件 → CAS 落 publicizing 后立即回 success toast；3 秒窗口不带整张卡。
// 后台 worker 再执行 UpdateNews。
func TestFeishuWSCardActionApprove(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(siteFrontURLEnv, "")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_ws_reviewer")
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	env.ft.mu.Lock()
	env.ft.forbidPublish = false // 本场景 approve 合法，解除红线守卫
	env.ft.mu.Unlock()
	ready, _ := env.store.ByID(job.ID)
	var queued []func()
	env.pipeline.spawn = func(f func()) { queued = append(queued, f) }

	handler := feishuWSCardActionHandler(env.pipeline)
	resp, err := handler(context.Background(), wsCardEvent("ou_ws_reviewer", map[string]interface{}{
		"action": feishuCardActionApprove, "job_id": float64(job.ID), "review_version": publishReviewCardVersion(ready),
	}))
	if err != nil {
		t.Fatalf("handler 不应返回 error（业务失败走 toast）：%v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStagePublicizing || len(queued) == 0 {
		t.Fatalf("响应时应 publicizing + 后台任务，实际 stage=%q queued=%d", got.Stage, len(queued))
	}
	if got.ReviewedBy != "ou_ws_reviewer" || got.ReviewedAt == "" {
		t.Fatalf("审核留痕未落库：reviewed_by=%q reviewed_at=%q", got.ReviewedBy, got.ReviewedAt)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("响应前不得调用 FoodTalks，实际 UpdateNews=%d", updateN)
	}
	if resp.Toast == nil || resp.Toast.Type != "success" || resp.Toast.Content != "已受理，正在发布" {
		t.Fatalf("toast 不符：%+v", resp.Toast)
	}
	if resp.Card != nil {
		t.Fatalf("3 秒响应不得带整张卡（避免连点 108002），实际 %+v", resp.Card)
	}
	for _, task := range queued {
		task()
	}
	got, _ = env.store.ByID(job.ID)
	if got.Stage != publishStagePublished {
		t.Fatalf("后台 worker 后应 published，实际 stage=%q error=%q", got.Stage, got.Error)
	}
	if _, updateN := env.ft.counts(); updateN != 1 || env.ft.updateStatuses[0] != foodtalks.PublishStatusPublished {
		t.Fatalf("后台 UpdateNews 应恰一次 publishStatus=1，实际 statuses=%v", env.ft.updateStatuses)
	}
}

// 投稿卡一张卡一篇：长连接点按钮，回话里带原位换好的卡；卡上没写是哪条线的（改版前的旧卡）只回提示、
// 不猜是哪条线，也不落到文章卡那边。文章日批次卡照旧只回提示。
func TestFeishuWSContribButtonRepliesWithCard(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	pipeline := &publishPipeline{contrib: contribLines{env.p}}
	click := func(value map[string]interface{}) *callback.CardActionTriggerResponse {
		t.Helper()
		event := wsCardEvent("ou_abcdefghijklmnop", value)
		event.Event.Context = &callback.Context{OpenChatID: "oc_contrib_test"}
		resp, err := feishuWSCardActionHandler(pipeline)(context.Background(), event)
		if err != nil {
			t.Fatal(err)
		}
		return resp
	}
	resp := click(map[string]interface{}{
		"action": contribCardActionReturn, "contrib_id": float64(job.ID), "version": float64(job.Version), "batch": float64(job.CardBatch),
	})
	if resp.Card != nil || resp.Toast == nil || !strings.Contains(resp.Toast.Content, "点不动") {
		t.Fatalf("没写线名的旧卡只回提示：%+v", resp)
	}
	if got, _ := env.p.store.byID(job.ID); got.Stage != contribStageAwaitingReview {
		t.Fatalf("旧卡点了不该动稿子：%s", got.Stage)
	}
	resp = click(map[string]interface{}{
		"action": contribCardActionApprove, "line": "test", "contrib_id": float64(job.ID), "version": float64(job.Version), "batch": float64(job.CardBatch),
	})
	if resp.Card == nil || resp.Card.Type != "raw" {
		t.Fatalf("点审核通过要连换好的卡一起回：%+v", resp)
	}
	card, _ := resp.Card.Data.(map[string]any)
	if text := contribCardText(t, card); !strings.Contains(text, "发布") || strings.Contains(text, "拒绝原因") {
		t.Fatalf("回的卡要是发布中的样子：%s", text)
	}
	waitContribStage(t, env.p, job.ID, contribStagePublished)

	articleEnv := newPublishTestEnv(t)
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_ws_reviewer")
	articleJob, _, _ := articleEnv.pipeline.submit(testPublishSourceURL)
	resp, _ = feishuWSCardActionHandler(articleEnv.pipeline)(context.Background(), wsCardEvent("ou_ws_reviewer", map[string]interface{}{
		"action": feishuCardActionApprove, "job_id": float64(articleJob.ID),
	}))
	if resp.Card != nil {
		t.Fatalf("文章日批次卡只回提示：%+v", resp.Card)
	}
}
