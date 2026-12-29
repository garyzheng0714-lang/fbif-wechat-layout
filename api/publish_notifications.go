package main

// publish_notifications.go — 发布通知持久 outbox。任务状态与 notification_kind 在
// 同一次 JSON 原子写中提交；发送前 CAS claim，崩溃遗留 sending 在启动时重置，失败
// 按退避重试。语义是 at-least-once：极端「飞书成功、本地 ack 失败」可能重复，但不会漏。

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"math/big"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	publishNotificationReviewPending         = "review_pending"
	publishNotificationPublished             = "published"
	publishNotificationRejected              = "rejected"
	publishNotificationPublicizeFailed       = "publicize_failed"
	publishNotificationPublicizeUncertain    = "publicize_uncertain"
	publishNotificationOffline               = "offline"
	publishNotificationRepublished           = "republished"
	publishNotificationUnpublishFailed       = "unpublish_failed"
	publishNotificationUnpublishUncertain    = "unpublish_uncertain"
	publishNotificationRepublishFailed       = "republish_failed"
	publishNotificationRepublishUncertain    = "republish_uncertain"
	publishNotificationSourceResyncSucceeded = "source_resync_succeeded"
	publishNotificationSourceResyncFailed    = "source_resync_failed"
	publishNotificationSourceResyncUncertain = "source_resync_uncertain"

	publishNotificationStatePending    = "pending"
	publishNotificationStateSending    = "sending"
	publishNotificationStateDeadLetter = "dead_letter"
	// publishNotificationStateExpired 审核卡已过飞书 14 天可更新期限（230031）：这张卡永远改不了，
	// 不重试、不进死信、不补发新卡（旧稿补同步等后续动作的状态只在任务上）。
	publishNotificationStateExpired = "expired"

	publishNotificationMaxAttempts = 10
	publishNotificationMaxDelay    = 30 * time.Minute
)

func enqueuePublishNotification(job *publishJob, kind string) {
	if job.Flow == publishFlowManualEditor {
		return
	}
	job.NotificationSeq++
	job.NotificationKind = kind
	job.NotificationExpiredCards = nil
	job.NotificationState = publishNotificationStatePending
	job.NotificationAttempts = 0
	job.NotificationError = ""
	job.NotificationSentAt = ""
}

func cancelPublishNotification(job *publishJob) {
	job.NotificationSeq++ // 使任何在途旧发送结果无法 ack/回写当前 outbox。
	job.NotificationKind = ""
	job.NotificationExpiredCards = nil
	job.NotificationState = ""
	job.NotificationAttempts = 0
	job.NotificationError = ""
}

func (p *publishPipeline) schedulePublishNotification(jobID int64) {
	p.spawn(func() { p.dispatchPublishNotification(jobID) })
}

// scheduleReviewBatchCardRefresh 卡片按钮 3 秒响应之后，后台重画当天那张聚合卡。
// 不能放进回调热路径：会读整份任务库，连点时超过飞书时限就会弹 108002。
func (p *publishPipeline) scheduleReviewBatchCardRefresh(jobID int64) {
	if p == nil || p.spawn == nil {
		return
	}
	p.spawn(func() {
		job, err := p.store.ByID(jobID)
		if err != nil {
			log.Printf("publish: 刷新审核卡前读任务 #%d 失败：%v", jobID, err)
			return
		}
		if job.retiredOps() {
			return
		}
		if err := p.sendTerminalCardNotification(context.Background(), job, fmt.Sprintf(
			"【网站同步】任务 #%d 卡片已更新", jobID)); err != nil {
			log.Printf("publish: 后台刷新审核卡失败（任务 #%d）：%v", jobID, err)
		}
	})
}

func (p *publishPipeline) dispatchPublishNotification(jobID int64) {
	claimed, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		if current.NotificationKind == publishNotificationReviewPending && current.reviewExpired(pipelineNow(p)) {
			return false // 重启补送或重试时已超时，交给关卡流程，不能先向群里补发一张待审卡。
		}
		return current.NotificationKind != "" && current.NotificationState == publishNotificationStatePending
	}, func(j *publishJob) {
		j.NotificationState = publishNotificationStateSending
		j.NotificationAttempts++
		j.NotificationError = ""
	})
	if err != nil {
		log.Printf("publish: claim job %d notification failed: %v", jobID, err)
		return
	}
	if !swapped {
		return
	}

	ctx := context.Background()
	var expired *reprintCardExpiry
	if claimed.otherGroup() {
		ctx, expired = withReprintCardExpiry(ctx, claimed)
	}
	sendErr := p.sendPublishNotification(ctx, claimed)
	state := cardDeliveryState(sendErr, claimed.NotificationAttempts)
	recorded, changed, persistErr := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.NotificationSeq == claimed.NotificationSeq &&
			current.NotificationKind == claimed.NotificationKind &&
			current.NotificationState == publishNotificationStateSending
	}, func(j *publishJob) {
		j.NotificationState = cardDeliveryState(sendErr, j.NotificationAttempts)
		if expired != nil && len(expired.Targets) > 0 {
			j.NotificationExpiredCards = expired
		}
		j.NotificationError = ""
		switch j.NotificationState {
		case "":
			j.NotificationKind = ""
			j.NotificationSentAt = p.now().UTC().Format(time.RFC3339)
		case publishNotificationStatePending, publishNotificationStateDeadLetter:
			j.NotificationError = plaintext.TruncateRunes(strings.Join(strings.Fields(sendErr.Error()), " "), 500)
		}
	})
	switch state {
	case "":
		if persistErr != nil {
			log.Printf("publish: ack job %d notification failed（启动恢复会重发）: %v", jobID, persistErr)
		}
		if !reprintOpsLine.owns(claimed) && claimed.ProofreadReminder.State == cardThreadPending {
			// 校对提醒回复在审核卡话题下：等卡片发出才发得了。
			p.scheduleProofreadReminder(jobID)
		}
	case publishNotificationStateExpired:
		if persistErr != nil {
			log.Printf("publish: record expired review card notification for job %d failed: %v", jobID, persistErr)
		}
	default:
		if persistErr != nil {
			log.Printf("publish: persist job %d notification failure failed: %v", jobID, persistErr)
			return
		}
		if changed && recorded.NotificationState == publishNotificationStatePending && p.retryNotification != nil {
			delay := publishNotificationRetryDelay(recorded.NotificationAttempts)
			delay += randomNotificationJitter(delay / 4)
			p.retryNotification(delay, func() { p.schedulePublishNotification(jobID) })
		}
	}
}

func publishNotificationRetryDelay(attempt int) time.Duration {
	if attempt < 1 {
		attempt = 1
	}
	if attempt > publishNotificationMaxAttempts {
		attempt = publishNotificationMaxAttempts
	}
	delay := time.Duration(1<<uint(attempt)) * time.Second
	if delay > publishNotificationMaxDelay {
		return publishNotificationMaxDelay
	}
	return delay
}

// cardDeliveryState 发卡、改卡之后这条通知记成什么：成了清空；卡过了 14 天可改期限记 expired，不重试、不进死信、
// 不补发新卡（红线 34）；第 attempts 次还没成且到了上限进死信；其余等着再试。
func cardDeliveryState(err error, attempts int) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, feishu.ErrMessageExpired):
		return publishNotificationStateExpired
	case attempts >= publishNotificationMaxAttempts:
		return publishNotificationStateDeadLetter
	}
	return publishNotificationStatePending
}

func randomNotificationJitter(max time.Duration) time.Duration {
	if max <= 0 {
		return 0
	}
	n, err := rand.Int(rand.Reader, big.NewInt(int64(max)+1))
	if err != nil {
		return 0
	}
	return time.Duration(n.Int64())
}

func (p *publishPipeline) sendPublishNotification(ctx context.Context, job publishJob) error {
	switch job.NotificationKind {
	case publishNotificationReviewPending:
		return p.sendReviewPendingNotification(ctx, job)
	case publishNotificationPublished, publishNotificationRejected,
		publishNotificationOffline, publishNotificationRepublished:
		return p.sendPublishStateNotification(ctx, job)
	case publishNotificationPublicizeFailed, publishNotificationPublicizeUncertain,
		publishNotificationUnpublishFailed, publishNotificationUnpublishUncertain,
		publishNotificationRepublishFailed, publishNotificationRepublishUncertain:
		return p.sendPublishIssueNotification(ctx, job)
	case publishNotificationSourceResyncSucceeded, publishNotificationSourceResyncFailed,
		publishNotificationSourceResyncUncertain:
		return p.sendSourceResyncNotification(ctx, job)
	default:
		return fmt.Errorf("未知发布通知类型 %q", job.NotificationKind)
	}
}

func (p *publishPipeline) sendPublishStateNotification(ctx context.Context, job publishJob) error {
	switch job.NotificationKind {
	case publishNotificationPublished:
		return p.sendTerminalPublishNotification(ctx, job, fmt.Sprintf(
			"【网站同步】已发布\n标题：%s\n链接：%s", job.Title, job.ArticleURL))
	case publishNotificationRejected:
		return p.sendTerminalPublishNotification(ctx, job, fmt.Sprintf(
			"【网站同步】已驳回\n标题：%s\n文章留在 FoodTalks 草稿态，不对外可见", job.Title))
	case publishNotificationOffline:
		return p.sendTerminalPublishNotification(ctx, job, fmt.Sprintf(
			"【网站同步】已下线\n标题：%s\n文章已从 FoodTalks 前台下线，仍可在窗口内重新发布。", job.Title))
	case publishNotificationRepublished:
		return p.sendTerminalPublishNotification(ctx, job, fmt.Sprintf(
			"【网站同步】已重新发布\n标题：%s\n文章已恢复为 FoodTalks 公开状态。", job.Title))
	default:
		return fmt.Errorf("未知发布结果通知类型 %q", job.NotificationKind)
	}
}

func (p *publishPipeline) sendPublishIssueNotification(ctx context.Context, job publishJob) error {
	switch job.NotificationKind {
	case publishNotificationPublicizeFailed:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】发布失败\n标题：%s\n任务 #%d 在发出公开请求前已确认失败，网站仍保持草稿态；修复配置后可安全重试。\n原因：%s",
			job.Title, job.ID, job.Error))
	case publishNotificationPublicizeUncertain:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】公开结果待核对\n标题：%s\nFoodTalks 资讯 ID：%d\n任务 #%d 不会自动重试，请先在网站前台/后台确认是否已公开，再调用人工对账。\n原因：%s",
			job.Title, job.FoodTalksNewsID, job.ID, job.Error))
	case publishNotificationUnpublishFailed:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】下线失败\n标题：%s\n任务 #%d 尚未确认下线，修复配置后可重试。\n原因：%s",
			job.Title, job.ID, job.Error))
	case publishNotificationUnpublishUncertain:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】下线结果待核对\n标题：%s\nFoodTalks 资讯 ID：%d\n任务 #%d 不会自动重试，请先确认文章当前是否已下线，再进行对账。\n原因：%s",
			job.Title, job.FoodTalksNewsID, job.ID, job.Error))
	case publishNotificationRepublishFailed:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】重新发布失败\n标题：%s\n任务 #%d 仍保持下线状态，修复配置后可重试。\n原因：%s",
			job.Title, job.ID, job.Error))
	case publishNotificationRepublishUncertain:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】重新发布结果待核对\n标题：%s\nFoodTalks 资讯 ID：%d\n任务 #%d 不会自动重试，请先确认文章当前是否已公开，再进行对账。\n原因：%s",
			job.Title, job.FoodTalksNewsID, job.ID, job.Error))
	default:
		return fmt.Errorf("未知发布异常通知类型 %q", job.NotificationKind)
	}
}

func (p *publishPipeline) sendSourceResyncNotification(ctx context.Context, job publishJob) error {
	switch job.NotificationKind {
	case publishNotificationSourceResyncSucceeded:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】已按公众号最新正文覆盖\n标题：%s\n链接：%s", job.Title, job.ArticleURL))
	case publishNotificationSourceResyncFailed:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】重新同步失败，网站稿未覆盖\n标题：%s\n原因：%s", job.Title, job.SourceResyncError))
	case publishNotificationSourceResyncUncertain:
		return p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】更新结果待核对\n标题：%s\nFoodTalks 资讯 ID：%d\n系统不会自动重试。\n原因：%s",
			job.Title, job.FoodTalksNewsID, job.SourceResyncError))
	default:
		return fmt.Errorf("未知来源重新同步通知类型 %q", job.NotificationKind)
	}
}

// sendTerminalPublishNotification 更新 approve/reject 对应的终态卡，让回调
// 返回的「请求已受理」进度卡在同一条消息里落到最终结果。
func (p *publishPipeline) sendTerminalPublishNotification(ctx context.Context, job publishJob, fallbackText string) error {
	return p.sendTerminalCardNotification(ctx, job, fallbackText)
}

// sendTerminalCardNotification 统一串行所有终态/后续状态卡更新，并在取得发送锁后
// 重读任务。网站生命周期 outbox 与外部分发 outbox 虽然独立持久化，但不能拿各自
// claim 时的旧快照覆盖同一张飞书卡。
func (p *publishPipeline) sendTerminalCardNotification(ctx context.Context, job publishJob, fallbackText string) error {
	p.reviewCardUpdateMu.Lock()
	defer p.reviewCardUpdateMu.Unlock()
	return p.sendLatestTerminalCardNotificationUnlocked(ctx, job, fallbackText)
}

// 调用方持有 reviewCardUpdateMu。人工重发复用同一套重读和过期卡保护。
func (p *publishPipeline) sendLatestTerminalCardNotificationUnlocked(ctx context.Context, job publishJob, fallbackText string) error {
	latest, err := p.store.ByID(job.ID)
	if err != nil {
		return fmt.Errorf("发送卡片前重读任务 #%d 失败: %w", job.ID, err)
	}
	if latest.ReviewedBy == publishStaleCleanupActor {
		if latest.NotificationState == publishNotificationStateExpired || (latest.ReviewCardMsgID == "" && len(latest.ReviewCardMsgIDs) == 0) {
			return nil // 没原卡不补发，旧按钮回调也不能再尝试更新过期卡。
		}
	}
	latest = p.prepareReviewCoverImgKey(ctx, latest)
	return p.sendTerminalCardNotificationUnlocked(ctx, latest, buildReviewCardForCurrentState(latest), fallbackText)
}

// sendTerminalCardNotificationUnlocked 先尝试原位更新审核卡；旧任务没有
// message_id、或更新接口暂时不可用时，兼容发送一张新终态卡，再降级文本。
// 调用方必须持有 reviewCardUpdateMu。
func (p *publishPipeline) sendTerminalCardNotificationUnlocked(ctx context.Context, job publishJob, card map[string]any, fallbackText string) error {
	if batchCard, err := p.buildReviewBatchCard(ctx, job.ID); err == nil {
		card = batchCard
	}
	if p != nil && p.deliverySettings != nil {
		if err := p.sendConfiguredReviewCardToTargets(ctx, job, card); err == nil {
			return nil
		} else {
			// 配置过应用/多群后，不能退回旧的单群 notifier；否则用户会看到
			// 两张卡，且终态可能落到错误的群里。让 outbox 按原配置重试。
			return err
		}
	}
	if messageID := strings.TrimSpace(job.ReviewCardMsgID); messageID != "" && p.updateCard != nil {
		if err := p.updateCard(ctx, messageID, card); err == nil {
			return nil
		} else if errors.Is(err, feishu.ErrMessageExpired) {
			return err // 过期的卡不再补发新卡，免得旧稿在群里刷屏
		} else {
			if reprintOpsLine.owns(job) || job.AutoPublished || job.ReviewedBy == publishStaleCleanupActor {
				return err
			}
			log.Printf("publish: 原位更新审核卡失败，兼容发送新终态卡: %v", err)
		}
	}
	if job.ReviewedBy == publishStaleCleanupActor {
		return errors.New("没有可用的原卡更新通道")
	}
	if job.AutoPublished {
		return errors.New("自动稿只更新原审核卡")
	}
	if p.notifyCard != nil {
		if err := p.notifyCard(ctx, card); err == nil {
			return nil
		} else {
			log.Printf("publish: 终态卡片发送失败，降级文本通知: %v", err)
		}
	}
	if p.notify == nil {
		return errors.New("飞书终态卡片与文本通知均未配置")
	}
	return p.notify(ctx, fallbackText)
}

// buildReviewCardForCurrentState 是两个卡片 outbox 的共同渲染入口。外部分发状态
// 会附着在网站当前真实生命周期上，而不是反过来把网站阶段强行还原为 published。
func buildReviewCardForCurrentState(job publishJob) map[string]any {
	if reprintOpsLine.owns(job) {
		return buildReprintCard(job, job.reprintCardState())
	}
	switch job.Stage {
	case publishStageAwaitingReview:
		return buildReviewPendingCard(job, strings.TrimSpace(job.ReviewCoverImgKey))
	case publishStagePublicizing, publishStagePublicizingUpdating:
		return buildReviewPublishingCard(job)
	case publishStagePublished, publishStageOffline, publishStageRejected, publishStageSupersededDuplicate:
		return buildReviewDoneCard(job)
	case publishStageUnpublishing, publishStageUnpublishingUpdating:
		return buildReviewLifecycleProgressCard(job, feishuCardActionUnpublish)
	case publishStageRepublishing, publishStageRepublishingUpdating:
		return buildReviewLifecycleProgressCard(job, feishuCardActionRepublish)
	case publishStageReconciliationRequired, publishStagePublicizeReconciliationRequired,
		publishStageUnpublishReconciliationRequired, publishStageRepublishReconciliationRequired,
		publishStageStagingCreating:
		return buildReviewIssueCard(job, true)
	case publishStageFailed:
		return buildReviewIssueCard(job, false)
	default:
		// 只有已经存在审核卡的任务才会走到这里；未知新阶段宁可展示异常卡，
		// 也不能用旧的“已发布”卡片掩盖当前状态。
		return buildReviewIssueCard(job, true)
	}
}

func (p *publishPipeline) sendReviewPendingNotification(ctx context.Context, job publishJob) error {
	p.reviewCardUpdateMu.Lock()
	defer p.reviewCardUpdateMu.Unlock()
	return p.sendReviewPendingNotificationUnlocked(ctx, job)
}

// prepareReviewCoverImgKey 是待审核卡与终态卡共用的封面准备口。
// 自动发布可能在 review_pending outbox 执行前就取消它，因此终态卡
// 不能假设待审核路径已经上传过封面。调用方持有 reviewCardUpdateMu。
func (p *publishPipeline) prepareReviewCoverImgKey(ctx context.Context, job publishJob) publishJob {
	if strings.TrimSpace(job.ReviewCoverImgKey) != "" || strings.TrimSpace(job.CoverURL) == "" {
		return job
	}
	key, err := p.uploadReviewCoverForJob(ctx, job)
	if err != nil {
		log.Printf("publish: WARN 封面转存飞书失败（卡片将不带图）: %v", err)
		return job
	}
	updated, err := p.store.Update(job.ID, func(current *publishJob) {
		current.ReviewCoverImgKey = key
	})
	if err != nil {
		log.Printf("publish: WARN 保存审核卡封面 img_key 失败（卡片将不带图）: %v", err)
		return job
	}
	return updated
}

func (p *publishPipeline) sendReviewPendingNotificationUnlocked(ctx context.Context, job publishJob) error {
	job = p.prepareReviewCoverImgKey(ctx, job)
	// 上传封面期间任务可能已经被审核并推进到发布/下线。发送前必须在同一张
	// 卡的串行锁内重读；旧 review_pending 绝不能最后覆盖终态卡。
	latest, err := p.store.ByID(job.ID)
	if err != nil {
		return fmt.Errorf("发送待审核卡前重读任务 #%d 失败: %w", job.ID, err)
	}
	job = latest
	if job.Stage != publishStageAwaitingReview {
		return p.sendTerminalCardNotificationUnlocked(ctx, job, buildReviewCardForCurrentState(job), fmt.Sprintf(
			"【网站同步】任务 #%d 状态已变化\n标题：%s", job.ID, job.Title))
	}
	// 同题防重提醒（best effort）：发卡/刷卡前查一次 CMS，命中即在卡上标红。
	job = p.refreshSiteDuplicateFlag(ctx, job)
	card := buildReviewPendingCard(job, strings.TrimSpace(job.ReviewCoverImgKey))
	if batchCard, batchErr := p.buildReviewBatchCard(ctx, job.ID); batchErr == nil {
		card = batchCard
	}
	if p != nil && p.deliverySettings != nil {
		return p.sendConfiguredReviewCardToTargets(ctx, job, card)
	}
	return p.sendLegacyReviewPendingCard(ctx, job, card)
}

func (p *publishPipeline) sendLegacyReviewPendingCard(ctx context.Context, job publishJob, card map[string]any) error {
	if messageID := strings.TrimSpace(job.ReviewCardMsgID); messageID != "" && p.updateCard != nil {
		if err := p.updateCard(ctx, messageID, card); err == nil {
			return nil
		} else {
			log.Printf("publish: 原位恢复待审核卡失败，兼容发送新审核卡: %v", err)
		}
	}
	if p.notifyCardWithID != nil {
		messageID, err := p.notifyCardWithID(ctx, card)
		if err == nil {
			if rememberErr := p.rememberReviewCardMessageID(job, messageID); rememberErr != nil {
				return rememberErr
			}
			return nil
		}
		log.Printf("publish: 审核卡片发送失败，降级文本通知: %v", err)
	}
	if p.notifyCard != nil {
		if err := p.notifyCard(ctx, card); err == nil {
			return nil
		} else {
			log.Printf("publish: 审核卡片发送失败，降级文本通知: %v", err)
		}
	}
	if p.notify == nil {
		return errors.New("飞书审核卡片与文本通知均未配置")
	}
	return p.notify(ctx, reviewPendingFallbackText(job))
}

func reviewPendingFallbackText(job publishJob) string {
	instruction := fmt.Sprintf("请对发布任务 #%d 操作通过或驳回", job.ID)
	if job.RiskLevel == riskcheck.LevelBlock {
		instruction = fmt.Sprintf("发布任务 #%d 为阻断级，仅可驳回或人工处理风险后重新评估", job.ID)
	}
	return fmt.Sprintf(
		"【网站同步】待审核\n标题：%s\n原文：%s\n%s\n草稿已进站（外界不可见），FoodTalks 资讯 ID：%d\n%s",
		job.Title, job.SourceURL, riskcheck.FormatText(job.risk()), job.FoodTalksNewsID, instruction)
}

func reprintReceiptReason(job publishJob) string {
	if p := strings.TrimSpace(job.ReprintPolicyBlock); p != "" {
		return p
	}
	if job.RiskLevel == riskcheck.LevelBlock {
		if h := strings.TrimSpace(job.RiskHeadline); h != "" {
			return "风险阻断：" + h
		}
		return "风险检查判定存在高风险"
	}
	if job.Stage == publishStageFailed {
		return ""
	}
	if r := strings.TrimSpace(job.MachineReviewReason); r != "" {
		return opsDecisionReason(r)
	}
	return ""
}

func (p *publishPipeline) reprintDirectCard(job publishJob, state opsCardState, icons reviewCardIcons) map[string]any {
	switch state {
	case opsPreparing, opsProgress:
		return renderReprintGroupProgressCard(job, pipelineNow(p), icons)
	case opsAwaiting:
		return renderReprintDirectAwaitingCard(job, icons)
	case opsCardPublished:
		return renderReprintGroupPublishedCard(job, pipelineNow(p), "", icons, false)
	default:
		link := job.ArticleURL
		if state != opsCardPublished {
			link = job.duplicateLink()
		}
		return groupReceipt("文章", state, job.Title, link, job.Group.URL, job.ReviewCoverImgKey, job.Summary, reprintReceiptReason(job))
	}
}

// pushGroupReprintProgress 阶段切换时尽力原位刷新群聊/私聊的实时进度卡；
// 持锁重读确保绝不拿旧阶段覆盖待审、已发布或已关闭终态。
func (p *publishPipeline) pushGroupReprintProgress(ctx context.Context, jobID int64) {
	if p == nil || p.group == nil || p.group.bot == nil || p.store == nil {
		return
	}
	p.reviewCardUpdateMu.Lock()
	defer p.reviewCardUpdateMu.Unlock()
	latest, err := p.store.ByID(jobID)
	if err != nil || latest.Group == nil || !reprintOpsLine.owns(latest) || latest.retiredOps() {
		return
	}
	state := latest.reprintCardState()
	if state != opsPreparing && state != opsProgress {
		return
	}
	// 已有封面 URL 时尽早转存一次，让第 2 步起就带真实封面。
	if strings.TrimSpace(latest.ReviewCoverImgKey) == "" && strings.TrimSpace(latest.CoverURL) != "" {
		latest = p.prepareReviewCoverImgKey(ctx, latest)
		if refreshed, rErr := p.store.ByID(jobID); rErr == nil {
			latest = refreshed
			state = latest.reprintCardState()
			if state != opsPreparing && state != opsProgress {
				return
			}
		}
	}
	cardID := latest.GroupReplyID
	if !latest.otherGroup() {
		cardID = reviewCardMessageID(latest, latest.Group.ReviewChat())
	}
	if cardID == "" {
		cardID = latest.Group.ChoiceCard
	}
	if cardID == "" {
		return
	}
	icons := p.groupCardIcons(ctx)
	card := renderReprintGroupProgressCard(latest, pipelineNow(p), icons)
	updateCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	if updatedID, err := p.group.bot.replyToGroup(updateCtx, *latest.Group, cardID, card); err == nil && updatedID != "" && latest.otherGroup() && latest.GroupReplyID == "" {
		_, _ = p.store.Update(latest.ID, func(j *publishJob) {
			if j.GroupReplyID == "" {
				j.GroupReplyID = updatedID
			}
		})
	}
}

// sendConfiguredReviewCardToTargets 是应用 + 多群配置的唯一卡片投递路径。
// 每个群各自持久化 message_id：部分群发送成功后，重试只更新已成功的卡，
// 不会因为某一个群暂时失败而在其它群追加重复卡片。
func (p *publishPipeline) sendConfiguredReviewCardToTargets(ctx context.Context, job publishJob, card map[string]any) error {
	if job.otherGroup() {
		if p.group == nil || !reprintOpsLine.owns(job) {
			return errOpsNoReviewChat
		}
		state := job.reprintCardState()
		var opsErr error
		if job.needsOpsCard(state, job.ReviewCardMsgID) {
			opsErr = p.deliverReviewCards(ctx, job, card)
		}
		var receipt map[string]any
		switch {
		case job.Group.Direct:
			receipt = p.reprintDirectCard(job, state, p.groupCardIcons(ctx))
		case state == opsPreparing || state == opsProgress:
			receipt = renderReprintGroupProgressCard(job, pipelineNow(p), p.groupCardIcons(ctx))
		case state == opsCardPublished:
			receipt = renderReprintGroupPublishedCard(job, pipelineNow(p), "", p.groupCardIcons(ctx), false)
		default:
			link := job.ArticleURL
			if state != opsCardPublished {
				link = job.duplicateLink()
			}
			receipt = groupReceipt("文章", state, job.Title, link, job.Group.URL, job.ReviewCoverImgKey, job.Summary, reprintReceiptReason(job))
		}
		err := updateReprintCardTarget(ctx, job.NotificationSeq, "receipt", job.GroupReplyID, func() error {
			id, err := p.group.bot.replyToGroup(ctx, *job.Group, job.GroupReplyID, receipt)
			if err == nil && id != "" && job.GroupReplyID == "" {
				_, err = p.store.Update(job.ID, func(j *publishJob) { j.GroupReplyID = id })
			}
			return err
		})
		return joinReprintCardErrors(opsErr, err)
	}
	return p.deliverReviewCards(ctx, job, card)
}

type reprintCardExpiry struct {
	Seq     int64           `json:"seq"`
	Targets map[string]bool `json:"targets"`
}

type reprintCardExpiryKey struct{}

// 只给本次串行投递传一份私有副本。随发送结果一起按序号回写，不修改存储快照。
func withReprintCardExpiry(ctx context.Context, job publishJob) (context.Context, *reprintCardExpiry) {
	seen := &reprintCardExpiry{Seq: job.NotificationSeq, Targets: make(map[string]bool)}
	if prev := job.NotificationExpiredCards; prev != nil && prev.Seq == seen.Seq {
		for key, expired := range prev.Targets {
			seen.Targets[key] = expired
		}
	}
	return context.WithValue(ctx, reprintCardExpiryKey{}, seen), seen
}

// 运营卡按每个群实际选中的 message_id 判断。跳过时仍返回过期，让另一路正常重试或结算。
func updateReprintCardTarget(ctx context.Context, seq int64, route, id string, update func() error) error {
	seen, _ := ctx.Value(reprintCardExpiryKey{}).(*reprintCardExpiry)
	if seen == nil || seen.Seq != seq || id == "" {
		return update()
	}
	key := route + ":" + id
	if seen.Targets[key] {
		return feishu.ErrMessageExpired
	}
	err := update()
	if errors.Is(err, feishu.ErrMessageExpired) {
		seen.Targets[key] = true
	}
	return err
}

// 只有一路过期且另一路失败时，保留后者的错误链，避免过期标志和错误码盖掉待重试的失败。
func joinReprintCardErrors(opsErr, receiptErr error) error {
	if opsErr != nil && receiptErr != nil {
		opsExpired := errors.Is(opsErr, feishu.ErrMessageExpired)
		receiptExpired := errors.Is(receiptErr, feishu.ErrMessageExpired)
		switch {
		case opsExpired && !receiptExpired:
			return fmt.Errorf("运营卡已过期，来源回执失败：%w", receiptErr)
		case receiptExpired && !opsExpired:
			return fmt.Errorf("来源回执已过期，运营卡失败：%w", opsErr)
		}
	}
	return errors.Join(opsErr, receiptErr)
}

// 预检和实际投递按同一顺序选卡：本任务、选择卡、同批任务。
func reviewCardDeliveryMessageID(job publishJob, chatID string, batch []publishJob) string {
	if id := reviewCardMessageID(job, chatID); id != "" {
		return id
	}
	if job.Group != nil && job.Group.ChatID == chatID && job.Group.ChoiceCard != "" {
		return job.Group.ChoiceCard
	}
	for _, candidate := range batch {
		if id := reviewCardMessageID(candidate, chatID); id != "" {
			return id
		}
	}
	return ""
}

func (p *publishPipeline) deliverReviewCards(ctx context.Context, job publishJob, card map[string]any) error {
	settings, _, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return err
	}
	if len(settings.ChatIDs) == 0 {
		return errors.New("发布审核通知尚未选择审核群")
	}
	batch, err := p.reviewCardBatch(job)
	if err != nil {
		return err
	}
	var expired error
	for _, chatID := range settings.ChatIDs {
		chatID = strings.TrimSpace(chatID)
		if chatID == "" {
			continue
		}
		messageID := reviewCardDeliveryMessageID(job, chatID, batch)
		if messageID != "" {
			if err := updateReprintCardTarget(ctx, job.NotificationSeq, "ops", messageID, func() error {
				return p.updateConfiguredReviewCard(ctx, job, chatID, messageID, card)
			}); errors.Is(err, feishu.ErrMessageExpired) {
				// 这个群的卡过了飞书可更新期限：不挡其他群，最后如实返回。
				expired = fmt.Errorf("更新审核群 %s 的卡片失败：%w", chatID, err)
				continue
			} else if err != nil {
				return fmt.Errorf("更新审核群 %s 的卡片失败：%w", chatID, err)
			}
		} else {
			if job.ReviewedBy == publishStaleCleanupActor {
				continue
			}
			if job.AutoPublished {
				return errors.New("自动稿找不到原卡，不补发新卡")
			}
			messageID, err = p.sendConfiguredReviewCard(ctx, job, chatID, card)
			if err != nil {
				return fmt.Errorf("向审核群 %s 发送卡片失败：%w", chatID, err)
			}
		}
		for _, candidate := range batch {
			if _, bindErr := p.store.Update(candidate.ID, func(current *publishJob) {
				if current.ReviewCardMsgIDs == nil {
					current.ReviewCardMsgIDs = map[string]string{}
				}
				current.ReviewCardMsgIDs[chatID] = messageID
				if strings.TrimSpace(current.ReviewCardMsgID) == "" {
					current.ReviewCardMsgID = messageID
				}
			}); bindErr != nil {
				return fmt.Errorf("绑定聚合审核卡 message_id 失败: %w", bindErr)
			}
		}
	}
	p.settleExternalCardDeadLetters(batch, expired != nil)
	return expired
}

// settleExternalCardDeadLetters 每个群的卡都照这批稿现在的样子整张换过了：之前分发区没更新上、
// 进了死信的那次更新已经包含在里面，死信收掉；有群的卡过了飞书 14 天可更新期限的照红线 34 记 expired。
// #328：卡片超限那 10 次进了死信，修好后 card-refresh 换上了新卡，死信却一直挂着、monitoring 一直告警。
// 只收这次换卡时已经是死信、之后也没再排新更新的（seq 没变）。
func (p *publishPipeline) settleExternalCardDeadLetters(batch []publishJob, expired bool) {
	for _, candidate := range batch {
		if candidate.ExternalDistributionCardState != publishExternalCardDeadLetter {
			continue
		}
		seq := candidate.ExternalDistributionCardSeq
		_, _, err := p.store.UpdateIf(candidate.ID, func(current publishJob) bool {
			return current.ExternalDistributionCardState == publishExternalCardDeadLetter && current.ExternalDistributionCardSeq == seq
		}, func(current *publishJob) {
			current.ExternalDistributionCardError = ""
			if expired {
				current.ExternalDistributionCardState = publishExternalCardExpired
				return
			}
			current.ExternalDistributionCardState = ""
			current.ExternalDistributionCardUpdatedAt = pipelineNow(p).Format(time.RFC3339)
		})
		if err != nil {
			log.Printf("publish: 收 #%d 分发区卡片死信失败：%v", candidate.ID, err)
		}
	}
}
