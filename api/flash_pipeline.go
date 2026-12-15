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
)

const (
	flashGiveUpAfter = 24 * time.Hour
	flashConcurrent  = 2
	flashSiteRecent  = 50 // 写稿时给模型看的网站最近快讯、资讯各几条
)

var flashRetryDelays = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}

// 快讯发到哪个 FoodTalks。2026-11-29 用户定：新流程先发测试站，伙伴在群里审、看效果；
// 用户说上正式站，才把中台 FLASH_FOODTALKS_TARGET 改成 production。文章那条线不受影响，照旧发正式站。
// 两个站的客户端、网址、站名只在 foodtalks_site.go。

// 两站的标识只在这里写，依据真正批准发布的人选择。
const (
	flashAINote     = "本文由 AI 辅助生成，经编辑审核"
	flashAutoAINote = "本文由 AI 生成"
)

// flashSiteFromEnv 新收的快讯发哪个站（建单时记在任务上）。
func flashSiteFromEnv() foodTalksSite { return foodTalksSiteNamed(flashFoodTalksTarget()) }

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

// flashSiteClient 快讯写的客户端（正式站的挂流水线的凭证健康，见 foodTalksClients）。
func flashSiteClient(sites foodTalksClients) func(string) (foodTalksFlashAPI, error) {
	return func(key string) (foodTalksFlashAPI, error) {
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

// flashCards 往审核群发卡、改卡；nil 表示不发卡。
type flashCards interface {
	chatID() string
	send(ctx context.Context, card map[string]any) (string, error)
	update(ctx context.Context, messageID string, card map[string]any) error
}

type flashPipeline struct {
	catalog *siteCatalog
	store   *flashJobStore
	source  func(ctx context.Context, articleID string) (flashSourceDoc, error)
	spec    func(ctx context.Context) (flashSpec, error)
	writer  flashWriter
	risk    func(ctx context.Context, title, body, who string) (publishRiskAssessment, error)
	site    func(string) (foodTalksFlashAPI, error)
	cards   flashCards
	now     func() time.Time

	*jobRunner // 排队、到点重试（job_runner.go）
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
	p.jobRunner = newJobRunner(flashConcurrent, p.advance)
	return p
}

// card 这条快讯现在的审核卡。
func (p *flashPipeline) card(job flashJob) map[string]any {
	return buildFlashCard(job, p.now(), job.siteName())
}

// submit 收下一篇；同一篇（article_id）只建一条。
func (p *flashPipeline) submit(articleID, sourceURL, callbackURL string) (flashJob, bool, error) {
	job, existing, err := p.store.create(articleID, sourceURL, callbackURL)
	if err != nil {
		return flashJob{}, false, err
	}
	if !existing {
		p.kick(job.ID)
	}
	return job, existing, nil
}

// recover 启动时接着做没做完的，没送达的状态补推。
func (p *flashPipeline) recover() {
	if p == nil {
		return
	}
	p.store.requeueStatusCallbacks()
	p.store.callbacks.startSending()
	jobs, err := p.store.list()
	if err != nil {
		log.Printf("flash: WARN 读快讯任务失败：%v", err)
		return
	}
	for _, j := range jobs {
		if j.pendingCleanupCard() {
			p.kick(j.ID)
			continue
		}
		if j.AutoPublished && j.terminal() && p.cardInReviewChat(j) && j.CardHash != reviewCardFingerprint(p.card(j)) {
			p.kick(j.ID)
			continue
		}
		if j.terminal() || j.Stage == flashStageFailed {
			continue
		}
		// 待审核的卡在现在的群里、样子也没变就不动；上线换了卡片样子的，原位换新（stepCard）。
		if j.Stage == flashStageAwaitingReview && (p.cards == nil || (p.cardInReviewChat(j) && j.CardHash == reviewCardFingerprint(p.card(j)))) {
			continue
		}
		if j.AutoIntake && !j.Retried && j.Stage != flashStageAwaitingReview && j.Stage != flashStageUnpublishing {
			if _, err := p.store.update(j.ID, func(cur *flashJob) { cur.Retried = true }); err != nil {
				log.Printf("flash: #%d 标记补跑失败，先不推进 %v", j.ID, err)
				continue
			}
		}
		if at, err := time.Parse(time.RFC3339, j.RetryAt); err == nil && at.After(p.now()) {
			p.scheduleAt(j.ID, at)
			continue
		}
		p.kick(j.ID)
	}
}

// advance 一步一步走，直到要等人、到头、或排了重试。
func (p *flashPipeline) advance(id int64) {
	checkedHere := false
	for i := 0; i < 8; i++ {
		job, err := p.store.byID(id)
		if err != nil {
			log.Printf("flash: WARN #%d %v", id, err)
			return
		}
		var stepErr error
		switch job.Stage {
		case flashStageQueued, flashStageWriting:
			stepErr = p.stepWrite(job)
		case flashStageChecking:
			stepErr = p.stepCheck(job)
			checkedHere = true
		case flashStageAwaitingReview:
			p.stepCard(job)
			// 必须是本次推进亲自检查并首次送卡。重启、补卡的调用栈没有资格。
			if checkedHere && job.AutoIntake && job.MachineReview == reviewPass && job.CardMessageID == "" {
				if err := p.autoApproveFlash(job); err != nil {
					log.Printf("flash: #%d 未自动批准 %v", id, err)
					return
				}
				approved, err := p.store.byID(id)
				if err == nil && approved.Stage == flashStagePublishing {
					checkedHere = false
					continue
				}
				if err == nil && approved.Stage == flashStageAwaitingReview && p.cardInReviewChat(approved) {
					p.refreshCard(approved)
				}
			}
			return
		case flashStagePublishing:
			stepErr = p.stepPublish(job)
		case flashStageUnpublishing:
			stepErr = p.stepUnpublish(job)
		case flashStageRejected:
			if job.pendingCleanupCard() {
				p.refreshCard(job)
			}
			return
		case flashStageOffline, flashStagePublished:
			if job.AutoPublished && p.cardInReviewChat(job) && job.CardHash != reviewCardFingerprint(p.card(job)) {
				p.refreshCard(job)
			}
			return
		default:
			return
		}
		if stepErr != nil {
			p.fail(job, stepErr)
			return
		}
	}
}

// fail 这一步没成：没到 24 小时就排下一次，到了就落 failed。
func (p *flashPipeline) fail(job flashJob, cause error) {
	stage := job.Stage
	if stage == flashStageQueued {
		stage = flashStageWriting
	}
	now := p.now()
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
	giveUp := errors.Is(cause, errFlashSourceNotFound) || now.Sub(started) >= flashGiveUpAfter
	delay := flashRetryDelays[len(flashRetryDelays)-1]
	if job.Failures < len(flashRetryDelays) {
		delay = flashRetryDelays[job.Failures]
	}
	retryAt := now.Add(delay)
	updated, err := p.store.update(job.ID, func(j *flashJob) {
		j.Retried = true
		j.Failures++
		j.Error = truncateRunes(cause.Error(), 500)
		j.FailedStage = stage
		j.RetryAt = ""
		if giveUp {
			j.Stage = flashStageFailed
		} else {
			j.RetryAt = retryAt.UTC().Format(time.RFC3339)
		}
	})
	if err != nil {
		log.Printf("flash: WARN #%d 记失败也没记上：%v（原因：%v）", job.ID, err, cause)
		return
	}
	log.Printf("flash: #%d %s 没成（第 %d 次）：%v", job.ID, stage, updated.Failures, cause)
	if giveUp {
		p.refreshCard(updated)
		return
	}
	p.scheduleAt(job.ID, retryAt)
}

// stepWrite 取原文 → 判该不该写 → 照规范写。
func (p *flashPipeline) stepWrite(job flashJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	if job.Stage == flashStageQueued {
		if _, err := p.store.update(job.ID, func(j *flashJob) { j.Stage = flashStageWriting }); err != nil {
			return err
		}
	}
	src, err := p.source(ctx, job.ArticleID)
	if err != nil {
		return fmt.Errorf("取原文：%w", err)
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
	_, err = p.store.update(job.ID, func(j *flashJob) {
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
		j.Failures, j.Error, j.FailedStage, j.RetryAt = 0, "", "", ""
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
	job, err := p.store.update(id, func(j *flashJob) {
		j.Source = &src
		j.EventID = eventID
		j.Stage = flashStageSkipped
		j.machineReview = machineReview{reviewBlock, reason}
		j.SkipReason = reason
		j.DuplicateOf = duplicateOf
		j.Failures, j.Error, j.FailedStage, j.RetryAt = 0, "", "", ""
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
	jobs, err := p.store.list()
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
	// 只算前台看得到的：下架的快讯、没公开的资讯草稿（文章审核前先存的隐藏稿）不算网站发过。多取一倍再筛。
	var out []string
	if flashes, err := site.SearchFlashes(ctx, "", 2*flashSiteRecent); err == nil {
		n := 0
		for _, f := range flashes {
			if f.live() && n < flashSiteRecent {
				out = append(out, "快讯 "+flashDay(f.PublishTime)+" "+f.Title)
				n++
			}
		}
	} else {
		log.Printf("flash: 读网站最近快讯没成：%v", err)
	}
	if news, err := site.RecentNewsTitles(ctx, 2*flashSiteRecent); err == nil {
		n := 0
		for _, item := range news {
			if item.PublishStatus == foodTalksPublishStatusPublished && item.IsBanned == 0 && n < flashSiteRecent {
				out = append(out, "资讯 "+flashDay(item.PublishTime)+" "+item.Title)
				n++
			}
		}
	} else {
		log.Printf("flash: 读网站最近资讯没成：%v", err)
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
	_, _ = p.store.update(id, func(j *flashJob) { j.Usage = addTokenUsage(j.Usage, spent) })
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
	checks.Risk = riskOrFallback(p.risk(ctx, job.Draft.Title, strings.Join(job.Draft.Body, "\n\n"), who))
	now := p.now().UTC().Format(time.RFC3339)
	checks.CheckedAt = now
	spent := usage.snapshot()
	version := job.Version
	job.Checks = &checks
	evidence := flashReviewEvidence(job)
	if site, readErr := p.site(job.siteKey()); readErr != nil {
		evidence.lookupErr = readErr
	} else {
		evidence.duplicate, evidence.lookupErr = p.catalog.lookup(ctx, job.siteKey(), site, flashCandidate(job), p.now())
	}
	grade := evidence.grade(p.now())
	enabled := job.AutoIntake && loadOpsPolicy(opsFlash, job.siteKey()).enabled
	updated, swapped, err := p.store.updateIf(job.ID, func(j flashJob) bool {
		return j.Stage == flashStageChecking && j.Version == version
	}, func(j *flashJob) {
		j.Checks = &checks
		j.machineReview = grade
		j.Usage = addTokenUsage(j.Usage, spent)
		j.Stage = flashStageAwaitingReview
		j.Failures, j.Error, j.FailedStage, j.RetryAt = 0, "", "", ""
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
	return p.cards != nil && job.CardMessageID != "" && job.CardChatID == p.cards.chatID()
}

// stepCard 待审核：审核群里还没有这一篇的卡就发一张，有就原位更新。发卡失败不挡流程，过会儿再发。
func (p *flashPipeline) stepCard(job flashJob) {
	if p.cards == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	card := p.card(job)
	if p.cardInReviewChat(job) {
		if err := p.cards.update(ctx, job.CardMessageID, card); err != nil {
			log.Printf("flash: WARN #%d 更新卡片没成：%v", job.ID, err)
			if job.AutoIntake {
				p.scheduleAt(job.ID, p.now().Add(5*time.Minute))
			}
			return
		}
		p.noteCardHash(job.ID, card)
		return
	}
	msgID, err := p.cards.send(ctx, card)
	if err != nil {
		log.Printf("flash: WARN #%d 发卡没成：%v", job.ID, err)
		p.scheduleAt(job.ID, p.now().Add(5*time.Minute))
		return
	}
	chat, hash := p.cards.chatID(), reviewCardFingerprint(card)
	_, _ = p.store.update(job.ID, func(j *flashJob) {
		j.CardMessageID, j.CardChatID, j.CardHash = msgID, chat, hash
		if j.ReviewedBy == publishStaleCleanupActor {
			j.CardUpdateState = publishNotificationStatePending
		}
	})
}

// noteCardHash 记下群里那张卡现在的样子，下次上线比对。
func (p *flashPipeline) noteCardHash(id int64, card map[string]any) {
	hash := reviewCardFingerprint(card)
	_, _ = p.store.update(id, func(j *flashJob) { j.CardHash = hash })
}

// refreshCard 状态变了把卡片原位改掉（发过卡才改）。
func (p *flashPipeline) refreshCard(job flashJob) {
	if p.cards == nil || job.CardMessageID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	card := p.card(job)
	err := p.cards.update(ctx, job.CardMessageID, card)
	if job.pendingCleanupCard() {
		p.finishCleanupCard(job, card, err)
		return
	}
	if err != nil {
		log.Printf("flash: WARN #%d 更新卡片没成：%v", job.ID, err)
		if job.AutoIntake && !errors.Is(err, errFeishuMessageExpired) {
			p.scheduleAt(job.ID, p.now().Add(5*time.Minute))
		}
		return
	}
	p.noteCardHash(job.ID, card)
}

func (j flashJob) pendingCleanupCard() bool {
	return j.Stage == flashStageRejected && j.ReviewedBy == publishStaleCleanupActor &&
		j.CardMessageID != "" && j.CardUpdateState == publishNotificationStatePending
}

// 清理决定已经落盘。飞书暂时没接到就只重试改卡，过期就到此为止。
func (p *flashPipeline) finishCleanupCard(job flashJob, card map[string]any, sendErr error) {
	updated, changed, err := p.store.updateIf(job.ID, func(j flashJob) bool {
		return j.pendingCleanupCard() && j.CardMessageID == job.CardMessageID
	}, func(j *flashJob) {
		j.CardUpdateAttempts++
		switch {
		case sendErr == nil:
			j.CardUpdateState, j.CardHash = "", reviewCardFingerprint(card)
		case errors.Is(sendErr, errFeishuMessageExpired):
			j.CardUpdateState = publishNotificationStateExpired
		case j.CardUpdateAttempts >= publishNotificationMaxAttempts:
			j.CardUpdateState = publishNotificationStateDeadLetter
		}
	})
	if err != nil {
		log.Printf("flash: #%d 记录旧卡更新结果失败：%v", job.ID, err)
		return
	}
	if changed && sendErr != nil && updated.CardUpdateState != publishNotificationStateExpired {
		log.Printf("flash: #%d 更新旧卡失败：%v", job.ID, sendErr)
		if updated.pendingCleanupCard() {
			p.scheduleAt(job.ID, p.now().Add(publishNotificationRetryDelay(updated.CardUpdateAttempts)))
		}
	}
}

// approve 人点了通过：这一版查过、没有挡发布的风险，才进发布。
func (p *flashPipeline) approve(id int64, version int, operator string) (flashJob, error) {
	job, err := p.store.byID(id)
	if err != nil {
		return flashJob{}, err
	}
	if reason := flashApproveBlocked(job, version); reason != "" {
		return job, errors.New(reason)
	}
	now := p.now().UTC().Format(time.RFC3339)
	updated, swapped, err := p.store.updateIf(id, func(j flashJob) bool { return flashApproveBlocked(j, version) == "" }, func(j *flashJob) {
		j.Stage = flashStagePublishing
		j.ReviewedBy = operator
		j.ReviewedAt = now
		j.PublishIntentAt = now
		j.Failures, j.Error, j.FailedStage, j.RetryAt = 0, "", "", ""
	})
	if err != nil {
		return flashJob{}, err
	}
	if !swapped {
		return updated, errors.New("卡片不是最新的，请看最新一版")
	}
	p.kick(id)
	return updated, nil
}

func flashApproveBlocked(j flashJob, version int) string {
	switch {
	case j.Stage == flashStagePublishing || j.Stage == flashStagePublished:
		return "已经通过了"
	case j.Stage != flashStageAwaitingReview:
		return "这条现在不能发（" + flashStageLabel(j.Stage) + "）"
	case j.Version != version:
		return "稿子改过了，请看最新一版再点"
	case j.Checks == nil || j.Checks.Version != j.Version:
		return "这一版还没查完"
	case j.Checks.Risk.Level == publishRiskBlock:
		return "风险检查判了不能发，先修改"
	}
	return ""
}

func (p *flashPipeline) reject(id int64, version int, operator string, reasons ...string) (flashJob, error) {
	updated, swapped, err := p.rejectIf(id, version, operator, optionalReason(reasons), time.Time{})
	if err != nil {
		return flashJob{}, err
	}
	if !swapped {
		return updated, errors.New("这条已经处理过了（" + flashStageLabel(updated.Stage) + "）")
	}
	return updated, nil
}

func (p *flashPipeline) rejectIf(id int64, version int, operator, reason string, before time.Time) (flashJob, bool, error) {
	now := p.now().UTC().Format(time.RFC3339)
	return p.store.updateIf(id, func(j flashJob) bool {
		if j.Version != version {
			return false
		}
		if operator == publishStaleCleanupActor {
			return !publishWorkersPaused() && j.staleReview(before)
		}
		return j.Stage == flashStageAwaitingReview || j.Stage == flashStageChecking || j.Stage == flashStageFailed && !j.AutoPublished
	}, func(j *flashJob) {
		j.Stage = flashStageRejected
		j.opsRecord.reject(operator, now, reason)
		j.ReviewedBy = operator
		j.ReviewedAt = now
		j.RetryAt = ""
		if operator == publishStaleCleanupActor && j.CardMessageID != "" {
			j.CardUpdateState = publishNotificationStatePending
		}
	})
}

// edit 人在卡上改好标题、正文点了改好并发布：版本加一、重新查，查完能发就直接发（stepCheck），不用再点一次。
func (p *flashPipeline) edit(id int64, version int, title, body, operator string) (flashJob, error) {
	title = strings.TrimSpace(title)
	paragraphs := splitFlashParagraphs(body)
	if title == "" || len(paragraphs) == 0 {
		return flashJob{}, errors.New("标题和正文都要有")
	}
	updated, swapped, err := p.store.updateIf(id, func(j flashJob) bool {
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
	p.kick(id)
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

// flashCreatedSince 这条快讯的发布时间在点通过（intent）之后；留 2 分钟余量给两边时钟差。读不出时间的不认。
// flashesCreatedSince 建过但没记上编号时认回用：按标题找记下尝试那一刻（since）之后才建出来的同题快讯
// （别的任务早先发过的同题旧快讯不认），列表新的在前。快讯、客户快讯两条线共用；认哪一条由各线再核。
func flashesCreatedSince(ctx context.Context, site interface {
	SearchFlashes(context.Context, string, int) ([]foodTalksFlash, error)
}, title, since string) ([]foodTalksFlash, error) {
	found, err := site.SearchFlashes(ctx, title, 20)
	if err != nil {
		return nil, err
	}
	var out []foodTalksFlash
	for _, f := range found {
		if strings.TrimSpace(f.Title) == strings.TrimSpace(title) && flashCreatedSince(f, since) {
			out = append(out, f)
		}
	}
	return out, nil
}

func flashCreatedSince(f foodTalksFlash, intent string) bool {
	at, err := time.ParseInLocation("2006-01-02 15:04:05", strings.TrimSpace(f.PublishTime), beijing)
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
	unlock := siteForDisplay(job.siteKey()).lockWrite()
	defer unlock()
	if job.ReviewedBy == publishAutoPublishActor {
		flashAutoRelease.Lock()
		defer flashAutoRelease.Unlock()
	}
	id := job.FlashID
	if id == 0 && job.PublishAttempts > 0 {
		found, err := flashesCreatedSince(ctx, site, job.Draft.Title, job.PublishIntentAt)
		if err != nil {
			return fmt.Errorf("发之前按标题查 FoodTalks 快讯：%w", err)
		}
		for _, f := range found {
			if job.ReviewedBy == publishAutoPublishActor {
				detail, err := site.GetFlash(ctx, f.ID)
				if err != nil {
					return err
				}
				if detail.ID != f.ID || siteBody(detail.Content) != siteBody(foodTalksFlashHTML(job.publishedBody())) || !strings.Contains(detail.Content, flashAutoAINote) || detail.SourceURL != job.Draft.Source.URL {
					continue
				}
			}
			id = f.ID
			break
		}
	}
	if id == 0 {
		match, err := p.catalog.lookup(ctx, job.siteKey(), site, flashCandidate(job), p.now())
		if err != nil {
			if job.ReviewedBy == publishAutoPublishActor && job.PublishAttempts == 0 {
				return p.holdFlash(job, "FoodTalks 查重没完成，请人工核实")
			}
			return fmt.Errorf("FoodTalks 查重没完成：%w", err)
		}
		if match.found() {
			updated, err := p.store.update(job.ID, func(j *flashJob) {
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
		_, claimed, err := p.store.updateIf(job.ID, func(cur flashJob) bool {
			return cur.Stage == flashStagePublishing && cur.Version == job.Version && cur.ReviewedBy == job.ReviewedBy && cur.PublishIntentAt == job.PublishIntentAt && cur.PublishAttempts == job.PublishAttempts && cur.FlashID == 0
		}, func(j *flashJob) { j.PublishAttempts++ })
		if err != nil || !claimed {
			return err
		}
		created, err := site.CreateFlash(ctx, foodTalksNewFlash{
			Title:     job.Draft.Title,
			Content:   foodTalksFlashHTML(job.publishedBody()),
			SourceURL: job.Draft.Source.URL,
			Publish:   true,
		})
		if err != nil {
			return fmt.Errorf("FoodTalks 建快讯：%w（%s）", err, flashCreateOutcome(err))
		}
		id = created
		if _, err := p.store.update(job.ID, func(j *flashJob) { j.FlashID = id }); err != nil {
			return err
		}
	}
	got, err := site.GetFlash(ctx, id)
	if err != nil {
		if _, uerr := p.store.update(job.ID, func(j *flashJob) { j.FlashID = id }); uerr != nil {
			return uerr
		}
		return fmt.Errorf("建好了 %d，读回没成：%w", id, err)
	}
	if got.ID != id {
		return errors.New("快讯读回编号不符")
	}
	if !got.live() {
		return fmt.Errorf("FoodTalks 快讯 %d 读回不是公开状态（发布 %d、下架 %d）", id, got.PublishStatus, got.IsBanned)
	}
	published, err := p.store.update(job.ID, func(j *flashJob) {
		j.FlashID = id
		j.FlashURL = job.flashURL(id)
		j.PublishedAt = p.now().UTC().Format(time.RFC3339)
		if j.ReviewedBy == publishAutoPublishActor {
			j.published(j.PublishedAt)
		}
		j.Stage = flashStagePublished
		j.Failures, j.Error, j.FailedStage, j.RetryAt = 0, "", "", ""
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

// retry 人要求重跑一条失败的：从失败那一步接着做。
func (p *flashPipeline) retry(id int64) (flashJob, error) {
	updated, swapped, err := p.store.updateIf(id, func(j flashJob) bool { return j.Stage == flashStageFailed }, func(j *flashJob) {
		stage := j.FailedStage
		if stage == "" {
			stage = flashStageWriting
		}
		if stage == flashStagePublishing {
			if j.PublishAttempts == 0 {
				j.PublishIntentAt = p.now().UTC().Format(time.RFC3339)
			}
		} else {
			j.RetryStartedAt = p.now().UTC().Format(time.RFC3339) // 重新给 24 小时，保留首次收稿时间
		}
		j.Stage = stage
		j.Retried = true
		j.Failures, j.RetryAt = 0, ""
	})
	if err != nil {
		return flashJob{}, err
	}
	if !swapped {
		return updated, errors.New("只有失败的能重跑，这条是" + flashStageLabel(updated.Stage))
	}
	p.kick(id)
	return updated, nil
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
	jobs, err := p.store.list()
	if err != nil {
		return 1, opsSafety{}
	}
	n := 0

	for _, j := range jobs {

		if lineNeedsPerson(j.Stage == flashStageFailed, j.terminal(), j.Failures, j.UpdatedAt, now) {
			n++
		}
	}
	return n, flashSafety(jobs, now)
}
