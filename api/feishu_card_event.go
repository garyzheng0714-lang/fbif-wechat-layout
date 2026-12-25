package main

// feishu_card_event.go — 卡片按钮点了之后怎么走。两种飞书通路（Webhook feishu_card_callback.go、长连接 feishu_ws.go）
// 解成同一个 cardEvent，交给同一个 cardClick：先问提意见那几个按钮（site_feedback.go，只回 toast），
// 其余在 3 秒窗口里按 action 交给哪条线（cardRoutes），都不认的是文章审核卡。两种通路只管把结果编成各自的响应。

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/groupintake"
)

// cardEvent 一次点击：谁、在哪个群、点的哪个按钮（value）、表单里填了什么。
type cardEvent struct {
	actor, chat string
	messageID   string // 飞书回调上下文里的原卡编号，不能由按钮 value 指定
	name        string // 表单提交按钮的名字
	value       json.RawMessage
	form        map[string]any
	eventID     string // header.event_id
	token       string // event.token：这一次回调的凭证，站点反馈在事件编号缺了时拿它去重（不是校验来源的那个 token）
	createTime  string // header.create_time
}

func cardEventFromWebhook(payload feishuCardCallbackPayload) cardEvent {
	return cardEvent{
		actor: payload.Event.Operator.OpenID, chat: payload.Event.Context.OpenChatID,
		messageID: payload.Event.Context.OpenMessageID,
		name:      payload.Event.Action.Name, value: payload.Event.Action.Value, form: payload.Event.Action.FormValue,
		eventID: payload.Header.EventID, token: payload.Event.Token, createTime: payload.Header.CreateTime,
	}
}

// cardClick 一次点击走完：提意见那几个按钮（feedback=true）只回 toast、绝不带卡；其余在 3 秒窗口内交给 routeCardAction。
func (p *publishPipeline) cardClick(ctx context.Context, ev cardEvent) (out reviewCardOutcome, feedback bool) {
	if out, handled := p.siteFeedbackCardAction(ctx, ev); handled {
		return out, true
	}
	return p.reviewCardActionWithinSLA(ctx, ev), false
}

// reviewCardActionWithinSLA 保证飞书 3 秒窗口内必有 toast。
// 连点会串行写整份任务库；超过 SLA 仍把审核做完，只是先告诉飞书「正在处理」。
func (p *publishPipeline) reviewCardActionWithinSLA(parent context.Context, ev cardEvent) reviewCardOutcome {
	ctx := context.WithoutCancel(parent)
	done := make(chan reviewCardOutcome, 1)
	go func() {
		done <- p.routeCardAction(ctx, ev)
	}()
	timer := time.NewTimer(feishuCardActionSLA)
	defer timer.Stop()
	select {
	case out := <-done:
		return out
	case <-timer.C:
		return reviewCardOutcome{toastType: "info", toastContent: "已受理，正在处理"}
	}
}

// cardPermission 谁能点这条线的按钮。各线不一样，都是裁定（红线 26、53–55），各写各的、不合并。
type cardPermission func(ev cardEvent, t cardTarget) bool

// cardTarget 按钮点的那一篇：发在哪个站、卡发去了哪个群、是不是在网站自动运营群审的文章。
type cardTarget struct {
	site, sentTo, line string
	opsChat            bool
	origin             *groupintake.Origin // 选类型用收件记录里的会话，不能取按钮传来的群号。
}

// opsCardAllowed 快讯：运营群同时收两站的卡，按投递群、站点和业务线验权（opsReviewAllowed）。
func opsCardAllowed(ev cardEvent, t cardTarget) bool {
	return opsReviewAllowed(t, ev.actor, ev.chat)
}

func (p *publishPipeline) flashCardAllowed(ev cardEvent, t cardTarget) bool {
	if opsCardAllowed(ev, t) {
		return true
	}
	return t.origin != nil && t.origin.Direct && p.groupDirectCardAllowed(ev, t.origin, opsFlash)
}

// opsResumeAllowed 恢复自动发布：名单里的审核人，在网站自动运营群里点。
func opsResumeAllowed(ev cardEvent, _ cardTarget) bool {
	return feishuReviewerAllowed(ev.actor) && ev.chat != "" && ev.chat == foodTalksAutoOpsChatID()
}

// articleCardAllowed 文章审核卡：运营群里审的稿按运营群的规矩；普通文章从混合运营群点只认名单里的审核人，
// 不能从运营群跨到正式站；在原审核群照旧（feishuReviewActionAllowed）。
func (p *publishPipeline) articleCardAllowed(ev cardEvent, t cardTarget) bool {
	if t.opsChat {
		return opsReviewAllowed(t, ev.actor, ev.chat)
	}
	if ev.chat != "" && ev.chat == foodTalksAutoOpsChatID() {
		return feishuReviewerAllowed(ev.actor)
	}
	return p.feishuReviewActionAllowed(ev.actor, ev.chat)
}

// cardRoute 一类按钮归哪条线：claims 按 action 认，may 是这条线谁能点，handle 办事。handle 回 handled=false
// （按钮数据读不懂、这条线没开）就接着往下找，都不认的交给文章审核卡。inPlace：快讯一张卡一篇，
// 新卡随回调回给飞书；文章日批次卡一张好几篇，由后台原位更新。
type cardRoute struct {
	claims  func(action string) bool
	may     cardPermission
	handle  func(ev cardEvent, may cardPermission) (reviewCardOutcome, bool)
	inPlace bool
}

func (p *publishPipeline) cardRoutes() []cardRoute {
	return []cardRoute{
		// 提意见那几个按钮由 cardClick 先交给 siteFeedbackCardAction；漏到这里也绝不碰发布、不发、下线。
		{claims: siteFeedbackAction, handle: refuseStrayFeedback},
		{claims: actionIs(opsResumeAction), may: opsResumeAllowed, handle: p.resumeOps},
		{claims: actionPrefix(flashCardActionPrefix), may: p.flashCardAllowed, handle: p.flash.cardAction, inPlace: true},
		{claims: actionPrefix(contribCardActionPrefix), handle: refuseContribCardAction},
		{claims: actionIs(groupintake.ChooseAction), may: p.groupChoiceAllowed, handle: p.chooseGroupPublication},
	}
}

// routeCardAction 按 action 交给哪条线；不是哪条线的按钮就是文章审核卡（articleCardAction）。
func (p *publishPipeline) routeCardAction(ctx context.Context, ev cardEvent) reviewCardOutcome {
	action := cardActionName(ev.value)
	for _, route := range p.cardRoutes() {
		if !route.claims(action) {
			continue
		}
		if out, handled := route.handle(ev, route.may); handled {
			out.inPlace = out.inPlace || route.inPlace
			return out
		}
	}
	return p.articleCardAction(ctx, ev, p.articleCardAllowed)
}

// cardActionName 按钮 value 里的 action；读不懂就是空串。
func cardActionName(raw json.RawMessage) string {
	var v struct {
		Action string `json:"action"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &v) != nil {
		return ""
	}
	return v.Action
}

func actionIs(name string) func(string) bool {
	return func(action string) bool { return action == name }
}

func actionPrefix(prefix string) func(string) bool {
	return func(action string) bool { return strings.HasPrefix(action, prefix) }
}

func refuseStrayFeedback(cardEvent, cardPermission) (reviewCardOutcome, bool) {
	return reviewCardOutcome{toastType: "error", toastContent: "意见没有保存，请再点一次"}, true
}
