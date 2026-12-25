package main

// feishu_card_callback.go — 飞书卡片回调端点（施工图 M4）：POST /api/feishu/card-callback。
//
// FEISHU_CALLBACK_MODE 明确选择 Webhook（本文件端点）或长连接 WebSocket
//（feishu_ws.go）；两个传输入口不再同时开放。两种模式都解成 cardEvent
// 交给同一个 cardClick（feishu_card_event.go），文章审核卡的业务段是本文件的 articleCardAction。
//
// 安全模型（与其他 /api/publish/* 端点不同，本端点由飞书开放平台服务器调用，
// **不能**依赖后台登录角色门）：
//  1. verification token 校验：env FEISHU_VERIFICATION_TOKEN 与请求携带的 token 比对，
//     不匹配或未配置一律 401；challenge 同样 fail-closed，须先配置 token 再验证 URL。
//     （长连接模式无此项：SDK 建连时内置鉴权。）
//  2. 审核人权限：operator.open_id 命中 FEISHU_REVIEWER_OPEN_IDS 时不检查群；否则只有
//     启用群成员模式且 chat_id 匹配当前配置审核群（环境变量或投递设置）才放行，其他群拒绝。
//  3. 业务态校验：审核动作走与 HTTP review 端点同一个 review 核心（publishPipeline.review），
//     仅 awaiting_review 可操作、approve 仍是翻公开的唯一路径——按钮不是新的权限入口。
//
// 协议（cardkit 规范 04）：
//   - url_verification（配置回调地址时的 challenge 握手）→ 原样回 {"challenge": ...}
//   - card.action.trigger → 3 秒内只回 {toast}；整张日批次卡由后台原位更新，
//     避免连点时在回调里读整库超时（飞书 108002）。审核人取 operator.open_id。
//   - 业务性失败（任务不存在 / 已被处理）回 200 + toast，不回非 2xx——否则飞书会重试
//     轰炸端点；只有鉴权失败才 401。

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	feishuCallbackModeWebSocket = "websocket"
	feishuCallbackModeWebhook   = "webhook"
)

// 飞书 card.action.trigger 限 3 秒回包，超时即 108002。
// 2.5 秒仍未做完就先回 toast，审核 CAS 继续在后台跑。测试可缩短。
var feishuCardActionSLA = 2500 * time.Millisecond

// configuredFeishuCallbackMode 强制两种传输层互斥。未配置或配置非法时采用更安全的
// websocket 行为（公网 Webhook 返回 404），同时由 readiness 标记为未显式配置。
func configuredFeishuCallbackMode() (mode string, explicit bool) {
	switch feishuCallbackModeSetting() {
	case feishuCallbackModeWebSocket:
		return feishuCallbackModeWebSocket, true
	case feishuCallbackModeWebhook:
		return feishuCallbackModeWebhook, true
	default:
		return feishuCallbackModeWebSocket, false
	}
}

// feishuCardCallbackPayload 回调请求的联合形态：url_verification 的字段在顶层，
// card.action.trigger（事件 v2）的 verification token 在 header.token。
type feishuCardCallbackPayload struct {
	Type      string `json:"type"`
	Challenge string `json:"challenge"`
	Token     string `json:"token"`
	Header    struct {
		EventID    string `json:"event_id"`
		EventType  string `json:"event_type"`
		Token      string `json:"token"`
		CreateTime string `json:"create_time"`
	} `json:"header"`
	Event struct {
		// Token 这一次回调的凭证（c- 开头），站点反馈在缺事件编号时拿它的哈希去重；和上面校验来源的 token 不是一回事。
		Token    string `json:"token"`
		Operator struct {
			OpenID string `json:"open_id"`
		} `json:"operator"`
		Action struct {
			Name      string          `json:"name"`
			Value     json.RawMessage `json:"value"`
			FormValue map[string]any  `json:"form_value"`
		} `json:"action"`
		Context struct {
			OpenChatID    string `json:"open_chat_id"`
			OpenMessageID string `json:"open_message_id"`
		} `json:"context"`
	} `json:"event"`
}

func registerFeishuCardCallbackRoute(mux *http.ServeMux, p *publishPipeline) {
	mux.HandleFunc("POST /api/feishu/card-callback", func(w http.ResponseWriter, r *http.Request) {
		var payload feishuCardCallbackPayload
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&payload); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		token := payload.Token
		if token == "" {
			token = payload.Header.Token
		}
		if !feishuCallbackTokenOK(token) {
			writeError(w, http.StatusUnauthorized, "verification token 不匹配")
			return
		}
		// challenge 握手：开放平台配置回调地址时的 URL 校验，原样回 challenge。
		if payload.Type == "url_verification" {
			writeJSON(w, http.StatusOK, map[string]string{"challenge": payload.Challenge})
			return
		}
		if payload.Header.EventType != "card.action.trigger" {
			// 未订阅关注的事件类型：回 200 空体让飞书别重试，不做任何业务动作。
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		}
		writeJSON(w, http.StatusOK, p.handleReviewCardAction(r, payload))
	})
}

// registerConfiguredFeishuCallbackRoute 只在显式 webhook 模式下开放公网审核端点。
// websocket（以及缺失/非法配置）模式仍注册精确 404，避免 POST 落入静态站兜底。
func registerConfiguredFeishuCallbackRoute(mux *http.ServeMux, p *publishPipeline) (string, bool) {
	mode, explicit := configuredFeishuCallbackMode()
	if mode == feishuCallbackModeWebhook && explicit {
		registerFeishuCardCallbackRoute(mux, p)
		return mode, explicit
	}
	mux.HandleFunc("POST /api/feishu/card-callback", func(w http.ResponseWriter, r *http.Request) {
		http.NotFound(w, r)
	})
	return mode, explicit
}

// feishuCallbackTokenOK verification token 校验。配置缺失同样拒绝（fail-closed）；
// challenge 首次配置也必须先把 token 写入环境，不能用「配置窗口」换裸奔审核入口。
func feishuCallbackTokenOK(got string) bool {
	return constantTimeCredentialMatch(strings.TrimSpace(got), feishuVerificationToken())
}

// feishuReviewerAllowed 是 Webhook / WebSocket 共用的审核 RBAC。白名单以逗号、分号或
// 空白分隔；未配置、全部非法或 operator 不在清单内均 fail closed。
func feishuReviewerAllowed(operatorOpenID string) bool {
	operatorOpenID = strings.TrimSpace(operatorOpenID)
	if !feishu.OpenIDSafe(operatorOpenID) {
		return false
	}
	for _, candidate := range feishuReviewerOpenIDs() {
		if len(candidate) == len(operatorOpenID) && subtle.ConstantTimeCompare([]byte(candidate), []byte(operatorOpenID)) == 1 {
			return true
		}
	}
	return false
}

func feishuReviewerAllowlistConfigured() bool { return len(feishuReviewerOpenIDs()) > 0 }

// feishuReviewerOpenIDs 审核人白名单。
func feishuReviewerOpenIDs() []string { return feishu.ParseOpenIDList(feishuReviewerOpenIDsSetting()) }

// reviewChatAllowed 判定卡片动作发生的群是否是配置过的审核群：FEISHU_REVIEW_CHAT_ID、
// 规则后台投递设置里的任一群，或网站自动运营群（转载和快讯发那里）。只有这些群里才会出现审核卡；
// 卡片被转发到其他会话后群 id 不同，一律拒绝。
func (p *publishPipeline) reviewChatAllowed(chatID string) bool {
	chatID = strings.TrimSpace(chatID)
	if chatID == "" {
		return false
	}
	if envChat := feishuReviewChatID(); envChat != "" && envChat == chatID {
		return true
	}
	if autoOps := foodTalksAutoOpsChatID(); autoOps != "" && autoOps == chatID {
		return true
	}
	if p != nil && p.deliverySettings != nil {
		if settings, _, err := p.deliverySettings.resolve(); err == nil {
			for _, configured := range settings.ChatIDs {
				if strings.TrimSpace(configured) == chatID {
					return true
				}
			}
		}
	}
	return false
}

// feishuReviewActionAllowed 卡片审核动作的权限总闸：静态审核人白名单，或（群成员
// 模式开启时）动作来自配置的审核群。群成员语义依赖飞书事实：只有群成员能看到并
// 点击群消息里的按钮，事件 context.open_chat_id 由飞书服务端注入、不可由客户端伪造。
func (p *publishPipeline) feishuReviewActionAllowed(operatorOpenID, actionChatID string) bool {
	if feishuReviewerAllowed(operatorOpenID) {
		return true
	}
	if !feishuReviewerChatModeEnabled() {
		return false
	}
	// 群成员模式仍要求 operator open_id 形态合法：审核留痕（reviewed_by）必须可信。
	if !feishu.OpenIDSafe(strings.TrimSpace(operatorOpenID)) {
		return false
	}
	return p.reviewChatAllowed(actionChatID)
}

// line 由本地任务决定。快讯和转载只信卡片原投递群，且须仍是运营群。
func opsReviewAllowed(t cardTarget, actor, chat string) bool {
	if t.site != foodTalksSiteMain && t.site != foodTalksSiteTest {
		return false
	}
	if feishuReviewerAllowed(actor) {
		return true
	}
	if !feishuReviewerChatModeEnabled() || !feishu.OpenIDSafe(actor) || chat == "" || chat != t.sentTo {
		return false
	}
	ops := foodTalksAutoOpsChatID()
	if t.line == opsFlash || t.line == opsReprint {
		return chat == ops
	}
	return t.site == foodTalksSiteTest && (ops == "" || chat == ops)
}

func retiredOpsOutcome() reviewCardOutcome {
	return reviewCardOutcome{toastType: "info", toastContent: retiredOpsMessage}
}

// cardTarget 文章审核卡按钮点的这一篇（权限按它判，见 articleCardAllowed）。
func (j publishJob) cardTarget() cardTarget {
	t := cardTarget{site: j.FoodTalksSite, opsChat: j.reviewedInOpsChat()}
	if reprintOpsLine.owns(j) {
		t.line = opsReprint
	}
	if len(j.ReviewDeliveryChatIDs) == 1 {
		t.sentTo = j.ReviewDeliveryChatIDs[0]
	}
	return t
}

// feishuReviewerAuthConfigured readiness 口径：白名单与群成员模式二者有其一即算
// 配置完备；群成员模式必须同时有明确的审核群配置，否则等于没有任何权限来源。
func feishuReviewerAuthConfigured() bool {
	if feishuReviewerAllowlistConfigured() {
		return true
	}
	return feishuReviewerChatModeEnabled() && feishuReviewChatID() != ""
}

// handleReviewCardAction Webhook 模式薄壳：事件 → cardClick → 3 秒内回 {toast}（一张卡一篇的连新卡一起回）。
func (p *publishPipeline) handleReviewCardAction(r *http.Request, payload feishuCardCallbackPayload) map[string]any {
	out, _ := p.cardClick(r.Context(), cardEventFromWebhook(payload))
	return feishuCardToast(out.toastType, out.toastContent, out.replyCard())
}

// reviewCardOutcome 卡片按钮业务处理结果——Webhook 与长连接两模式共用的中立形态，
// 由各自的薄壳包装成协议响应（Webhook: {toast,card} JSON；长连接: SDK CardActionTriggerResponse）。
type reviewCardOutcome struct {
	toastType    string // success / info / error
	toastContent string
	card         map[string]any // 非 nil 时以 raw 形态刷新当前卡片（update_multi 群内同步）
	// inPlace 快讯卡、投稿卡一张卡一篇：card 就是被点的这张卡的新样子，随回调回给飞书（拒绝换成写原因的框、
	// 取消换回来都靠它，2026-12-01 投稿卡点拒绝只弹提示不出框）。文章日批次卡一张卡好几篇，不回，由后台原位更新。
	inPlace bool
}

// replyCard 随回调回给飞书的卡；不是一张卡一篇的不回。
func (o reviewCardOutcome) replyCard() map[string]any {
	if !o.inPlace {
		return nil
	}
	return o.card
}

type reviewCardActionValue struct {
	Reason string `json:"-"`
	Note   string `json:"-"`
	Action string `json:"action"`
	JobID  any    `json:"job_id"`
	// Account 外发按钮推哪个号（多维表格「平台账号」的 record_id），服务端只在这篇能发的号里认；
	// Slot 是 2026-10-24 前的卡按位置认号，位置会随表里加号、停号错开，一律请人用最新卡片。
	Account             string `json:"account"`
	Slot                any    `json:"slot"`
	ReviewVersion       string `json:"review_version"`
	LifecycleVersion    string `json:"lifecycle_version"`
	DistributionVersion string `json:"distribution_version"`
	UpdateLatestVersion string `json:"update_latest_version"`

	approveNote        string
	hasRejectNoteField bool
	event              cardEvent
}

// articleCardAction 文章审核卡按钮：解析 value（action + job_id，兼容数字/字符串）→ 读取最新任务状态 →
// 业务态校验 → review 核心 → 发布中/终态卡。审核语义与权限红线只在 publishPipeline.reviewWithRiskVersion
// 定义一次，此处不复制。ev.form 是表单提交按钮带上来的字段（外发改稿、原因），其余按钮为 nil。
func (p *publishPipeline) articleCardAction(ctx context.Context, ev cardEvent, may cardPermission) (out reviewCardOutcome) {
	operatorOpenID, formValue := ev.actor, ev.form
	value, jobID, parseErr := parseReviewCardActionValue(ev.value)
	if parseErr != nil {
		if value.Action == "recheck_reprint" {
			return reviewCardOutcome{toastType: "info", toastContent: "这个功能已取消"}
		}
		return reviewCardOutcome{toastType: "error", toastContent: parseErr.Error()}
	}
	job, err := p.store.ByID(jobID)
	if err == nil && job.retiredOps() {
		return retiredOpsOutcome()
	}
	directMatch := err == nil && reprintOpsLine.owns(job) && job.directCardMatches(ev)
	if directMatch {
		if !p.groupDirectCardAllowed(ev, job.Group, opsReprint) {
			return reviewCardOutcome{toastType: "error", toastContent: "仅运营群内有发布权限的同事可操作"}
		}
	} else {
		if !p.feishuReviewActionAllowed(operatorOpenID, ev.chat) {
			return reviewCardOutcome{toastType: "error", toastContent: "你没有发布操作权限：请在审核群内操作卡片，或联系管理员配置审核人白名单"}
		}
		if err != nil {
			return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
		}
		if !job.reviewCardMatches(ev, job.ReviewCardMsgID) || !may(ev, job.cardTarget()) {
			return reviewCardOutcome{toastType: "error", toastContent: "这篇稿的站点不在你的审核权限内"}
		}
	}
	if reprintOpsLine.owns(job) {
		defer func() {
			if out.card == nil {
				return
			}
			out.inPlace = true
			if latest, err := p.store.ByID(job.ID); err == nil {
				state := latest.reprintCardState()
				if directMatch {
					out.card = p.reprintDirectCard(latest, state, p.cachedGroupCardIcons())
					if latest.Stage == publishStagePublicizing {
						p.scheduleReviewBatchCardRefresh(latest.ID)
					}
				} else {
					out.card = p.reprintCard(latest, state)
				}
			}
		}()
	} else {
		defer func() {
			if out.card != nil {
				p.scheduleReviewBatchCardRefresh(jobID)
			}
		}()
	}
	value.event = ev
	value.Reason, _ = feishuFormText(formValue, opsReasonField(job.ID))
	value.Note, _ = feishuFormText(formValue, reprintNoteField(job.ID))
	_, value.hasRejectNoteField = formValue[reprintNoteField(job.ID)]
	value.approveNote, _ = feishuFormText(formValue, reprintApproveNoteField(job.ID))
	switch value.Action {
	case opsRejectOpen, opsRejectCancel, opsRetry:
		if !reprintOpsLine.owns(job) || value.ReviewVersion == "" || publishReviewCardVersion(job) == "" || !reviewCardVersionMatches(value.ReviewVersion, job) {
			return reviewCardOutcome{toastType: "error", toastContent: "请在最新的转载卡上操作"}
		}
		if value.Action == opsRetry {
			if !reprintCardRetryable(job) {
				return reviewCardOutcome{toastType: "error", toastContent: "这篇稿当前不能重试"}
			}
			retried, err := p.retryVersion(job.ID, value.ReviewVersion)
			if err != nil {
				return reviewCardOutcome{toastType: "error", toastContent: "暂时不能重试，请核对最新状态"}
			}
			return reviewCardOutcome{toastType: "success", toastContent: "正在重试", card: buildReviewCardForCurrentState(retried)}
		}
		if job.Stage != publishStageAwaitingReview {
			return reviewCardOutcome{toastType: "error", toastContent: "这篇稿已不在待审状态"}
		}
		msg := "已返回待审"
		if value.Action == opsRejectOpen {
			msg = "请填写不发原因"
		}
		return reviewCardOutcome{toastType: "info", toastContent: msg, card: buildReviewCardForCurrentState(job)}
	case feishuCardActionUpdateLatest:
		return p.handleUpdateLatestCardAction(job, operatorOpenID, value.UpdateLatestVersion)
	case feishuCardActionDistributeExternal:
		return p.handleExternalDistributionCardAction(job, operatorOpenID, value)
	case feishuCardActionDistributeFix:
		return p.handleExternalDistributionFixAction(job, operatorOpenID, value, formValue)
	case feishuCardActionUnpublish, feishuCardActionRepublish:
		return p.handleLifecycleCardAction(job, operatorOpenID, value.Action, value.LifecycleVersion, value.Reason)
	default:
		return p.handleReviewDecisionCardAction(ctx, job, operatorOpenID, value)
	}
}

func parseReviewCardActionValue(rawValue json.RawMessage) (reviewCardActionValue, int64, error) {
	var value reviewCardActionValue
	if len(rawValue) > 0 {
		if err := json.Unmarshal(rawValue, &value); err != nil {
			return value, 0, errors.New("按钮数据无法解析")
		}
	}
	jobID := coerceFeishuJobID(value.JobID)
	if jobID <= 0 {
		return value, 0, errors.New("按钮数据不完整，无法定位发布任务")
	}
	// 认得是哪篇、按钮却已经换掉了（2026-11-30 换成「更新到最新」之前的旧按钮）：旧卡。
	if !reviewCardActionSupported(value.Action) {
		return value, 0, errors.New("卡片已过期，请使用最新卡片")
	}
	return value, jobID, nil
}

func reviewCardActionSupported(action string) bool {
	switch action {
	case opsRejectOpen, opsRejectCancel, opsRetry, feishuCardActionApprove, feishuCardActionForceApprove, feishuCardActionReject,
		feishuCardActionUnpublish, feishuCardActionRepublish,
		feishuCardActionDistributeExternal, feishuCardActionDistributeFix, feishuCardActionUpdateLatest:
		return true
	default:
		return false
	}
}

func (p *publishPipeline) handleLifecycleCardAction(job publishJob, actor, action, version, reason string) reviewCardOutcome {
	if outcome, handled := lifecycleCardStateOutcome(action, job); handled {
		return outcome
	}
	if !lifecycleVersionMatches(version, job) {
		return lifecycleCardStaleOutcome(action, job)
	}
	var next publishJob
	var err error
	if action == feishuCardActionUnpublish {
		next, err = p.requestUnpublish(job.ID, actor, version, reason)
	} else {
		next, err = p.requestRepublish(job.ID, actor, version)
	}
	if err != nil {
		if latest, loadErr := p.store.ByID(job.ID); loadErr == nil {
			if outcome, handled := lifecycleCardStateOutcome(action, latest); handled {
				return outcome
			}
		}
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	return reviewCardOutcome{
		toastType: "success",
		toastContent: map[string]string{
			feishuCardActionUnpublish: "已受理下线请求",
			feishuCardActionRepublish: "已受理重新发布请求",
		}[action],
		card: buildReviewLifecycleProgressCard(next, action),
	}
}

func reviewCardVersionMatches(expected string, job publishJob) bool {
	want := publishReviewCardVersion(job)
	return want == "" || feishucard.TokenMatches(expected, want)
}

func (p *publishPipeline) handleReviewDecisionCardAction(ctx context.Context, job publishJob, actor string, value reviewCardActionValue) reviewCardOutcome {
	// 防重复点击：任务已进终态 → 提示已被处理，并把卡片刷成当前终态（update_multi
	// 让群里其他人手里的旧「待审核」卡也一起变终态）。
	if job.terminal() {
		return reviewCardOutcome{toastType: "info", toastContent: "该任务已被处理", card: buildReviewDoneCard(job)}
	}
	if !reviewCardVersionMatches(value.ReviewVersion, job) {
		return reviewCardOutcome{toastType: "error", toastContent: "审核卡已过期，请使用最新一张包含风险结论的卡片"}
	}
	if job.Stage != publishStageAwaitingReview {
		// 非终态也非待审（failed / publicizing 半途）：不动卡片，指路管理后台。
		return reviewCardOutcome{toastType: "info", toastContent: fmt.Sprintf("任务当前阶段（%s）无法在卡片上操作，请到管理后台处理", job.Stage)}
	}
	var approveNote, feedbackErr string
	var feedbackSaved bool
	isApprove := value.Action == feishuCardActionApprove || value.Action == feishuCardActionForceApprove
	if isApprove && reprintOpsLine.owns(job) && value.approveNote != "" {
		cleaned, why := sanitizeSiteFeedbackNote(value.approveNote, "发布理由")
		if why != "" {
			return reviewCardOutcome{toastType: "error", toastContent: why}
		}
		approveNote = cleaned
		if approveNote != "" && !publishWorkersPaused() && p.reprintApprovePrecheck(job, value.Action, actor, value.ReviewVersion) {
			feedbackSaved, feedbackErr = p.sendReprintApproveFeedback(ctx, job, value.event, value.ReviewVersion, approveNote)
		}
	}
	notes := reviewNotes{approval: approveNote, refusal: reviewRefusal{value.Reason, value.Note}}
	// 审核人身份唯一可信来源是 operator.open_id（cardkit 规范 04），不信 value 自带字段。
	reviewed, err := p.reviewWithRiskVersion(ctx, job.ID, value.Action, actor, value.ReviewVersion, notes)
	if err == errReprintNote {
		if value.hasRejectNoteField {
			// 新卡表单已常显，不刷新卡片以免清空编辑刚输入的不发原因。
			return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
		}
		return reviewCardOutcome{toastType: "error", toastContent: err.Error(), card: p.reprintCard(job, opsAwaiting)}
	}
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	if toast, approved := map[string]string{
		feishuCardActionApprove:      "已受理，正在发布",
		feishuCardActionForceApprove: "已受理，正在强制发布",
	}[value.Action]; approved {
		if approveNote != "" {
			if feedbackSaved {
				toast += "，发布理由已保存"
			} else {
				toast += "，发布理由已记录，选稿反馈未送达"
				if feedbackErr != "" {
					toast += "（" + feedbackErr + "）"
				}
			}
		}
		return reviewCardOutcome{toastType: "success", toastContent: toast, card: buildReviewPublishingCard(reviewed)}
	}
	return reviewCardOutcome{toastType: "success", toastContent: reviewed.flow().rejectedToast(), card: buildReviewDoneCard(reviewed)}
}

// reprintApprovePrecheck 在写入发布理由反馈前复核全部通过门禁，防止失效/无资格点击误发正面选稿反馈。
func (p *publishPipeline) reprintApprovePrecheck(job publishJob, action, actor, version string) bool {
	force := action == feishuCardActionForceApprove
	riskAllows := riskcheck.AllowsManualApprove(job.RiskLevel) || (force && (job.RiskLevel == riskcheck.LevelBlock || job.ReprintPolicyBlock != "" || job.MachineReview == reviewBlock))
	if !force && job.ReprintPolicyBlock != "" {
		return false
	}
	return !job.retiredOps() &&
		job.Stage == publishStageAwaitingReview &&
		(job.FoodTalksNewsID > 0 || job.ReprintNews != nil) &&
		publishStagingTargetMismatch(job) == nil &&
		riskAllows &&
		publishReviewCardVersion(job) != "" &&
		publishContentVersionReadyForReview(job) &&
		job.flow().mayReview(p, job, actor, version)
}

// lifecycleCardStateOutcome 在卡片回调调用外部 FoodTalks 之前读取的本地持久状态。
// 本地状态是发布意图、worker 和 outbox 的共同真相源：卡片回调不能在 3 秒响应窗口内
// 依赖一个慢的外部查询，更不能在已经进入外部调用窗口后盲目重试。返回 handled=true
// 表示当前动作已经被处理、正在处理，或必须人工对账，调用方不得再发 PUT。
func lifecycleCardStateOutcome(action string, job publishJob) (reviewCardOutcome, bool) {
	progress := func(progressAction, toast string) (reviewCardOutcome, bool) {
		return reviewCardOutcome{
			toastType:    "info",
			toastContent: toast,
			card:         buildReviewLifecycleProgressCard(job, progressAction),
		}, true
	}
	issue := func(toast string) (reviewCardOutcome, bool) {
		return reviewCardOutcome{
			toastType:    "error",
			toastContent: toast,
			card:         buildReviewIssueCard(job, true),
		}, true
	}

	switch action {
	case feishuCardActionUnpublish:
		switch job.Stage {
		case publishStageOffline:
			return reviewCardOutcome{
				toastType:    "info",
				toastContent: "文章已下线，无需重复操作",
				card:         buildReviewDoneCard(job),
			}, true
		case publishStageUnpublishing, publishStageUnpublishingUpdating:
			return progress(feishuCardActionUnpublish, "文章正在下线处理中，请稍候")
		case publishStageUnpublishReconciliationRequired:
			return issue("下线结果待人工核对，请先到管理后台确认文章状态")
		case publishStageRepublishing, publishStageRepublishingUpdating:
			return progress(feishuCardActionRepublish, "文章正在重新发布，暂时不能下线")
		case publishStageRepublishReconciliationRequired:
			return issue("重新发布结果待人工核对，暂时不能下线")
		}
	case feishuCardActionRepublish:
		switch job.Stage {
		case publishStagePublished:
			return reviewCardOutcome{
				toastType:    "info",
				toastContent: "文章已重新发布，无需重复操作",
				card:         buildReviewDoneCard(job),
			}, true
		case publishStageRepublishing, publishStageRepublishingUpdating:
			return progress(feishuCardActionRepublish, "文章正在重新发布处理中，请稍候")
		case publishStageRepublishReconciliationRequired:
			return issue("重新发布结果待人工核对，请先到管理后台确认文章状态")
		case publishStageUnpublishing, publishStageUnpublishingUpdating:
			return progress(feishuCardActionUnpublish, "文章正在下线，暂时不能重新发布")
		case publishStageUnpublishReconciliationRequired:
			return issue("下线结果待人工核对，暂时不能重新发布")
		}
	}
	return reviewCardOutcome{}, false
}

// lifecycleCardStaleOutcome 处理仍处于可操作状态、但按钮版本已落后的情况。
// 给出最新终态卡而不是只吐错误 toast，用户可以直接看到新的窗口/按钮状态。
func lifecycleCardStaleOutcome(action string, job publishJob) reviewCardOutcome {
	if outcome, handled := lifecycleCardStateOutcome(action, job); handled {
		return outcome
	}
	outcome := reviewCardOutcome{
		toastType:    "error",
		toastContent: "生命周期卡片已过期，请使用最新一张卡片",
	}
	if job.Stage == publishStagePublished || job.Stage == publishStageOffline {
		outcome.toastType = "info"
		outcome.toastContent = "文章状态已更新，请使用最新卡片上的操作"
		outcome.card = buildReviewDoneCard(job)
	}
	return outcome
}

// publishReviewCardVersion 将风险结论、内容哈希和冻结版本绑定到卡片按钮：补检、
// 重评或高权威正文晚到都会使旧卡失效，避免审核人批准已过期内容。
// HTTP admin 审核不使用卡片版本。
func publishReviewCardVersion(job publishJob) string {
	if !riskcheck.LevelKnown(job.RiskLevel) {
		return ""
	}
	// 上线前已经发出的待审卡仍携带 risk-v2。完全没有内容版本元数据的存量任务
	// 保持旧摘要算法，避免部署后所有旧卡无替代卡可点；任何新任务或正文变更都走 v3。
	if job.ContentVersion == 0 && job.ContentFrozenVersion == 0 && job.ContentHash == "" {
		payload, _ := json.Marshal(struct {
			Level string           `json:"level"`
			Items []riskcheck.Item `json:"items"`
			Notes string           `json:"notes"`
		}{Level: job.RiskLevel, Items: job.RiskItems, Notes: job.RiskNotes})
		digest := sha256.Sum256(payload)
		return fmt.Sprintf("risk-v2:%d:%x", job.ID, digest[:8])
	}
	payload, _ := json.Marshal(struct {
		Level         string           `json:"level"`
		Items         []riskcheck.Item `json:"items"`
		Notes         string           `json:"notes"`
		ContentHash   string           `json:"content_hash"`
		Content       int64            `json:"content_version"`
		FrozenContent int64            `json:"frozen_content_version"`
	}{
		Level: job.RiskLevel, Items: job.RiskItems, Notes: job.RiskNotes,
		ContentHash: job.ContentHash, Content: job.ContentVersion,
		FrozenContent: job.ContentFrozenVersion,
	})
	if job.ReprintNews != nil {
		frozen, _ := json.Marshal(job.ReprintNews)
		payload = append(payload, frozen...)
	}
	digest := sha256.Sum256(payload)
	return fmt.Sprintf("review-v3:%d:%x", job.ID, digest[:8])
}

// coerceFeishuJobID 回调 value 里的 job_id 兼容数字与字符串两种 JSON 形态。
func coerceFeishuJobID(v any) int64 {
	switch n := v.(type) {
	case float64:
		return int64(n)
	case string:
		id, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64)
		if err != nil {
			return 0
		}
		return id
	case json.Number:
		id, err := n.Int64()
		if err != nil {
			return 0
		}
		return id
	default:
		return 0
	}
}

// feishuFormText 表单字段的文本值（单选图片也是字符串；多选取第一个）。present=false 表示没有这个字段。
func feishuFormText(form map[string]any, name string) (string, bool) {
	raw, ok := form[name]
	if !ok || raw == nil {
		return "", false
	}
	switch value := raw.(type) {
	case string:
		return value, true
	case []any:
		if len(value) > 0 {
			if text, ok := value[0].(string); ok {
				return text, true
			}
		}
		return "", true
	default:
		return fmt.Sprint(value), true
	}
}

// feishuCardToast 组装 3 秒响应体：toast 必带。回调热路径不再带整张卡，
// 避免连点超时；card 参数保留给单测直接断言业务段产物。
func feishuCardToast(typ, content string, card map[string]any) map[string]any {
	resp := map[string]any{
		"toast": map[string]any{"type": typ, "content": content},
	}
	if card != nil {
		resp["card"] = map[string]any{"type": "raw", "data": card}
	}
	return resp
}
