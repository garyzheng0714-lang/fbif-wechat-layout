package main

import (
	"context"
	"encoding/json"
	"strconv"
	"strings"
	"testing"
)

// 回放旧卡仍需使用当时的动作名。新卡只允许一个去后台的 open_url。
const (
	contribCardActionApprove = "contrib_approve"
	contribCardActionReturn  = "contrib_return"
	contribReasonField       = "contrib_reason"
)

func TestContribCardNotificationOnly(t *testing.T) {
	for _, tc := range []struct {
		line contribLine
		path string
	}{{contribLineProd, "/admin/"}, {contribLineTest, "/test-admin/"}} {
		for _, stage := range []string{contribStageAwaitingReview, contribStagePublishing, contribStagePublished, contribStageReturned, contribStageFailed} {
			j := cardGoldenContrib(stage)
			j.DraftID = "d_1&from=all#"
			card := buildContribCard(j, tc.line)
			want := "https://mp.foodtalks.cn" + tc.path + "?draft=d_1%26from%3Dall%23"
			label := "查看稿件"
			if stage == contribStageAwaitingReview {
				label = "去审核"
			}
			raw := contribCardText(t, card)
			for _, gone := range []string{"callback", "form_action_type", "contrib_approve", "contrib_return", "contrib_reason", "拒绝原因", "预览全文", "/preview/contrib/", "](http", "图片太糊", "数据没有出处", "collapsible_panel"} {
				if strings.Contains(raw, gone) {
					t.Fatalf("%s 不该有 %s", stage, gone)
				}
			}
			var count, actions int
			contribCardFind(card, func(m map[string]any) bool {
				switch m["tag"] {
				case "button":
					count++
					if m["text"].(map[string]any)["content"] != label {
						t.Fatal("通知入口文字不对")
					}
				case "form", "input":
					t.Fatal("通知卡不能审核")
				case "img":
					if m["preview"] != false {
						t.Fatal("封面不能再打开另一处预览")
					}
				}
				if m["type"] == "open_url" {
					actions++
					if m["default_url"] != want {
						t.Fatalf("后台跳转不对 %v", m)
					}
				}
				return false
			})
			if count != 1 || actions != 1 {
				t.Fatalf("%s 入口数量不对 %d %d", stage, count, actions)
			}
			if strings.Contains(contribCardText(t, buildContribVoidCard(j, tc.line)), "open_url") {
				t.Fatal("作废卡不应保留入口")
			}
		}
		if got := tc.line.adminURL(""); got != "https://mp.foodtalks.cn"+tc.path {
			t.Fatalf("缺编号只能进入本站列表 %s", got)
		}
	}
}

func TestContribCardOldCallbacksCannotDecide(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_abcdefghijklmnop")
	env := newContribTestEnv(t)
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	pipeline := &publishPipeline{contrib: contribLines{env.p}}
	for _, action := range []string{contribCardActionApprove, contribCardActionReturn, "contrib_return_form"} {
		for _, batch := range []int{0, job.CardBatch} {
			raw, _ := json.Marshal(map[string]any{"action": action, "line": "test", "contrib_id": job.ID, "version": job.Version, "batch": batch})
			out := pipeline.routeCardAction(context.Background(), cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: raw, form: map[string]any{contribReasonField: "数据有误"}})
			if out.toastType != "error" || !strings.Contains(out.toastContent, "后台") || out.card != nil {
				t.Fatalf("旧动作没有明确停住 %+v", out)
			}
			got, _ := env.p.store.byID(job.ID)
			if got.Stage != contribStageAwaitingReview || got.ReviewedBy != "" || len(got.Returns) != 0 {
				t.Fatal("旧按钮改动了稿件")
			}
		}
	}
}

// 下面仅供测试构造历史场景，正式审批只经后台。
func (p *contribPipeline) approve(id int64, version, batch int, operator string) (contribJob, error) {
	return p.approveWithName(id, version, batch, operator, "")
}

func (p *contribPipeline) returnForRevision(id int64, version, batch int, reason, operator string) (contribJob, error) {
	return p.returnForRevisionWithName(id, version, batch, reason, operator, "")
}

func contribPreviewURL(line string, id int64, version int) string {
	sig := contribPreviewSig(line, id, version)
	if sig == "" {
		return ""
	}
	return publishPreviewBaseURL() + "/preview/contrib/" + line + "/" + strconv.FormatInt(id, 10) + "?v=" + strconv.Itoa(version) + "&t=" + sig
}
