package main

// feishu_ws.go — 飞书卡片回调、私聊和群聊消息的长连接（WebSocket）模式。
//
// FEISHU_CALLBACK_MODE 明确选择 websocket/webhook，两个入口不再同时开放。
//
// 卡片回调与 Webhook 共享处理逻辑，群内发稿只接收经过长连接认证的消息。
//   - 鉴权：长连接由官方 SDK 建连时用 app_id/app_secret 内置鉴权，
//     无需 FEISHU_VERIFICATION_TOKEN（那是 Webhook 验证请求来源用的）。
//   - 断线重连：SDK 自带（WithAutoReconnect），进程内无需自己重试。
//   - 业务段：与 Webhook 共用同一个 cardClick（feishu_card_event.go），
//     审核语义/权限红线仍只在 publishPipeline.review 定义一次。
//
// SDK：github.com/larksuite/oapi-sdk-go/v3（larkws + dispatcher + callback）。

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/plaintext"

	"github.com/larksuite/oapi-sdk-go/v3/event/dispatcher"
	"github.com/larksuite/oapi-sdk-go/v3/event/dispatcher/callback"
	larkim "github.com/larksuite/oapi-sdk-go/v3/service/im/v1"
	larkws "github.com/larksuite/oapi-sdk-go/v3/ws"
)

// maybeStartFeishuWS FEISHU_APP_ID/FEISHU_APP_SECRET 齐了就 goroutine 启动长连接
// 客户端；缺任一则 log 一行跳过并由 readiness fail closed。
// 长连接失败不 fatal——它是审核交互的加速器，不是发布流水线的闸门。
func maybeStartFeishuWS(p *publishPipeline) {
	if publishWorkersPaused() {
		log.Printf("publish: workers paused，跳过飞书长连接")
		return
	}
	app, ok := defaultFeishuNotificationApp()
	if !ok {
		log.Printf("publish: FEISHU_APP_ID/FEISHU_APP_SECRET 未配置，跳过飞书长连接")
		return
	}
	// 长连接模式无需 verification token / encrypt key（SDK 建连鉴权），两参传空。
	handler := dispatcher.NewEventDispatcher("", "").
		OnP2CardActionTrigger(feishuWSCardActionHandler(p))
	if p.group != nil {
		handler.OnP2MessageReceiveV1(p.group.receive)
		p.group.recover()
	}
	cli := larkws.NewClient(app.AppID, app.AppSecret,
		larkws.WithEventHandler(handler),
		larkws.WithAutoReconnect(true),
		larkws.WithOnReady(func() {
			log.Printf("publish: 飞书长连接已建立")
		}),
		larkws.WithOnReconnecting(func() {
			log.Printf("publish: 飞书长连接断开，SDK 正在自动重连……")
		}),
		larkws.WithOnReconnected(func() {
			log.Printf("publish: 飞书长连接已恢复")
		}),
		larkws.WithOnError(func(err error) {
			log.Printf("publish: 飞书长连接出错：%v", err)
		}),
	)
	go func() {
		// Start 阻塞运行（内部含 SDK 自动重连循环）；返回错误说明连不上且不再重试
		// （如凭证错误），只记日志；readiness 配置检查仍保持 fail closed。
		if err := cli.Start(context.Background()); err != nil {
			log.Printf("publish: 飞书长连接启动失败：%v", err)
		}
	}()
}

// feishuWSCardActionHandler card.action.trigger 事件 → cardClick → SDK 响应
// （3 秒窗口只回 toast；日批次卡后台原位更新）。SDK 负责把返回值在 3 秒窗口内回给飞书。
func feishuWSCardActionHandler(p *publishPipeline) func(ctx context.Context, event *callback.CardActionTriggerEvent) (*callback.CardActionTriggerResponse, error) {
	return func(ctx context.Context, event *callback.CardActionTriggerEvent) (*callback.CardActionTriggerResponse, error) {
		ev := cardEventFromWS(event)
		out, feedback := p.cardClick(ctx, ev)
		if !feedback {
			log.Printf("publish: 飞书长连接收到卡片动作 operator=%s → %s（%s）", ev.actor, out.toastType, out.toastContent)
		}
		resp := &callback.CardActionTriggerResponse{
			Toast: &callback.Toast{Type: out.toastType, Content: out.toastContent},
		}
		// 一张卡一篇的（快讯、投稿）连新卡一起回；日批次卡只回 toast，由 scheduleReviewBatchCardRefresh
		// 原位更新，避免连点时在回调里重建整卡导致飞书 108002。
		if card := out.replyCard(); card != nil {
			resp.Card = &callback.Card{Type: "raw", Data: card}
		}
		return resp, nil
	}
}

// cardEventFromWS 长连接事件 → cardEvent：action.value 是 SDK 解出的 map，重编码为 JSON 交给与 Webhook 同一套解析
// （job_id 数字/字符串两形态由 coerceFeishuJobID 兼容）；事件编号、产生时间在事件头，回调凭证在事件体。
// 空事件不 panic，返回空事件让业务段回「按钮数据不完整」toast。
func cardEventFromWS(event *callback.CardActionTriggerEvent) cardEvent {
	var ev cardEvent
	if event == nil {
		return ev
	}
	if event.EventV2Base != nil && event.EventV2Base.Header != nil {
		ev.eventID, ev.createTime = event.EventV2Base.Header.EventID, event.EventV2Base.Header.CreateTime
	}
	if event.Event == nil {
		return ev
	}
	ev.token = event.Event.Token
	if op := event.Event.Operator; op != nil {
		ev.actor = op.OpenID
	}
	if evtCtx := event.Event.Context; evtCtx != nil {
		ev.chat = evtCtx.OpenChatID
		ev.messageID = evtCtx.OpenMessageID
	}
	if action := event.Event.Action; action != nil {
		ev.name, ev.form = action.Name, action.FormValue
		if action.Value != nil {
			if b, err := json.Marshal(action.Value); err == nil {
				ev.value = b
			}
		}
	}
	return ev
}

// 飞书单篇稿单独记消息号。只有长连接的可信消息事件能生成指令，HTTP 交稿不能传这个标记。
type groupPublisher struct {
	p     *publishPipeline
	inbox *groupintake.Inbox
	bot   *feishuNotifier
}

func newGroupPublisher(p *publishPipeline, app feishuNotificationApp) *groupPublisher {
	return &groupPublisher{p: p, inbox: groupintake.NewInbox(p.store.Path), bot: newFeishuNotifierForProfile(app, foodTalksAutoOpsChatID())}
}

func groupPublisherAllowed(chat, actor, kind string) bool {
	if chat == "" || chat != foodTalksAutoOpsChatID() || !strings.HasPrefix(actor, "ou_") || !feishu.OpenIDSafe(actor) || publishWorkersPaused() {
		return false
	}
	if kind == "" {
		kind = opsFlash
	}
	return (kind == opsFlash || kind == opsReprint) && opsReviewAllowed(cardTarget{site: foodTalksSiteMain, sentTo: chat, line: kind}, actor, chat)
}

type intakeChat struct {
	External  *bool  `json:"external"`
	TenantKey string `json:"tenant_key"`
	Name      string `json:"name"`
}

// 飞书消息的 chat_type 不区分内部群和外部群。群详情里缺失 external 不能当成 false。
func (n *feishuNotifier) intakeChat(ctx context.Context, chat string) (intakeChat, error) {
	var info intakeChat
	if !strings.HasPrefix(chat, "oc_") || !feishu.OpenIDSafe(chat) {
		return info, errors.New("无效的飞书群号")
	}
	if err := n.tenantGet(ctx, "/open-apis/im/v1/chats/"+chat, nil, &info); err != nil {
		return info, errors.New("飞书未能核实群类型")
	}
	return info, nil
}

func (c intakeChat) internal() bool {
	return c.External != nil && !*c.External && c.TenantKey != ""
}

// 只有配置的运营群沿用原权限。私聊和其他群并发核对运营群归属组织与实时成员，
// 不拿发起群的成员身份或卡片展示缓存代替。姓名仅供运营群标明来源。
func (n *feishuNotifier) groupAccess(ctx context.Context, o *groupintake.Origin, actor, kind string) (bool, error) {
	if o == nil || o.AppID != n.AppID || o.ReviewChat() != n.receiveID || !groupPublisherAllowed(n.receiveID, actor, kind) {
		return false, nil
	}
	if o.Direct && (!o.CrossChat() || actor != o.Sender) {
		return false, nil
	}
	var (
		from, ops       intakeChat
		fromErr, opsErr error
		members         []feishuChatMember
		memErr          error
		wg              sync.WaitGroup
	)
	if o.CrossChat() {
		if !o.Direct {
			wg.Add(1)
			go func() {
				defer wg.Done()
				from, fromErr = n.intakeChat(ctx, o.ChatID)
			}()
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			ops, opsErr = n.intakeChat(ctx, n.receiveID)
		}()
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		members, memErr = n.chatMembers(ctx, n.receiveID)
	}()
	wg.Wait()

	var tenant string
	if o.CrossChat() {
		if !o.Direct {
			if fromErr != nil || !from.internal() {
				return false, fromErr
			}
			o.ChatName = plaintext.TruncateRunes(strings.Join(strings.Fields(from.Name), " "), 80)
			tenant = from.TenantKey
		}
		if opsErr != nil || ops.TenantKey == "" || !o.Direct && tenant != ops.TenantKey {
			return false, opsErr
		}
		tenant = ops.TenantKey
	}
	if memErr != nil && o.CrossChat() {
		return false, errors.New("飞书未能核实运营群成员")
	}
	for _, m := range members {
		if m.ID != actor {
			continue
		}
		if o.CrossChat() && m.TenantKey != tenant {
			return false, nil
		}
		name := plaintext.TruncateRunes(strings.Join(strings.Fields(m.Name), " "), 64)
		if actor == o.Sender {
			o.SenderName = name
		}
		if kind != "" {
			o.ActorName = name
		}
		return true, nil
	}
	return !o.CrossChat(), nil
}

func (n *feishuNotifier) recheckAccess(ctx context.Context, o groupintake.Origin, kind string) (bool, error) {
	actor := o.Actor
	if actor == "" {
		actor = o.Sender
	}
	if !o.CrossChat() {
		return !o.Direct && groupPublisherAllowed(o.ChatID, actor, kind), nil
	}
	return n.groupAccess(ctx, &o, actor, kind)
}

// 两条线在实际写入前复核。不要在任务库写锁里读飞书。
func (s opsChatCards) verifyGroupRelease(ctx context.Context, o *groupintake.Origin, kind string) bool {
	if o == nil || o.ReviewChat() != s.chat || s.notifier == nil {
		return false
	}
	n, err := s.notifier()
	if err != nil || n.AppID != o.AppID {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	ok, err := n.recheckAccess(ctx, *o, kind)
	return err == nil && ok
}

// 只有核对过的指令才写入收件记录。抓稿、写稿和回卡都在回调之外。
func (g *groupPublisher) receive(ctx context.Context, event *larkim.P2MessageReceiveV1) error {
	chat := groupintake.EventChat(event)
	if publishWorkersPaused() || !groupintake.Candidate(event, g.bot.AppID, chat) {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var botID string
	if len(event.Event.Message.Mentions) != 0 {
		var err error
		botID, err = g.bot.BotOpenID(ctx)
		if err != nil {
			return errors.New("无法核实被点名的机器人")
		}
	}
	r, ok := groupintake.Parse(event, g.bot.AppID, chat, botID, pipelineNow(g.p))
	if !ok {
		return nil
	}
	if chat != g.bot.receiveID {
		r.OpsChatID = g.bot.receiveID
	}
	if allowed, err := g.bot.groupAccess(ctx, &r.Origin, r.Sender, r.Kind); err != nil || !allowed {
		return err
	}
	if r.URL, ok = groupArticleURL(r.URL); !ok && r.Problem == "" {
		r.Problem = "目前只支持微信公众号文章，请复制完整的原文链接。"
	}
	if r.Problem != "" {
		r.URL, r.Kind, r.Actor = "", "", ""
	}
	accepted, err := g.inbox.Accept(r)
	if err != nil {
		return errors.New("未能保存群发稿指令")
	}
	if accepted {
		g.start(r, false)
	}
	return nil
}

func (p *publishPipeline) groupChoiceAllowed(ev cardEvent, target cardTarget) bool {
	if p.group == nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2200*time.Millisecond)
	defer cancel()
	ok, err := p.group.bot.groupAccess(ctx, target.origin, ev.actor, target.line)
	return err == nil && ok
}

func (p *publishPipeline) groupDirectCardAllowed(ev cardEvent, o *groupintake.Origin, kind string) bool {
	if p == nil || p.group == nil || o == nil || !o.Direct || ev.actor != o.Sender || ev.chat != o.ChatID {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2200*time.Millisecond)
	defer cancel()
	origin := *o
	ok, err := p.group.bot.groupAccess(ctx, &origin, ev.actor, kind)
	return err == nil && ok
}

func (p *publishPipeline) chooseGroupPublication(ev cardEvent, may cardPermission) (reviewCardOutcome, bool) {
	var v struct {
		Message string `json:"message"`
		Kind    string `json:"kind"`
	}
	if p.group == nil || may == nil || json.Unmarshal(ev.value, &v) != nil {
		return reviewCardOutcome{toastType: "error", toastContent: "无法识别发稿卡片"}, true
	}
	origin, found, err := p.group.inbox.ChoiceOrigin(v.Message, ev.messageID, ev.chat, ev.actor)
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: "无法读取发稿记录，请重试"}, true
	}
	if !found || !may(ev, cardTarget{line: v.Kind, origin: &origin}) {
		return reviewCardOutcome{toastType: "error", toastContent: "请有发布权限的同事在原会话的有效卡片上操作"}, true
	}
	r, ok, err := p.group.inbox.Choose(v.Message, ev.messageID, ev.chat, ev.actor, origin.ActorName, v.Kind, pipelineNow(p))
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: "未能保存选择，请重试"}, true
	}
	if !ok {
		return reviewCardOutcome{toastType: "info", toastContent: "这张卡已经处理或已过期"}, true
	}
	p.group.start(r, false)
	return reviewCardOutcome{
		toastType:    "info",
		toastContent: "已收到，正在处理",
		card:         groupintake.InitialProgress(v.Kind, r.URL, p.cachedGroupCardIcons()),
		inPlace:      true,
	}, true
}

func (g *groupPublisher) recover() {
	work, err := g.inbox.Pending()
	if err != nil {
		log.Printf("publish: 读取群发稿记录失败：%v", err)
		return
	}
	for _, w := range work {
		if w.Reply != nil {
			g.sendReply(w.Request, *w.Reply)
		} else {
			g.start(w.Request, true)
		}
	}
}

func (g *groupPublisher) start(r groupintake.Request, recovering bool) {
	g.p.spawn(func() {
		if err := g.handle(r, recovering); err != nil {
			log.Printf("publish: 群发稿处理未完成：%v", err)
		}
	})
}

func (g *groupPublisher) active(r groupintake.Request) bool {
	return !publishWorkersPaused() && r.AppID == g.bot.AppID && r.ReviewChat() == g.bot.receiveID && r.ReviewChat() == foodTalksAutoOpsChatID()
}

func (g *groupPublisher) handle(r groupintake.Request, recovering bool) error {
	if !g.active(r) {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if recovering {
		if ok, err := g.bot.recheckAccess(ctx, r.Origin, r.Kind); err != nil {
			return err
		} else if !ok {
			return g.inbox.Complete(r, "")
		}
	}
	icons := g.p.groupCardIcons(ctx)
	var card map[string]any
	choosing := false
	switch {
	case r.Problem != "":
		card = groupintake.Notice("没有提交", r.Problem, "", icons)
	case !withinAutoPublishAge(r.SentAt, pipelineNow(g.p)):
		card = groupintake.Notice("指令已过期", "需要发布时请重新发送链接。", "", icons)
	case r.Kind == "":
		choosing = true
		card = groupintake.Choice(r, icons)
	default:
		// 选择卡和结果卡必须由同一个应用维护。
		app, err := g.p.opsChatCards(r.ReviewChat()).appID()
		if err != nil || app != g.bot.AppID {
			card = groupintake.Notice("没有提交", "运营群审核应用和收稿机器人不一致，请联系管理员。", "", icons)
		} else if r.Kind == groupintake.Flash || r.Kind == groupintake.Reprint {
			// 带类型直接交稿时，立即引用原消息回一张第 1 步实时进度卡，后续阶段与终态均原位更新。
			if r.ChoiceCard == "" {
				if msgID, sendErr := g.bot.replyToGroup(ctx, r.Origin, "", groupintake.InitialProgress(r.Kind, r.URL, icons)); sendErr == nil && msgID != "" {
					if updated, ok, setErr := g.inbox.SetProgressCard(r.MessageID, msgID); setErr == nil && ok {
						r = updated
					} else {
						r.ChoiceCard = msgID
					}
				}
			}
			if r.Kind == groupintake.Flash {
				card = g.p.submitGroupFlash(ctx, r)
			} else {
				card = g.p.submitGroupReprint(ctx, r)
			}
		} else {
			return errors.New("未识别群发稿类型")
		}
	}
	if card == nil {
		return g.inbox.Complete(r, "")
	}
	return g.deliver(r, groupintake.Reply{Card: card, Choosing: choosing})
}

func (g *groupPublisher) sendReply(r groupintake.Request, reply groupintake.Reply) {
	g.p.spawn(func() {
		if err := g.deliver(r, reply); err != nil {
			log.Printf("publish: 群发稿回卡未完成：%v", err)
		}
	})
}

// 私聊只回原发件人。跨群发出前复核群类型，防止处理期间群转为外部群。
func (n *feishuNotifier) replyToGroup(ctx context.Context, o groupintake.Origin, id string, card map[string]any) (string, error) {
	if n.AppID != o.AppID || n.receiveID != o.ReviewChat() || o.ReviewChat() != foodTalksAutoOpsChatID() {
		return "", errors.New("收稿应用或运营群已变更")
	}
	if o.Direct {
		if !o.CrossChat() || !strings.HasPrefix(o.Sender, "ou_") || !feishu.OpenIDSafe(o.Sender) {
			return "", errors.New("无法确认私聊收件人")
		}
	} else if o.CrossChat() {
		if from, err := n.intakeChat(ctx, o.ChatID); err != nil || !from.internal() {
			return "", err
		}
	}
	if id == "" {
		id = o.ChoiceCard
	}
	if id != "" {
		return id, n.updateCard(ctx, id, card)
	}
	target := *n
	target.receiveID = o.ChatID
	if o.Direct {
		target.receiveID, target.receiveType = o.Sender, feishuReceiveIDTypeOpen
	}
	return target.replyCardWithUUID(ctx, o.MessageID, card, o.UUID())
}

func (g *groupPublisher) deliver(r groupintake.Request, reply groupintake.Reply) error {
	if !g.active(r) {
		return nil
	}
	if reply.Choosing && !withinAutoPublishAge(r.SentAt, pipelineNow(g.p)) {
		return g.inbox.Complete(r, "")
	}
	reply.Attempts++
	if ok, err := g.inbox.BeginReply(r, reply); err != nil || !ok {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	msg, err := g.bot.replyToGroup(ctx, r.Origin, "", reply.Card)
	if err != nil {
		if cardDeliveryState(err, reply.Attempts) == publishNotificationStatePending && g.p.retryNotification != nil {
			g.p.retryNotification(publishNotificationRetryDelay(reply.Attempts), func() { g.sendReply(r, reply) })
			return nil
		}
		return errors.Join(err, g.inbox.Complete(r, ""))
	}
	if !reply.Choosing {
		msg = ""
	}
	return g.inbox.Complete(r, msg)
}
