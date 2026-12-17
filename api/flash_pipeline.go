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
	"fmt"
	"log"
	"net"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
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
	if j.pendingCleanupCard() {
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
	if j.AutoIntake && !j.Retried && j.Stage != flashStageAwaitingReview && j.Stage != flashStageUnpublishing {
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
		switch job.Stage {
		case flashStageQueued, flashStageWriting:
			return true, p.stepWrite(job)
		case flashStageChecking:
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
func flashGiveUpFrom(job flashJob, now time.Time) time.Time {
	started := now
	if t, err := time.Parse(time.RFC3339, job.CreatedAt); err == nil {
		started = t
	}
	if job.PublishIntentAt != "" {
		if t, err := time.Parse(time.RFC3339, job.PublishIntentAt); err == nil {
			started = t
		}
	}
	for _, stamp := range []string{job.UnpublishIntentAt, job.RetryStartedAt} {
		if t, err := time.Parse(time.RFC3339, stamp); err == nil && t.After(started) {
			started = t
		}
	}
	return started
}

const flashSourceErrorPrefix = "取原文："

// stepWrite 取原文 → 判该不该写 → 照规范写。
func (p *flashPipeline) stepWrite(job flashJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	if job.Stage == flashStageQueued {
		if _, err := p.store.Update(job.ID, func(j *flashJob) { j.Stage = flashStageWriting }); err != nil {
			return err
		}
	}
	src, err := p.source(ctx, job.ArticleID)
	if err != nil {
		return fmt.Errorf(flashSourceErrorPrefix+"%w", err)
	}
	eventID := ""
	if src.Event != nil {
		eventID = src.Event.ID
	}
	if reason := flashSkipReason(src); reason != "" {
		return p.skip(job.ID, src, eventID, reason, "")
	}
	if dup, ok := p.sameEventJob(job, eventID); ok {
		return p.skip(job.ID, src, eventID, "同一件事已经有快讯任务 #"+strconv.FormatInt(dup, 10), "")
	}
	var earliest *flashSourceDoc
	if r, ok := src.earliestOtherReport(); ok {
		if doc, err := p.source(ctx, r.ArticleID); err == nil {
			earliest = &doc
		} else {
			log.Printf("flash: #%d 取更早的那篇（%s）没成，只照这篇写：%v", job.ID, r.SourceName, err)
		}
	}
	spec, err := p.spec(ctx)
	if err != nil {
		return err
	}
	recent := p.siteRecent(ctx, job)
	usage := &aiUsage{}
	result, err := p.writer.write(withAIUsage(ctx, usage), spec, src, earliest, recent)
	spent := usage.snapshot()
	if err != nil {
		p.addUsage(job.ID, spent)
		return err
	}
	if result.Skip != "" || result.DuplicateOf != "" {
		reason := result.Skip
		if result.DuplicateOf != "" {
			reason = "FoodTalks 网站已经发过同一件事"
		}
		p.addUsage(job.ID, spent)
		return p.skip(job.ID, src, eventID, reason, result.DuplicateOf)
	}
	if src.hasFlag("verify") || src.hasFlag("controversy") {
		if len(result.Draft.Hints) == 0 {
			result.Draft.Hints = []string{"资讯订阅判这篇的说法有待核实或有争议，发布前请对一下原文"}
		}
	}
	_, err = p.store.Update(job.ID, func(j *flashJob) {
		j.Source = &src
		j.Earliest = earliest
		j.EventID = eventID
		j.SpecRevision = spec.Revision
		j.SpecNote = spec.Stale
		j.Version = 1
		j.Draft = &result.Draft
		j.Checks = &flashChecks{Version: 1, Unsupported: result.Unsupported, Avoid: result.Avoid}
		j.Usage = addTokenUsage(j.Usage, spent)
		j.Stage = flashStageChecking
		j.clearFailure()
	})
	return err
}

// flashSkipReason 资讯订阅已经判了不该写的。
func flashSkipReason(src flashSourceDoc) string {
	if src.Judgment != nil && strings.TrimSpace(src.Judgment.HardFilter) != "" {
		return "资讯订阅判定不写：" + src.Judgment.HardFilter
	}
	if src.hasFlag("sponsored") {
		return "资讯订阅判定是推广稿，不写"
	}
	return ""
}

func (p *flashPipeline) skip(id int64, src flashSourceDoc, eventID, reason, duplicateOf string) error {
	job, err := p.store.Update(id, func(j *flashJob) {
		j.Source = &src
		j.EventID = eventID
		j.Stage = flashStageSkipped
		j.machineReview = machineReview{reviewBlock, reason}
		j.SkipReason = reason
		j.DuplicateOf = duplicateOf
		j.clearFailure()
	})
	if err == nil {
		log.Printf("flash: #%d 不写：%s %s", job.ID, reason, duplicateOf)
	}
	return err
}

// sameEventJob 同一件事（资讯订阅的事件编号）已有一条没被驳回、没失败的快讯任务。
func (p *flashPipeline) sameEventJob(job flashJob, eventID string) (int64, bool) {
	if eventID == "" {
		return 0, false
	}
	jobs, err := p.store.List()
	if err != nil {
		return 0, false
	}
	for _, j := range jobs {
		if j.target() != job.target() || j.ID == job.ID || j.EventID != eventID {
			continue
		}
		switch j.Stage {
		case flashStageRejected, flashStageFailed, flashStageSkipped, flashStageOffline:
			continue
		}
		if j.ID < job.ID {
			return j.ID, true
		}
	}
	return 0, false
}

// siteRecent 网站最近的快讯和资讯标题，给模型判同一件事。读不到就不给（发布前还会按标题查一次）。
func (p *flashPipeline) siteRecent(ctx context.Context, job flashJob) []string {
	if p.site == nil {
		return nil
	}
	site, err := p.site(job.siteKey())
	if err != nil {
		return nil
	}
	list, err := p.catalog.opsRows(ctx, site, p.now(), false)
	if err != nil {
		log.Printf("flash: 读网站最近标题没成：%v", err)
		return nil
	}
	var out []string
	for _, flash := range []bool{true, false} {
		label := "资讯 "
		if flash {
			label = "快讯 "
		}
		count := 0
		for _, r := range list.rows {
			if r.Flash != flash {
				continue
			}
			out = append(out, label+flashDay(r.publishedAt)+" "+r.title)
			count++
			if count >= flashSiteRecent {
				break
			}
		}
	}
	return out
}

func flashDay(raw string) string {
	if len(raw) >= 10 {
		return raw[:10]
	}
	return raw
}

func addTokenUsage(a, b aiTokenUsage) aiTokenUsage {
	return aiTokenUsage{Calls: a.Calls + b.Calls, InputTokens: a.InputTokens + b.InputTokens,
		CachedInputTokens: a.CachedInputTokens + b.CachedInputTokens, OutputTokens: a.OutputTokens + b.OutputTokens,
		ReasoningTokens: a.ReasoningTokens + b.ReasoningTokens}
}

func (p *flashPipeline) addUsage(id int64, spent aiTokenUsage) {
	if spent.Calls == 0 {
		return
	}
	_, _ = p.store.Update(id, func(j *flashJob) { j.Usage = addTokenUsage(j.Usage, spent) })
}

// stepCheck 对当前这一版查：人改过的重新对原文、查不推荐说法；每一版都查风险（发布线同一套）。
func (p *flashPipeline) stepCheck(job flashJob) error {
	if job.Draft == nil || job.Source == nil {
		return errors.New("没有稿子可查")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	usage := &aiUsage{}
	ctx = withAIUsage(ctx, usage)
	checks := flashChecks{Version: job.Version}
	if job.Checks != nil && job.Checks.Version == job.Version {
		checks = *job.Checks
	} else {
		spec, err := p.spec(ctx)
		if err != nil {
			return err
		}
		unsupported, err := p.writer.verify(ctx, spec, *job.Draft, *job.Source, job.Earliest)
		if err != nil {
			p.addUsage(job.ID, usage.snapshot())
			return fmt.Errorf("对原文：%w", err)
		}
		checks.Unsupported = unsupported
		checks.Avoid = flashAvoidHits(*job.Draft, spec)
	}
	who := "快讯 #" + strconv.FormatInt(job.ID, 10)
	checks.Risk = riskcheck.OrFallback(p.risk(ctx, job.Draft.Title, strings.Join(job.Draft.Body, "\n\n"), who))
	now := p.now().UTC().Format(time.RFC3339)
	checks.CheckedAt = now
	spent := usage.snapshot()
	version := job.Version
	job.Checks = &checks
	evidence := flashReviewEvidence(job)
	if site, readErr := p.site(job.siteKey()); readErr != nil {
		evidence.lookupErr = readErr
	} else {
		evidence.duplicate, evidence.lookupErr = p.catalog.matchOps(ctx, site, flashCandidate(job), job.ID, p.now(), false)
	}
	grade := evidence.grade(p.now())
	enabled := job.AutoIntake && flashOpsLine.policy().enabled
	updated, swapped, err := p.store.UpdateIf(job.ID, func(j flashJob) bool {
		return j.Stage == flashStageChecking && j.Version == version
	}, func(j *flashJob) {
		j.Checks = &checks
		j.machineReview = grade
		j.Usage = addTokenUsage(j.Usage, spent)
		j.Stage = flashStageAwaitingReview
		j.clearFailure()
		if enabled && grade.MachineReview == reviewBlock && j.PublishAfterCheck == "" {
			j.Stage = flashStageSkipped
			j.SkipReason = grade.MachineReviewReason
			j.DuplicateOf = evidence.duplicate.Link
			return
		}
		// 改好并发布：这一版查完能发就直接发（和点发布同一道关），不能发就留在待审核，卡上照常显示风险。
		if operator := j.PublishAfterCheck; operator != "" {
			j.PublishAfterCheck = ""
			if flashApproveBlocked(*j, j.Version) == "" {
				j.Stage = flashStagePublishing
				j.ReviewedBy = operator
				j.ReviewedAt = now
				j.PublishIntentAt = now
			}
		}
	})
	if err == nil && swapped && updated.Stage == flashStageSkipped && updated.CardMessageID != "" {
		p.refreshCard(updated)
	}
	if err == nil && !swapped {
		p.addUsage(job.ID, spent) // 查的时候人又改了一版：这一轮作废，下一轮查新的
	}
	return err
}

// cardInReviewChat 这一篇的卡就在现在的审核群里（没记群的老卡算不在）。
func (p *flashPipeline) cardInReviewChat(job flashJob) bool {
	return p.delivery().InChat(job.CardMessageID, job.CardChatID)
}

// stepCard 待审核：审核群里还没有这一篇的卡就发一张，有就原位更新。发卡失败不挡流程，过会儿再发。
func (p *flashPipeline) stepCard(job flashJob) {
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

// 清理决定已经落盘。飞书暂时没接到就只重试改卡，过期就到此为止。
func (p *flashPipeline) finishCleanupCard(job flashJob, card map[string]any, sendErr error) {
	updated, changed, err := p.store.UpdateIf(job.ID, func(j flashJob) bool {
		return j.pendingCleanupCard() && j.CardMessageID == job.CardMessageID
	}, func(j *flashJob) {
		j.CardUpdateAttempts++
		j.CardUpdateState = cardDeliveryState(sendErr, j.CardUpdateAttempts)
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
		if updated.pendingCleanupCard() {
			p.ScheduleAt(job.ID, p.now().Add(publishNotificationRetryDelay(updated.CardUpdateAttempts)))
		}
	}
}

// approve 人点了通过：这一版查过、没有挡发布的风险，才进发布。
func (p *flashPipeline) approve(id int64, version int, operator string) (flashJob, error) {
	job, err := p.store.ByID(id)
	if err != nil {
		return flashJob{}, err
	}
	if reason := flashApproveBlocked(job, version); reason != "" {
		return job, errors.New(reason)
	}
	now := p.now().UTC().Format(time.RFC3339)
	updated, swapped, err := p.store.UpdateIf(id, func(j flashJob) bool { return flashApproveBlocked(j, version) == "" }, func(j *flashJob) {
		j.Stage = flashStagePublishing
		j.ReviewedBy = operator
		j.ReviewedAt = now
		j.PublishIntentAt = now
		j.clearFailure()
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
func flashesCreatedSince(ctx context.Context, site interface {
	SearchFlashes(context.Context, string, int) ([]foodtalks.Flash, error)
}, title, since string) ([]foodtalks.Flash, error) {
	found, err := site.SearchFlashes(ctx, title, 20)
	if err != nil {
		return nil, err
	}
	return matchingFlashesSince(found, title, since), nil
}

func matchingFlashesSince(found []foodtalks.Flash, title, since string) []foodtalks.Flash {
	var out []foodtalks.Flash
	for _, f := range found {
		if strings.TrimSpace(f.Title) == strings.TrimSpace(title) && flashCreatedSince(f, since) {
			out = append(out, f)
		}
	}
	return out
}

// flashCreatedSince 给两边时钟差留 2 分钟余量，读不出时间的不认。
func flashCreatedSince(f foodtalks.Flash, intent string) bool {
	at, err := time.ParseInLocation("2006-01-02 15:04:05", strings.TrimSpace(f.PublishTime), beijing.Zone)
	if err != nil {
		return false
	}
	since, err := time.Parse(time.RFC3339, intent)
	if err != nil {
		return false
	}
	return !at.Before(since.Add(-2 * time.Minute))
}

// stepPublish 发到 FoodTalks：先找再建，建了马上记编号，再读回确认看得见。
func (p *flashPipeline) stepPublish(job flashJob) error {
	if job.Draft == nil {
		return errors.New("没有稿子可发")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	site, err := p.site(job.siteKey())
	if err != nil {
		return fmt.Errorf("FoodTalks 没配：%w", err)
	}
	unlock := flashOpsLine.lockRelease(job.siteKey(), job.ReviewedBy == publishAutoPublishActor)
	defer unlock()
	id := job.FlashID
	if id == 0 && job.PublishAttempts > 0 {
		found, err := site.SearchPublishedFlashes(ctx, job.Draft.Title, 20)
		if err != nil {
			return fmt.Errorf("发之前按标题查 FoodTalks 快讯：%w", err)
		}
		for _, f := range matchingFlashesSince(found, job.Draft.Title, job.PublishIntentAt) {
			if job.ReviewedBy == publishAutoPublishActor {
				detail, err := site.GetFlash(ctx, f.ID)
				if err != nil {
					return err
				}
				if detail.ID != f.ID || siteBody(detail.Content) != siteBody(foodtalks.FlashHTML(job.publishedBody())) || !strings.Contains(detail.Content, flashAutoAINote) || detail.SourceURL != job.Draft.Source.URL {
					continue
				}
			}
			id = f.ID
			break
		}
	}
	if id == 0 {
		match, err := p.catalog.matchOps(ctx, site, flashCandidate(job), job.ID, p.now(), true)
		if err != nil {
			if job.ReviewedBy == publishAutoPublishActor && job.PublishAttempts == 0 {
				return p.holdFlash(job, "FoodTalks 查重没完成，请人工核实")
			}
			return fmt.Errorf("FoodTalks 查重没完成：%w", err)
		}
		if match.found() {
			updated, err := p.store.Update(job.ID, func(j *flashJob) {
				j.Stage = flashStageSkipped
				j.SkipReason = match.reason()
				j.machineReview = machineReview{reviewBlock, j.SkipReason}
				j.DuplicateOf = match.Link
			})
			if err == nil {
				p.refreshCard(updated)
			}
			return err
		}
		if job.ReviewedBy == publishAutoPublishActor {
			if job.PublishAttempts != 0 {
				return fmt.Errorf("上次自动建快讯结果不明，未认回原稿，请核对，不会再次创建")
			}
			if reason := p.flashReleaseProblem(job); reason != "" {
				return p.holdFlash(job, reason)
			}
		}
		_, claimed, err := p.store.UpdateIf(job.ID, func(cur flashJob) bool {
			return cur.Stage == flashStagePublishing && cur.Version == job.Version && cur.ReviewedBy == job.ReviewedBy && cur.PublishIntentAt == job.PublishIntentAt && cur.PublishAttempts == job.PublishAttempts && cur.FlashID == 0
		}, func(j *flashJob) { j.PublishAttempts++ })
		if err != nil || !claimed {
			return err
		}
		created, err := site.CreateFlash(ctx, foodtalks.NewFlash{
			Title:     job.Draft.Title,
			Content:   foodtalks.FlashHTML(job.publishedBody()),
			SourceURL: job.Draft.Source.URL,
			Publish:   true,
		})
		if err != nil {
			return fmt.Errorf("FoodTalks 建快讯：%w（%s）", err, flashCreateOutcome(err))
		}
		id = created
		if _, err := p.store.Update(job.ID, func(j *flashJob) { j.FlashID = id }); err != nil {
			return err
		}
	}
	got, err := site.GetFlash(ctx, id)
	if err != nil {
		if _, uerr := p.store.Update(job.ID, func(j *flashJob) { j.FlashID = id }); uerr != nil {
			return uerr
		}
		return fmt.Errorf("建好了 %d，读回没成：%w", id, err)
	}
	if got.ID != id {
		return errors.New("快讯读回编号不符")
	}
	if !got.Live() {
		return fmt.Errorf("FoodTalks 快讯 %d 读回不是公开状态（发布 %d、下架 %d）", id, got.PublishStatus, got.IsBanned)
	}
	published, err := p.store.Update(job.ID, func(j *flashJob) {
		j.FlashID = id
		j.FlashURL = job.flashURL(id)
		j.PublishedAt = p.now().UTC().Format(time.RFC3339)
		if j.ReviewedBy == publishAutoPublishActor {
			j.published(j.PublishedAt)
		}
		j.Stage = flashStagePublished
		j.clearFailure()
	})
	if err != nil {
		return err
	}
	log.Printf("flash: #%d 已发到 FoodTalks 快讯 %d", job.ID, id)
	p.refreshCard(published)
	return nil
}

// publishedBody 不改卡上原稿。编辑把旧说明一起粘进正文，发送时也只保留一行。
func (j flashJob) publishedBody() []string {
	note := flashAINote
	if j.ReviewedBy == publishAutoPublishActor {
		note = flashAutoAINote
	}
	body := make([]string, 0, len(j.Draft.Body)+1)
	for _, paragraph := range j.Draft.Body {
		if s := strings.TrimSpace(paragraph); s != flashAINote && s != flashAutoAINote {
			body = append(body, paragraph)
		}
	}
	return append(body, note)
}

// flashCreateOutcome 建快讯失败时说清楚建没建上：网络断在中间的不知道，下次先找再建。
func flashCreateOutcome(err error) string {
	if classifyFoodTalksWrite(err) == foodTalksBusinessError {
		return "FoodTalks 拒了，没建上"
	}
	var netErr net.Error
	if errors.As(err, &netErr) || errors.Is(err, context.DeadlineExceeded) {
		return "不知道建没建上，下次先按标题找"
	}
	return "下次先按标题找再建"
}

// restart 人点重跑：回到没成的那一步。发布那一步还没调过新建的，重记发布意图；别的步重新给 24 小时，保留首次收稿时间。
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
