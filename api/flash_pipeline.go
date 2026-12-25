package main

// flash_pipeline.go — 快讯这条线（2026-11-29，用户在资讯订阅会话里定：FoodTalks 每天自动发 10 条 AI 快讯）：
//
//	资讯订阅交来文章编号 → 取原文事实 → 照飞书上最新的规范写 → 对原文、查风险、查不推荐说法
//	→ 审核群出卡片（发布、不发、修改）→ 人工或符合条件的新稿由系统批准，查重后写入 FoodTalks 快讯 → 状态推回资讯订阅
//
// 怎么跑：收下、人点按钮、重启时叫一下（kick），一篇一个 goroutine 往前走到要等人或到头为止；没成的按
// 1、5、15、30 分钟退避，之后每 30 分钟，24 小时还没成就落 failed 等人看。没有定时轮询。
// 发布没有幂等键：建之前先记 PublishAttempts，再按标题在快讯后台找；系统稿还要核对来源、正文和生成说明，
// 不建第二条（红线 26 的同一个道理：外调前落记录、结果不确定先找再建）。
// 开关 FLASH_ENABLED（中台）没开时这条线不装、入口回 503。卡片只发网站自动运营群（中台 FOODTALKS_AUTO_OPS_CHAT_ID），没配就不发卡、
// 稿子停在待审核。

import (
	"context"
	"errors"
	"log"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/jobline"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	flashGiveUpAfter = 24 * time.Hour
	flashConcurrent  = 2
	flashSiteRecent  = 50 // 写稿时给模型看的网站最近快讯、资讯各几条
)

// 快讯正文标识依据真正批准发布的人选择。
const (
	flashAINote     = "本文由 AI 辅助生成，经编辑审核"
	flashAutoAINote = "本文由 AI 生成"
)

// target 任务上记的站名：快讯库的空值和文章库相反，是测试站（旧快讯缺值永远按测试站）。
func (j flashJob) target() string {
	if j.FoodTalksSite == "" {
		return foodTalksTest.name
	}
	return j.FoodTalksSite
}

// siteKey 只有明确记下 production 才用正式站；读进来只在这里换成站点键。
func (j flashJob) siteKey() string {
	if j.target() == foodTalksMain.name {
		return foodTalksSiteMain
	}
	return j.target()
}

func (j flashJob) siteName() string { return foodTalksSiteLabel(j.siteKey()) }
func (j flashJob) flashURL(id int64) string {
	return foodTalksSiteFrontURL(j.siteKey()) + "/flash/" + strconv.FormatInt(id, 10)
}

// foodTalksFlashAPI 快讯要用的几件事；生产是 *foodTalksClient，测试换成内存里的假后台。
type foodTalksFlashAPI interface {
	CreateFlash(ctx context.Context, f foodtalks.NewFlash) (int64, error)
	GetFlash(ctx context.Context, id int64) (foodtalks.Flash, error)
	SearchPublishedFlashes(ctx context.Context, title string, size int) ([]foodtalks.Flash, error)
	BanFlash(ctx context.Context, id int64) error
	reprintReader
}

// flashSiteClient 快讯写的客户端（正式站的挂流水线的凭证健康，见 foodTalksClients）。
func flashSiteClient(sites foodTalksClients) func(string) (foodTalksFlashAPI, error) {
	return func(key string) (foodTalksFlashAPI, error) {
		if key != foodTalksSiteMain {
			return nil, errors.New(retiredOpsMessage)
		}
		c, err := sites.lineClient(key)
		switch {
		case errors.Is(err, errFoodTalksSiteUnknown):
			return nil, errors.New("任务里的 FoodTalks 站点不认识")
		case errors.Is(err, errFoodTalksNotProduction):
			return nil, errors.New("正式快讯不能使用非正式环境的客户端")
		}
		return asSiteAPI[foodTalksFlashAPI](c, err)
	}
}

type flashPipeline struct {
	catalog *siteCatalog
	store   *flashJobStore
	source  func(ctx context.Context, articleID string) (flashSourceDoc, error)
	spec    func(ctx context.Context) (flashSpec, error)
	writer  flashWriter
	risk    func(ctx context.Context, title, body, who string) (riskcheck.Assessment, error)
	site    func(string) (foodTalksFlashAPI, error)
	cards   feishucard.Sender
	icons   *reviewCardIconCache
	now     func() time.Time

	*jobline.Runner[flashJob] // 恢复、推进、没成再试（internal/jobline）
}

func newFlashPipeline(store *flashJobStore, sites foodTalksClients) *flashPipeline {
	p := &flashPipeline{
		store:  store,
		source: fetchFlashSource,
		writer: flashWriter{ai: mimoFlashAI, now: time.Now},
		risk:   aiAssessRiskText,
		now:    time.Now,
		site:   flashSiteClient(sites),
	}
	p.Runner = jobline.NewRunner(flashConcurrent, &store.Store, func() time.Time { return p.now() }, jobline.Rules[flashJob]{
		MaxSteps:    8,
		Backoff:     lineBackoff.flash,
		GiveUpAfter: flashGiveUpAfter,
		GiveUpFrom:  flashGiveUpFrom,
		NeedsPerson: errFlashSourceNotFound,
		View: func(j flashJob) jobline.View {
			return jobline.View{ID: j.ID, Stage: j.Stage, Failures: j.Failures, RetryAt: j.RetryAt, UpdatedAt: j.UpdatedAt, Terminal: j.terminal()}
		},
		Load:   func(id int64) (flashJob, error) { return p.store.ByID(id) },
		Resume: p.resumeOnStart,
		Steps:  p.steps,
		FailedStage: func(stage string) string {
			if stage == flashStageQueued {
				return flashStageWriting
			}
			return stage
		},
		Failed: func(j *flashJob, f jobline.Failure) {
			j.Retried = true
			j.Failures++
			j.Error, j.FailedStage, j.RetryAt = f.Err, f.Stage, f.RetryAt
			if f.RetryAt == "" {
				j.Stage = flashStageFailed
			}
		},
		GaveUp:    p.refreshCard,
		Restart:   p.restart,
		NotFailed: func(j flashJob) string { return "只有失败的能重跑，这条是" + flashStageLabel(j.Stage) },
		Logf:      func(format string, args ...any) { log.Printf("flash: "+format, args...) },
	})
	return p
}

// card 这条快讯现在的审核卡。
func (p *flashPipeline) card(job flashJob) map[string]any {
	id := job.ReviewedBy
	if job.Stage == flashStageChecking {
		id = job.PublishAfterCheck
	}
	if job.Stage == flashStageUnpublishing || job.Stage == flashStageOffline || (job.Stage == flashStageFailed && job.FailedStage == flashStageUnpublishing) {
		id = job.UnpublishActor
		if id == "" {
			id = job.UnpublishedBy
		}
	}
	sender, _ := p.cards.(opsChatCards)
	return renderFlashCard(job, job.flashCardState(), p.now(), job.siteName(), sender.members.name(job.CardChatID, id))
}

// delivery 往审核群发卡、改卡：没成过 5 分钟再试（改卡只有自动来源的才再试）。
func (p *flashPipeline) delivery() feishucard.Delivery {
	return feishucard.Delivery{
		Cards: p.cards,
		Logf:  func(format string, args ...any) { log.Printf("flash: "+format, args...) },
		Retry: func(id int64) { p.ScheduleAt(id, p.now().Add(feishucard.RetryDelay)) },
	}
}

func (j flashJob) cardPost() feishucard.Post {
	return feishucard.Post{MessageID: j.CardMessageID, ChatID: j.CardChatID, Hash: j.CardHash}
}

// cardOutdated 群里这张卡还在，但样子和现在该有的不一样。
func (p *flashPipeline) cardOutdated(j flashJob) bool {
	return p.cardInReviewChat(j) && !p.delivery().Current(j.cardPost(), p.card(j))
}

// submit 收下一篇；同一篇（article_id）只建一条。
func (p *flashPipeline) submit(articleID, sourceURL, callbackURL string) (flashJob, bool, error) {
	job, existing, err := p.store.create(articleID, sourceURL, callbackURL)
	if err != nil {
		return flashJob{}, false, err
	}
	if !existing {
		p.Kick(job.ID)
	}
	return job, existing, nil
}

// recover 启动时接着做没做完的，没送达的状态补推；这条线没开时什么也不做。
func (p *flashPipeline) recover() {
	if p != nil {
		p.Runner.Recover()
	}
}

// resumeOnStart 启动时这一条怎么办。
func (p *flashPipeline) resumeOnStart(j flashJob) jobline.Resume {
	if j.pendingCleanupCard() || j.pendingGroupCard() {
		return jobline.KickNow
	}
	if j.AutoPublished && j.terminal() && p.cardOutdated(j) {
		return jobline.KickNow
	}
	if j.terminal() || j.Stage == flashStageFailed {
		return jobline.Skip
	}
	// 待审核的卡在现在的群里、样子也没变就不动；上线换了卡片样子的，原位换新（stepCard）。
	if j.Stage == flashStageAwaitingReview && p.delivery().Current(j.cardPost(), p.card(j)) {
		return jobline.Skip
	}
	if (j.AutoIntake || j.Group != nil) && !j.Retried && j.Stage != flashStageAwaitingReview && j.Stage != flashStageUnpublishing {
		if _, err := p.store.Update(j.ID, func(cur *flashJob) { cur.Retried = true }); err != nil {
			log.Printf("flash: #%d 标记补跑失败，先不推进 %v", j.ID, err)
			return jobline.Skip
		}
	}
	return jobline.ResumeJob
}

// steps 一次推进走的各步。
func (p *flashPipeline) steps() func(flashJob) (bool, error) {
	checkedHere := false
	return func(job flashJob) (bool, error) {
		if job.retiredOps() {
			return false, nil
		}
		if job.pendingGroupCard() {
			p.sendGroupResult(job)
			return false, nil
		}
		switch job.Stage {
		case flashStageQueued, flashStageWriting:
			p.pushGroupFlashProgress(job)
			return true, p.stepWrite(job)
		case flashStageChecking:
			p.pushGroupFlashProgress(job)
			checkedHere = true
			return true, p.stepCheck(job)
		case flashStageAwaitingReview:
			p.stepCard(job)
			// 必须是本次推进亲自检查并首次送卡。重启、补卡的调用栈没有资格。
			if checkedHere && job.AutoIntake && job.MachineReview == reviewPass && job.CardMessageID == "" {
				if err := p.autoApproveFlash(job); err != nil {
					log.Printf("flash: #%d 未自动批准 %v", job.ID, err)
					return false, nil
				}
				approved, err := p.store.ByID(job.ID)
				if err == nil && approved.Stage == flashStagePublishing {
					checkedHere = false
					return true, nil
				}
				if err == nil && approved.Stage == flashStageAwaitingReview && p.cardInReviewChat(approved) {
					p.refreshCard(approved)
				}
			}
			return false, nil
		case flashStagePublishing:
			p.pushGroupFlashProgress(job)
			return true, p.stepPublish(job)
		case flashStageUnpublishing:
			return true, p.stepUnpublish(job)
		case flashStageRejected:
			if job.pendingCleanupCard() {
				p.refreshCard(job)
			}
		case flashStageOffline, flashStagePublished:
			if job.AutoPublished && p.cardOutdated(job) {
				p.refreshCard(job)
			}
		}
		return false, nil
	}
}

// flashGiveUpFrom 快讯的 24 小时从收稿算起；有发布意图从意图那一刻算，下线意图、人点重跑更晚就从更晚的算。
func (p *flashPipeline) cardInReviewChat(job flashJob) bool {
	return p.delivery().InChat(job.CardMessageID, job.CardChatID)
}

// stepCard 待审核：审核群里还没有这一篇的卡就发一张，有就原位更新。发卡失败不挡流程，过会儿再发。
func (p *flashPipeline) stepCard(job flashJob) {
	if job.Group != nil {
		p.sendGroupResult(job)
		return
	}
	d := p.delivery()
	if d.Cards == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if sender, ok := p.cards.(opsChatCards); ok {
		sender.prepareCardNames(ctx, p.now())
	}
	card := p.card(job)
	if d.InChat(job.CardMessageID, job.CardChatID) {
		if hash, err := d.Update(ctx, job.ID, job.CardMessageID, card, job.AutoIntake); err == nil {
			p.noteCardHash(job.ID, hash)
		}
		return
	}
	post, ok := d.Send(ctx, job.ID, card)
	if !ok {
		return
	}
	_, _ = p.store.Update(job.ID, func(j *flashJob) {
		j.CardMessageID, j.CardChatID, j.CardHash = post.MessageID, post.ChatID, post.Hash
		if j.ReviewedBy == publishStaleCleanupActor {
			j.CardUpdateState = publishNotificationStatePending
		}
	})
}

// noteCardHash 记下群里那张卡现在的样子，下次上线比对。
func (p *flashPipeline) noteCardHash(id int64, hash string) {
	_, _ = p.store.Update(id, func(j *flashJob) { j.CardHash = hash })
}

// refreshCard 状态变了把卡片原位改掉（发过卡才改）。
func (p *flashPipeline) refreshCard(job flashJob) {
	if job.pendingGroupCard() {
		p.sendGroupResult(job)
		return
	}
	d := p.delivery()
	if d.Cards == nil || job.CardMessageID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	// 重启后可能直接收到下线等动作，未经过本进程的待审发卡。只在后台改卡时读原群。
	if sender, ok := p.cards.(opsChatCards); ok && sender.chat == job.CardChatID && !job.retiredOps() && !job.pendingCleanupCard() {
		sender.prepareCardNames(ctx, p.now())
	}
	card := p.card(job)
	if job.pendingCleanupCard() {
		p.finishCleanupCard(job, card, d.Cards.Update(ctx, job.CardMessageID, card))
		return
	}
	if hash, err := d.Update(ctx, job.ID, job.CardMessageID, card, job.AutoIntake); err == nil {
		p.noteCardHash(job.ID, hash)
	}
}

func (j flashJob) pendingCleanupCard() bool {
	return j.Stage == flashStageRejected && j.ReviewedBy == publishStaleCleanupActor &&
		j.CardMessageID != "" && j.CardUpdateState == publishNotificationStatePending
}

func (j flashJob) pendingGroupCard() bool {
	return j.Group != nil && j.ReviewedBy != publishStaleCleanupActor && j.CardUpdateState == publishNotificationStatePending
}

func (p *flashPipeline) pushGroupFlashProgress(j flashJob) {
	if p == nil || p.cards == nil || j.Group == nil || j.retiredOps() {
		return
	}
	s, ok := p.cards.(opsChatCards)
	if !ok {
		return
	}
	n, err := s.notifier()
	if err != nil || n == nil || n.AppID != j.Group.AppID {
		return
	}
	cardID := j.GroupReplyID
	if !j.otherGroup() {
		cardID = j.CardMessageID
	}
	if cardID == "" {
		cardID = j.Group.ChoiceCard
	}
	if cardID == "" {
		return
	}
	title, srcName := "", ""
	if j.Draft != nil {
		title, srcName = j.Draft.Title, j.Draft.Source.Name
	} else if j.Source != nil {
		title, srcName = j.Source.Article.Title, j.Source.Article.SourceName
	}
	riskLevel := ""
	if j.Checks != nil && j.Checks.Version == j.Version {
		riskLevel = j.Checks.Risk.Level
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	var icons reviewCardIcons
	if p.icons != nil {
		icons = p.icons.forNotifier(ctx, n)
	}
	card := groupintake.FlashProgressCard(groupintake.FlashProgressState{
		Stage:      j.Stage,
		Title:      title,
		SourceName: srcName,
		SourceURL:  j.Group.URL,
		CreatedAt:  j.CreatedAt,
		RiskLevel:  riskLevel,
		Forced:     j.FlashForced,
	}, p.now(), icons)
	_, _ = n.replyToGroup(ctx, *j.Group, cardID, card)
}

// 有选项卡就改原卡，带类型的指令只发一次结果。投递失败只补卡，不再跑一遍发布。
func (p *flashPipeline) sendGroupResult(j flashJob) {
	if p.cards == nil || j.Group == nil || p.cards.ChatID() != j.Group.ReviewChat() || j.Group.ReviewChat() != foodTalksAutoOpsChatID() {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var n *feishuNotifier
	var err error
	if s, ok := p.cards.(opsChatCards); ok {
		n, err = s.notifier()
		if err == nil && n.AppID != j.Group.AppID {
			err = errors.New("群消息应用已变化，不能改用其他应用投递")
		}
		if err == nil {
			s.prepareCardNames(ctx, p.now())
		}
	}
	card := p.card(j)
	id := j.CardMessageID
	state := j.flashCardState()
	if err == nil && j.needsOpsCard(state, id) {
		switch {
		case id != "" && n != nil:
			err = n.updateCard(ctx, id, card)
		case id != "":
			err = p.cards.Update(ctx, id, card)
		case n != nil:
			if !j.Group.CrossChat() {
				id, err = n.replyCardWithUUID(ctx, j.Group.MessageID, card, j.Group.ReviewUUID())
			} else {
				id, err = n.sendCardWithUUID(ctx, card, j.Group.ReviewUUID())
			}
		default:
			id, err = p.cards.Send(ctx, card)
		}
	}
	reply := j.GroupReplyID
	if j.otherGroup() {
		if n == nil {
			err = errors.Join(err, errors.New("未配置回执应用"))
		} else if n.AppID == j.Group.AppID {
			var receipt map[string]any
			if j.Group.Direct && state == opsAwaiting {
				// 私聊本人收到拦截/待核快讯时，直接给出含「强制发布（确认弹窗）」与「修改 / 不发」的完整操作卡。
				receipt = card
			} else {
				body := ""
				if j.Draft != nil {
					body = strings.Join(j.Draft.Body, "\n")
				}
				link := j.FlashURL
				if state != opsCardPublished {
					link = j.DuplicateOf
				}
				why := strings.TrimSpace(j.SkipReason)
				if why == "" && j.Checks != nil && j.Checks.Risk.Level == riskcheck.LevelBlock {
					why = "风险检查判定存在高风险"
				}
				receipt = groupReceipt("快讯", state, newFlashJobSummary(j).Title, link, j.Group.URL, "", body, why)
			}
			var replyErr error
			reply, replyErr = n.replyToGroup(ctx, *j.Group, reply, receipt)
			err = errors.Join(err, replyErr)
		}
	}
	if !j.pendingGroupCard() {
		if err == nil {
			p.noteCardHash(j.ID, feishucard.Fingerprint(card))
		}
		return
	}
	p.finishTrackedCard(j, id, reply, card, err)
}

// 清理决定已经落盘。飞书暂时没接到就只重试改卡，过期就到此为止。
func (p *flashPipeline) finishCleanupCard(job flashJob, card map[string]any, sendErr error) {
	if sendErr == nil && job.otherGroup() && job.GroupReplyID != "" {
		if s, ok := p.cards.(opsChatCards); ok {
			if n, nErr := s.notifier(); nErr == nil && n != nil && n.AppID == job.Group.AppID {
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				receipt := groupReceipt("快讯", opsClosed, newFlashJobSummary(job).Title, "", job.Group.URL, "", "", staleReviewReason)
				_, _ = n.replyToGroup(ctx, *job.Group, job.GroupReplyID, receipt)
			}
		}
	}
	p.finishTrackedCard(job, job.CardMessageID, "", card, sendErr)
}

func (p *flashPipeline) finishTrackedCard(job flashJob, messageID, replyID string, card map[string]any, sendErr error) {
	updated, changed, err := p.store.UpdateIf(job.ID, func(j flashJob) bool {
		return (j.pendingCleanupCard() || j.pendingGroupCard()) && j.CardMessageID == job.CardMessageID && j.Stage == job.Stage && j.Version == job.Version
	}, func(j *flashJob) {
		j.CardUpdateAttempts++
		j.CardUpdateState = cardDeliveryState(sendErr, j.CardUpdateAttempts)
		// 两处投递分别记账。即使另一处失败，重试也只改已送达的原卡。
		if messageID != "" {
			j.CardMessageID = messageID
		}
		if replyID != "" {
			j.GroupReplyID = replyID
		}
		if sendErr == nil {
			j.CardHash = feishucard.Fingerprint(card)
		}
	})
	if err != nil {
		log.Printf("flash: #%d 记录旧卡更新结果失败：%v", job.ID, err)
		return
	}
	if changed && sendErr != nil && updated.CardUpdateState != publishNotificationStateExpired {
		log.Printf("flash: #%d 更新旧卡失败：%v", job.ID, sendErr)
		if updated.pendingCleanupCard() || updated.pendingGroupCard() {
			p.ScheduleAt(job.ID, p.now().Add(publishNotificationRetryDelay(updated.CardUpdateAttempts)))
		}
	}
}

func (j *flashJob) startPublication(operator, now string) {
	j.Stage = flashStagePublishing
	j.ReviewedBy = operator
	j.ReviewedAt = now
	j.PublishIntentAt = now
	j.clearFailure()
}

// approve 人点了通过：这一版查过、没有挡发布的风险，才进发布。
func (p *flashPipeline) approve(id int64, version int, operator string) (flashJob, error) {
	return p.approveFlash(id, version, operator, false)
}

// forceApprove 人在确认后果自负后点强制发布：放宽 block 风险阻断，保留版本与已检查核对。
func (p *flashPipeline) forceApprove(id int64, version int, operator string) (flashJob, error) {
	return p.approveFlash(id, version, operator, true)
}

func (p *flashPipeline) approveFlash(id int64, version int, operator string, force bool) (flashJob, error) {
	job, err := p.store.ByID(id)
	if err != nil {
		return flashJob{}, err
	}
	blocked := func(j flashJob) string {
		r := flashApproveBlocked(j, version)
		if force && r == flashRiskBlocked {
			return ""
		}
		return r
	}
	if reason := blocked(job); reason != "" {
		return job, errors.New(reason)
	}
	now := p.now().UTC().Format(time.RFC3339)
	updated, swapped, err := p.store.UpdateIf(id, func(j flashJob) bool { return blocked(j) == "" }, func(j *flashJob) {
		j.FlashForced = force && j.Checks != nil && j.Checks.Risk.Level == riskcheck.LevelBlock
		if j.FlashForced {
			j.History = append(j.History, opsAction{Action: publishReviewForceApprove, By: operator, At: now, Reason: "无视高风险强制发布"})
		}
		j.startPublication(operator, now)
	})
	if err != nil {
		return flashJob{}, err
	}
	if !swapped {
		return updated, errors.New("卡片不是最新的，请看最新一版")
	}
	p.Kick(id)
	return updated, nil
}

const (
	flashCheckPending = "这一版还没查完"
	flashRiskBlocked  = "风险检查判了不能发，先修改"
)

func flashApproveBlocked(j flashJob, version int) string {
	switch {
	case j.Stage == flashStagePublishing || j.Stage == flashStagePublished:
		return "已经通过了"
	case j.Stage != flashStageAwaitingReview:
		return "这条现在不能发（" + flashStageLabel(j.Stage) + "）"
	case j.Version != version:
		return "稿子改过了，请看最新一版再点"
	case j.Checks == nil || j.Checks.Version != j.Version:
		return flashCheckPending
	case j.Checks.Risk.Level == riskcheck.LevelBlock:
		return flashRiskBlocked
	}
	return ""
}

// 建快讯时已经要求官网公开。即使读回或下线失败，也不能只把本地任务记成不发。
func (j flashJob) failedAfterCreation() bool {
	return j.Stage == flashStageFailed && j.FlashID > 0
}

// 发布尝试不会改变草稿版本。旧卡上的不发也必须在写锁内核对是否已发出过建稿请求。
func (j flashJob) rejectAfterPublishReason() string {
	if j.failedAfterCreation() {
		return "这条快讯已经传到官网，不能选不发，请核对官网状态"
	}
	if j.Stage == flashStageFailed && j.publishOutcomeUnknown() {
		return "这条快讯可能已经传到官网，不能选不发，请先核对官网状态"
	}
	return ""
}

func (p *flashPipeline) reject(id int64, version int, operator string, reasons ...string) (flashJob, error) {
	now := p.now().UTC().Format(time.RFC3339)
	updated, swapped, err := p.store.UpdateIf(id, func(j flashJob) bool {
		return operator != publishStaleCleanupActor && j.Version == version &&
			(j.Stage == flashStageAwaitingReview || j.Stage == flashStageChecking || j.Stage == flashStageFailed && !j.AutoPublished && j.rejectAfterPublishReason() == "")
	}, func(j *flashJob) {
		j.rejectReview(operator, now, optionalReason(reasons))
	})
	if err != nil {
		return flashJob{}, err
	}
	if !swapped {
		if reason := updated.rejectAfterPublishReason(); reason != "" {
			return updated, errors.New(reason)
		}
		return updated, errors.New("这条已经处理过了（" + flashStageLabel(updated.Stage) + "）")
	}
	if updated.otherGroup() {
		p.Kick(id)
	}
	return updated, nil
}

// 人工不发由按钮回调带回新卡，系统关卡要把原卡更新和审核决定一起记下。
func (j *flashJob) rejectReview(by, at, reason string) {
	j.Stage = flashStageRejected
	j.opsRecord.reject(by, at, reason)
	j.ReviewedBy, j.ReviewedAt, j.RetryAt = by, at, ""
	if by == publishStaleCleanupActor {
		j.RejectNote = ""
		if j.CardMessageID != "" && j.CardUpdateState != publishNotificationStateExpired {
			j.CardUpdateState = publishNotificationStatePending
		}
	}
}

// edit 人在卡上改好标题、正文点了改好并发布：版本加一、重新查，查完能发就直接发（stepCheck），不用再点一次。
func (p *flashPipeline) edit(id int64, version int, title, body, operator string) (flashJob, error) {
	title = strings.TrimSpace(title)
	paragraphs := splitFlashParagraphs(body)
	if title == "" || len(paragraphs) == 0 {
		return flashJob{}, errors.New("标题和正文都要有")
	}
	updated, swapped, err := p.store.UpdateIf(id, func(j flashJob) bool {
		return (j.Stage == flashStageAwaitingReview || j.Stage == flashStageChecking) && j.Version == version && j.Draft != nil
	}, func(j *flashJob) {
		draft := *j.Draft
		draft.Title = title
		draft.Body = paragraphs
		j.Draft = &draft
		j.Version++
		j.EditedBy = operator
		j.PublishAfterCheck = operator
		j.Checks = nil
		j.machineReview = machineReview{}
		j.Stage = flashStageChecking
	})
	if err != nil {
		return flashJob{}, err
	}
	if !swapped {
		return updated, errors.New("卡片不是最新的，请看最新一版再改")
	}
	p.Kick(id)
	return updated, nil
}

// splitFlashParagraphs 改字框里一行一段（空行也算分段）。
func splitFlashParagraphs(body string) []string {
	var out []string
	for _, line := range strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			out = append(out, line)
		}
	}
	return out
}

// flashesCreatedSince 建过但没记上编号时认回用：按标题找记下尝试那一刻（since）之后才建出来的同题快讯
// （别的任务早先发过的同题旧快讯不认），列表新的在前。客户投稿沿用不限定发布状态的查询。
func (p *flashPipeline) restart(j *flashJob) {
	stage := j.FailedStage
	if stage == "" {
		stage = flashStageWriting
	}
	if stage == flashStagePublishing {
		if j.PublishAttempts == 0 {
			j.PublishIntentAt = p.now().UTC().Format(time.RFC3339)
		}
	} else {
		j.RetryStartedAt = p.now().UTC().Format(time.RFC3339)
	}
	j.Stage = stage
	j.Retried = true
	j.Failures, j.RetryAt = 0, ""
}

func flashStageLabel(stage string) string {
	switch stage {
	case flashStageQueued:
		return "排队中"
	case flashStageWriting:
		return "写稿中"
	case flashStageChecking:
		return "检查中"
	case flashStageAwaitingReview:
		return "待审核"
	case flashStagePublishing:
		return "发布中"
	case flashStagePublished:
		return "已发布"
	case flashStageOffline:
		return "已下线"
	case flashStageUnpublishing:
		return "下线中"
	case flashStageRejected:
		return "不发"
	case flashStageSkipped:
		return "不写"
	case flashStageFailed:
		return "失败"
	}
	return stage
}

// monitorFlash 要找人的快讯篇数（口径 lineNeedsPerson）；任务库读不了算一篇。
func (p *flashPipeline) monitorFlash(now time.Time) (int, opsSafety) {
	if p == nil {
		return 0, opsSafety{}
	}
	n, jobs := p.NeedsPerson(now)
	return n, flashSafety(jobs, now)
}
