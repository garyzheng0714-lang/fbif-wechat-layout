package main

// publish_external_lanes.go — 外部分发按平台账号分道（lane）。
//
// 2026-10-12 用户裁定：各平台分开发布（「他们这个发布不应该是分开的吗？」）。每个账号一条 lane，
// 各自冻结 payload 与 intent、各自存草稿再发布、各自对账。红线 37 的安全规则逐条落在 lane 上：结果
// 不明的按幂等键向分发服务查（publish_external_robot.go），系统自己不再提交；失败的 lane 可以从
// 卡片重新同步；推过的账号（不论结果）自动外发不再推，没成的（失败、停在草稿）由 publish_external_retry.go 按退避重推。
//
// 2026-10-24 云梭下线：它留下的 lane（Driver 为空）只显示；已发布的照旧显示已发布，失败的可以从卡片
// 重新同步（换成一条经分发服务的 lane）。

import (
	"fmt"
	"sort"
	"strings"
	"time"
)

// publishExternalLaneManual 系统之外已经发过（人工发的头条稿等），只登记链接；
// 系统永不再推这个账号。
const publishExternalLaneManual = "manual"

type publishExternalLane struct {
	// AccountID 多维表格「平台账号」的 record_id。
	AccountID string `json:"account_id"`
	Name      string `json:"name"`
	// Driver 送稿方式：robot 是自己的分发服务；空是云梭留下的旧 lane，只显示。
	Driver externalDriver `json:"driver,omitempty"`
	// 经分发服务的：queued → pushing → publishing → reviewing → succeeded，旁支 draft_saved（草稿与原文
	// 对不上、没发）、rejected（平台没通过）、failed、reconciliation_required，已发布的下线后是 unpublished；人工登记的是 manual。
	// 云梭的旧 lane 只有 succeeded / failed / reconciliation_required。
	State          string `json:"state"`
	RequestedBy    string `json:"requested_by,omitempty"`
	RequestedAt    string `json:"requested_at,omitempty"`
	ContentHash    string `json:"content_hash,omitempty"`
	ContentVersion int64  `json:"content_version,omitempty"`
	Attribution    string `json:"attribution,omitempty"`
	Source         string `json:"source,omitempty"`
	// Title 存到这个平台的标题，卡片列表显示。
	Title       string `json:"title,omitempty"`
	PayloadJSON string `json:"payload_json,omitempty"`
	PayloadHash string `json:"payload_hash,omitempty"`
	// IntentKey 外调前落盘；经分发服务的就是发给它的幂等键。
	IntentKey string `json:"intent_key,omitempty"`
	IntentAt  string `json:"intent_at,omitempty"`
	// ContentPK 平台上的草稿编号（云梭旧 lane 是云梭的单号）。
	ContentPK string `json:"content_pk,omitempty"`
	Error     string `json:"error,omitempty"`
	// CompletedAt 进入现在这个状态的时间（存好草稿转发布中、点完转审核中、发出去……每一步都记）；
	// monitoring 按它算发布中、审核中多久了，失败、没通过是不是近期的。
	CompletedAt  string `json:"completed_at,omitempty"`
	PollAttempts int    `json:"poll_attempts,omitempty"`
	LastPolledAt string `json:"last_polled_at,omitempty"`
	// Remark 失败原因的人话（卡片显示）；云梭旧 lane 是云梭回执里的说明。
	Remark string `json:"remark,omitempty"`
	// URL 文章在平台上的链接：分发服务发出去后查到的，或人工登记的（系统之外发过的）。
	URL string `json:"url,omitempty"`
	// DraftURL 平台上这篇草稿的编辑页（分发服务存好草稿后给的）。
	DraftURL string `json:"draft_url,omitempty"`
	// Fidelity 分发服务存完草稿当场读回的核对（publish_external_fidelity.go）。
	Fidelity publishExternalFidelity `json:"fidelity,omitzero"`
	// ActionID 已经落到 lane 上的那次发布动作（分发服务记的编号）。卡片重试、管理员重发后又看到同一个
	// 编号的失败或没看清，是上一次的结果，不是这次的：这次还没发，要调发布。
	ActionID string `json:"action_id,omitempty"`
	// AutoRetries 这次请求以来系统自己重推了几次（publish_external_retry.go）；人在卡片上点一次从头算。
	AutoRetries int `json:"auto_retries,omitempty"`
	// DraftAttempt 平台上第几篇草稿：读回没对上、按现在的内容另存一篇时加一，幂等键跟着换（robotIdempotencyKey）。0、1 都是第一篇。
	DraftAttempt int `json:"draft_attempt,omitempty"`
	// LoginRequired 这次没成是因为分发服务器上这个号没登录（分发服务回 login_required）：等号登好了系统自己接着推，
	// monitoring 按号报一条（publish_external_retry.go）。
	LoginRequired bool `json:"login_required,omitempty"`
	// Update 已发出去的这篇最近一次在原文上更新到最新（publish_external_update.go）；没更新过是空。
	Update publishExternalUpdate `json:"update,omitzero"`
}

func externalLaneIndex(job publishJob, accountID string) int {
	accountID = strings.TrimSpace(accountID)
	for i, lane := range job.ExternalDistributionLanes {
		if strings.TrimSpace(lane.AccountID) == accountID {
			return i
		}
	}
	return -1
}

func externalLaneFor(job publishJob, accountID string) (publishExternalLane, bool) {
	if i := externalLaneIndex(job, accountID); i >= 0 {
		return job.ExternalDistributionLanes[i], true
	}
	return publishExternalLane{}, false
}

// externalLaneCanSafeRetry 失败的平台可以从卡片重新同步：经分发服务的失败要么没存成草稿（改好后重新
// 冻结、重存），要么草稿存好了、发布明确没做成（同一个幂等键再交，分发服务认出存好的那篇，再发一次）；
// 结果不明的是待核对，平台没通过的是 rejected，都不能重推。云梭旧 lane 失败的是云梭没发出去。
func externalLaneCanSafeRetry(lane publishExternalLane) bool {
	return lane.State == publishExternalDistributionFailed
}

// externalLaneDraftSaved 经分发服务的、草稿已经存进平台的 lane：内容冻结在那篇草稿里，不能再改，
// 重试也只按原来的幂等键再交（robotResendFrozenLane）。
func externalLaneDraftSaved(lane publishExternalLane) bool {
	return lane.Driver == externalDriverRobot && strings.TrimSpace(lane.ContentPK) != "" && strings.TrimSpace(lane.IntentKey) != ""
}

// externalLaneEditable 推过的平台里还能改标题、摘要、封面的：失败了、草稿也还没存进平台。
func externalLaneEditable(lane publishExternalLane) bool {
	return externalLaneCanSafeRetry(lane) && !externalLaneDraftSaved(lane)
}

// externalLaneSettled 已在平台上：系统推送成功，或人工登记过已发。
func externalLaneSettled(lane publishExternalLane) bool {
	return lane.State == publishExternalDistributionSucceeded || lane.State == publishExternalLaneManual
}

func externalDistributionStarted(job publishJob) bool {
	return len(job.ExternalDistributionLanes) > 0
}

func externalDistributionAnyProcessing(job publishJob) bool {
	for _, lane := range job.ExternalDistributionLanes {
		if publishExternalDistributionProcessing(lane.State) {
			return true
		}
	}
	return false
}

// externalDistributionCoveredAccounts 有 lane 的账号（不论结果）：失败的也算，自动外发不再推（没成的由
// publish_external_retry.go 按退避重推，或从卡片重新同步）。账号为空的 lane（按平台拆开之前缺账号的旧数据）视为覆盖全部。
func externalDistributionCoveredAccounts(job publishJob) (map[string]bool, bool) {
	covered := map[string]bool{}
	for _, lane := range job.ExternalDistributionLanes {
		id := strings.TrimSpace(lane.AccountID)
		if id == "" {
			return covered, true
		}
		covered[id] = true
	}
	return covered, false
}

// externalDistributionMissingTargets 给定账号里还没有 lane 的。
func externalDistributionMissingTargets(job publishJob, targets []externalAccount) []externalAccount {
	covered, all := externalDistributionCoveredAccounts(job)
	if all {
		return nil
	}
	var missing []externalAccount
	for _, target := range targets {
		if !covered[strings.TrimSpace(target.ID)] {
			missing = append(missing, target)
		}
	}
	return missing
}

// externalDistributionMissingAutoTargets 这篇能发的号里还没推过的 auto 账号。
func externalDistributionMissingAutoTargets(job publishJob, cfg externalTargets) []externalAccount {
	var auto []externalAccount
	for _, target := range cfg.forJob(job) {
		if target.Auto {
			auto = append(auto, target)
		}
	}
	return externalDistributionMissingTargets(job, auto)
}

// externalDistributionSummaryState 各 lane 汇总成一个状态，给卡片版本、回调提示与旧口径用：
// 有在推、在发、平台在审核的 → polling；全部在平台上、或停在草稿（对不上没发、改版前存的）→ succeeded；
// 有待核对 → reconciliation_required；有失败或没通过：有平台已成功 → partial_failed，否则 failed。
func externalDistributionSummaryState(job publishJob) string {
	lanes := job.ExternalDistributionLanes
	if len(lanes) == 0 {
		return ""
	}
	settled, failed, reconcile := 0, 0, 0
	for _, lane := range lanes {
		switch {
		case publishExternalDistributionProcessing(lane.State) || lane.State == publishExternalDistributionReviewing:
			return publishExternalDistributionPolling
		case externalLaneSettled(lane) || lane.State == publishExternalDistributionDraftSaved || lane.State == publishExternalDistributionUnpublished:
			settled++
		case lane.State == publishExternalDistributionReconciliationRequired:
			reconcile++
		default:
			failed++
		}
	}
	switch {
	case settled == len(lanes):
		return publishExternalDistributionSucceeded
	case reconcile > 0:
		return publishExternalDistributionReconciliationRequired
	case settled > 0:
		return publishExternalDistributionPartialFailed
	default:
		_ = failed
		return publishExternalDistributionFailed
	}
}

// externalLegacyUnresolved 云梭旧 lane 待核对时卡片与侧边栏的说法（旧回执里可能写着云梭，不显示）。
const externalLegacyUnresolved = "旧的送稿方式已停用，没拿到这条的结果；请到平台后台看有没有这篇，系统不会再推"

// retireYunsuoLanes 打开任务库时把云梭旧 lane 里没走完的转待核对（2026-10-24 云梭下线时线上一条都没有，
// 兜底）：不会再有人推、查它们，留在处理中会让 monitoring 一直报处理中。幂等，改了回 true。
func retireYunsuoLanes(j *publishJob) bool {
	changed := false
	for i := range j.ExternalDistributionLanes {
		lane := &j.ExternalDistributionLanes[i]
		if lane.Driver == externalDriverRobot || !publishExternalDistributionProcessing(lane.State) {
			continue
		}
		lane.State = publishExternalDistributionReconciliationRequired
		lane.Error = externalLegacyUnresolved
		lane.Remark = lane.Error
		changed = true
	}
	return changed
}

// externalDistributionLaneSignature 卡片版本里各平台的状态，平台状态一变旧卡按钮即失效。
func externalDistributionLaneSignature(job publishJob) []string {
	if len(job.ExternalDistributionLanes) == 0 {
		return nil
	}
	out := make([]string, 0, len(job.ExternalDistributionLanes))
	for _, lane := range job.ExternalDistributionLanes {
		out = append(out, strings.TrimSpace(lane.AccountID)+":"+lane.State)
	}
	return out
}

// monitorExternalDistributionJob 第三方平台这一篇：外发卡、待修改提醒两条持久通知，各个号的 lane（发布中、审核中、处理中、
// 待核对、失败），草稿读回对不上的。
func monitorExternalDistributionJob(status *publishMonitoringStatus, watch *publishJobWatch, job publishJob, now time.Time, age int64) {
	card := job.ExternalDistributionCardState
	status.noteOutbox(watch, card == publishExternalCardPending || card == publishExternalCardSending,
		card == publishExternalCardDeadLetter, job.ExternalDistributionCardError)
	// 外发待修改提醒（回复在审核卡下、@ 作者或分发负责人）同样是持久通知。
	reminder := job.ExternalDistributionReminder
	status.noteOutbox(watch, reminder.State == publishExternalCardPending || reminder.State == publishExternalCardSending,
		reminder.State == publishExternalCardDeadLetter, reminder.Error)
	reconcile := false
	for _, lane := range job.ExternalDistributionLanes {
		switch {
		case lane.State == publishExternalDistributionPublishing:
			watch.publishing = true
			age := publishMonitoringAge(now, publishExternalLaneEnteredAt(lane))
			status.changesWhenOlderThan(now, age, publishExternalPublishingCriticalAfter)
			if age > status.OldestExternalPublishingAgeSeconds {
				status.OldestExternalPublishingAgeSeconds = age
			}
		case lane.State == publishExternalDistributionReviewing:
			if age := publishMonitoringAge(now, publishExternalLaneEnteredAt(lane)); age > status.OldestExternalReviewingAgeSeconds {
				status.OldestExternalReviewingAgeSeconds = age
			}
		case publishExternalDistributionProcessing(lane.State):
			watch.noteProcessing(publishMonitoringAge(now, publishExternalLaneStartedAt(lane)))
		}
		reconcile = reconcile || lane.State == publishExternalDistributionReconciliationRequired
	}
	if reconcile {
		status.noteReconciliation(now, age)
	}
	if failed, at := externalLanesFailure(status, job, now); failed {
		watch.failures = append(watch.failures, publishMonitoringFailure{at, true})
	}
	mismatched, unavailable := externalFidelityMonitoring(job, now)
	status.ExternalFidelityMismatches += mismatched
	status.ExternalFidelityUnavailable += unavailable
}

// externalLanesFailure 这一篇在第三方平台算不算没做成、按哪一刻算近期。
// 第三方平台的失败按 lane 失败那一刻算近期：补查、刷卡都会刷新 job.UpdatedAt，
// 用它算就会把几周前的失败当新失败一直告警（2026-10-14 #153/#260/#183）。
// 草稿存好却读回对不上、没发的（draft_saved）也是这篇没发出去：系统按退避另存重推，3 次都没对上多半是写法错了、
// 重推也一样，和失败一样告警（2026-11-26 #400 头条号、知乎号对不上卡了 2 天，#369 知乎号卡了 12 天，都只记了一条不提醒的警告，
// 是人在群里问了才发现）。
func externalLanesFailure(status *publishMonitoringStatus, job publishJob, now time.Time) (bool, string) {
	externalFailed, externalFailedAt := false, time.Time{}
	for _, lane := range job.ExternalDistributionLanes {
		held := lane.State == publishExternalDistributionDraftSaved && externalLaneAutoRetryState(lane)
		if lane.State != publishExternalDistributionFailed && lane.State != publishExternalDistributionRejected && !held {
			continue
		}
		outlook := externalLaneOutlookOf(job, lane, now)
		// 号改成人工发以后，它上面以前没推成的归人去发，不算失败（publish_external_manual.go）。
		if outlook.Manual {
			continue
		}
		// 号没登录停着的不算这一篇失败：按号报一条，等到 30 天。
		if outlook.Login == externalLoginWaiting {
			status.noteLoginWait(outlook.Target, job.ID)
			status.changesWhenOlderThan(now, publishMonitoringAge(now, lane.RequestedAt), externalLoginWaitWindow)
			continue
		}
		// 系统还会自己重推的（前 3 次退避没用完、号刚登好）先不算失败：连续 3 次没成才找人。
		if outlook.Retrying {
			// 过了 7 天系统就不再自己重推，那一刻起算失败。
			status.changesWhenOlderThan(now, publishMonitoringAge(now, lane.RequestedAt), externalAutoRetryWindow)
			continue
		}
		externalFailed = true
		if at, err := time.Parse(time.RFC3339, lane.CompletedAt); err == nil && at.After(externalFailedAt) {
			externalFailedAt = at
		}
	}
	if !externalFailed {
		return false, ""
	}
	if externalFailedAt.IsZero() {
		return true, job.UpdatedAt
	}
	return true, externalFailedAt.Format(time.RFC3339Nano)
}

// externalDistributionMonitoringSignals 草稿读回对不上（平台编辑器改了），或分发服务没读回：要有人看，但不是 P0、不挡 ready。
// 没登录的号每个号一条。
func externalDistributionMonitoringSignals(status *publishMonitoringStatus) []publishMonitoringSignal {
	return append([]publishMonitoringSignal{
		{status.OldestExternalPublishingAgeSeconds > int64(publishExternalPublishingCriticalAfter/time.Second), fmt.Sprintf("external_publishing_stale:%ds", status.OldestExternalPublishingAgeSeconds), publishMonitoringAlert,
			publishMonitoringHint{"有文章在第三方平台「发布中」30 分钟还没出结果", "看审核卡上那个平台的状态和分发工具日志"}},
		{status.OldestExternalReviewingAgeSeconds > int64(publishExternalReviewingWarningAfter/time.Second), fmt.Sprintf("external_reviewing_slow:%ds", status.OldestExternalReviewingAgeSeconds), publishMonitoringWarning, publishMonitoringHint{}},
		{status.ExternalFidelityMismatches > 0, fmt.Sprintf("external_fidelity_mismatch:%d", status.ExternalFidelityMismatches), publishMonitoringWarning, publishMonitoringHint{}},
		{status.ExternalFidelityUnavailable > 0, fmt.Sprintf("external_fidelity_unavailable:%d", status.ExternalFidelityUnavailable), publishMonitoringWarning, publishMonitoringHint{}},
	}, status.loginSignals()...)
}

// noteLoginWait 这篇在等这个号登录。
func (s *publishMonitoringStatus) noteLoginWait(target externalAccount, jobID int64) {
	for i := range s.ExternalLoginRequired {
		if entry := &s.ExternalLoginRequired[i]; entry.AccountID == target.ID {
			entry.Jobs = append(entry.Jobs, jobID)
			return
		}
	}
	s.ExternalLoginRequired = append(s.ExternalLoginRequired, publishMonitoringLogin{
		AccountID: target.ID, Platform: target.Platform, Label: target.label(), Jobs: []int64{jobID},
	})
}

// loginSignals 每个没登录的号一条告警：external_login_required:<平台>:<篇数>（一个平台不止一个号时再带上号的编号）。
func (s *publishMonitoringStatus) loginSignals() []publishMonitoringSignal {
	sort.Slice(s.ExternalLoginRequired, func(i, j int) bool {
		return s.ExternalLoginRequired[i].AccountID < s.ExternalLoginRequired[j].AccountID
	})
	perPlatform := map[string]int{}
	for _, entry := range s.ExternalLoginRequired {
		perPlatform[entry.Platform]++
	}
	out := make([]publishMonitoringSignal, 0, len(s.ExternalLoginRequired))
	for _, entry := range s.ExternalLoginRequired {
		sort.Slice(entry.Jobs, func(i, j int) bool { return entry.Jobs[i] < entry.Jobs[j] })
		where := entry.Platform
		if perPlatform[entry.Platform] > 1 {
			where += ":" + entry.AccountID
		}
		ids := make([]string, len(entry.Jobs))
		for i, id := range entry.Jobs {
			ids[i] = fmt.Sprintf("#%d", id)
		}
		out = append(out, publishMonitoringSignal{
			true, fmt.Sprintf("external_login_required:%s:%d", where, len(entry.Jobs)), publishMonitoringIssue | publishMonitoringAlert,
			publishMonitoringHint{
				Meaning: fmt.Sprintf("%s在分发服务器上没登录，%d 篇原创停着没同步（%s）", entry.Label, len(entry.Jobs), strings.Join(ids, "、")),
				Action: fmt.Sprintf("在内部工具服务器上跑 docker exec fbif-distribution-browser node service/cli.mjs login %s，"+
					"把打出的远程画面链接发给能扫码的人登录；登好后这几篇系统自己重新同步，不用点卡片", entry.AccountID),
			},
		})
	}
	return out
}

// publishExternalLaneEnteredAt lane 进入现在这个状态的时间（发布中、审核中按它算多久了）。
func publishExternalLaneEnteredAt(lane publishExternalLane) string {
	return firstNonEmpty(strings.TrimSpace(lane.CompletedAt), publishExternalLaneStartedAt(lane))
}

func publishExternalLaneStartedAt(lane publishExternalLane) string {
	if value := strings.TrimSpace(lane.IntentAt); value != "" {
		return value
	}
	return strings.TrimSpace(lane.RequestedAt)
}

// publishJobExternalLanes 一篇稿在各个第三方平台的 lane、待修改项和提醒（publishJob 内嵌，JSON 平铺）。
type publishJobExternalLanes struct {
	// 外部分发是 FoodTalks 主发布状态机之外的正交子流程，只发原创。按平台账号分道
	// （2026-10-12 用户裁定：各平台分开发布）：每个账号一条 lane，各自冻结 payload、
	// 落 intent、存草稿、对账，互不牵连（publish_external_lanes.go）。
	ExternalDistributionLanes []publishExternalLane `json:"external_distribution_lanes,omitempty"`
	// 推送前检查的待修改项与人给各平台改过的标题/摘要/封面（publish_external_drafts.go），
	// 以及有平台待修改时在审核卡话题里 @ 作者或分发负责人的提醒（publish_external_reminders.go）。
	ExternalDistributionDrafts   []publishExternalDraft  `json:"external_distribution_drafts,omitempty"`
	ExternalDistributionReminder publishExternalReminder `json:"external_distribution_reminder,omitzero"`
}
