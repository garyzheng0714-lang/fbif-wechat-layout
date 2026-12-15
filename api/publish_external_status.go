package main

// publish_external_status.go — 外发每个平台现在怎样了：卡片、侧边栏（及其网页）、回调提示和监控都从这里取，
// lane 走到哪一步、状态字、颜色和「还在跑」「上次失败」只在这里定。

import (
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
)

// externalLanePhase 一条 lane 走到哪一步。lane 上存的状态字只在 externalLanePhaseOf 认。
type externalLanePhase int

const (
	lanePhaseOther       externalLanePhase = iota // 认不出的（partial_failed 等）：显示成失败，监控不算这篇失败
	lanePhaseProcessing                           // 排队、推送中（云梭旧 lane 的 polling 也算）：分发工具还在处理
	lanePhasePublishing                           // 草稿存好了，分发服务在点发布：也算还在处理
	lanePhaseReviewing                            // 点完了，平台在审核
	lanePhaseSucceeded                            // 已发布
	lanePhaseManual                               // 人工已发（publish_external_manual.go）
	lanePhaseRejected                             // 平台审核没通过
	lanePhaseUnpublished                          // 发出去后又从平台下线了
	lanePhaseDraftSaved                           // 只存了草稿：读回对不上没发
	lanePhaseReconcile                            // 结果没确认，待核对
	lanePhaseFailed                               // 没同步成
)

func externalLanePhaseOf(state string) externalLanePhase {
	switch state {
	case publishExternalDistributionPublishing:
		return lanePhasePublishing
	case publishExternalDistributionReviewing:
		return lanePhaseReviewing
	case publishExternalDistributionSucceeded:
		return lanePhaseSucceeded
	case publishExternalLaneManual:
		return lanePhaseManual
	case publishExternalDistributionRejected:
		return lanePhaseRejected
	case publishExternalDistributionUnpublished:
		return lanePhaseUnpublished
	case publishExternalDistributionDraftSaved:
		return lanePhaseDraftSaved
	case publishExternalDistributionReconciliationRequired:
		return lanePhaseReconcile
	case publishExternalDistributionFailed:
		return lanePhaseFailed
	}
	if publishExternalDistributionProcessing(state) {
		return lanePhaseProcessing
	}
	return lanePhaseOther
}

// busy 分发工具还在处理：排队、推送、发布中。
func (ph externalLanePhase) busy() bool {
	return ph == lanePhaseProcessing || ph == lanePhasePublishing
}

// externalPlatformState 一个平台现在的状态。tone：green/blue/orange/red/grey。
type externalPlatformState struct {
	Status string
	Tone   string
	Reason string
	URL    string
	// ManageURL 没有文章链接、要去平台后台看的（已发布没拿到链接、没通过、待核对）：平台后台内容管理页。
	ManageURL string
	// DraftURL 停在草稿的（读回对不上没发、发布没成）：平台上这篇草稿的编辑页。
	DraftURL string
	Title    string // 平台上的标题（推送时冻结）
	// Syncable 卡片上给「同步至X」「重新同步至X」按钮：没推过，或失败了能重推。
	Syncable bool
	// Editable 还能改标题/摘要/封面：没推过，或失败了、草稿也还没存进平台。
	Editable bool
	NeedsFix bool
	// Busy 排队、同步、发布、平台审核还没出结果：侧边栏网页隔一会儿再取。
	Busy bool
	// Failed 上次没同步成：按钮写「重新同步至X」，原因前写「上次同步失败」。
	Failed bool
	// Fidelity 分发服务那边要人留意的（模型兜底改点了别的按钮，或旧稿读回对不上）。
	Fidelity string
}

func externalPlatformStatus(job publishJob, target externalAccount) externalPlatformState {
	lane, ok := externalLaneFor(job, target.ID)
	if target.manual() && !(ok && externalLaneSettled(lane)) {
		// 人工发的号还没在平台上查到这篇（publish_external_manual.go）：没有按钮，也不算失败。
		return externalPlatformState{Status: "待人工发", Tone: "grey"}
	}
	if ok {
		switch {
		case lane.State == publishExternalLaneManual:
			return externalPlatformState{URL: feishucard.SafeURL(lane.URL), Title: strings.TrimSpace(lane.Title), Status: "人工已发", Tone: "green"}
		case lane.Driver == externalDriverRobot:
			state := robotLaneStatus(lane, platformForAccount(target))
			if at, ok := externalLaneNextAutoRetry(lane, target, externalCardNow()); ok {
				noteExternalAutoRetry(&state, lane, at)
			}
			return state
		}
		return legacyLaneStatus(lane, platformForAccount(target))
	}
	state := externalPlatformState{Status: "未同步", Tone: "grey", Syncable: true, Editable: true}
	if draft, ok := externalDraftFor(job, target.ID); ok && len(draft.Issues) > 0 {
		state.Status, state.Tone, state.NeedsFix = "待修改", "orange", true
		state.Reason = externalIssueSummaryText(draft.Issues)
	} else if target.Auto && strings.TrimSpace(job.ExternalDistributionAutoPending) != "" {
		state.Status, state.Tone, state.Busy = "排队中", "grey", true
	}
	return state
}

// robotLaneStatus 经分发服务的平台现在的状态。
func robotLaneStatus(lane publishExternalLane, profile distributionPlatform) externalPlatformState {
	state := externalPlatformState{URL: feishucard.SafeURL(lane.URL), Title: strings.TrimSpace(lane.Title)}
	switch externalLanePhaseOf(lane.State) {
	case lanePhaseSucceeded:
		state.Status, state.Tone = "已发布", "green"
		state.Fidelity = lane.Fidelity.Note
		if state.URL == "" {
			state.ManageURL = profile.ManageURL
		}
	case lanePhaseReviewing:
		state.Status, state.Tone, state.Busy = "平台审核中", "blue", true
		state.Fidelity = lane.Fidelity.Note
	case lanePhasePublishing:
		state.Status, state.Tone, state.Busy = "发布中", "blue", true
		state.Fidelity = lane.Fidelity.Note
	case lanePhaseProcessing:
		state.Status, state.Tone, state.Busy = "同步中", "blue", true
	case lanePhaseUnpublished:
		// 文章已不公开：不给文章链接，要看去平台后台。
		state.Status, state.Tone, state.URL = "已下线", "grey", ""
		state.Reason = lane.Error
		state.ManageURL = profile.ManageURL
	case lanePhaseRejected:
		state.Status, state.Tone = "未通过", "red"
		state.Reason = plaintext.FirstNonEmpty(lane.Error, "平台没给原因")
		state.ManageURL = profile.ManageURL
	case lanePhaseDraftSaved:
		state.Status, state.Tone = "未发布", "orange"
		state.Reason = plaintext.FirstNonEmpty(lane.Error, "只存了草稿，没有发布")
		state.DraftURL = feishucard.SafeURL(lane.DraftURL)
		if state.DraftURL == "" {
			state.ManageURL = profile.ManageURL
		}
	case lanePhaseReconcile:
		state.Status, state.Tone = "待核对", "orange"
		state.Reason = plaintext.FirstNonEmpty(lane.Error, "结果未确认，系统按同一个幂等键向分发工具核对，不会重复存稿")
		if externalLaneDraftSaved(lane) && state.URL == "" {
			state.ManageURL = profile.ManageURL
		}
	default:
		state.Status, state.Tone, state.Failed = "失败", "red", true
		state.Reason = plaintext.FirstNonEmpty(externalLaneFailureReason(lane), "分发工具没同步成")
		state.Syncable = externalLaneCanSafeRetry(lane)
		state.Editable = externalLaneEditable(lane)
		if externalLaneDraftSaved(lane) {
			state.DraftURL = feishucard.SafeURL(lane.DraftURL)
		}
	}
	return state
}

// legacyLaneStatus 云梭（2026-10-24 下线）留下的旧 lane，只显示；失败的可以重新同步。
func legacyLaneStatus(lane publishExternalLane, profile distributionPlatform) externalPlatformState {
	state := externalPlatformState{URL: feishucard.SafeURL(lane.URL), Title: strings.TrimSpace(lane.Title)}
	switch externalLanePhaseOf(lane.State) {
	case lanePhaseSucceeded:
		state.Status, state.Tone = "已发布", "green"
		state.Fidelity = externalLaneFidelityNote(lane)
		if state.URL == "" {
			state.ManageURL = profile.ManageURL
		}
	case lanePhaseReconcile:
		state.Status, state.Tone = "待核对", "orange"
		state.Reason = externalLegacyUnresolved
	default:
		state.Status, state.Tone, state.Failed = "失败", "red", true
		state.Reason = externalLaneFailureReason(lane)
		state.Syncable = externalLaneCanSafeRetry(lane)
		state.Editable = state.Syncable
	}
	return state
}

// externalDistributionSummaryState 各 lane 汇总成一个状态，给卡片版本、回调提示与旧口径用：
// 有在推、在发、平台在审核的 → polling；全部在平台上、或停在草稿（对不上没发、改版前存的）→ succeeded；
// 有待核对 → reconciliation_required；有失败或没通过：有平台已成功 → partial_failed，否则 failed。
func externalDistributionSummaryState(job publishJob) string {
	lanes := job.ExternalDistributionLanes
	if len(lanes) == 0 {
		return ""
	}
	settled, reconcile := 0, 0
	for _, lane := range lanes {
		switch phase := externalLanePhaseOf(lane.State); {
		case phase.busy() || phase == lanePhaseReviewing:
			return publishExternalDistributionPolling
		case phase == lanePhaseSucceeded || phase == lanePhaseManual || phase == lanePhaseDraftSaved || phase == lanePhaseUnpublished:
			settled++
		case phase == lanePhaseReconcile:
			reconcile++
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
		return publishExternalDistributionFailed
	}
}
