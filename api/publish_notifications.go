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
	"net/http"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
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
	job.NotificationState = publishNotificationStatePending
	job.NotificationAttempts = 0
	job.NotificationError = ""
	job.NotificationSentAt = ""
}

func cancelPublishNotification(job *publishJob) {
	job.NotificationSeq++ // 使任何在途旧发送结果无法 ack/回写当前 outbox。
	job.NotificationKind = ""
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

	sendErr := p.sendPublishNotification(context.Background(), claimed)
	state := cardDeliveryState(sendErr, claimed.NotificationAttempts)
	recorded, changed, persistErr := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.NotificationSeq == claimed.NotificationSeq &&
			current.NotificationKind == claimed.NotificationKind &&
			current.NotificationState == publishNotificationStateSending
	}, func(j *publishJob) {
		j.NotificationState = cardDeliveryState(sendErr, j.NotificationAttempts)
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

// sendConfiguredReviewCardToTargets 是应用 + 多群配置的唯一卡片投递路径。
// 每个群各自持久化 message_id：部分群发送成功后，重试只更新已成功的卡，
// 不会因为某一个群暂时失败而在其它群追加重复卡片。
func (p *publishPipeline) sendConfiguredReviewCardToTargets(ctx context.Context, job publishJob, card map[string]any) error {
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
		messageID := reviewCardMessageID(job, chatID)
		if messageID == "" {
			for _, candidate := range batch {
				if messageID = reviewCardMessageID(candidate, chatID); messageID != "" {
					break
				}
			}
		}
		if messageID != "" {
			if err := p.updateConfiguredReviewCard(ctx, job, chatID, messageID, card); errors.Is(err, feishu.ErrMessageExpired) {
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

func (p *publishPipeline) buildReviewBatchCard(ctx context.Context, jobID int64) (map[string]any, error) {
	job, err := p.store.ByID(jobID)
	if err != nil {
		return nil, err
	}
	jobs, err := p.reviewCardBatch(job)
	if err != nil {
		return nil, err
	}
	jobs = p.prepareReviewThumbs(ctx, jobs)
	if len(jobs) == 1 && reprintOpsLine.owns(jobs[0]) {
		if chat := jobs[0].cardTarget().sentTo; chat != "" && chat == foodTalksAutoOpsChatID() && !jobs[0].retiredOps() {
			p.opsChatCards(chat).prepareCardNames(ctx, pipelineNow(p))
		}
		jobs[0] = p.hydrateReprintSelectionBasis(ctx, jobs[0])
		return p.reprintCardWithIcons(jobs[0], jobs[0].reprintCardState(), p.reviewCardIconsForJob(ctx, jobs[0])), nil
	}
	return buildReviewBatchCardWithIcons(jobs, p.reviewCardIconsForJob(ctx, job)), nil
}

const reviewThumbRetryAfter = 30 * time.Minute

// prepareReviewThumbs 给这批里还没有 16:9 封面小图的稿子补传（ReviewThumbImgKey，用各稿
// 自己的审核应用，img_key 与上传应用绑定）。失败只记日志、同一稿 30 分钟内不再重试，
// 聚合卡退回补成正方形的 ReviewCoverImgKey——小图永远不阻塞发卡。
func (p *publishPipeline) prepareReviewThumbs(ctx context.Context, jobs []publishJob) []publishJob {
	upload := p.reviewThumbUploader
	if upload == nil {
		if p.deliverySettings == nil {
			return jobs
		}
		upload = p.uploadReviewThumbForJob
	}
	out := append([]publishJob(nil), jobs...)
	for i, job := range out {
		if strings.TrimSpace(job.ReviewThumbImgKey) != "" || p.reviewThumbRecentlyFailed(job.ID) ||
			(strings.TrimSpace(job.CoverURL) == "" && !isSafeWeChatArticleURL(job.SourceURL)) {
			continue
		}
		key, err := upload(ctx, job)
		if err != nil {
			p.markReviewThumbFailed(job.ID)
			log.Printf("publish: WARN 任务 #%d 审核卡封面小图上传失败（本卡退回方形封面）: %v", job.ID, err)
			continue
		}
		updated, err := p.store.Update(job.ID, func(current *publishJob) {
			current.ReviewThumbImgKey = key
		})
		if err != nil {
			log.Printf("publish: WARN 任务 #%d 保存审核卡封面小图失败: %v", job.ID, err)
			continue
		}
		out[i] = updated
	}
	return out
}

func (p *publishPipeline) uploadReviewThumbForJob(ctx context.Context, job publishJob) (string, error) {
	settings, apps, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return "", err
	}
	if len(settings.ChatIDs) == 0 {
		return "", errors.New("没有配置审核群")
	}
	notifier, err := p.configuredReviewNotifier(settings, apps, settings.ChatIDs[0])
	if err != nil {
		return "", err
	}
	uploadCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	coverURL := reviewSquareCoverURL(uploadCtx, job, fetchArticlePage)
	if coverURL == "" {
		return "", errors.New("没有可用的封面图")
	}
	return notifier.uploadThumbByURL(uploadCtx, coverURL)
}

// reviewSquareCoverURL 审核卡方形封面的来源：优先公众号编辑为列表「次条」位选的 1:1 封面
// （原文页的 cdn_url_1_1，构图由编辑定，不用我们裁；2026-10-10 用户看过真机「这个感觉
// 对了」）；原文页取不到时退回横版封面（随后居中裁成方图）。公众号旧链接存的是 http，
// 而 http 只回「未知错误」页（2026-10-10 实测），统一按 https 取。
func reviewSquareCoverURL(ctx context.Context, job publishJob, fetchPage func(context.Context, string, articlePageOptions) ([]byte, string, error)) string {
	if sourceURL := strings.TrimSpace(job.SourceURL); isSafeWeChatArticleURL(sourceURL) {
		if strings.HasPrefix(sourceURL, "http://") {
			sourceURL = "https://" + strings.TrimPrefix(sourceURL, "http://")
		}
		if page, _, err := fetchPage(ctx, sourceURL, articleMetaPage); err == nil {
			if square := extractWechatSquareCover(string(page)); square != "" {
				return square
			}
		} else {
			log.Printf("publish: 任务 #%d 读原文页取方形封面失败，退回横版封面: %v", job.ID, err)
		}
	}
	return strings.TrimSpace(job.CoverURL)
}

func (p *publishPipeline) reviewThumbRecentlyFailed(jobID int64) bool {
	p.reviewThumbMu.Lock()
	defer p.reviewThumbMu.Unlock()
	failed, ok := p.reviewThumbFailedAt[jobID]
	return ok && time.Since(failed) < reviewThumbRetryAfter
}

func (p *publishPipeline) markReviewThumbFailed(jobID int64) {
	p.reviewThumbMu.Lock()
	defer p.reviewThumbMu.Unlock()
	if p.reviewThumbFailedAt == nil {
		p.reviewThumbFailedAt = map[int64]time.Time{}
	}
	p.reviewThumbFailedAt[jobID] = time.Now()
}

// 自动转载一篇一张卡、不并进当天的合并卡：资讯订阅一天交十来篇，合在一张卡里超过飞书 200 个组件，
// 整张发不出去（2026-11-30 测试站十篇卡在 230099）；和同群的快讯一样一条一张，话题也各归各的。
func (p *publishPipeline) reviewCardBatch(anchor publishJob) ([]publishJob, error) {
	if !anchor.flow().batchesReviewCards() {
		return []publishJob{anchor}, nil
	}
	jobs, err := p.store.All()
	if err != nil {
		return nil, err
	}
	day := reviewCardBatchDay(anchor.CreatedAt)
	out := make([]publishJob, 0, len(jobs))
	for _, job := range jobs {
		if !job.flow().batchesReviewCards() || reviewCardBatchDay(job.CreatedAt) != day || !sameReviewDelivery(anchor, job) || !reviewCardBatchStage(job) {
			continue
		}
		out = append(out, job)
	}
	if len(out) == 0 {
		out = append(out, anchor)
	}
	return out, nil
}

func reviewCardBatchDay(raw string) string {
	created, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return raw
	}
	return created.In(beijing.Zone).Format("2006-01-02")
}

func sameReviewDelivery(a, b publishJob) bool {
	if strings.TrimSpace(a.ReviewDeliveryAppID) != strings.TrimSpace(b.ReviewDeliveryAppID) ||
		len(a.ReviewDeliveryChatIDs) != len(b.ReviewDeliveryChatIDs) {
		return false
	}
	for _, left := range a.ReviewDeliveryChatIDs {
		found := false
		for _, right := range b.ReviewDeliveryChatIDs {
			if strings.TrimSpace(left) == strings.TrimSpace(right) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	return true
}

func reviewCardBatchStage(job publishJob) bool {
	switch job.Stage {
	case publishStageAwaitingReview, publishStagePublicizing, publishStagePublicizingUpdating,
		publishStagePublished, publishStageUnpublishing, publishStageUnpublishingUpdating,
		publishStageOffline, publishStageRepublishing, publishStageRepublishingUpdating,
		publishStageRejected, publishStageSupersededDuplicate, publishStageReconciliationRequired,
		publishStagePublicizeReconciliationRequired, publishStageUnpublishReconciliationRequired,
		publishStageRepublishReconciliationRequired, publishStageStagingCreating:
		return true
	case publishStageFailed:
		return strings.TrimSpace(job.ReviewAction) != "" || strings.TrimSpace(job.ReviewCardMsgID) != "" || len(job.ReviewCardMsgIDs) > 0
	default:
		return false
	}
}

func cloneStringMap(input map[string]string) map[string]string {
	if len(input) == 0 {
		return nil
	}
	out := make(map[string]string, len(input))
	for key, value := range input {
		out[key] = value
	}
	return out
}

// rememberReviewCardMessageID 把发送成功得到的卡片消息 ID 写回任务。允许旧 ID
// 等于发送前快照时被新卡替换（例如原卡已被撤回），但不会覆盖并发重试已经登记的
// 更新 ID。这样审核回调取消 review_pending 后，发送线程仍能把 ID 留下来供终态使用。
func (p *publishPipeline) rememberReviewCardMessageID(job publishJob, messageID string) error {
	messageID = strings.TrimSpace(messageID)
	if messageID == "" {
		return errors.New("飞书审核卡发送成功但没有 message_id")
	}
	expected := strings.TrimSpace(job.ReviewCardMsgID)
	_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		currentID := strings.TrimSpace(current.ReviewCardMsgID)
		return currentID == "" || currentID == expected || currentID == messageID
	}, func(current *publishJob) {
		current.ReviewCardMsgID = messageID
	})
	if err != nil {
		return fmt.Errorf("保存审核卡 message_id 失败: %w", err)
	}
	if swapped {
		return nil
	}
	// 另一个并发发送已经登记了 canonical 卡片 ID；不因重复通知把 outbox
	// 重新打回失败，终态会更新已经登记的那一张。
	current, loadErr := p.store.ByID(job.ID)
	if loadErr != nil {
		return fmt.Errorf("确认审核卡 message_id 失败: %w", loadErr)
	}
	if strings.TrimSpace(current.ReviewCardMsgID) != "" {
		return nil
	}
	return errors.New("保存审核卡 message_id 未生效")
}

// recallReviewCards 撤回任务在各审核群里已发出的卡片。撤回是尽力而为：任一失败
// 只记 WARN（如超出撤回窗口），调用方随后重发新卡即可收敛。
func (p *publishPipeline) recallReviewCards(ctx context.Context, job publishJob) {
	recallOne := func(chatID, messageID string) {
		messageID = strings.TrimSpace(messageID)
		if messageID == "" {
			return
		}
		var err error
		if p.deliverySettings != nil {
			settings, apps, resolveErr := p.reviewDeliveryForJob(job)
			if resolveErr != nil {
				err = resolveErr
			} else {
				target := chatID
				if target == "" && len(settings.ChatIDs) > 0 {
					target = settings.ChatIDs[0]
				}
				notifier, notifierErr := p.configuredReviewNotifier(settings, apps, target)
				if notifierErr != nil {
					err = notifierErr
				} else {
					err = notifier.recallMessage(ctx, messageID)
				}
			}
		} else if p.recallCard != nil {
			err = p.recallCard(ctx, messageID)
		} else {
			err = errors.New("撤回能力未配置")
		}
		if err != nil {
			log.Printf("publish: WARN 任务 %d 旧审核卡撤回失败（将直接重发新卡）message_id=%s: %v", job.ID, messageID, err)
		}
	}
	seen := map[string]bool{}
	for chatID, messageID := range job.ReviewCardMsgIDs {
		recallOne(chatID, messageID)
		seen[strings.TrimSpace(messageID)] = true
	}
	if legacy := strings.TrimSpace(job.ReviewCardMsgID); legacy != "" && !seen[legacy] {
		recallOne("", legacy)
	}
}

// migrateExpiredPublishNotification 打开任务库时把「卡片已过期」进的死信改记为 expired（幂等，改了回 true）：
// 改这个之前，过期卡会重试 10 次后进死信告警（2026-10-14 生产 30 条，全是 230031）。
func migrateExpiredPublishNotification(j *publishJob) bool {
	if j != nil && j.NotificationState == publishNotificationStateDeadLetter &&
		strings.Contains(j.NotificationError, fmt.Sprintf("code=%d", feishuCodeMessageExpired)) {
		j.NotificationState = publishNotificationStateExpired
		j.NotificationError = ""
		return true
	}
	return false
}

// recoverPublishNotification 将崩溃遗留 sending 重新置 pending，再调度 drain。
func (p *publishPipeline) recoverPublishNotification(job publishJob) {
	if job.NotificationKind == "" {
		return
	}
	if job.NotificationState == publishNotificationStateDeadLetter || job.NotificationState == publishNotificationStateExpired {
		return
	}
	if job.NotificationState != publishNotificationStatePending {
		updated, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
			return current.NotificationSeq == job.NotificationSeq && current.NotificationKind != ""
		}, func(j *publishJob) {
			j.NotificationState = publishNotificationStatePending
			j.NotificationError = "进程在通知发送中断，已于启动时重新排队"
		})
		if err != nil {
			log.Printf("publish: recover job %d notification claim failed: %v", job.ID, err)
			return
		}
		if !swapped {
			return
		}
		job = updated
	}
	p.schedulePublishNotification(job.ID)
}

func (p *publishPipeline) replayPublishNotification(jobID int64) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	job, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.NotificationKind != "" && current.NotificationState == publishNotificationStateDeadLetter
	}, func(j *publishJob) {
		j.NotificationState = publishNotificationStatePending
		j.NotificationAttempts = 0
		j.NotificationError = ""
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		return job, fmt.Errorf("任务没有可重放的通知 dead letter")
	}
	p.schedulePublishNotification(jobID)
	return job, nil
}

// recheckPublishRisk 用当前 prompt 重跑一次风险检查，并把结论刷进审核卡。
//
// 与 refreshReviewCard 的分工：那个只换卡片样式，用的还是当初存下来的风险结论；
// 这个真的再调一次模型。prompt 改版后，历史任务的结论仍是旧口径出的——想让新
// 检查能力作用在存量文章上，只能重跑。
//
// 三条边界：
//   - **只允许 awaiting_review**。已发布/已驳回的任务重跑没有意义，正在跑流水线的
//     任务重跑会与阶段推进抢同一条记录。
//   - **只碰 Risk* 字段**，不改正文、不改阶段、不触发任何对外发布。
//   - 重跑必然改变 publishReviewCardVersion，旧卡上的按钮随之失效——这是**正确**的：
//     风险结论变了，基于旧结论的审批意图本就该作废。任务尚未审批，不存在丢失授权。
func (p *publishPipeline) recheckPublishRisk(ctx context.Context, jobID int64) (publishJob, error) {
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if job.Stage != publishStageAwaitingReview {
		return job, fmt.Errorf("只有待审核任务可以重跑风险检查，当前阶段为 %s", job.Stage)
	}
	result := p.checkRisk(ctx, job)
	// 重跑失败**绝不能**覆盖已有结论。fallback 会产出一条 system「检查未完成」，
	// 写进去等于用一次失败的重试，把这篇文章原本已经查出来的问题全部抹掉——
	// 比不重跑糟得多。失败就保持原样并如实报错（2026-08-08 首次真机重跑踩到）。
	if riskcheck.HasSystemFailure(result.Items) {
		reason := strings.TrimSpace(result.Notes)
		if reason == "" {
			reason = "模型未产出可验证的结构化结果"
		}
		return job, fmt.Errorf("重跑未完成，已保留原有结论：%s", reason)
	}
	updated, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		// 重跑期间任务被审批或正文被换掉，结论就作废——不能把旧正文的结论盖到新内容上。
		return current.Stage == publishStageAwaitingReview &&
			current.ContentVersion == job.ContentVersion &&
			strings.TrimSpace(current.ReviewAction) == ""
	}, func(j *publishJob) {
		j.RiskLevel = result.Level
		j.RiskItems = append([]riskcheck.Item(nil), result.Items...)
		j.RiskHeadline = result.Headline
		j.RiskNotes = result.Notes
		j.RiskRaw = result.Raw
		notePublishProofread(j)
	})
	if err != nil {
		return job, err
	}
	if !swapped {
		return job, errors.New("任务在重跑期间已被审核或内容已变化，结论未写入")
	}
	if updated.ProofreadReminder.State == cardThreadPending {
		p.scheduleProofreadReminder(updated.ID)
	}
	return updated, p.sendReviewPendingNotification(ctx, updated)
}

// refreshReviewCard 用当前代码重建审核卡并推到已配置的审核群。
//
// 与 replayPublishNotification 的分工：那个只救「发送失败躺在 dead letter 里」的
// 通知；这个管「已经发成功、但卡片样式或内容需要按新版本重出」的情况——卡片改版
// 后，历史任务的卡还停在旧样式上，群里回看到的仍是旧信息。
//
// 已记过 message_id 的群走原位更新（sendConfiguredReviewCardToTargets 内部判定），
// 所以刷新不会在群里刷屏，看到的是同一张卡变成新样子。
// 通知状态机不参与：这是人工触发的一次性运维动作，不改 NotificationState，
// 免得与正在跑的通知 worker 抢同一条记录。
func (p *publishPipeline) refreshReviewCard(ctx context.Context, jobID int64, resend bool) (publishJob, error) {
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if job.retiredOps() {
		return job, errors.New(retiredOpsMessage)
	}
	// resend：先撤回群里已有的卡，再清掉 message_id 记录，让下面的发送路径发一张
	// 全新卡（而不是原位更新）。撤回失败（超窗等）只记日志继续——新卡必须发出去。
	if resend {
		p.recallReviewCards(ctx, job)
		cleared, clearErr := p.store.Update(job.ID, func(current *publishJob) {
			current.ReviewCardMsgIDs = nil
			current.ReviewCardMsgID = ""
		})
		if clearErr != nil {
			return job, fmt.Errorf("清除旧卡 message_id 失败，未重发：%w", clearErr)
		}
		job = cleared
	}
	// 旧任务没存过封面 img_key（该字段晚于它们加入），这里补传一次，
	// 否则刷新出来的卡片仍是无封面单列。失败只降级为不带图，不阻断刷新。
	if strings.TrimSpace(job.ReviewCoverImgKey) == "" && strings.TrimSpace(job.CoverURL) != "" {
		if key, upErr := p.uploadReviewCoverForJob(ctx, job); upErr != nil {
			log.Printf("publish: WARN 刷新卡片时封面转存失败（卡片将不带图）: %v", upErr)
		} else if updated, updErr := p.store.Update(job.ID, func(current *publishJob) {
			current.ReviewCoverImgKey = key
		}); updErr != nil {
			log.Printf("publish: WARN 刷新卡片时保存封面 img_key 失败: %v", updErr)
		} else {
			job = updated
		}
	}
	switch job.Stage {
	case publishStageAwaitingReview:
		return job, p.sendReviewPendingNotification(ctx, job)
	case publishStagePublished, publishStageOffline, publishStageRejected:
		return job, p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】任务 #%d 审核卡已刷新\n标题：%s", job.ID, job.Title))
	case publishStageFailed:
		return job, p.sendTerminalCardNotification(ctx, job, fmt.Sprintf(
			"【网站同步】任务 #%d 审核卡已刷新\n标题：%s", job.ID, job.Title))
	default:
		return job, fmt.Errorf("任务当前阶段（%s）没有对应的审核卡，无法刷新", job.Stage)
	}
}

func registerPublishNotificationRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	// 用当前代码重出审核卡。卡片改版后，历史任务的卡还停在旧样式上，群里回看
	// 到的仍是旧信息；已记过 message_id 的群走原位更新，不会刷屏。
	// 与 notification-replay 的分工见 refreshReviewCard 注释。
	mux.HandleFunc("POST /api/publish/jobs/{id}/card-refresh", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		// ?resend=1：撤回群里旧卡并发一张全新卡（默认仍是原位更新不刷屏）。
		resend := r.URL.Query().Get("resend") == "1"
		job, err := p.refreshReviewCard(r.Context(), id, resend)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "refreshed": true})
	}))

	// 用当前 prompt 重跑风险检查（只对待审核任务）。card-refresh 只换样式、用的还是
	// 旧结论；prompt 改版后想让新检查能力作用在存量文章上，只能走这里真调一次模型。
	mux.HandleFunc("POST /api/publish/jobs/{id}/risk-recheck", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		// 不用 r.Context()：模型通读全文要一到几分钟，而网关会在 60 秒左右切断连接，
		// 请求 context 一取消，ARK 调用就跟着 context canceled、落进 fallback。
		// 用独立 context 让检查跑完，客户端拿不到响应也没关系——结论已落库，
		// 卡片也已刷新（2026-08-08 首次真机重跑踩到）。
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 6*time.Minute)
		defer cancel()
		job, err := p.recheckPublishRisk(ctx, id)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"job": newPublishSyncJobSummary(job), "rechecked": true,
			"risk_level": job.RiskLevel, "risk_headline": job.RiskHeadline,
			"risk_items": job.RiskItems,
		})
	}))

	mux.HandleFunc("POST /api/publish/jobs/{id}/notification-replay", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.replayPublishNotification(id)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": job})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	}))
}

// monitorNotificationJob 审核卡的通知 outbox；在等审核却从没发过卡的单记一条。
func monitorNotificationJob(status *publishMonitoringStatus, watch *publishJobWatch, job publishJob, _ time.Time, _ int64) {
	status.noteOutbox(watch, job.NotificationState == publishNotificationStatePending || job.NotificationState == publishNotificationStateSending,
		job.NotificationState == publishNotificationStateDeadLetter, job.NotificationError)
	if job.Stage == publishStageAwaitingReview && job.NotificationKind == "" && job.NotificationSentAt == "" {
		status.ReviewCardsMissing++
	}
}

// notificationMonitoringSignals 审核卡、外发卡、外发提醒、校对提醒这几条持久通知合起来报。
func notificationMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.NotificationPending > 0, fmt.Sprintf("review_notification_pending:%d", status.NotificationPending), publishMonitoringIssue, publishMonitoringHint{}},
		{status.OldestNotificationAgeSeconds > int64(publishNotificationCriticalAfter/time.Second), fmt.Sprintf("notification_outbox_stale:%ds", status.OldestNotificationAgeSeconds), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"有审核卡或提醒 10 分钟还没发出去", "查排版工具日志里发飞书消息的报错"}},
		{status.NotificationErrors > 0, fmt.Sprintf("notification_errors:%d", status.NotificationErrors), publishMonitoringIssue | publishMonitoringWarning, publishMonitoringHint{}},
		{status.NotificationDeadLetters > 0, fmt.Sprintf("notification_dead_letters:%d", status.NotificationDeadLetters), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"有审核卡或提醒发了多次都没发出去，已不再重试", "查排版工具日志里发飞书消息失败的原因，修好后在管理后台重发"}},
		{status.ReviewCardsMissing > 0, fmt.Sprintf("review_cards_missing:%d", status.ReviewCardsMissing), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"有文章在等审核，却没发出审核卡", "查排版工具日志，在管理后台补发审核卡"}},
	}
}

// publishReviewCardState 审核卡自己的锁、缓存和测试接缝（publishPipeline 内嵌）。
type publishReviewCardState struct {
	// 网站生命周期与外部分发各有持久 outbox，但它们更新的是同一张飞书卡。
	// 单进程部署下统一串行发送，并在拿锁后重读任务，避免旧快照最后覆盖新状态。
	reviewCardUpdateMu sync.Mutex
	// 审核聚合卡按钮图标的 img_key，按审核应用缓存（见 feishu_review_card_icons.go）。
	reviewCardIconCache reviewCardIconCache
	// 审核聚合卡 16:9 封面小图：上传失败的任务短时间内不重试（见 prepareReviewThumbs）。
	// reviewThumbUploader 仅测试注入；为空时用任务自己的审核应用上传。
	reviewThumbMu       sync.Mutex
	reviewThumbFailedAt map[int64]time.Time
	reviewThumbUploader func(ctx context.Context, job publishJob) (string, error)
	// reviewChatMemberLister 仅测试注入：审核群成员连同飞书资料里的笔名，话题提醒按署名 @ 人用
	// （review_card_thread_byline.go；默认用审核应用调飞书）。
	reviewChatMemberLister func(ctx context.Context, appProfileID, chatID string) ([]bylineMember, error)
}

// publishJobReviewCard 审核卡发在哪几个群、各群的消息 id（publishJob 内嵌，JSON 平铺）。
type publishJobReviewCard struct {
	ReviewCardMsgID string `json:"review_card_msg_id,omitempty"` // 旧任务单卡片兼容
	// 新配置支持同一张审核卡投递到多个群；map 的 key 是 chat_id，value 是
	// 对应群里的 message_id。ReviewCardMsgID 保留给旧任务兼容。
	ReviewDeliveryAppID   string            `json:"review_delivery_app_id,omitempty"`
	ReviewDeliveryChatIDs []string          `json:"review_delivery_chat_ids,omitempty"`
	ReviewCardMsgIDs      map[string]string `json:"review_card_msg_ids,omitempty"`
}

// publishJobNotification 审核卡的持久通知 outbox（publishJob 内嵌，JSON 平铺）。
type publishJobNotification struct {
	// 持久 notification outbox：状态迁移与待发送事件同一次 JSON 原子写；sending
	// 在进程启动时视为上次崩溃遗留并重置 pending。seq 防旧发送结果清掉新事件。
	NotificationKind     string `json:"notification_kind,omitempty"`
	NotificationState    string `json:"notification_state,omitempty"`
	NotificationSeq      int64  `json:"notification_seq,omitempty"`
	NotificationAttempts int    `json:"notification_attempts,omitempty"`
	NotificationError    string `json:"notification_error,omitempty"`
	NotificationSentAt   string `json:"notification_sent_at,omitempty"`
}
