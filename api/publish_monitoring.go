package main

import (
	"fmt"
	"net/http"
	"sort"
	"time"

	"fbif-wechat-layout/api/internal/jobline"
)

const (
	publishProcessingWarningAfter      = 10 * time.Minute
	publishProcessingCriticalAfter     = 20 * time.Minute
	publishQueueCriticalAfter          = 15 * time.Minute
	publishNotificationCriticalAfter   = 10 * time.Minute
	publishReconciliationCriticalAfter = 30 * time.Minute
	publishRecentFailureWindow         = 24 * time.Hour
	// 第三方平台发布中：分发服务点发布、再查几分钟才定，过 30 分钟还没定才告警。
	publishExternalPublishingCriticalAfter = 30 * time.Minute
	// 第三方平台审核中：要等平台，多久说不准；过 24 小时提醒一次，不算处理中、不告警。
	publishExternalReviewingWarningAfter = 24 * time.Hour
)

type publishMonitoringStatus struct {
	AutoPublish                []opsLineStatus `json:"auto_publish"` // 一条运营线一项，顺序同 opsLines
	spotcheckFailures          int
	reviewExpiryFailures       int
	reviewTableFailures        int
	Ready                      bool   `json:"ready"`
	CheckedAt                  string `json:"checked_at"`
	StoreValid                 bool   `json:"store_valid"`
	WorkersPaused              bool   `json:"workers_paused"`
	Health                     string `json:"health"`
	Busy                       bool   `json:"busy"`
	Processing                 int    `json:"processing"`
	OldestProcessingAgeSeconds int64  `json:"oldest_processing_age_seconds"`
	// 第三方平台发布中、审核中的最久一条（只看分发服务的 lane，不进 oldest_processing_age_seconds）。
	OldestExternalPublishingAgeSeconds int64 `json:"oldest_external_publishing_age_seconds"`
	OldestExternalReviewingAgeSeconds  int64 `json:"oldest_external_reviewing_age_seconds"`
	Queued                             int   `json:"queued"`
	OldestQueueAgeSeconds              int64 `json:"oldest_queue_age_seconds"`
	NotificationPending                int   `json:"notification_pending"`
	OldestNotificationAgeSeconds       int64 `json:"oldest_notification_age_seconds"`
	NotificationErrors                 int   `json:"notification_errors"`
	NotificationDeadLetters            int   `json:"notification_dead_letters"`
	ReviewCardsMissing                 int   `json:"review_cards_missing"`
	DuplicateSourceKeys                int   `json:"duplicate_source_keys"`
	Failed                             int   `json:"failed"`
	FailedRecent                       int   `json:"failed_recent"`
	ReconciliationRequired             int   `json:"reconciliation_required"`
	OldestReconciliationAgeSeconds     int64 `json:"oldest_reconciliation_age_seconds"`
	ContentConflicts                   int   `json:"content_conflicts"`
	FoodTalksCredentialInvalid         bool  `json:"foodtalks_credential_invalid"`
	ExternalFidelityMismatches         int   `json:"external_fidelity_mismatches"`
	ExternalFidelityUnavailable        int   `json:"external_fidelity_unavailable"`
	// 7 天内连续推不出去、已放弃的任务状态推送（资讯订阅还有兜底回查，不是 P0）。
	StatusCallbackDeadLetters int `json:"status_callback_dead_letters"`
	// 官网首页轮播图连续 3 次没建成、或过了当天放弃的头条（publish_home_banner.go）。
	HomeBannerFailed int `json:"home_banner_failed"`
	// 快讯、投稿要找人的篇数，口径都是 lineNeedsPerson。
	FlashFailed   int      `json:"flash_failed"`
	ContribFailed int      `json:"contrib_failed"`
	Issues        []string `json:"issues,omitempty"`
	Warnings      []string `json:"warnings,omitempty"`
	// alert_issues 必须始终出现在 JSON 里。省略空数组时，外部看门狗会退回
	// 把 issues 当 P0，于是正常处理中的稿也会被喊成事故。
	AlertIssues []string `json:"alert_issues"`
	// alert_hints 每条 alert_issues 出了什么事、怎么办（键就是 alert_issues 里那一条）。人话只写在这里，
	// 看门狗照着发，不在那边另配一张对照表（2026-11-20：看门狗表里没有 failed_jobs_recent，私信里只有机器码）。
	AlertHints map[string]publishMonitoringHint `json:"alert_hints"`
	// 分发服务器上没登录的号，每个号一条；等它登录的篇不算失败（publish_external_retry.go）。
	ExternalLoginRequired []publishMonitoringLogin `json:"external_login_required,omitempty"`

	failedUnresolved int
	checksRetrying   int
	// nextChange 下一个只靠时间流逝就可能让告警翻转的时刻（处理中满 20 分钟、近期失败满 24 小时……）；
	// 零值表示没有。叫醒看门狗（publish_monitor_wake.go）到这一刻重算一次，不按固定间隔去问。
	nextChange time.Time
}

type publishMonitoringLevel uint8

const (
	publishMonitoringIssue publishMonitoringLevel = 1 << iota
	publishMonitoringWarning
	publishMonitoringAlert
)

type publishMonitoringSignal struct {
	condition bool
	message   string
	levels    publishMonitoringLevel
	// hint 告警级的必须有（TestPublishMonitoringAlertsSayWhatToDo）。
	hint publishMonitoringHint
}

// publishMonitoringHint 一条告警给人看的：出了什么事、怎么办。
type publishMonitoringHint struct {
	Meaning string `json:"meaning"`
	Action  string `json:"action"`
}

// publishMonitoringLogin 一个在分发服务器上没登录的号，和等它的几篇。
type publishMonitoringLogin struct {
	AccountID string  `json:"account_id"`
	Platform  string  `json:"platform"`
	Label     string  `json:"label"`
	Jobs      []int64 `json:"jobs"`
}

// changesWhenOlderThan 一件事现在 age 秒、满 limit 才算告警：记下它跨过去的那一刻。已经跨过去的不用记。
func (s *publishMonitoringStatus) changesWhenOlderThan(now time.Time, age int64, limit time.Duration) {
	limitSeconds := int64(limit / time.Second)
	if age > limitSeconds {
		return
	}
	// 判定是 age > limit（按整秒），所以到 limit 再过一秒才翻。
	at := now.Add(time.Duration(limitSeconds-age+1) * time.Second)
	if s.nextChange.IsZero() || at.Before(s.nextChange) {
		s.nextChange = at
	}
}

// publishLineFailures 文章任务库以外几条线里要找人的篇数。
type publishLineFailures struct {
	FlashSafety          opsSafety
	SpotcheckFailures    int
	ReviewExpiryFailures int
	ReviewTableFailures  int
	Flash                int
	Contrib              int
}

// credentialInvalid 来自最近一次 FoodTalks 鉴权结论：它不依赖任务积压，
// 没有稿件在跑时凭证失效也要立刻告警。
// lines 是快讯、投稿这几条线里要找人的篇数（各自任务库单独存，由 publishPipeline.monitoringStatus 数好传进来）。
func currentPublishMonitoring(store *publishJobStore, credentialInvalid bool, lines publishLineFailures, now time.Time) publishMonitoringStatus {
	if now.IsZero() {
		now = time.Now()
	}
	now = now.UTC()
	status := publishMonitoringStatus{
		CheckedAt:     now.Format(time.RFC3339),
		StoreValid:    true,
		WorkersPaused: publishWorkersPaused(),
		AlertIssues:   []string{},
		AlertHints:    map[string]publishMonitoringHint{},

		FoodTalksCredentialInvalid: credentialInvalid,
		FlashFailed:                lines.Flash,
		spotcheckFailures:          lines.SpotcheckFailures,
		reviewExpiryFailures:       lines.ReviewExpiryFailures,
		reviewTableFailures:        lines.ReviewTableFailures,
		AutoPublish:                opsStatuses(lines, nil, now),
		ContribFailed:              lines.Contrib,
	}
	jobs, err := store.All()
	if err != nil {
		status.StoreValid = false
		status.Issues = []string{"publish_store_invalid"}
		status.AlertIssues = []string{"publish_store_invalid"}
		status.AlertHints["publish_store_invalid"] = publishMonitoringHint{
			Meaning: "排版工具读不了自己的任务库", Action: "查排版工具日志里读 data/publish-jobs.json 的报错",
		}
		status.Health = "unhealthy"
		return status
	}
	status.AutoPublish = opsStatuses(lines, jobs, now)
	status.DuplicateSourceKeys = countDuplicatePublishSourceKeys(jobs)
	for _, job := range jobs {
		if !job.retiredOps() {
			monitorPublishJob(&status, job, now)
		}
	}
	finalizePublishMonitoring(&status)
	return status
}

// publishJobWatch 一篇稿在各项功能里的样子（monitorJob 钩子记），核心汇总：处理中按最久的一项算、每篇只数一次。
type publishJobWatch struct {
	processingAge int64 // -1 不在处理
	publishing    bool  // 有平台在「发布中」：算处理中，但不进 oldest_processing_age_seconds
	notifications int   // 待发的持久通知（审核卡、外发卡、外发提醒、校对提醒各算一条）
	failures      []publishMonitoringFailure
}

// publishMonitoringFailure 一项没做成。at 是失败那一刻（算近期）；recent=false 只算失败、不算近期失败（等凭证的那几篇）。
type publishMonitoringFailure struct {
	at     string
	recent bool
}

// monitorPublishJob 一篇稿记进监控：主流程的阶段在这里，各项功能经 monitorJob 钩子记自己的，最后汇总这一篇。
func monitorPublishJob(status *publishMonitoringStatus, job publishJob, now time.Time) {
	age := publishMonitoringAge(now, job.UpdatedAt)
	watch := publishJobWatch{processingAge: -1}
	class := publishStageClassOf(job.Stage)
	if class.processing() {
		watch.processingAge = age
	}
	if class == publishStageClassQueued {
		status.changesWhenOlderThan(now, age, class.stuckAfter())
		status.Queued++
		if age > status.OldestQueueAgeSeconds {
			status.OldestQueueAgeSeconds = age
		}
	}
	jobFailed := job.Stage == publishStageFailed
	if job.Stage == publishStagePublicizing && job.StageRetries >= 3 {
		status.checksRetrying++
	}
	// 主发布仍停在 failed 就尚未闭环，不得因超过近期窗口而停止告警。
	// 凭证失效时等凭证的那几篇只报一条凭证失效（换好会自己接着做），不另算失败、近期失败；凭证好了还停着才算没处理。
	waitingCredential := status.waitingCredential(job)
	if jobFailed {
		watch.failures = append(watch.failures, publishMonitoringFailure{job.UpdatedAt, !waitingCredential})
	}
	status.failedUnresolved += boolInt(jobFailed && !waitingCredential)
	if class.needsReconcile() {
		status.noteReconciliation(now, age)
	}
	if job.ContentConflict {
		status.ContentConflicts++
	}
	for _, f := range publishFeatures() {
		if f.monitorJob != nil {
			f.monitorJob(status, &watch, job, now, age)
		}
	}

	if watch.processingAge >= 0 {
		status.changesWhenOlderThan(now, watch.processingAge, publishStageClassWorking.stuckAfter())
	}
	if watch.processingAge >= 0 || watch.publishing {
		status.Processing++
		if watch.processingAge > status.OldestProcessingAgeSeconds {
			status.OldestProcessingAgeSeconds = watch.processingAge
		}
	}
	status.NotificationPending += watch.notifications
	if watch.notifications > 0 {
		status.changesWhenOlderThan(now, age, publishNotificationCriticalAfter)
		if age > status.OldestNotificationAgeSeconds {
			status.OldestNotificationAgeSeconds = age
		}
	}
	status.Failed += len(watch.failures)
	for _, failure := range watch.failures {
		if failure.recent && publishMonitoringIsRecent(now, failure.at) {
			status.FailedRecent++
			// 过了近期窗口就不再算近期失败：那一刻告警可能少一类。
			status.changesWhenOlderThan(now, publishMonitoringAge(now, failure.at), publishRecentFailureWindow)
		}
	}
}

// noteProcessing 这一篇有一项还在处理，已经 age 秒：处理中按最久的一项算。
func (w *publishJobWatch) noteProcessing(age int64) {
	if age > w.processingAge {
		w.processingAge = age
	}
}

// noteReconciliation 主流程、第三方平台、更新到最新或切导流尾有一项结果不确定、待人核对，已经 age 秒。
func (s *publishMonitoringStatus) noteReconciliation(now time.Time, age int64) {
	s.ReconciliationRequired++
	s.changesWhenOlderThan(now, age, publishStageClassReconcile.stuckAfter())
	if age > s.OldestReconciliationAgeSeconds {
		s.OldestReconciliationAgeSeconds = age
	}
}

// noteOutbox 一条持久通知（state 是它的 outbox 状态，error 是上次没发成的原因）；pending 由调用方按各自口径给。
func (s *publishMonitoringStatus) noteOutbox(watch *publishJobWatch, pending bool, deadLetter bool, err string) {
	watch.notifications += boolInt(pending)
	s.NotificationErrors += boolInt(err != "")
	s.NotificationDeadLetters += boolInt(deadLetter)
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func finalizePublishMonitoring(status *publishMonitoringStatus) {
	// 健康的含义是业务闭环已完成，不是“进程还活着”。仍在处理或
	// 卡在 outbox 的任务必须进 issues，超时后才升级为 alert。
	signals := []publishMonitoringSignal{
		{status.WorkersPaused, "deployment_writes_paused", publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"排版工具暂停了写入（部署时会暂停）", "部署完会自己恢复；部署早结束了还在报，查部署日志和 " + deploymentWritesPausedEnv}},
		{status.Processing > 0, fmt.Sprintf("business_processing:%d", status.Processing), publishMonitoringIssue, publishMonitoringHint{}},
		{status.OldestProcessingAgeSeconds > int64(publishProcessingWarningAfter/time.Second), fmt.Sprintf("processing_slow:%ds", status.OldestProcessingAgeSeconds), publishMonitoringWarning, publishMonitoringHint{}},
		{status.OldestProcessingAgeSeconds > int64(publishProcessingCriticalAfter/time.Second), fmt.Sprintf("processing_stale:%ds", status.OldestProcessingAgeSeconds), publishMonitoringAlert,
			publishMonitoringHint{"有文章处理了 20 分钟还没完（排版、发 FoodTalks、同步第三方平台或重抓原文）", "在管理后台找处理中的那篇，看排版工具日志卡在哪一步"}},
		{status.OldestQueueAgeSeconds > int64(publishQueueCriticalAfter/time.Second), fmt.Sprintf("queue_stale:%ds", status.OldestQueueAgeSeconds), publishMonitoringAlert,
			publishMonitoringHint{"有文章排队 15 分钟还没开始处理", "看排版工具的处理进程在不在跑、日志里有没有报错"}},
		{status.DuplicateSourceKeys > 0, fmt.Sprintf("duplicate_source_keys:%d", status.DuplicateSourceKeys), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"同一篇原文进了两个任务", "在管理后台找出重复的任务，只留一个"}},
		{status.checksRetrying > 0, fmt.Sprintf("publish_check_retrying:%d", status.checksRetrying), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{fmt.Sprintf("有 %d 篇文章连续 3 次以上未完成发布前核对，系统仍在自动重试", status.checksRetrying),
				"检查 FoodTalks 的检索和详情接口，无需手动重发"}},
		{status.FailedRecent > 0, fmt.Sprintf("failed_jobs_recent:%d", status.FailedRecent), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{fmt.Sprintf("最近 24 小时有 %d 篇没做成（排版、发布、重抓原文，或同步第三方平台自己重推 3 次都没成、草稿读回 3 次都对不上）", status.FailedRecent),
				"在管理后台看失败原因；第三方平台的看审核卡上那一行"}},
		{status.failedUnresolved > 0, fmt.Sprintf("failed_jobs_unresolved:%d", status.failedUnresolved), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"有文章发布失败、还没处理", "在管理后台看原因并重试"}},
		{status.ReconciliationRequired > 0, fmt.Sprintf("reconciliation_backlog:%d", status.ReconciliationRequired), publishMonitoringIssue | publishMonitoringWarning, publishMonitoringHint{}},
		{status.ReconciliationRequired > 0 && status.OldestReconciliationAgeSeconds > int64(publishReconciliationCriticalAfter/time.Second), fmt.Sprintf("reconciliation_stale:%ds", status.OldestReconciliationAgeSeconds), publishMonitoringAlert,
			publishMonitoringHint{"有任务「待核对」超过 30 分钟", "看审核卡上写「待核对」的地方，到平台后台核对后处理"}},
		{status.ContentConflicts > 0, fmt.Sprintf("content_conflicts:%d", status.ContentConflicts), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"有文章审核或发布后又来了更新的原文，没有自动替换", "在管理后台看这篇的冲突说明，决定用不用新内容"}},
		{status.FoodTalksCredentialInvalid, "foodtalks_credential_invalid", publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{"FoodTalks 不认程序账号的凭证（最近一次回 401），新文章发不到 FoodTalks；换好凭证后没发成的会自己接着发",
				"找群硕要程序账号的新凭证，填进中台换密钥页 https://api.fbif.com/secrets 的 foodtalks.cms.layout，再重启排版工具让它用上"}},
	}
	for _, s := range status.AutoPublish {
		if line := opsLineNamed(s.Line); line != nil {
			signals = append(signals, publishMonitoringSignal{s.Paused, line.info().paused, publishMonitoringAlert, line.info().pausedHint})
		}
	}
	for _, f := range publishFeatures() {
		if f.signals != nil {
			signals = append(signals, f.signals(status)...)
		}
	}
	appendPublishMonitoringSignals(status, signals)
	sort.Strings(status.Issues)
	sort.Strings(status.Warnings)
	sort.Strings(status.AlertIssues)
	status.Ready = status.StoreValid && len(status.Issues) == 0
	status.Busy = status.Processing > 0 || status.NotificationPending > 0
	switch {
	case len(status.AlertIssues) > 0:
		status.Health = "unhealthy"
	case len(status.Warnings) > 0:
		status.Health = "degraded"
	case status.Busy:
		status.Health = "busy"
	default:
		status.Health = "healthy"
	}
}

func appendPublishMonitoringSignals(status *publishMonitoringStatus, signals []publishMonitoringSignal) {
	for _, signal := range signals {
		if !signal.condition {
			continue
		}
		if signal.levels&publishMonitoringIssue != 0 {
			status.Issues = append(status.Issues, signal.message)
		}
		if signal.levels&publishMonitoringWarning != 0 {
			status.Warnings = append(status.Warnings, signal.message)
		}
		if signal.levels&publishMonitoringAlert != 0 {
			status.AlertIssues = append(status.AlertIssues, signal.message)
			status.AlertHints[signal.message] = signal.hint
		}
	}
}

func countDuplicatePublishSourceKeys(jobs []publishJob) int {
	seen := make(map[string]int64, len(jobs))
	duplicates := 0
	for index, job := range jobs {
		if job.Stage == publishStageSupersededDuplicate {
			continue
		}
		if publishJobHasDuplicateSourceKey(job, index, seen) {
			duplicates++
		}
	}
	return duplicates
}

func publishJobHasDuplicateSourceKey(job publishJob, index int, seen map[string]int64) bool {
	identity := job.ID
	if identity == 0 {
		identity = -int64(index + 1)
	}
	duplicate := false
	for _, rawKey := range append([]string{job.SourceKey}, job.SourceAliases...) {
		key := canonicalPublishSourceKey(rawKey)
		if key == "" {
			continue
		}
		key = job.FoodTalksSite + "|" + key // 去重按站点分开算（createSeeded）
		if previous, ok := seen[key]; ok {
			duplicate = duplicate || previous != identity
			continue
		}
		seen[key] = identity
	}
	return duplicate
}

func publishMonitoringIsRecent(now time.Time, value string) bool {
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil || parsed.After(now) {
		return true
	}
	return now.Sub(parsed) <= publishRecentFailureWindow
}

func publishMonitoringAge(now time.Time, value string) int64 {
	parsed, err := time.Parse(time.RFC3339, value)
	if err != nil || parsed.After(now) {
		return 0
	}
	return int64(now.Sub(parsed) / time.Second)
}

func registerPublishMonitoringRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	mux.HandleFunc("GET /api/publish/monitoring", withSubmitOrAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		status := p.monitoringStatus(time.Now())
		for _, f := range publishFeatures() {
			if f.monitorHTTP != nil {
				f.monitorHTTP(p, &status)
			}
		}
		writeJSON(w, http.StatusOK, status)
	}))
}

func flashMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.FlashFailed > 0, fmt.Sprintf("flash_failed:%d", status.FlashFailed), publishMonitoringAlert,
			publishMonitoringHint{"有快讯连着 3 次没做成（取原文、写稿、检查或发到 FoodTalks），或 24 小时还没成、已放弃",
				"调 GET /api/publish/flash-jobs/{编号} 看 error 和 failed_stage；修好后调 POST /api/publish/flash-jobs/{编号}/retry 重跑，发过的不会发第二条"}},
	}
}

func contribMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.ContribFailed > 0, fmt.Sprintf("contrib_failed:%d", status.ContribFailed), publishMonitoringAlert,
			publishMonitoringHint{"有客户投稿连着 3 次没做成（排版、写进 FoodTalks 隐藏草稿或公开），或卡在要人看的地方（建草稿结果不确定、后台有人改过）",
				"调 GET /api/publish/contrib-jobs/{线}/{编号} 看 error 和 failed_stage（线是 " + contribLineNames() + "）；修好后调 POST /api/publish/contrib-jobs/{线}/{编号}/retry 接着做，建过的草稿不会建第二篇"}},
	}
}

func spotcheckMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.spotcheckFailures >= jobline.AlertAfterFailures, "spotcheck_failed", publishMonitoringAlert, publishMonitoringHint{"自动发布抽查清单连续三次没有发到网站自动运营群", "查排版工具日志中的抽查清单报错，核对运营群和审核应用的发卡权限，修好后会自动重试"}},
	}
}

func reviewTableMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.reviewTableFailures >= jobline.AlertAfterFailures, "review_table_sync_failed", publishMonitoringAlert,
			publishMonitoringHint{"FoodTalks 审核记录连续三次未能同步到飞书", "查看审核记录表的报错，核对审核应用权限、大表和子表编号、审核编号。同步会自动重试，审核和发布照常进行。"}},
	}
}

func reviewExpiryMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return []publishMonitoringSignal{
		{status.reviewExpiryFailures >= jobline.AlertAfterFailures, "reprint_review_expiry_failed", publishMonitoringAlert,
			publishMonitoringHint{"正式站转载审核卡连续三次未能按时关闭", "查排版工具日志中的转载关卡错误和任务库读写情况，修好后会自动重试"}},
	}
}

// waitingCredential 凭证失效时等凭证的那一篇：换好会自己接着做，不另算近期失败。
func (s *publishMonitoringStatus) waitingCredential(job publishJob) bool {
	return job.WaitingFoodTalksCredential && s.FoodTalksCredentialInvalid
}
