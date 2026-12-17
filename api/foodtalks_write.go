package main

// foodtalks_write.go — 写 FoodTalks 的结果怎么认（红线 26 的做法只写在这里）。
//
// 文章线一次会改站上的写（建稿、翻公开、下线、重新发布、更新到最新）都照同一个顺序（writeSite）：
//  1. 先在任务上落意图（比对着现状改），落不上就不外调；
//  2. 外调；
//  3. 按 classifyFoodTalksWrite 认结果：
//     - 写成了：落终态；终态落不上时，任务已经到了终态就算成，否则转人工对账（站上已经改了，不能当没写）；
//     - 当场拒收（凭证 401、带 JSON 的 403、网关 403 网页）：请求没进到业务，站上一定没动，不算不确定。
//       撤回意图、落 failed 记在等凭证，凭证好了自己接着做（publish_foodtalks_credential_wait.go）；
//       管理员当场点的修复（切导流尾）不记等凭证，原因回给点的人；撤回没落盘时意图还在，照旧转人工对账；
//     - 业务错（HTTP 200、code≠0）和其余的错（超时、断线、5xx……）：除转载建稿、公开收到明确业务退回外，按结果不确定处理，转人工对账，绝不盲重试。
//
// 快讯、客户投稿两条线的任务各存各的，用同一个分类；客户投稿建稿回业务错也停下等人（2026-12-15 用户选「都停下等人核对」），
// 各线怎么处理写在各线的调用处。

import (
	"errors"
	"fmt"
	"log"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
)

type foodTalksWriteOutcome int

const (
	foodTalksWritten       foodTalksWriteOutcome = iota
	foodTalksRejected                            // 凭证不认或网关拦下：请求没进到业务，站上没动
	foodTalksBusinessError                       // HTTP 200、code≠0：FoodTalks 回了业务错
	foodTalksUncertain                           // 不知道写没写进去
)

func classifyFoodTalksWrite(err error) foodTalksWriteOutcome {
	var apiErr *foodtalks.APIError
	switch {
	case err == nil:
		return foodTalksWritten
	case errors.Is(err, foodtalks.ErrUnauthorized), errors.Is(err, foodtalks.ErrGatewayBlocked):
		return foodTalksRejected
	case errors.As(err, &apiErr):
		return foodTalksBusinessError
	}
	return foodTalksUncertain
}

// foodTalksRejectedBeforeWrite FoodTalks 在业务之前就拒了这次请求：凭证不认，或网关拦下。
func foodTalksRejectedBeforeWrite(err error) bool {
	return classifyFoodTalksWrite(err) == foodTalksRejected
}

// siteIntent 文章线一种落了意图的写：外调期间任务停在哪个阶段、意图记在哪、结果不确定转去哪个对账阶段、发什么通知。
type siteIntent struct {
	verb       string // 日志里说这一步
	from       string // 认领前的阶段；撤回意图后记成 FailedStage
	writing    string // 外调窗口
	reconcile  string // 结果不确定
	sentinel   error  // 结果不确定交给 runJob 的错：runJob 见了不再记失败、不重试
	failedNote string // 撤回意图落 failed 时发的通知；空是不发
	unsureNote string // 转对账时发的通知；空是不发
	intent     func(j *publishJob) (key, at *string)
	// 更新到最新不动主阶段，状态另记在 SourceResyncState：外调窗口、落失败、转对账由它自己给；别的步骤用主阶段的写法。
	inWindow    func(publishJob) bool
	toFailed    func(j *publishJob, msg string)
	toReconcile func(j *publishJob, reason string)
	// manual 管理员当场点的修复：当场拒收只把原因回给点的人、再点一次，不记等凭证、不自己接着做。
	manual bool
}

var (
	siteIntentCreate = siteIntent{verb: "建稿", from: publishStageStaging, writing: publishStageStagingCreating,
		reconcile: publishStageReconciliationRequired, sentinel: errStagingOutcomeUncertain,
		intent: func(j *publishJob) (*string, *string) { return &j.StagingIntentKey, &j.StagingIntentAt }}
	siteIntentPublicize = siteIntent{verb: "公开", from: publishStagePublicizing, writing: publishStagePublicizingUpdating,
		reconcile: publishStagePublicizeReconciliationRequired, sentinel: errPublicizeOutcomeUncertain,
		failedNote: publishNotificationPublicizeFailed, unsureNote: publishNotificationPublicizeUncertain,
		intent: func(j *publishJob) (*string, *string) { return &j.PublicizeIntentKey, &j.PublicizeIntentAt }}
	siteIntentUnpublish = siteIntent{verb: "下线", from: publishStageUnpublishing, writing: publishStageUnpublishingUpdating,
		reconcile: publishStageUnpublishReconciliationRequired, sentinel: errUnpublishOutcomeUncertain,
		failedNote: publishNotificationUnpublishFailed, unsureNote: publishNotificationUnpublishUncertain,
		intent: func(j *publishJob) (*string, *string) { return &j.UnpublishIntentKey, &j.UnpublishIntentAt }}
	siteIntentSourceResync = siteIntent{verb: "更新到最新", sentinel: errors.New("更新到最新结果不确定"),
		failedNote: publishNotificationSourceResyncFailed, unsureNote: publishNotificationSourceResyncUncertain,
		intent: func(j *publishJob) (*string, *string) { return &j.SourceResyncIntentKey, &j.SourceResyncIntentAt },
		inWindow: func(current publishJob) bool {
			return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncUpdating
		},
		toFailed: func(j *publishJob, msg string) {
			j.SourceResyncState = publishSourceResyncFailed
			j.SourceResyncError = sourceResyncReason(msg)
		},
		toReconcile: func(j *publishJob, reason string) {
			j.SourceResyncState = publishSourceResyncReconciliationRequired
			j.SourceResyncError = sourceResyncReason(reason)
		}}
	siteIntentRepublish = siteIntent{verb: "重新发布", from: publishStageRepublishing, writing: publishStageRepublishingUpdating,
		reconcile: publishStageRepublishReconciliationRequired, sentinel: errRepublishOutcomeUncertain,
		failedNote: publishNotificationRepublishFailed, unsureNote: publishNotificationRepublishUncertain,
		intent: func(j *publishJob) (*string, *string) { return &j.RepublishIntentKey, &j.RepublishIntentAt }}
	siteIntentTrailerRepair = siteIntent{verb: "切导流尾", sentinel: errors.New("切导流尾结果不确定"), manual: true,
		intent: func(j *publishJob) (*string, *string) { return &j.TrailerRepairIntentKey, &j.TrailerRepairIntentAt },
		inWindow: func(current publishJob) bool {
			return current.Stage == publishStagePublished && current.TrailerRepairState == trailerRepairUpdating
		},
		toFailed: func(j *publishJob, msg string) {
			j.TrailerRepairState = ""
			j.TrailerRepairError = plaintext.TruncateRunes(msg, 500)
		},
		toReconcile: func(j *publishJob, reason string) {
			j.TrailerRepairState = trailerRepairReconciliationRequired
			j.TrailerRepairError = plaintext.TruncateRunes(reason, 500)
		}}
)

// held 任务还停在这一步的外调窗口、意图还是这一把。
func (in siteIntent) held(key string) func(publishJob) bool {
	return func(current publishJob) bool {
		k, _ := in.intent(&current)
		if in.inWindow != nil {
			return in.inWindow(current) && *k == key
		}
		return current.Stage == in.writing && *k == key
	}
}

func (in siteIntent) fail(j *publishJob, msg string) {
	if in.toFailed != nil {
		in.toFailed(j, msg)
		return
	}
	j.Stage = publishStageFailed
	j.FailedStage = in.from
	j.Error = msg
}

func (in siteIntent) unsure(j *publishJob, reason string) {
	if in.toReconcile != nil {
		in.toReconcile(j, reason)
		return
	}
	j.Stage = in.reconcile
	j.Error = reason
}

// claimSiteIntent 外调前落意图：只在 cond 认现状时改成外调窗口、记下意图（at 照各步原来的写法）。
func (p *publishPipeline) claimSiteIntent(in siteIntent, jobID int64, key, at string, cond func(publishJob) bool, mutate func(*publishJob)) (publishJob, bool, error) {
	return p.store.UpdateIf(jobID, cond, func(j *publishJob) {
		j.Stage = in.writing
		k, a := in.intent(j)
		*k, *a = key, at
		if mutate != nil {
			mutate(j)
		}
		j.Error = ""
	})
}

// siteWriteUnsure 外调回来了但结果对不上（比如建稿回的编号不是正数）：照结果不确定转人工对账，原话写给人看。
type siteWriteUnsure string

func (e siteWriteUnsure) Error() string { return string(e) }

// siteWrite 落了意图以后的一次外调。
type siteWrite struct {
	retryRefusal bool // 仅转载建稿和公开：站点明确拒绝可在原卡上重试。
	in           siteIntent
	jobID        int64
	key          string
	still        func(publishJob) bool  // 可空：意图之外还要对得上的（建稿：还没记资讯编号）
	call         func() error           // 外调
	unsure       func(err error) string // 外调出错转对账时写给人看的话
	lost         func() string          // 写成了但终态没落上时写给人看的话（后面接落盘错或任务现状）
	settle       func(j *publishJob)    // 写成了：落终态
	done         func(publishJob) bool  // 终态没落上时：任务是不是已经到了终态（别处落好了）
	release      func(j *publishJob)    // 可空：当场拒收时把认领时改的别的字段退回去
}

func (w siteWrite) held(current publishJob) bool {
	return w.in.held(w.key)(current) && (w.still == nil || w.still(current))
}

// writeSite 外调并认结果。settled 为真是这一次落的终态；为假且没错是别处已经落好了。
func (p *publishPipeline) writeSite(w siteWrite) (job publishJob, settled bool, err error) {
	callErr := w.call()
	switch classifyFoodTalksWrite(callErr) {
	case foodTalksWritten:
		return p.settleSiteWrite(w)
	case foodTalksRejected:
		return publishJob{}, false, p.releaseSiteIntent(w, callErr)
	case foodTalksBusinessError:
		if w.retryRefusal {
			return publishJob{}, false, p.releaseSiteIntent(w, callErr)
		}
	}
	reason := w.unsure(callErr)
	var unsure siteWriteUnsure
	if errors.As(callErr, &unsure) {
		reason = string(unsure)
	}
	p.markSiteReconciliation(w.in, w.jobID, w.key, reason)
	return publishJob{}, false, fmt.Errorf("%w：%s", w.in.sentinel, reason)
}

func (p *publishPipeline) settleSiteWrite(w siteWrite) (publishJob, bool, error) {
	updated, swapped, err := p.store.UpdateIf(w.jobID, w.held, w.settle)
	if err == nil && swapped {
		return updated, true, nil
	}
	if latest, loadErr := p.store.ByID(w.jobID); loadErr == nil && w.done(latest) {
		p.schedulePublishNotification(latest.ID)
		return latest, false, nil
	}
	reason := w.lost()
	if err != nil {
		reason += "：" + err.Error()
	} else {
		reason += fmt.Sprintf("：任务已变为 %s", updated.Stage)
	}
	p.markSiteReconciliation(w.in, w.jobID, w.key, reason)
	return publishJob{}, false, fmt.Errorf("%w：%s", w.in.sentinel, reason)
}

func reprintRefusalMessage(refused *foodtalks.APIError) string {
	return "FoodTalks 退回：" + plaintext.TruncateRunes(refused.Msg, 400)
}

// releaseSiteIntent 外调被 FoodTalks 当场拒了：站上没动，撤掉意图、退回认领前的样子，落 failed 等凭证。
func (p *publishPipeline) releaseSiteIntent(w siteWrite, cause error) error {
	msg := publishAwaitingCredentialMessage(cause)
	var refused *foodtalks.APIError
	business := w.retryRefusal && errors.As(cause, &refused)
	if business {
		msg = reprintRefusalMessage(refused)
	}
	if w.in.manual {
		msg = fmt.Sprintf("FoodTalks 没认这次请求，站上没动；换好凭证后再点一次：%v", cause)
	}
	_, swapped, err := p.store.UpdateIf(w.jobID, w.held, func(j *publishJob) {
		k, a := w.in.intent(j)
		*k, *a = "", ""
		if w.release != nil {
			w.release(j)
		}
		w.in.fail(j, msg)
		if !w.in.manual && !business {
			j.WaitingFoodTalksCredential = true
		}
		if w.in.failedNote != "" {
			enqueuePublishNotification(j, w.in.failedNote)
		}
	})
	if err != nil || !swapped {
		reason := fmt.Sprintf("FoodTalks 拒了%s请求，但撤回%s意图没落盘；请人工核对（intent=%s）：%v", w.in.verb, w.in.verb, w.key, cause)
		p.markSiteReconciliation(w.in, w.jobID, w.key, reason)
		return fmt.Errorf("%w：%s", w.in.sentinel, reason)
	}
	if w.in.manual {
		return errors.New(msg)
	}
	if business {
		p.schedulePublishNotification(w.jobID)
		return fmt.Errorf("%w：%s", errReprintRefused, msg)
	}
	log.Printf("publish: job %d %s被 FoodTalks 当场拒绝，等凭证: %v", w.jobID, w.in.verb, cause)
	if w.in.failedNote != "" {
		p.schedulePublishNotification(w.jobID)
	}
	return fmt.Errorf("%w：%s", errPublishAwaitingCredential, msg)
}

// markSiteReconciliation 结果不确定：转人工对账（任务还停在这一步的外调窗口才转）。
func (p *publishPipeline) markSiteReconciliation(in siteIntent, jobID int64, key, reason string) {
	updated, swapped, err := p.store.UpdateIf(jobID, in.held(key), func(j *publishJob) {
		in.unsure(j, reason)
		if in.unsureNote != "" {
			enqueuePublishNotification(j, in.unsureNote)
		}
	})
	if err != nil {
		log.Printf("publish: job %d 记录%s结果不确定状态失败: %v", jobID, in.verb, err)
		return
	}
	if swapped && in.unsureNote != "" {
		p.schedulePublishNotification(updated.ID)
	}
}
