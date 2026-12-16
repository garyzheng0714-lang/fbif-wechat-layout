package main

// site_ops_lines.go — 两条自动发布运营线（快讯、自动转载；红线 53、54）各自不一样的地方：一条线一个实现，登记在 opsLines。
// 恢复按钮、提意见、抽查清单、旧卡清理、写站锁、开关和监控都按线从这里取，加一条线只加一个实现、登记一行。
// 线名（flash、reprint）和暂停告警的类别是卡片按钮、意见、抽查记录、监控 JSON 里的字面值，和资讯订阅约好的，不能改。

import (
	"strconv"
	"strings"
	"sync"
	"time"
)

// opsLineInfo 一条线固定的说法和配置。
type opsLineInfo struct {
	name, label string
	env         opsLineEnv    // 开关、每天上限、署名读哪几个变量（runtime_config.go）
	site        func() string // 监控里报哪一站
	spotcheck   string        // 抽查清单上的叫法
	readOneIn   int           // 抽查几条里通读一条（快讯两成、新闻一成，docs/foodtalks-flash.md）
	opinions    []siteFeedbackOption
	paused      string // 暂停了报的告警类别
	pausedHint  publishMonitoringHint
	release     sync.Mutex // 同线跨站的自动发布额度；同一站的重复稿归站点锁
}

func (i *opsLineInfo) info() *opsLineInfo { return i }

// policy 这一站的开关只认逐字的 1，每天上限没配或不是正整数按 15；认不出的站一律关。
func (i *opsLineInfo) policy(site string) opsPolicy {
	var publish, editor, dailyLimit string
	switch site {
	case foodTalksSiteTest:
		publish, editor, dailyLimit = i.env.setting(true)
	case foodTalksSiteMain:
		publish, editor, dailyLimit = i.env.setting(false)
	default:
		return opsPolicy{}
	}
	n, err := strconv.Atoi(dailyLimit)
	if err != nil || n <= 0 {
		n = 15
	}
	return opsPolicy{enabled: publish == "1", editor: strings.TrimSpace(editor), limit: n}
}

// lockRelease 写站前先锁这一站（同站同题排队），系统批准的稿再锁这条线的自动发布额度（同线跨站不超发）。
// 先站后线，顺序只写在这里。
func (i *opsLineInfo) lockRelease(site string, auto bool) (unlock func()) {
	unlockSite := siteForDisplay(site).lockWrite()
	if !auto {
		return unlockSite
	}
	i.release.Lock()
	return func() {
		i.release.Unlock()
		unlockSite()
	}
}

// opsFeedbackTarget 原卡上提意见、补报点的那一篇：发在哪站、卡发去哪个群、是不是自动来源、自动发出去没有、现在是哪一版。
type opsFeedbackTarget struct {
	site, sentTo, version string
	auto, published       bool
}

// opsSnapshot 两本任务库同一时刻的样子（旧卡清理要两边条数对得上）。
type opsSnapshot struct {
	articles []publishJob
	flashes  []flashJob
}

// opsLine 一条运营线：固定说法（info）之外，要读写任务库的几件事。
type opsLine interface {
	info() *opsLineInfo
	// resume 原卡上点了恢复：只认还停在这次暂停、卡发在 chat 的那一篇；一张卡一篇的线回换好的卡。
	resume(p *publishPipeline, id int64, pausedAt, actor, chat string) (card map[string]any, ok bool)
	feedbackTarget(p *publishPipeline, id int64, missed bool) (opsFeedbackTarget, string)
	// spotcheckItems 自动发布过的稿逐条交给 add。
	spotcheckItems(p *publishPipeline, add func(opsRecord, spotcheckItem) error) error
	// staleReviews 开自动发布之前进审核、还在等人的测试站旧卡，记进 list、回要关的。
	staleReviews(s opsSnapshot, before time.Time, list *staleReviewList) []staleReviewTask
	staleList(plan *staleReviewPlan) *staleReviewList
	staleCounts(progress *staleReviewProgress) *staleReviewCounts
	closeStale(p *publishPipeline, task staleReviewTask, before time.Time) (bool, error)
	// safety 监控里这条线的保险（暂停没有、今天自动发了几篇）。
	safety(lines publishLineFailures, articles []publishJob, now time.Time) opsSafety
}

var (
	flashOpsLine = &flashOps{opsLineInfo{
		name: opsFlash, label: "快讯", env: flashAutoEnv, site: func() string { return flashSiteFromEnv().key },
		spotcheck: "快讯", readOneIn: 5, opinions: siteFeedbackFlashCardOptions, paused: "flash_auto_paused",
		pausedHint: publishMonitoringHint{"24 小时内两条自动快讯被下线，快讯已暂停自动发布", "请审核人查明原因后，在网站自动运营群触发暂停的原卡上点恢复快讯自动发布"},
	}}
	reprintOpsLine = &reprintOps{opsLineInfo{
		name: opsReprint, label: "转载", env: reprintAutoEnv, site: func() string { return publishFlowSite(publishFlowAutoReprint) },
		spotcheck: "新闻", readOneIn: 10, opinions: siteFeedbackReprintCardOptions, paused: "reprint_auto_paused",
		pausedHint: publishMonitoringHint{"24 小时内两篇自动转载被下线，转载已暂停自动发布", "请审核人查明原因后，在网站自动运营群触发暂停的原卡上点恢复转载自动发布"},
	}}
	// opsLines 顺序就是监控 auto_publish 数组、抽查清单分组、旧卡清理的顺序。
	opsLines = []opsLine{flashOpsLine, reprintOpsLine}
)

// opsLineNamed 按线名找；认不出回 nil。
func opsLineNamed(name string) opsLine {
	for _, l := range opsLines {
		if l.info().name == name {
			return l
		}
	}
	return nil
}

// opsStatuses 监控里每条线的开关、暂停、今天的额度；articles 是文章任务库（读不到时传 nil，转载按零算）。
func opsStatuses(lines publishLineFailures, articles []publishJob, now time.Time) []opsLineStatus {
	out := make([]opsLineStatus, 0, len(opsLines))
	for _, l := range opsLines {
		i := l.info()
		site := i.site()
		config := i.policy(site)
		s := l.safety(lines, articles, now)
		out = append(out, opsLineStatus{i.name, siteForDisplay(site).name, config.enabled, s.paused, config.limit, s.today})
	}
	return out
}

type flashOps struct{ opsLineInfo }

func (*flashOps) resume(p *publishPipeline, id int64, pausedAt, actor, chat string) (map[string]any, bool) {
	if p.flash == nil {
		return nil, false
	}
	j, changed, err := p.flash.store.UpdateIf(id, func(j flashJob) bool { return j.CardChatID == chat && j.PausedAt == pausedAt },
		func(j *flashJob) { j.resume(actor, p.flash.now()) })
	if err != nil || !changed {
		return nil, false
	}
	return p.flash.card(j), true
}

func (*flashOps) feedbackTarget(p *publishPipeline, id int64, missed bool) (opsFeedbackTarget, string) {
	if p == nil || p.flash == nil {
		return opsFeedbackTarget{}, "快讯这条线没开，意见没有保存"
	}
	j, err := p.flash.store.ByID(id)
	if err != nil {
		return opsFeedbackTarget{}, "找不到这条快讯，请看最新卡片"
	}
	t := opsFeedbackTarget{site: j.siteKey(), sentTo: j.CardChatID, version: flashFeedbackVersion(j), auto: j.AutoIntake, published: j.AutoPublished}
	if missed && j.Stage == flashStageOffline && j.Version > 0 {
		t.version = strconv.Itoa(j.Version)
	}
	return t, ""
}

func (f *flashOps) spotcheckItems(p *publishPipeline, add func(opsRecord, spotcheckItem) error) error {
	if p.flash == nil {
		return nil
	}
	jobs, err := p.flash.store.List()
	if err != nil {
		return err
	}
	for _, j := range jobs {
		title := ""
		if j.Draft != nil {
			title = j.Draft.Title
		}
		if err = add(j.opsRecord, spotcheckItem{Line: f.name, ID: j.ID, Title: title, Link: j.FlashURL, Version: flashFeedbackVersion(j)}); err != nil {
			return err
		}
	}
	return nil
}

func (f *flashOps) staleReviews(s opsSnapshot, before time.Time, list *staleReviewList) []staleReviewTask {
	var tasks []staleReviewTask
	for _, j := range s.flashes {
		if j.staleReview(before) {
			list.addJob(j.ID, j.StatusCallback)
			tasks = append(tasks, staleReviewTask{line: f, id: j.ID, flashVersion: j.Version})
		}
	}
	return tasks
}

func (*flashOps) staleList(plan *staleReviewPlan) *staleReviewList { return &plan.Flash }
func (*flashOps) staleCounts(progress *staleReviewProgress) *staleReviewCounts {
	return &progress.Flash
}

func (*flashOps) closeStale(p *publishPipeline, task staleReviewTask, before time.Time) (bool, error) {
	j, changed, err := p.flash.rejectIf(task.id, task.flashVersion, publishStaleCleanupActor, "", before)
	if changed {
		if p.flash.Busy(j.ID) {
			p.flash.Kick(j.ID) // 等正在送的旧卡送完再改，不让旧样子盖回去。
		} else if j.pendingCleanupCard() {
			p.flash.refreshCard(j)
		}
	}
	return changed, err
}

func (*flashOps) safety(lines publishLineFailures, _ []publishJob, _ time.Time) opsSafety {
	return lines.FlashSafety
}

type reprintOps struct{ opsLineInfo }

// owns 这篇是不是这条线的（建单时定下的流程是自动转载）。
func (r *reprintOps) owns(j publishJob) bool { return j.flow() == r }

func (r *reprintOps) resume(p *publishPipeline, id int64, pausedAt, actor, chat string) (map[string]any, bool) {
	_, changed, err := p.store.UpdateIf(id, func(j publishJob) bool {
		return r.owns(j) && j.PausedAt == pausedAt && len(j.ReviewDeliveryChatIDs) == 1 && j.ReviewDeliveryChatIDs[0] == chat
	}, func(j *publishJob) { j.resume(actor, pipelineNow(p)) })
	if err != nil || !changed {
		return nil, false
	}
	p.scheduleReviewBatchCardRefresh(id)
	return nil, true
}

func (r *reprintOps) feedbackTarget(p *publishPipeline, id int64, missed bool) (opsFeedbackTarget, string) {
	if p == nil || p.store == nil {
		return opsFeedbackTarget{}, "找不到这篇转载，请看最新卡片"
	}
	j, err := p.store.ByID(id)
	if err != nil {
		return opsFeedbackTarget{}, "找不到这篇转载，请看最新卡片"
	}
	t := opsFeedbackTarget{site: j.FoodTalksSite, sentTo: j.cardTarget().sentTo, version: reprintFeedbackVersion(j),
		auto: r.owns(j) && j.AutoIntake && j.draftOnTestSite(), published: j.AutoPublished}
	if missed && j.Stage == publishStageOffline {
		t.version = publishReviewCardVersion(j)
	}
	return t, ""
}

func (r *reprintOps) spotcheckItems(p *publishPipeline, add func(opsRecord, spotcheckItem) error) error {
	jobs, err := p.store.All()
	if err != nil {
		return err
	}
	for _, j := range jobs {
		if r.owns(j) {
			if err = add(j.opsRecord, spotcheckItem{Line: r.name, ID: j.ID, Title: j.Title, Link: j.ArticleURL, Version: reprintFeedbackVersion(j)}); err != nil {
				return err
			}
		}
	}
	return nil
}

func (r *reprintOps) staleReviews(s opsSnapshot, before time.Time, list *staleReviewList) []staleReviewTask {
	var tasks []staleReviewTask
	for _, j := range s.articles {
		if j.staleReview(before) {
			list.addJob(j.ID, j.StatusCallback)
			tasks = append(tasks, staleReviewTask{line: r, id: j.ID, reprintVersion: publishReviewCardVersion(j)})
		}
	}
	return tasks
}

func (*reprintOps) staleList(plan *staleReviewPlan) *staleReviewList { return &plan.Reprint }
func (*reprintOps) staleCounts(progress *staleReviewProgress) *staleReviewCounts {
	return &progress.Reprint
}

func (*reprintOps) closeStale(p *publishPipeline, task staleReviewTask, before time.Time) (bool, error) {
	at := pipelineNow(p).Format(time.RFC3339)
	_, changed, err := p.rejectIf(task.id, task.reprintVersion, publishStaleCleanupActor, at, reviewRefusal{}, before)
	if changed {
		p.dispatchPublishNotification(task.id)
	}
	return changed, err
}

func (*reprintOps) safety(_ publishLineFailures, articles []publishJob, now time.Time) opsSafety {
	return reprintSafety(articles, now)
}
