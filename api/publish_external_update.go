package main

// publish_external_update.go — 已发出去的第三方平台在原文上更新到最新。
//
// 2026-11-30 #413 编辑在公众号改了错字，用户：「这个有办法做到卡片里吗， 我点按钮了之后，所有分发平台更新最新的」。
// 卡片「更新到最新」先照旧把 FoodTalks 那篇按公众号最新正文覆盖（publish_source_resync.go）；FoodTalks 改好了（本来就一样
// 也算），同一次写入把经分发服务已发出去的平台（lane 已发布、有幂等键）排上，再按现在存草稿会送的标题和正文（fitExternalDraft、
// buildRobotOutgoing）请分发服务在原文上改：编号、链接不变，不删、不另发，封面不动。FoodTalks 没改成的不碰平台；没发出去的、
// 人工发的、云梭旧 lane 不动。
//
//	queued → updating（调分发服务之前先落盘）→ updated 改上了 / already 平台上本来就是这一版 / failed 没改上（原因写在卡片上）
//
// 分发服务一次最多等 60 秒，还没做完的留在 updating，由 followRobotLanes 每分钟按同一个键 GET 一次看那次更新（重启后第一轮
// 就查），只读不再调。同一次请求绝不自动再调（分发服务点下去以后也绝不自动再点）；没改上的人再点一次按钮。

import (
	"context"
	"errors"
	"fmt"
	"log"
	"maps"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	externalUpdateQueued   = "queued"
	externalUpdateUpdating = "updating"
	externalUpdateUpdated  = "updated"
	externalUpdateAlready  = "already"
	externalUpdateFailed   = "failed"

	// externalUpdateLostAfter 调了这么久分发服务那边还没有这次的更新动作：当它没收到（断网、进程在落盘与调用之间退出、点之前就
	// 出错），记没改上。分发服务一个浏览器挨个做，几个平台一起更新时排在后面的要过一阵才记上动作，所以给足一小时。
	externalUpdateLostAfter = time.Hour
)

// publishExternalUpdate 一条 lane 最近一次在原文上更新。
type publishExternalUpdate struct {
	// State：queued 排上了；updating 调分发服务之前落了盘，在改或还没看清；updated 改上了；already 平台上本来就是这一版；
	// failed 没改上，Error 是原因。
	State       string `json:"state,omitempty"`
	Error       string `json:"error,omitempty"`
	RequestedBy string `json:"requested_by,omitempty"`
	RequestedAt string `json:"requested_at,omitempty"`
	IntentAt    string `json:"intent_at,omitempty"`
	CompletedAt string `json:"completed_at,omitempty"`
	// ActionID 分发服务记的这次更新动作。PreviousActionID 上一次请求的那次：这次调了没拿到编号（断网、超时、进程退出）时，
	// 跟进只认不是它的那条更新动作。
	ActionID         string `json:"action_id,omitempty"`
	PreviousActionID string `json:"previous_action_id,omitempty"`
}

func externalUpdateInFlight(update publishExternalUpdate) bool {
	return update.State == externalUpdateQueued || update.State == externalUpdateUpdating
}

// externalLaneUpdatable 能在原文上更新的 lane：经分发服务发出去了（有幂等键），上一次更新也不在路上。
func externalLaneUpdatable(lane publishExternalLane) bool {
	return lane.Driver == externalDriverRobot && lane.State == publishExternalDistributionSucceeded &&
		strings.TrimSpace(lane.IntentKey) != "" && !externalUpdateInFlight(lane.Update)
}

// externalUpdatesInFlight 这篇有平台还在更新：卡片不出「更新到最新」，点旧卡也不受理。
func externalUpdatesInFlight(job publishJob) bool {
	for _, lane := range job.ExternalDistributionLanes {
		if externalUpdateInFlight(lane.Update) {
			return true
		}
	}
	return false
}

// externalUpdatesBlocked 管理员接口现在能不能只做第二步（更新平台）；能返回 nil。
func externalUpdatesBlocked(job publishJob) error {
	switch {
	case job.Stage != publishStagePublished:
		return fmt.Errorf("只有已在 FoodTalks 发布的文章才能更新第三方平台，当前阶段为 %s", job.Stage)
	case publishSourceResyncBlocksOtherActions(job):
		return errors.New("FoodTalks 正在更新，或上次结果待核对")
	case externalUpdatesInFlight(job):
		return errors.New("有平台还在更新，等它更新完")
	}
	for _, lane := range job.ExternalDistributionLanes {
		if externalLaneUpdatable(lane) {
			return nil
		}
	}
	return errors.New("没有经分发工具发出去、能在原文上更新的平台")
}

// queueExternalUpdates 锁内把能在原文上更新的平台都排上（actor 是按「更新到最新」的人），返回排上了几个。
func queueExternalUpdates(job *publishJob, actor, now string) int {
	queued := 0
	for i := range job.ExternalDistributionLanes {
		lane := &job.ExternalDistributionLanes[i]
		if !externalLaneUpdatable(*lane) {
			continue
		}
		lane.Update = publishExternalUpdate{
			State: externalUpdateQueued, RequestedBy: strings.TrimSpace(actor), RequestedAt: now,
			PreviousActionID: plaintext.FirstNonEmpty(lane.Update.ActionID, lane.Update.PreviousActionID),
		}
		queued++
	}
	return queued
}

// requestExternalUpdates 管理员只做「更新到最新」的第二步：不动 FoodTalks，按网站现在的稿把已发出去的平台在原文上更新，
// 和卡片那一步同一段（queueExternalUpdates、runExternalUpdates）。
func (p *publishPipeline) requestExternalUpdates(jobID int64, actor string) (publishJob, error) {
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if publishWorkersPaused() {
		return job, errPublishWorkersPaused
	}
	if err := externalUpdatesBlocked(job); err != nil {
		return job, err
	}
	now := pipelineNow(p).Format(time.RFC3339)
	updated, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return externalUpdatesBlocked(current) == nil
	}, func(current *publishJob) {
		queueExternalUpdates(current, actor, now)
		enqueueExternalDistributionCardUpdate(current)
	})
	if err != nil {
		return job, err
	}
	if !swapped {
		return updated, errors.New("文章状态刚刚变化，请重试")
	}
	p.scheduleExternalDistributionCardUpdate(jobID)
	p.spawnExternalWork(func() { p.runExternalUpdates(jobID) })
	if latest, err := p.store.ByID(jobID); err == nil {
		return latest, nil
	}
	return updated, nil
}

// externalUpdatePlan 一个平台这次要送去更新的：标题、正文就是现在存草稿会送的那份。err 是这个平台没法更新的原因（不调分发服务）。
type externalUpdatePlan struct {
	lane     publishExternalLane
	platform string               // 分发服务的平台 id
	draft    publishExternalDraft // 配好图注、动图的改稿
	fitted   bool                 // draft 的图注、动图和记下的不一样，要存回去：下次照用，不再缩一遍、改出不一样的字
	title    string
	blocks   []Block
	err      error
}

// planExternalUpdates 读一次网站已发布稿（外发只认网站现在的稿），给每条 lane 备好要送的标题和正文。整篇不能外发（网站读不成、
// 转载、缺审核……）回 error。
func (p *publishPipeline) planExternalUpdates(ctx context.Context, job publishJob, lanes []publishExternalLane) ([]externalUpdatePlan, error) {
	snapshot, err := p.publishedNewsSnapshotForDistribution(ctx, job)
	if err != nil {
		return nil, err
	}
	if err := externalDistributionEligibility(snapshot); err != nil {
		return nil, err
	}
	plans := make([]externalUpdatePlan, 0, len(lanes))
	for _, lane := range lanes {
		plan := externalUpdatePlan{lane: lane}
		payload, profile, ok := robotLanePayload(lane)
		if !ok {
			plan.err = errors.New("上次交给分发工具的内容读不出是哪个平台")
			plans = append(plans, plan)
			continue
		}
		stored, _ := externalDraftFor(snapshot, lane.AccountID)
		plan.platform = payload.Platform
		var base *distributionContent
		plan.draft, base = p.fitExternalDraft(snapshot, profile, stored)
		plan.fitted = !maps.Equal(plan.draft.Captions, stored.Captions) || !maps.Equal(plan.draft.Images, stored.Images)
		var content distributionContent
		plan.title, content, plan.err = buildRobotOutgoing(snapshot, profile, plan.draft, base)
		plan.blocks = content.Blocks
		plans = append(plans, plan)
	}
	return plans, nil
}

// runExternalUpdates 排上的平台逐个交给分发服务在原文上改：网站稿读一次，各平台按现在存草稿会送的标题和正文。
func (p *publishPipeline) runExternalUpdates(jobID int64) {
	if publishWorkersPaused() {
		return
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		log.Printf("publish: 在原文上更新读取任务 #%d 失败：%v", jobID, err)
		return
	}
	var lanes []publishExternalLane
	for _, lane := range job.ExternalDistributionLanes {
		if lane.Driver == externalDriverRobot && lane.Update.State == externalUpdateQueued {
			lanes = append(lanes, lane)
		}
	}
	if len(lanes) == 0 {
		return
	}
	client, err := p.robotClient()
	var plans []externalUpdatePlan
	if err == nil {
		plans, err = p.planExternalUpdates(context.Background(), job, lanes)
	}
	if err != nil {
		for _, lane := range lanes {
			p.settleExternalUpdate(jobID, lane, externalUpdateResult{State: externalUpdateFailed, Reason: err.Error()})
		}
		return
	}
	for _, plan := range plans {
		if plan.err != nil {
			p.settleExternalUpdate(jobID, plan.lane, externalUpdateResult{State: externalUpdateFailed, Reason: plan.err.Error()})
			continue
		}
		p.updateRobotLane(jobID, plan, client)
	}
}

// updateRobotLane 先落盘 updating（同一次写入存回这次配好的图注、动图），再调一次分发服务，回答写回 lane。
func (p *publishPipeline) updateRobotLane(jobID int64, plan externalUpdatePlan, client distributionRobotAPI) {
	lane := plan.lane
	intentAt := pipelineNow(p).Format(time.RFC3339)
	claimed, swapped, err := p.updateExternalLane(jobID, lane.AccountID, func(current publishExternalLane) bool {
		return current.Update.State == externalUpdateQueued && current.Update.RequestedAt == lane.Update.RequestedAt
	}, func(job *publishJob, l *publishExternalLane) {
		l.Update.State, l.Update.IntentAt = externalUpdateUpdating, intentAt
		if plan.fitted {
			draft, _ := externalDraftFor(*job, lane.AccountID)
			draft.Captions, draft.Images = plan.draft.Captions, plan.draft.Images
			setExternalDraft(job, draft)
		}
	})
	if err != nil {
		log.Printf("publish: 任务 #%d %s 在原文上更新落盘失败，没调分发工具：%v", jobID, lane.Name, err)
		return
	}
	if !swapped {
		return
	}
	lane, _ = externalLaneFor(claimed, lane.AccountID)
	reply, callErr := client.Update(context.Background(), plan.platform, lane.IntentKey, robotUpdateRequest{
		Actor: robotActor(lane.Update.RequestedBy), Title: plan.title, Blocks: plan.blocks,
	})
	p.settleExternalUpdate(jobID, lane, robotUpdateResultOf(lane, reply.Record, callErr))
}

// externalUpdateResult 分发服务的一次回答落到这条 lane 的更新上：State 还是 updating 就是还没定（ActionID 有了也记下）。
type externalUpdateResult struct {
	State    string
	Reason   string
	ActionID string
}

// robotUpdateResultOf 分发服务的回答（调更新或 GET 这个键）落到这次更新上：先看错，再看这次的更新动作。原因接在卡片上
// 平台名后面（externalUpdateLines），不再写平台名。
func robotUpdateResultOf(lane publishExternalLane, record robotDraftRecord, err error) externalUpdateResult {
	var rejected *robotRejectedError
	var reconcile *robotReconcileError
	var uncertain *robotUncertainError
	switch {
	case errors.As(err, &rejected):
		return externalUpdateResult{State: externalUpdateFailed, Reason: robotUpdateRejectedReason(rejected), ActionID: robotUpdateActionID(lane.Update, rejected.Record)}
	case errors.As(err, &reconcile):
		return externalUpdateResult{State: externalUpdateFailed, Reason: reconcile.Message + "；请到后台核对", ActionID: robotUpdateActionID(lane.Update, reconcile.Record)}
	case errors.Is(err, errRobotDraftNotFound):
		return externalUpdateResult{State: externalUpdateFailed, Reason: "分发工具里查不到这篇的记录"}
	case errors.As(err, &uncertain) && uncertain.Record != nil:
		record = *uncertain.Record
	case err != nil:
		return externalUpdateResult{State: externalUpdateUpdating, Reason: err.Error()}
	}
	action := robotUpdateActionOf(lane.Update, record)
	if action == nil {
		return externalUpdateResult{State: externalUpdateUpdating}
	}
	switch action.Status {
	case robotActionPending, robotActionDoing:
		return externalUpdateResult{State: externalUpdateUpdating, ActionID: action.ID}
	case robotActionDone:
		if action.Outcome == "already" {
			return externalUpdateResult{State: externalUpdateAlready, ActionID: action.ID}
		}
		return externalUpdateResult{State: externalUpdateUpdated, ActionID: action.ID}
	case robotActionFailed:
		return externalUpdateResult{State: externalUpdateFailed, Reason: plaintext.FirstNonEmpty(safeActionText(action.Error), "分发工具没说原因"), ActionID: action.ID}
	default:
		return externalUpdateResult{
			State:    externalUpdateFailed,
			Reason:   "分发工具记的更新状态「" + action.Status + "」排版工具不认得；请到后台核对",
			ActionID: action.ID,
		}
	}
}

// robotUpdateActionOf 记录里这次请求的那次更新动作：编号已经知道就按编号找；还不知道就是最近一次更新、又不是上一次请求的那次。
func robotUpdateActionOf(update publishExternalUpdate, record robotDraftRecord) *robotDraftAction {
	actions := record.Actions
	if len(actions) == 0 && record.Action != nil {
		actions = []robotDraftAction{*record.Action}
	}
	for i := len(actions) - 1; i >= 0; i-- {
		action := actions[i]
		switch {
		case action.Kind != robotActionUpdate:
		case update.ActionID != "":
			if action.ID == update.ActionID {
				return &actions[i]
			}
		case action.ID == update.PreviousActionID:
			return nil
		default:
			return &actions[i]
		}
	}
	return nil
}

func robotUpdateActionID(update publishExternalUpdate, record *robotDraftRecord) string {
	if record == nil {
		return ""
	}
	if action := robotUpdateActionOf(update, *record); action != nil {
		return action.ID
	}
	return ""
}

// robotUpdateRejectedReason 分发服务没动手时卡片上那句。
func robotUpdateRejectedReason(err *robotRejectedError) string {
	switch {
	case err.Code == "not_supported":
		return "这个平台要人到后台改"
	case err.Code == robotLoginRequired:
		return "分发服务器上这个号没登录"
	case err.Status == 401:
		return "分发工具不认这个接口 token（" + distributionAPITokenEnv + "）"
	default:
		return err.Message
	}
}

// settleExternalUpdate 有了新结论才写，还是读到它的那一步（同一次请求、同一个状态）才写；定了就刷审核卡。
func (p *publishPipeline) settleExternalUpdate(jobID int64, lane publishExternalLane, result externalUpdateResult) {
	if result.State == externalUpdateUpdating && (result.ActionID == "" || result.ActionID == lane.Update.ActionID) {
		if result.Reason != "" {
			log.Printf("publish: 任务 #%d %s 在原文上更新还没看清，跟进时再查：%s", jobID, lane.Name, result.Reason)
		}
		return
	}
	settled := result.State != externalUpdateUpdating
	stamp := pipelineNow(p).Format(time.RFC3339)
	_, swapped, err := p.updateExternalLane(jobID, lane.AccountID, func(current publishExternalLane) bool {
		return current.Update.State == lane.Update.State && current.Update.RequestedAt == lane.Update.RequestedAt
	}, func(job *publishJob, l *publishExternalLane) {
		if result.ActionID != "" {
			l.Update.ActionID = result.ActionID
		}
		if !settled {
			return
		}
		l.Update.State, l.Update.Error, l.Update.CompletedAt = result.State, "", stamp
		if result.State == externalUpdateFailed {
			l.Update.Error = robotLaneReason(result.Reason)
		}
		enqueueExternalDistributionCardUpdate(job)
	})
	if err != nil {
		log.Printf("publish: 任务 #%d %s 在原文上更新的结果落盘失败：%v", jobID, lane.Name, err)
		return
	}
	if swapped && settled {
		log.Printf("publish: 任务 #%d %s 在原文上更新：%s %s", jobID, lane.Name, result.State, result.Reason)
		p.scheduleExternalDistributionCardUpdate(jobID)
	}
}

// robotLaneUpdating 调过分发服务、在原文上更新还没定的 lane：跟进时 GET 一次看那次更新。
func robotLaneUpdating(lane publishExternalLane) bool {
	return lane.Driver == externalDriverRobot && strings.TrimSpace(lane.IntentKey) != "" && lane.Update.State == externalUpdateUpdating
}

// followRobotLaneUpdate 只读：按同一个键 GET 这篇的记录看这次更新。调了 externalUpdateLostAfter 分发服务那边还没有这次的
// 更新动作，当它没收到、记没改上；绝不再调。
func (p *publishPipeline) followRobotLaneUpdate(jobID int64, lane publishExternalLane, client distributionRobotAPI) {
	payload, _, ok := robotLanePayload(lane)
	if !ok {
		return
	}
	record, err := client.Draft(context.Background(), payload.Platform, lane.IntentKey)
	result := robotUpdateResultOf(lane, record, err)
	if err == nil && result.State == externalUpdateUpdating && result.ActionID == "" && lane.Update.ActionID == "" &&
		externalUpdateLost(lane.Update, pipelineNow(p)) {
		result = externalUpdateResult{State: externalUpdateFailed, Reason: "分发工具那边没有这次更新的记录，没有改"}
	}
	p.settleExternalUpdate(jobID, lane, result)
}

func externalUpdateLost(update publishExternalUpdate, now time.Time) bool {
	intentAt, err := time.Parse(time.RFC3339, update.IntentAt)
	return err != nil || now.Sub(intentAt) >= externalUpdateLostAfter
}

// externalUpdatePreview 试运行时一个平台的结果：分发服务打开修改页比出来的差别，或没法比的原因。
type externalUpdatePreview struct {
	AccountID string   `json:"account_id"`
	Name      string   `json:"name"`
	Platform  string   `json:"platform,omitempty"`
	Title     string   `json:"title,omitempty"`
	Found     []string `json:"found"`
	Changes   []string `json:"changes"`
	Remaining *int     `json:"remaining"`
	Already   bool     `json:"already"`
	Error     string   `json:"error,omitempty"`
}

// previewExternalUpdates 试运行：每个能更新的平台按现在会送的标题和正文问分发服务一次 dry_run（只打开修改页比一比，
// 不改、不点），什么也不记。
func (p *publishPipeline) previewExternalUpdates(ctx context.Context, jobID int64) ([]externalUpdatePreview, error) {
	job, err := p.store.ByID(jobID)
	if err != nil {
		return nil, err
	}
	if err := externalUpdatesBlocked(job); err != nil {
		return nil, err
	}
	var lanes []publishExternalLane
	for _, lane := range job.ExternalDistributionLanes {
		if externalLaneUpdatable(lane) {
			lanes = append(lanes, lane)
		}
	}
	client, err := p.robotClient()
	if err != nil {
		return nil, err
	}
	plans, err := p.planExternalUpdates(ctx, job, lanes)
	if err != nil {
		return nil, err
	}
	out := make([]externalUpdatePreview, 0, len(plans))
	for _, plan := range plans {
		item := externalUpdatePreview{AccountID: plan.lane.AccountID, Name: plan.lane.Name, Platform: plan.platform, Title: plan.title}
		if plan.err == nil {
			reply, err := client.Update(ctx, plan.platform, plan.lane.IntentKey, robotUpdateRequest{Title: plan.title, Blocks: plan.blocks, DryRun: true})
			item.Found, item.Changes, item.Remaining, item.Already = reply.Found, reply.Changes, reply.Remaining, reply.Already
			plan.err = err
		}
		if plan.err != nil {
			item.Error = plan.err.Error()
		}
		out = append(out, item)
	}
	return out, nil
}

// externalUpdateLines 审核卡上「更新到最新」每个平台一行（接在 FoodTalks 那行后面，reviewCardUpdateLatestStatus）。只列这次点的
// 那一轮：比 FoodTalks 那一步晚请求的；FoodTalks 还没改好或没改上时不列上一轮的结果。名字和分发区同一个叫法。
func externalUpdateLines(job publishJob) []string {
	since, _ := time.Parse(time.RFC3339, job.SourceResyncRequestedAt)
	var cfg *externalTargets
	var lines []string
	for _, lane := range job.ExternalDistributionLanes {
		requested, err := time.Parse(time.RFC3339, lane.Update.RequestedAt)
		if lane.Update.State == "" || err != nil || requested.Before(since.Truncate(time.Second)) {
			continue
		}
		if cfg == nil {
			loaded, _ := loadExternalTargets()
			cfg = &loaded
		}
		name := lane.Name
		if account, ok := cfg.account(lane.AccountID); ok {
			name = account.label()
		}
		name = plaintext.FirstNonEmpty(feishucard.SafeText(name, 20), "未命名平台")
		switch lane.Update.State {
		case externalUpdateQueued, externalUpdateUpdating:
			lines = append(lines, "<font color='grey'>"+name+" 更新中</font>")
		case externalUpdateUpdated:
			lines = append(lines, "<font color='green'>"+name+" 已更新</font>")
		case externalUpdateAlready:
			lines = append(lines, "<font color='green'>"+name+" 已是最新</font>")
		case externalUpdateFailed:
			lines = append(lines, "<font color='red'>"+name+" 没更新上："+feishucard.SafeText(plaintext.FirstNonEmpty(lane.Update.Error, "分发工具没说原因"), 180)+"</font>")
		}
	}
	return lines
}
