package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

var opsReasons = []struct{ code, label string }{
	{"fact_error", "事实错误"}, {"unsuitable", "不适合发"}, {"duplicate", "内容重复"}, {"other", "其他"},
}

func reasonLabel(code string) string {
	for _, r := range opsReasons {
		if r.code == code {
			return r.label
		}
	}
	return ""
}

func optionalReason(reasons []string) string {
	if len(reasons) == 1 && reasonLabel(reasons[0]) != "" {
		return reasons[0]
	}
	return ""
}

func opsReasonField(id int64) string { return fmt.Sprintf("ops_reason_%d", id) }

func opsReasonForm(id int64, button map[string]any, required bool) map[string]any {
	label := "不发原因（可不选）"
	if required {
		label = "请选择下线原因"
	}
	options := make([]any, 0, len(opsReasons))
	for _, r := range opsReasons {
		options = append(options, map[string]any{"text": feishuPlainText(r.label), "value": r.code})
	}
	button["name"] = fmt.Sprintf("ops_submit_%d", id)
	button["form_action_type"] = "submit"
	return map[string]any{"tag": "form", "name": fmt.Sprintf("ops_form_%d", id), "elements": []any{
		map[string]any{"tag": "select_static", "name": opsReasonField(id), "required": required, "placeholder": feishuPlainText(label), "options": options}, button,
	}}
}

// 只在触发暂停的那张原卡上提醒一次。按钮绑定暂停时间，旧回调不能解除下次暂停。
func appendOpsPause(elements []any, line string, id int64, pausedAt string) []any {
	if pausedAt == "" {
		return elements
	}
	label := "快讯"
	if line == opsReprint {
		label = "转载"
	}
	b := reviewBatchButton("恢复"+label+"自动发布", "default", "")
	b["confirm"] = map[string]any{"title": feishuPlainText("确认已核对下线原因？"), "text": feishuPlainText("恢复后只处理符合条件的新稿，旧卡仍等人审核。")}
	b["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{"action": "ops_resume", "line": line, "job_id": id, "paused_at": pausedAt}}}
	return append(elements, map[string]any{"tag": "markdown", "content": "**" + label + "已暂停自动发布**。24 小时内两篇自动稿被下线，请审核人查明原因后再恢复。"}, b)
}

func (p *publishPipeline) resumeOps(actor, chat string, raw json.RawMessage) (reviewCardOutcome, bool) {
	var v struct {
		Action string `json:"action"`
		Line   string `json:"line"`
		ID     int64  `json:"job_id"`
		At     string `json:"paused_at"`
	}
	if json.Unmarshal(raw, &v) != nil || v.Action != "ops_resume" {
		return reviewCardOutcome{}, false
	}
	if !feishuReviewerAllowed(actor) || chat == "" || chat != foodTalksAutoOpsChatID() || v.ID <= 0 || v.At == "" || publishWorkersPaused() {
		return reviewCardOutcome{toastType: "error", toastContent: "请由名单里的审核人在运营群中确认恢复"}, true
	}
	ok := reviewCardOutcome{toastType: "success", toastContent: "已解除暂停，新稿仍按本站开关和每日上限处理"}
	if v.Line == opsFlash && p.flash != nil {
		j, changed, err := p.flash.store.updateIf(v.ID, func(j flashJob) bool { return j.CardChatID == chat && j.PausedAt == v.At }, func(j *flashJob) { j.resume(actor, p.flash.now()) })
		if err == nil && changed {
			ok.inPlace = true
			ok.card = p.flash.card(j)
			return ok, true
		}
	} else if v.Line == opsReprint {
		_, changed, err := p.store.updateIf(v.ID, func(j publishJob) bool {
			return publishJobIsAutoReprint(j) && j.PausedAt == v.At && len(j.ReviewDeliveryChatIDs) == 1 && j.ReviewDeliveryChatIDs[0] == chat
		}, func(j *publishJob) { j.resume(actor, pipelineNow(p)) })
		if err == nil && changed {
			p.scheduleReviewBatchCardRefresh(v.ID)
			return ok, true
		}
	}
	return reviewCardOutcome{toastType: "error", toastContent: "找不到这次暂停，请核对最新的卡片"}, true
}

func (p *flashPipeline) requestFlashUnpublish(id int64, version int, actor, reason string) (flashJob, error) {
	if publishWorkersPaused() {
		return flashJob{}, errPublishWorkersPaused
	}
	if !feishuOpenIDSafe(actor) || reasonLabel(reason) == "" {
		return flashJob{}, errors.New("请选择下线原因")
	}
	j, changed, err := p.store.updateIf(id, func(j flashJob) bool {
		return j.Version == version && j.AutoPublished && j.Stage == flashStagePublished && j.FlashID > 0
	}, func(j *flashJob) {
		j.Stage = flashStageUnpublishing
		j.UnpublishActor, j.PendingReason = actor, reason
		j.UnpublishIntentAt = p.now().UTC().Format(time.RFC3339)
	})
	if err != nil {
		return j, err
	}
	if !changed {
		return j, errors.New("只有仍在发布的自动快讯可以下线，请看最新卡片")
	}
	p.kick(id)
	return j, nil
}

// BanFlash 是设为下架。每次重试先读状态，已经生效就直接认回，不切换、不删除。
func (p *flashPipeline) stepUnpublish(j flashJob) error {
	if j.FlashID <= 0 || !j.AutoPublished || reasonLabel(j.PendingReason) == "" || !feishuOpenIDSafe(j.UnpublishActor) || j.UnpublishIntentAt == "" {
		return errors.New("快讯下线记录不完整")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	site, err := p.site(j.siteKey())
	if err != nil {
		return err
	}
	f, err := site.GetFlash(ctx, j.FlashID)
	if err != nil {
		return err
	}
	if f.ID != j.FlashID {
		return errors.New("下线前读到另一条快讯，请核对")
	}
	if f.IsBanned != 1 {
		if err = site.BanFlash(ctx, j.FlashID); err != nil {
			return err
		}
		f, err = site.GetFlash(ctx, j.FlashID)
		if err != nil {
			return err
		}
		if f.ID != j.FlashID || f.IsBanned != 1 {
			return errors.New("快讯还没有确认下架")
		}
	}
	updated, changed, err := p.store.updateIf(j.ID, func(cur flashJob) bool {
		return cur.Stage == flashStageUnpublishing && cur.UnpublishIntentAt == j.UnpublishIntentAt && cur.FlashID == j.FlashID
	}, func(cur *flashJob) {
		cur.Stage = flashStageOffline
		cur.UnpublishedAt = p.now().UTC().Format(time.RFC3339)
		cur.offline(cur.UnpublishActor, cur.UnpublishedAt)
		cur.Failures, cur.Error, cur.FailedStage, cur.RetryAt = 0, "", "", ""
	})
	if err == nil && changed {
		p.refreshCard(updated)
	}
	return err
}
