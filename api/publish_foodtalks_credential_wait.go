package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
)

// FoodTalks 不认凭证（401、带 JSON 的 403）或网关当场拦下（403 网页）时，请求没进到业务：
// 站上一定没建稿、没改稿，这不是「结果不确定」，不转人工对账，也不等人点重试。
// 任务落 failed 并记下在等凭证；凭证好了自己接着做：换凭证要重启，启动后在后台先问一次凭证、认了就接着做；
// 进程里鉴权结论从失效翻回有效时也接着做。
//
// 2026-12-05 早上 FoodTalks 把程序账号的凭证作废，周六到周一 10 篇原创停在「待人工对账」，
// 换好凭证也不会自己补发，是编辑在群里问了才发现（同类第三次）。

// errPublishAwaitingCredential 这一步已按「等凭证」落盘，runJob 不再另记失败。
var errPublishAwaitingCredential = errors.New("等 FoodTalks 凭证")

// foodTalksRejectedBeforeWrite FoodTalks 在业务之前就拒了这次请求：凭证不认，或网关拦下。
func foodTalksRejectedBeforeWrite(err error) bool {
	return errors.Is(err, errFoodTalksUnauthorized) || errors.Is(err, errFoodTalksGatewayBlocked)
}

func publishAwaitingCredentialMessage(err error) string {
	return fmt.Sprintf("FoodTalks 没认这次请求，站上没动；换好凭证后自动接着做：%v", err)
}

// markWaitingCredential 一般步骤（还没落外调意图）因凭证失败：落 failed、记下在等凭证。
func (p *publishPipeline) markWaitingCredential(jobID int64, stage string, cause error) (publishJob, error) {
	return p.store.update(jobID, func(j *publishJob) {
		j.Stage = publishStageFailed
		j.FailedStage = stage
		j.Error = publishAwaitingCredentialMessage(cause)
		j.WaitingFoodTalksCredential = true
	})
}

// releaseStagingIntent CreateNews 被 FoodTalks 当场拒了：站上没建稿，撤掉建稿意图、落 failed 等凭证。
// 落盘没成功时意图还在磁盘上，照旧按结果不确定处理（启动时转人工对账），绝不当作没建过。
func (p *publishPipeline) releaseStagingIntent(jobID int64, intentKey string, cause error) error {
	msg := publishAwaitingCredentialMessage(cause)
	_, swapped, err := p.store.updateIf(jobID, func(current publishJob) bool {
		return current.Stage == publishStageStagingCreating && current.StagingIntentKey == intentKey && current.FoodTalksNewsID == 0
	}, func(j *publishJob) {
		j.Stage = publishStageFailed
		j.FailedStage = publishStageStaging
		j.StagingIntentKey = ""
		j.StagingIntentAt = ""
		j.Error = msg
		j.WaitingFoodTalksCredential = true
	})
	if err != nil || !swapped {
		return fmt.Errorf("%w：FoodTalks 拒了建稿，但撤回建稿意图没落盘（intent=%s）：%v", errStagingOutcomeUncertain, intentKey, cause)
	}
	log.Printf("publish: job %d 建稿被 FoodTalks 当场拒绝，等凭证: %v", jobID, cause)
	return fmt.Errorf("%w：%s", errPublishAwaitingCredential, msg)
}

// releasePublicizeIntent 翻公开的 PUT 被 FoodTalks 当场拒了：站上没公开，撤掉公开意图、退回认领前的样子，
// 落 failed 等凭证（审核卡照常显示公开没成）。落盘没成功时照旧转人工核对。
func (p *publishPipeline) releasePublicizeIntent(before publishJob, intentKey string, cause error) error {
	msg := publishAwaitingCredentialMessage(cause)
	_, swapped, err := p.store.updateIf(before.ID, func(current publishJob) bool {
		return current.Stage == publishStagePublicizingUpdating && current.PublicizeIntentKey == intentKey
	}, func(j *publishJob) {
		j.Stage = publishStageFailed
		j.FailedStage = publishStagePublicizing
		j.PublicizeIntentKey = ""
		j.PublicizeIntentAt = ""
		j.UnpublishWindowHours = before.UnpublishWindowHours
		j.UnpublishPolicySet = before.UnpublishPolicySet
		j.PublicationAction = before.PublicationAction
		j.PublicationActor = before.PublicationActor
		j.PublicationActionAt = before.PublicationActionAt
		j.Error = msg
		j.WaitingFoodTalksCredential = true
		enqueuePublishNotification(j, publishNotificationPublicizeFailed)
	})
	if err != nil || !swapped {
		reason := fmt.Sprintf("FoodTalks 拒了公开请求，但撤回公开意图没落盘；请人工核对（intent=%s）：%v", intentKey, cause)
		p.markPublicizeReconciliation(before.ID, intentKey, reason)
		return fmt.Errorf("%w：%s", errPublicizeOutcomeUncertain, reason)
	}
	log.Printf("publish: job %d 公开被 FoodTalks 当场拒绝，等凭证: %v", before.ID, cause)
	p.schedulePublishNotification(before.ID)
	return fmt.Errorf("%w：%s", errPublishAwaitingCredential, msg)
}

// credentialWaiters 在等凭证、该自己接着做的任务。
// 系统自动发布授权的公开，建单超过一天就不自己接着公开（和自动发布只发一天内新稿同一条线），留给人点。
func (p *publishPipeline) credentialWaiters() []publishJob {
	jobs, err := p.store.all()
	if err != nil {
		log.Printf("publish: 读任务库找等凭证的任务失败: %v", err)
		return nil
	}
	now := pipelineNow(p)
	var waiters []publishJob
	for _, job := range jobs {
		if job.Stage != publishStageFailed || !job.WaitingFoodTalksCredential {
			continue
		}
		if job.FailedStage == publishStagePublicizing && job.ReviewedBy == publishAutoPublishActor && !publishCreatedWithin(job, now, publishAutoPublishMaxAge) {
			continue
		}
		waiters = append(waiters, job)
	}
	return waiters
}

// resumeCredentialWaiters 把等凭证的任务接着做，经 retry 的全部闸门（公开要有效授权等）。
// probe 为真时每个站先问一次只读的标题检索，凭证认了才接着做这个站的任务：
// 凭证还不行时不把整段排版、配图重跑一遍只为再收一个 401。
func (p *publishPipeline) resumeCredentialWaiters(probe bool) {
	if publishWorkersPaused() {
		return
	}
	works := map[string]bool{}
	for _, job := range p.credentialWaiters() {
		if probe {
			ok, asked := works[job.FoodTalksSite]
			if !asked {
				ok = p.foodTalksCredentialWorks(job)
				works[job.FoodTalksSite] = ok
			}
			if !ok {
				continue
			}
		}
		if _, err := p.retry(job.ID); err != nil {
			log.Printf("publish: job %d 等凭证后接着做没成: %v", job.ID, err)
		}
	}
}

// foodTalksCredentialWorks 用这篇稿的站点客户端做一次只读的标题检索，看凭证认不认。
func (p *publishPipeline) foodTalksCredentialWorks(job publishJob) bool {
	ft, err := p.siteAPI(job)
	if err != nil {
		log.Printf("publish: job %d 在等 FoodTalks 凭证，取站点客户端失败: %v", job.ID, err)
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	title := strings.TrimSpace(job.Title)
	if title == "" {
		title = "FBIF"
	}
	if _, err := ft.SearchNewsByTitle(ctx, title); err != nil {
		log.Printf("publish: 有稿子在等 FoodTalks 凭证（%s），问了一次还不行，先不接着做: %v", job.FoodTalksSite, err)
		return false
	}
	return true
}

// resumeCredentialWaitersOnStart 换凭证要重启：启动时放到后台，先问凭证、认了再接着做。
// 不在启动扫描里直接逐篇重试：任务库每改一篇整份落盘，和已在跑的任务抢写，会拖住开放 HTTP
// （2026-12-07 一次上线开机慢了 48 秒，部署健康检查判失败）。
func (p *publishPipeline) resumeCredentialWaitersOnStart() {
	p.spawnExternalWork(func() { p.resumeCredentialWaiters(true) })
}

func publishCreatedWithin(job publishJob, now time.Time, d time.Duration) bool {
	created, err := time.Parse(time.RFC3339, job.CreatedAt)
	if err != nil {
		return false
	}
	age := now.Sub(created)
	return age >= 0 && age <= d
}

// watchFoodTalksCredential 鉴权结论从失效翻回有效时，接着做等凭证的任务。
func (p *publishPipeline) watchFoodTalksCredential() {
	auth := p.foodTalksAuth
	auth.onFlip(func() {
		if !auth.invalid() {
			p.spawnExternalWork(func() { p.resumeCredentialWaiters(false) })
		}
	})
}
