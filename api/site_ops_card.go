package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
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

func reprintNoteField(id int64) string { return fmt.Sprintf("ops_reject_note_%d", id) }

type reviewRefusal struct{ code, note string }

var errReprintNote = errors.New("请写明具体不发原因，最多 300 字，例如数据已过期或哪篇稿件已报道")

func (r reviewRefusal) validNote() bool {
	if !utf8.ValidString(r.note) || strings.IndexFunc(r.note, unicode.IsControl) >= 0 || utf8.RuneCountInString(r.note) > siteFeedbackNoteMaxRunes {
		return false
	}
	words := strings.Map(func(ch rune) rune {
		if unicode.IsLetter(ch) || unicode.IsNumber(ch) {
			return ch
		}
		return -1
	}, r.note)
	switch words {
	case "", "不发", "不合适", "不适合", "不适合发", "其他", "事实错误", "内容重复", "重复":
		return false
	}
	return true
}

func opsReasonForm(id int64, button map[string]any, required bool, extra ...any) map[string]any {
	label := "不发原因（可不选）"
	if len(extra) > 0 {
		label = "不发原因分类（可不选）"
	}
	if required {
		label = "请选择下线原因"
	}
	options := make([]any, 0, len(opsReasons))
	for _, r := range opsReasons {
		options = append(options, map[string]any{"text": feishucard.PlainText(r.label), "value": r.code})
	}
	button["name"] = fmt.Sprintf("ops_submit_%d", id)
	button["form_action_type"] = "submit"
	elements := []any{map[string]any{"tag": "select_static", "name": opsReasonField(id), "required": required, "placeholder": feishucard.PlainText(label), "options": options}}
	elements = append(elements, extra...)
	return map[string]any{"tag": "form", "name": fmt.Sprintf("ops_form_%d", id), "elements": append(elements, button)}
}

func reprintReasonForm(j publishJob) map[string]any {
	return opsReasonForm(j.ID, reprintRejectButton(j), false, map[string]any{
		"tag": "input", "name": reprintNoteField(j.ID), "width": "fill", "required": true, "max_length": siteFeedbackNoteMaxRunes,
		"placeholder": feishucard.PlainText("具体不发原因（必填），例如只介绍促销折扣，没有行业信息"),
	})
}

// opsResumeAction 原卡上「恢复X自动发布」按钮。
const opsResumeAction = "ops_resume"

// 只在触发暂停的那张原卡上提醒一次。按钮绑定暂停时间，旧回调不能解除下次暂停。
func appendOpsPause(elements []any, line opsLine, id int64, pausedAt string) []any {
	if pausedAt == "" {
		return elements
	}
	label := line.info().label
	b := reviewBatchButton("恢复"+label+"自动发布", "default", "")
	b["confirm"] = map[string]any{"title": feishucard.PlainText("确认已核对下线原因？"), "text": feishucard.PlainText("恢复后只处理符合条件的新稿，旧卡仍等人审核。")}
	b["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{"action": opsResumeAction, "line": line.info().name, "job_id": id, "paused_at": pausedAt}}}
	return append(elements, map[string]any{"tag": "markdown", "content": "**" + label + "已暂停自动发布**。24 小时内两篇自动稿被下线，请审核人查明原因后再恢复。"}, b)
}

// resumeOps 原卡上点了恢复自动发布（may 谁能点）；按钮数据读不懂回 handled=false。
func (p *publishPipeline) resumeOps(ev cardEvent, may cardPermission) (reviewCardOutcome, bool) {
	var v struct {
		Line string `json:"line"`
		ID   int64  `json:"job_id"`
		At   string `json:"paused_at"`
	}
	if json.Unmarshal(ev.value, &v) != nil {
		return reviewCardOutcome{}, false
	}
	line := opsLineNamed(v.Line)
	if line != nil && v.ID > 0 {
		if target, why := line.feedbackTarget(p, v.ID, false); why == "" && target.eligible && target.site == foodTalksSiteTest {
			return retiredOpsOutcome(), true
		}
	}
	if !may(ev, cardTarget{}) || v.ID <= 0 || v.At == "" || publishWorkersPaused() {
		return reviewCardOutcome{toastType: "error", toastContent: "请由名单里的审核人在运营群中确认恢复"}, true
	}
	if line != nil {
		if card, ok := line.resume(p, v.ID, v.At, ev.actor, ev.chat); ok {
			return reviewCardOutcome{toastType: "success", toastContent: "已解除暂停，新稿仍按本站开关和每日上限处理", card: card, inPlace: card != nil}, true
		}
	}
	return reviewCardOutcome{toastType: "error", toastContent: "找不到这次暂停，请核对最新的卡片"}, true
}

func (p *flashPipeline) requestFlashUnpublish(id int64, version int, actor, reason string) (flashJob, error) {
	if publishWorkersPaused() {
		return flashJob{}, errPublishWorkersPaused
	}
	if !feishu.OpenIDSafe(actor) || reasonLabel(reason) == "" {
		return flashJob{}, errors.New("请选择下线原因")
	}
	j, changed, err := p.store.UpdateIf(id, func(j flashJob) bool {
		return j.Version == version && j.flashUnpublishAvailable(p.now())
	}, func(j *flashJob) {
		j.Stage = flashStageUnpublishing
		j.UnpublishActor, j.PendingReason = actor, reason
		j.UnpublishIntentAt = p.now().UTC().Format(time.RFC3339)
	})
	if err != nil {
		return j, err
	}
	if !changed {
		return j, errors.New("快讯不在下线窗口内，请看最新卡片")
	}
	p.Kick(id)
	return j, nil
}

// BanFlash 是设为下架。每次重试先读状态，已经生效就直接认回，不切换、不删除。
func (p *flashPipeline) stepUnpublish(j flashJob) error {
	if j.FlashID <= 0 || j.retiredOps() || reasonLabel(j.PendingReason) == "" || !feishu.OpenIDSafe(j.UnpublishActor) || j.UnpublishIntentAt == "" {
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
	updated, changed, err := p.store.UpdateIf(j.ID, func(cur flashJob) bool {
		return cur.Stage == flashStageUnpublishing && cur.UnpublishIntentAt == j.UnpublishIntentAt && cur.FlashID == j.FlashID
	}, func(cur *flashJob) {
		cur.Stage = flashStageOffline
		cur.UnpublishedAt = p.now().UTC().Format(time.RFC3339)
		cur.offline(cur.UnpublishActor, cur.UnpublishedAt)
		cur.clearFailure()
	})
	if err == nil && changed {
		p.refreshCard(updated)
	}
	return err
}

// 卡片显示由任务阶段决定。只有填原因和编辑是临时视图，不落任务状态。
type opsCardState string

const (
	opsAwaiting      opsCardState = "awaiting"
	opsRejectForm    opsCardState = "reject-form"
	opsEditing       opsCardState = "editing"
	opsCardPublished opsCardState = "published"
	opsFailed        opsCardState = "failed"
	opsUncertain     opsCardState = "reconciliation"
	opsRejected      opsCardState = "rejected"
	opsClosed        opsCardState = "closed"
	opsOffline       opsCardState = "offline"
	opsProgress      opsCardState = "progress"
	opsRejectOpen                 = "reject_open"
	opsRejectCancel               = "reject_cancel"
	opsRetry                      = "retry"
)

func (j publishJob) reprintCardState() opsCardState {
	switch j.Stage {
	case publishStageAwaitingReview:
		return opsAwaiting
	case publishStagePublished:
		return opsCardPublished
	case publishStageFailed:
		return opsFailed
	case publishStageOffline:
		return opsOffline
	case publishStageRejected:
		if j.ReviewedBy == publishStaleCleanupActor {
			return opsClosed
		}
		return opsRejected
	case publishStageSupersededDuplicate:
		return opsClosed
	}
	if publishStageClassOf(j.Stage) == publishStageClassReconcile {
		return opsUncertain
	}
	return opsProgress
}

func (j flashJob) flashCardState() opsCardState {
	switch j.Stage {
	case flashStageAwaitingReview:
		return opsAwaiting
	case flashStagePublished:
		return opsCardPublished
	case flashStageFailed:
		if j.PublishAttempts > 0 && j.FlashID == 0 {
			return opsUncertain
		}
		return opsFailed
	case flashStageOffline:
		return opsOffline
	case flashStageRejected:
		if j.ReviewedBy == publishStaleCleanupActor {
			return opsClosed
		}
		return opsRejected
	case flashStageSkipped:
		return opsClosed
	}
	return opsProgress
}

func reprintCardRetryable(j publishJob) bool {
	return reprintOpsLine.owns(j) && !j.retiredOps() && j.Stage == publishStageFailed && j.FailedStage == publishStagePublicizing &&
		publishPublicizeRetryBlocked(j, time.Now()) == "" && publishReviewCardVersion(j) != ""
}

func reprintCardButton(j publishJob, label, action string) map[string]any {
	return feishucard.Button(label, "default", "small", map[string]any{"action": action, "job_id": j.ID, "review_version": publishReviewCardVersion(j)})
}

func reprintFailureText(j publishJob) string {
	switch j.reprintCardState() {
	case opsUncertain:
		return "官网还没有确认操作结果，正在核对。请不要重复操作。"
	case opsFailed:
		switch {
		case strings.HasPrefix(j.Error, "FoodTalks 退回："):
			return "没发成，" + feishucard.SafeText(j.Error, 420)
		case strings.Contains(j.Error, "姓名") || strings.Contains(j.Error, "审核人") || strings.Contains(j.Error, "责任编辑"):
			return "没发成，没能读到点发布的人的群内真名。请确认审核应用能读取群成员后重试。"
		case j.WaitingFoodTalksCredential:
			return "没发成，官网没有接受当前登录凭证，请联系管理员更新后重试。"
		case strings.Contains(j.Error, "来源"):
			return "没发成，官网没有确认转载来源，请核实来源后重试。"
		case j.FailedStage == publishStageUnpublishing:
			return "下线没成功，请联系管理员核实官网状态。"
		case j.FailedStage == publishStageRepublishing:
			return "重新发布没成功，请联系管理员核实官网状态。"
		case j.FoodTalksNewsID > 0:
			return "没发成，请核实官网隐藏稿和审核版本是否一致。重试会沿用原编号。"
		default:
			return "没发成，未能完成发布前的核对，请检查正式站连接和稿件后重试。"
		}
	}
	return ""
}

// 人工通过的快讯沿用人工稿默认下线窗口，系统发布的仍可随时下线。
func (j flashJob) flashUnpublishAvailable(now time.Time) bool {
	if j.retiredOps() || j.Stage != flashStagePublished || j.FlashID <= 0 {
		return false
	}
	if j.AutoPublished {
		return true
	}
	at, err := time.Parse(time.RFC3339, j.PublishedAt)
	return err == nil && now.Before(at.Add(defaultPublishUnpublishWindowHours*time.Hour))
}
