package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strconv"
	"strings"
	"sync/atomic"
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

func reprintApproveNoteField(id int64) string { return fmt.Sprintf("ops_approve_note_%d", id) }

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

func opsReasonSelect(id int64, label string, required bool) map[string]any {
	options := make([]any, 0, len(opsReasons))
	for _, r := range opsReasons {
		options = append(options, map[string]any{"text": feishucard.PlainText(r.label), "value": r.code})
	}
	return map[string]any{"tag": "select_static", "name": opsReasonField(id), "type": "default", "width": "fill", "required": required, "placeholder": feishucard.PlainText(label), "options": options}
}

func opsReasonForm(id int64, button map[string]any, required bool) map[string]any {
	label := "不发原因（可不选）"
	if required {
		label = "请选择下线原因"
	}
	field := opsReasonSelect(id, label, required)
	button["name"], button["form_action_type"] = fmt.Sprintf("ops_submit_%d", id), "submit"
	return map[string]any{"tag": "form", "name": fmt.Sprintf("ops_form_%d", id), "vertical_spacing": "8px", "elements": []any{opsRow("8px", field, button)}}
}

// opsResumeAction 原卡上「恢复X自动发布」按钮。
const opsResumeAction = "ops_resume"

// 只在触发暂停的那张原卡上提醒一次。按钮绑定暂停时间，旧回调不能解除下次暂停。
func appendOpsPause(elements []any, line opsLine, id int64, pausedAt string) []any {
	if pausedAt == "" {
		return elements
	}
	label := line.info().label
	b := feishucard.Button("恢复"+label+"自动发布", "default", "small", nil)
	b["confirm"] = map[string]any{"title": feishucard.PlainText("确认已核对下线原因？"), "text": feishucard.PlainText("恢复后只处理符合条件的新稿，旧卡仍等人审核。")}
	b["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{"action": opsResumeAction, "line": line.info().name, "job_id": id, "paused_at": pausedAt}}}
	return append(elements, opsNote(label+"已暂停自动发布。24 小时内两篇自动稿被下线，请审核人查明原因后再恢复。"), b)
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
	opsAwaiting        opsCardState = "awaiting"
	opsRejectForm      opsCardState = "reject-form"
	opsEditing         opsCardState = "editing"
	opsCardPublished   opsCardState = "published"
	opsFailed          opsCardState = "没发成"
	opsUnpublishFailed opsCardState = "下线没成功"
	opsRepublishFailed opsCardState = "重新发布没成功"
	opsPrepareFailed   opsCardState = "准备没成功"
	opsCheckFailed     opsCardState = "检查没成功"
	opsReadFailed      opsCardState = "原稿读不到"
	opsWriteFailed     opsCardState = "写稿没成功"
	opsPreparing       opsCardState = "preparing"
	opsWriting         opsCardState = "writing"
	opsChecking        opsCardState = "checking"
	opsUncertain       opsCardState = "reconciliation"
	opsRejected        opsCardState = "rejected"
	opsClosed          opsCardState = "closed"
	opsOffline         opsCardState = "offline"
	opsProgress        opsCardState = "progress"
	opsUnpublishing    opsCardState = "unpublishing"
	opsRejectOpen                   = "reject_open"
	opsRejectCancel                 = "reject_cancel"
	opsRetry                        = "retry"
)

// 失败标题先看具体操作，只有已接受发布意图的任务才叫没发成。
// 两条线的下线阶段同名。快讯取原文错误有 stepWrite 写入的固定前缀。
func opsFailureState(line, stage, cause string, publishStarted bool) opsCardState {
	if line == opsReprint {
		switch stage {
		case publishStageUnpublishing, publishStageUnpublishingUpdating:
			return opsUnpublishFailed
		case publishStageRepublishing, publishStageRepublishingUpdating:
			return opsRepublishFailed
		}
		if !publishStarted {
			return opsPrepareFailed
		}
	} else {
		switch stage {
		case flashStageUnpublishing:
			return opsUnpublishFailed
		case flashStageChecking:
			return opsCheckFailed
		}
		if !publishStarted || stage == flashStageWriting || stage == flashStageQueued {
			if strings.HasPrefix(cause, flashSourceErrorPrefix) {
				return opsReadFailed
			}
			return opsWriteFailed
		}
	}
	return opsFailed
}

func (j publishJob) reprintCardState() opsCardState {
	switch j.Stage {
	case publishStageAwaitingReview:
		return opsAwaiting
	case publishStagePublished:
		return opsCardPublished
	case publishStageFailed:
		started := j.ReviewedBy == publishAutoPublishActor || j.ReviewAction == publishReviewApprove && j.ReviewedAt != "" || j.PublicizeIntentKey != ""
		return opsFailureState(opsReprint, j.FailedStage, j.Error, started)
	case publishStageOffline:
		return opsOffline
	case publishStageUnpublishing, publishStageUnpublishingUpdating:
		return opsUnpublishing
	case publishStageRejected:
		if j.ReviewedBy == publishStaleCleanupActor {
			return opsClosed
		}
		return opsRejected
	case publishStageSupersededDuplicate, publishStageAbandoned:
		return opsClosed
	}
	if publishStageClassOf(j.Stage) == publishStageClassReconcile {
		return opsUncertain
	}
	if j.ReviewedBy == "" && j.PublicationActor == "" {
		return opsPreparing
	}
	return opsProgress
}

// 运营群独有的来稿信息。用纯文本，群名和姓名都不能生成链接或艾特。
func (r opsRecord) appendIntake(elements []any) []any {
	g := r.Group
	if g == nil {
		return elements
	}
	channel := "运营群"
	if g.Direct {
		channel = "机器人私聊"
	} else if g.CrossChat() {
		channel = strings.TrimSpace("内部群 " + g.ChatName)
	}
	parts := []string{"来自" + channel}
	if g.SenderName != "" {
		parts = append(parts, g.SenderName+"交稿")
	}
	if g.ActorName != "" && (g.Sender != g.Actor || g.SenderName == "") {
		parts = append(parts, g.ActorName+"确认")
	}
	return append(elements, opsNote(strings.Join(parts, "　")))
}

// 已发稿和需要处理的稿只投一次运营群，人工处理后两边分别更新原卡。
func (r opsRecord) needsOpsCard(state opsCardState, reviewID string) bool {
	if !r.otherGroup() || reviewID != "" {
		return true
	}
	switch state {
	case opsCardPublished, opsAwaiting, opsUncertain, opsFailed, opsReadFailed, opsWriteFailed, opsCheckFailed, opsPrepareFailed, opsUnpublishFailed, opsRepublishFailed:
		return true
	}
	return false
}

// 重复稿可能指向内部审核页。发起处只给 FoodTalks 正式站的公开成品链接。
func publicIntakeLink(link string) string {
	for _, path := range []string{"/news/", "/flash/"} {
		if raw, ok := strings.CutPrefix(link, siteFrontURL()+path); ok {
			if id, err := strconv.ParseInt(raw, 10, 64); err == nil && id > 0 && strconv.FormatInt(id, 10) == raw {
				return link
			}
		}
	}
	return ""
}

// 只从已经公开的字段组装回执，不能把审核详情、实名、内部编辑地址或操作按钮带进发起处。
func groupReceipt(line string, state opsCardState, title, link, source, cover, summary string, reason ...string) map[string]any {
	why := ""
	if len(reason) > 0 {
		why = strings.TrimSpace(reason[0])
	}
	if state != opsCardPublished {
		detail := "请在运营群查看处理结果。"
		var duplicate string
		switch state {
		case opsAwaiting:
			if why != "" {
				detail = why + "，已交运营群人工核对。"
			} else {
				detail = "这篇稿件需要人工核对，已交运营群审核。"
			}
		case opsRejected, opsClosed:
			detail = "这篇稿件未发布。"
			if duplicate = publicIntakeLink(link); duplicate != "" {
				detail = "已有公开稿件，没有重复发布。"
			} else if why != "" {
				detail = "未发布：" + why
			}
		case opsUncertain:
			detail = "发布结果待运营群核对，请勿重复提交。"
		case opsOffline:
			detail = "这篇稿件已下线。"
		}
		return opsCard(line, title, state, opsLinks([]any{opsNote(detail)}, duplicate, "查看已有稿件", source, "8px"))
	}
	return fitOpsCard(line, title, state, opsLayout{}, func(opsLayout) []any {
		var text []any
		if summary != "" {
			text = []any{opsPlain(summary, "normal", true, 3)}
		}
		return opsLinks(opsHero(title, link, "", cover, "4px", text), link, "打开官网"+line, source, "8px")
	})
}

func (j flashJob) flashCardState() opsCardState {
	switch j.Stage {
	case flashStageAwaitingReview:
		return opsAwaiting
	case flashStagePublished:
		return opsCardPublished
	case flashStageQueued, flashStageWriting:
		return opsWriting
	case flashStagePublishing:
		if j.recheckingPublication() {
			return opsChecking
		}
	case flashStageChecking:
		if !feishu.OpenIDSafe(j.PublishAfterCheck) {
			return opsChecking
		}
	case flashStageFailed:
		if j.publishOutcomeUnknown() && j.FailedStage != flashStageUnpublishing {
			return opsUncertain
		}
		started := j.ReviewedBy != "" || j.PublishIntentAt != "" || j.PublishAttempts > 0 || j.FlashID > 0 || j.AutoPublished
		state := opsFailureState(opsFlash, j.FailedStage, j.Error, started)
		if state == opsFailed && j.mayBePublicAfterFailure() {
			return opsUncertain
		}
		return state
	case flashStageOffline:
		return opsOffline
	case flashStageUnpublishing:
		return opsUnpublishing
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

func (j flashJob) publishOutcomeUnknown() bool {
	return j.PublishAttempts > 0 && j.FlashID == 0
}

func (j flashJob) cardRetryable() bool {
	return j.Stage == flashStageFailed && !j.publishOutcomeUnknown() && !j.AutoPublished && j.Draft != nil
}

func reprintCardRetryable(j publishJob) bool {
	return reprintOpsLine.owns(j) && !j.retiredOps() && j.Stage == publishStageFailed && j.FailedStage == publishStagePublicizing &&
		publishPublicizeRetryBlocked(j, time.Now()) == "" && publishReviewCardVersion(j) != ""
}

func opsUnpublishFailureText(retry bool) string {
	const warning = "下线没成功，稿子可能还在官网上。"
	if retry {
		return warning
	}
	return warning + "请联系管理员处理。"
}

func reprintFailureText(j publishJob, state opsCardState, retry bool) string {
	switch state {
	case opsUncertain:
		return "官网还没有确认操作结果，正在核对。请不要重复操作。"
	case opsUnpublishFailed:
		// 正常的 failed 在写入前失败或请求明确被拒。结果不明另走待核对。
		if j.FailedStage == publishStageUnpublishing && j.UnpublishIntentKey == "" && j.FoodTalksNewsID > 0 {
			return "下线没成功，稿子还在官网上。请联系管理员处理。"
		}
		return opsUnpublishFailureText(false)
	case opsRepublishFailed:
		if j.FailedStage == publishStageRepublishing && j.RepublishIntentKey == "" && j.FoodTalksNewsID > 0 {
			return "重新发布没成功，稿子现在不在官网上，请联系管理员处理。"
		}
		return "重新发布没成功，稿子可能还没回到官网上，请联系管理员处理。"
	case opsPrepareFailed:
		return "准备转载稿没成功，请联系管理员处理。"
	}
	if strings.HasPrefix(j.Error, "FoodTalks 退回：") {
		message := "官网没收下：" + strings.TrimPrefix(j.Error, "FoodTalks 退回：")
		if retry {
			if !strings.HasSuffix(message, "。") {
				message += "。"
			}
			message += "改好后点下面重试。"
		}
		return message
	}
	// 只有能在当前卡上重新发布的稿件才提示重试。
	instructions := func(reason, action string) string {
		if retry {
			return reason + action
		}
		return reason + "请联系管理员处理。"
	}
	switch {
	case strings.Contains(j.Error, "姓名") || strings.Contains(j.Error, "审核人") || strings.Contains(j.Error, "责任编辑"):
		return instructions("没发成，没能读到点发布的人的群内真名。", "请确认审核应用能读取群成员后重试。")
	case j.WaitingFoodTalksCredential:
		return instructions("没发成，官网没有接受当前登录凭证，", "请联系管理员更新后重试。")
	case strings.Contains(j.Error, "来源"):
		return instructions("没发成，官网没有确认转载来源，", "请核实来源后重试。")
	case j.FoodTalksNewsID > 0:
		return instructions("没发成，稿子已经传到官网但还没公开，", "点下面重试发布。")
	default:
		return instructions("没发成，未能完成发布前的核对，", "请检查正式站连接和稿件后重试。")
	}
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

type opsMemberCache struct {
	current atomic.Pointer[opsCardMembers]
}

// 两条运营线共用同一个群的姓名缓存。只按原投递群和本次操作人取名，不把发布人当成下线人。
func (c *opsMemberCache) name(chat, id string) string {
	if c != nil && chat != "" && id != "" {
		if members := c.current.Load(); members != nil && members.chat == chat {
			return members.names[id]
		}
	}
	return ""
}

// 仅用于显示姓名。发卡时读群成员，回调只查内存，权限始终以回调和任务的原群为准。
type opsCardMembers struct {
	chat  string
	at    time.Time
	names map[string]string
}

func (sender opsChatCards) prepareCardNames(ctx context.Context, now time.Time) {
	if sender.members == nil || sender.chat == "" {
		return
	}
	if old := sender.members.current.Load(); old != nil && old.chat == sender.chat && now.Sub(old.at) < 5*time.Minute {
		return
	}
	notifier, err := sender.notifier()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	members, err := notifier.listChatMembers(ctx, sender.chat)
	if err != nil {
		log.Printf("运营卡：暂时读不到群成员姓名：%v", err)
		return
	}
	names := map[string]string{}
	for _, m := range members {
		names[m.OpenID] = m.Name
	}
	sender.members.current.Store(&opsCardMembers{sender.chat, now, names})
}
