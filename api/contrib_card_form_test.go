package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// 客户投稿审核卡防呆（2026-12-03 用户拍板，docs/foodtalks-contrib.md 卡片那条）：
// 审核通过单独一行、拒绝紧跟在原因框下面，两个按钮不并排；框里写了拒绝原因又点审核通过，不公开、卡不变。
func TestContribCardApproveAndRejectNotSideBySide(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "contrib-card-form-secret")
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	card := env.p.card(job)
	form := contribCardFind(card["body"], func(m map[string]any) bool { return m["tag"] == "form" })
	if form == nil {
		t.Fatalf("按钮在表单里：%v", card)
	}
	elements, _ := form["elements"].([]any)
	var names []string
	for _, e := range elements {
		m, _ := e.(map[string]any)
		switch {
		case m["tag"] == "button" && m["form_action_type"] == "submit":
			names = append(names, "button:"+m["text"].(map[string]any)["content"].(string))
		case m["tag"] == "input":
			names = append(names, "input:"+m["name"].(string))
		default:
			names = append(names, "other:"+jsonString(m))
		}
	}
	if got, want := strings.Join(names, " "), "button:审核通过 input:"+contribReasonField+" button:拒绝"; got != want {
		t.Fatalf("表单里自上而下应是 审核通过、拒绝原因框、拒绝：%s", got)
	}
	// 两个按钮都直接站在表单里，没有同一行（分栏）把它们装在一起。
	if contribCardFind(form, func(m map[string]any) bool { return m["tag"] == "column_set" }) != nil {
		t.Fatalf("审核通过和拒绝不能并排在同一行：%s", jsonString(form))
	}
	input := elements[1].(map[string]any)
	if input["required"] != nil || jsonString(input["label"]) == "" || strings.Contains(jsonString(input), "说明") {
		t.Fatalf("原因框不设必填、只写拒绝原因四个字：%s", jsonString(input))
	}
	if elements[0].(map[string]any)["confirm"] == nil {
		t.Fatal("审核通过要二次确认")
	}
}

func TestContribCardApproveBlockedWhenReasonWritten(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	click := func(action string, form map[string]any) reviewCardOutcome {
		t.Helper()
		b, _ := json.Marshal(map[string]any{"action": action, "line": "test", "contrib_id": job.ID, "version": job.Version, "batch": job.CardBatch})
		out, handled := contribLines{env.p}.cardAction(cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: b, form: form}, opsCardAllowed)
		if !handled {
			t.Fatalf("%s 没被投稿卡接走", action)
		}
		return out
	}

	out := click(contribCardActionApprove, map[string]any{contribReasonField: "  图太糊了  "})
	if out.toastType != "error" || out.card != nil || !strings.Contains(out.toastContent, "拒绝原因") || !strings.Contains(out.toastContent, "删掉") {
		t.Fatalf("写了拒绝原因点通过：回错误提示、卡不变：%+v", out)
	}
	now, _ := env.p.store.byID(job.ID)
	if now.Stage != contribStageAwaitingReview || len(env.site.snapshot()) != 1 {
		t.Fatalf("没公开、状态还是待审核：%s，站点写了 %d 次", now.Stage, len(env.site.snapshot()))
	}

	// 点拒绝时框是空的：照旧提示先写原因。
	if out := click(contribCardActionReturn, map[string]any{contribReasonField: " "}); out.toastType != "error" || !strings.Contains(out.toastContent, "先写拒绝原因") || out.card != nil {
		t.Fatalf("拒绝没写原因：%+v", out)
	}

	// 框里只有空白、或根本没带值：照常通过。
	if out := click(contribCardActionApprove, map[string]any{contribReasonField: " \n "}); out.toastType != "success" {
		t.Fatalf("框里只有空白，审核通过照常走：%+v", out)
	}
	waitContribStage(t, env.p, job.ID, contribStagePublished)
}

func jsonString(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}
