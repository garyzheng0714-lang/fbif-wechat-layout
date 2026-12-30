package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"maps"
	"net/http"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/riskcheck"
)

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

func checkReviewCardRefresh(job publishJob) error {
	if job.retiredOps() {
		return errors.New(retiredOpsMessage)
	}
	switch job.Stage {
	case publishStageAwaitingReview, publishStagePublished, publishStageOffline, publishStageRejected, publishStageFailed:
		return nil
	default:
		return fmt.Errorf("任务当前阶段（%s）没有对应的审核卡，无法刷新", job.Stage)
	}
}

// 持发送锁预检。自动稿只能更新仍然存在的卡，每个目标群都要能找到。
func (p *publishPipeline) checkReviewCardResend(job publishJob) error {
	if job.ReviewedBy == publishStaleCleanupActor {
		return errors.New("清理任务只更新原审核卡，无法重发")
	}
	if p.deliverySettings == nil {
		if job.AutoPublished {
			return errors.New("自动稿只更新原审核卡")
		}
		return nil
	}
	recalling := map[string]bool{strings.TrimSpace(job.ReviewCardMsgID): true}
	for _, id := range job.ReviewCardMsgIDs {
		recalling[strings.TrimSpace(id)] = true
	}
	delete(recalling, "")
	job.ReviewCardMsgID, job.ReviewCardMsgIDs = "", nil
	if job.otherGroup() {
		if p.group == nil || !reprintOpsLine.owns(job) {
			return errOpsNoReviewChat
		}
		if !job.needsOpsCard(job.reprintCardState(), job.ReviewCardMsgID) {
			// 仅群回执，不走审核群投递。保留该分支原有规则。
			return nil
		}
	}
	settings, _, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return err
	}
	batch, err := p.reviewCardBatch(job)
	if err != nil {
		return err
	}
	// All 读到的本任务仍带旧 ID，不能当作清空后的同批替代卡。
	// 选卡只取第一个可用 ID，撤卡前则要核对整批。靠后的任务也可能共用旧卡。
	shared := errors.New("同批任务仍在使用原审核卡，无法重发")
	for i, other := range batch {
		if other.ID == job.ID {
			batch[i] = job
			continue
		}
		// 有分群表后，旧单值不再用于选卡。
		if (other.ReviewCardMsgIDs == nil && len(other.ReviewDeliveryChatIDs) <= 1 && recalling[strings.TrimSpace(other.ReviewCardMsgID)]) ||
			(other.Group != nil && recalling[strings.TrimSpace(other.Group.ChoiceCard)]) {
			return shared
		}
		for _, id := range other.ReviewCardMsgIDs {
			if recalling[strings.TrimSpace(id)] {
				return shared
			}
		}
	}
	hasTarget := false
	for _, chat := range settings.ChatIDs {
		chatID := strings.TrimSpace(chat)
		if chatID == "" {
			continue
		}
		hasTarget = true
		id := strings.TrimSpace(reviewCardDeliveryMessageID(job, chatID, batch))
		// 普通稿也可能从同批任务选回即将撤销的卡，逐群检查后再撤。
		if id != "" && recalling[id] && !job.AutoPublished {
			return shared
		}
		if job.AutoPublished && (id == "" || recalling[id]) {
			return errors.New("自动稿找不到原卡，不补发新卡")
		}
	}
	if !hasTarget {
		return errors.New("发布审核通知尚未选择审核群")
	}
	return nil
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
	if resend {
		p.reviewCardUpdateMu.Lock()
		defer p.reviewCardUpdateMu.Unlock()
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if err := checkReviewCardRefresh(job); err != nil {
		return job, err
	}
	if resend {
		if err := p.checkReviewCardResend(job); err != nil {
			return job, err
		}
		// 审核推进不一定持发送锁。条件清空成功后才按旧快照尽力撤回。
		cleared, swapped, clearErr := p.store.UpdateIf(job.ID, func(current publishJob) bool {
			sameChoice := current.Group == nil && job.Group == nil ||
				current.Group != nil && job.Group != nil && current.Group.ChatID == job.Group.ChatID &&
					current.Group.ChoiceCard == job.Group.ChoiceCard
			return sameChoice && !current.retiredOps() && current.Stage == job.Stage &&
				current.AutoPublished == job.AutoPublished && current.ReviewedBy == job.ReviewedBy &&
				sameReviewDelivery(current, job) && current.ReviewCardMsgID == job.ReviewCardMsgID &&
				maps.Equal(current.ReviewCardMsgIDs, job.ReviewCardMsgIDs)
		}, func(current *publishJob) {
			current.ReviewCardMsgIDs = nil
			current.ReviewCardMsgID = ""
		})
		if clearErr != nil {
			return job, fmt.Errorf("清除旧卡 message_id 失败，未重发：%w", clearErr)
		}
		if !swapped {
			return cleared, errors.New("任务或审核卡已变化，未重发")
		}
		p.recallReviewCards(ctx, job)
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
	// 补封面时 Update 可能返回已推进的任务。
	if err := checkReviewCardRefresh(job); err != nil {
		return job, err
	}
	if job.Stage == publishStageAwaitingReview {
		if resend {
			return job, p.sendReviewPendingNotificationUnlocked(ctx, job)
		}
		return job, p.sendReviewPendingNotification(ctx, job)
	}
	text := fmt.Sprintf("【网站同步】任务 #%d 审核卡已刷新\n标题：%s", job.ID, job.Title)
	if resend {
		return job, p.sendLatestTerminalCardNotificationUnlocked(ctx, job, text)
	}
	return job, p.sendTerminalCardNotification(ctx, job, text)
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

	// 同一条双路通知只跳过已确认过期的目标消息。
	NotificationExpiredCards *reprintCardExpiry `json:"notification_expired_cards,omitempty"`
}
