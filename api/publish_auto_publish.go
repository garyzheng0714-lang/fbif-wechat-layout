package main

import (
	"context"
	"log"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	publishAutoPublishActor  = "system:auto_publish"
	publishStaleCleanupActor = "system:stale_cleanup"
)

// publishAutoPublishMaxAge 建单后多久还没进 FoodTalks 就不算新稿：自动发布只发新闻，
// 卡了一天以上（重试、补跑）才进站的稿停在待审核等人确认，免得旧闻直接上站。
const publishAutoPublishMaxAge = 24 * time.Hour

// withinAutoPublishAge at（RFC3339）不晚于 now、离 now 不超过 publishAutoPublishMaxAge；解析不了算不新。
func withinAutoPublishAge(at string, now time.Time) bool {
	start, err := time.Parse(time.RFC3339, at)
	return err == nil && !start.After(now) && now.Sub(start) <= publishAutoPublishMaxAge
}

// publishFirstReviewEntry 在进入待审核前调用：从未进过待审核、从未发过审核卡、从未有审核记录，
// 才算新同步稿第一次进审核。ReviewEnteredAt 由存储层在第一次进审核时盖章，卡没发出去也算进过
// （2026-12-01 Codex 复审：只看卡片字段时，发卡失败的稿重排后会被当新稿自动公开）。
func publishFirstReviewEntry(j *publishJob) bool {
	return j.ReviewEnteredAt == "" && j.NotificationSentAt == "" && j.ReviewCardMsgID == "" && len(j.ReviewCardMsgIDs) == 0 &&
		j.ReviewedAt == "" && j.ReviewedBy == ""
}

// publishAutoPublishEligible 本次进待审核能否自动公开：主站的普通稿第一次进审核、离建单不超过
// publishAutoPublishMaxAge。2026-11-01 #296：10-18 搬图失败挂了两周，重试成功会把旧闻直接发到
// FoodTalks，靠一天这条拦；中途失败过、一天内补好的照常自动发（2026-12-01 用户定）。
// 这里只管普通文章。自动转载按独立开关走它那条流程的 gradeAtEntry 和 firstReviewCard（publish_flow.go）。
func publishAutoPublishEligible(j *publishJob, now time.Time) bool {
	if !publishFirstReviewEntry(j) || j.reviewedInOpsChat() {
		return false
	}
	return withinAutoPublishAge(j.CreatedAt, now)
}

func (p *publishPipeline) autoPublishEnabled() bool {
	if p == nil || p.deliverySettings == nil {
		return false
	}
	settings, err := p.deliverySettings.Read()
	if err != nil {
		log.Printf("publish: 读取自动发布开关失败：%v", err)
		return false
	}
	return settings.AutoPublish
}

// maybeAutoPublish 草稿进站后，若管理后台打开了自动发布，且风险允许普通「通过」、
// 没有同题已发布稿，则按系统身份持久化 approve 并继续翻公开。失败只留在待审核，
// 不把 staging 本身打成 failed——群卡仍在，人可以点通过或下线。
func (p *publishPipeline) maybeAutoPublish(jobID int64) {
	if p == nil || !p.autoPublishEnabled() {
		return
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		log.Printf("publish: 自动发布读任务 #%d 失败：%v", jobID, err)
		return
	}
	if !job.flow().articleAutoPublish() || job.Stage != publishStageAwaitingReview {
		return
	}
	if !job.systemMayApprove() {
		// 2026-10-08 事故：7 月的待审稿 #19 被回源重排后再次暂存，被当成新稿自动公开。
		log.Printf("publish: 自动发布跳过（任务 #%d）：不是新同步稿第一次进审核，或离建单超过 %s，须人工处理", job.ID, publishAutoPublishMaxAge)
		return
	}
	job = p.refreshSiteDuplicateFlag(context.Background(), job)
	if job.SiteDuplicateNewsID > 0 {
		log.Printf("publish: 自动发布跳过（任务 #%d）：站上已有同名已发布稿 news/%d", job.ID, job.SiteDuplicateNewsID)
		return
	}
	if !riskcheck.AllowsManualApprove(job.RiskLevel) {
		log.Printf("publish: 自动发布跳过（任务 #%d）：风险级别 %s 仍需人工确认", job.ID, job.RiskLevel)
		return
	}
	// 带上刚才判断时的版本：判断和落库之间正文或风险变了就不批，留给人。
	if _, err := p.reviewWithRiskVersion(context.Background(), jobID, publishReviewApprove, publishAutoPublishActor, publishReviewCardVersion(job)); err != nil {
		log.Printf("publish: 自动发布未执行（任务 #%d），留在待审核：%v", job.ID, err)
	}
}
