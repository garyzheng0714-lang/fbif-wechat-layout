package main

// publish_flow.go — 建单时定下的流程（publishJob.Flow）在核心几处的不同做法，核心只问 job.flow()，不判断是哪种流程。
// 普通稿什么也不多做；资讯订阅的自动转载由它那条运营线 reprintOps（site_ops_lines.go）回答，做法见 publish_reprint.go（红线 54）。

import (
	"context"
	"time"
)

type publishFlowPolicy interface {
	modelTier(aiTier) aiTier
	// seedIntake 建单那一刻记下的（自动转载：本站开关开着就自动接手）。放在建单的 seed 最后。
	seedIntake(j *publishJob)
	// onNewContent 换了一版正文：上一版的机审结论、出处核验作废。
	onNewContent(j *publishJob)
	// onEnriched AI 预填写回时：AI 明确回答过这一版的出处没有。
	onEnriched(j *publishJob, sourceChecked bool)
	// stageEvidence 进站前的机审依据；reject 为 true 时不建草稿、直接按机审结论退回。
	stageEvidence(ctx context.Context, p *publishPipeline, job publishJob, ft foodTalksAPI) (evidence reviewEvidence, reject bool)
	// onSiteDuplicate 站上已有同名已发布稿、本稿自动关闭时。
	onSiteDuplicate(j *publishJob)
	// mayReview 能不能记这次审核结论（current 是写盘前的最新一版）。
	mayReview(p *publishPipeline, current publishJob, reviewedBy, expectedRiskVersion string) bool
	// onApprove / onReject 审核结论写盘时一起记的。
	onApprove(j *publishJob, reviewedBy, reviewedAt string)
	rejectVersionOK(j publishJob, version string) bool
	onReject(j *publishJob, by, at, reason string)
	// beforePublicize 公开前：stop 为 true 时这次不公开，返回 err（可能是 nil：已退回审核）。
	// systemRelease 是系统批的、这次第一次放出去（不走人点的同题硬闸，按本站同题锁排队）。
	beforePublicize(ctx context.Context, p *publishPipeline, job *publishJob) (systemRelease, stop bool, err error)
	// siteContent 发 FoodTalks 的正文最后一步（自动转载补「责任编辑」）。
	siteContent(content string, job publishJob) string
	// onUnpublishRequest 有人要下线时一起记的。
	onUnpublishRequest(j *publishJob, reasons []string)
	// notOriginal 这条流程的稿一律不算原创时说为什么；空就按出处判定。
	notOriginal() string
	// opsChat 审核卡发网站自动运营群、按运营群的规矩审。
	opsChat() bool
	// batchesReviewCards 审核卡并进当天的合并卡。
	batchesReviewCards() bool
	// articleAutoPublish 管理后台「自动发布」开关替人点通过（文章那条线的）。
	articleAutoPublish() bool
	// opsSummary sync-status 摘要里的运营账（自动转载才有）。
	opsSummary(job publishJob) *OpsSummary
	// recordOps 每次改任务写盘前记的运营账（jobs 是写盘前的全部任务）。
	recordOps(jobs []publishJob, j *publishJob, was publishJob)
	// onRecover 启动恢复扫描到这篇；回 false 这次先不推进。
	onRecover(p *publishPipeline, job publishJob) bool
	// gradeAtEntry 进待审核那一刻定系统能不能替人点通过（AutoPublishEligible）。
	gradeAtEntry(j *publishJob, ev reviewEvidence, now time.Time)
	// firstReviewCard 第一次进待审核、写好盘之后送卡（只有暂存那一次调）。
	firstReviewCard(p *publishPipeline, j publishJob)
	// rejectedToast 驳回后卡片回调的提示。
	rejectedToast() string
	// unpublishUnlimited 下线不限时。
	unpublishUnlimited(job publishJob) bool
}

const publishFlowManualEditor = "manual_editor"

func publishFlowFor(flow string) publishFlowPolicy {
	switch flow {
	case publishFlowAutoReprint:
		return reprintOpsLine
	case publishFlowManualEditor:
		return publishManualEditorFlow{}
	}
	return publishOrdinaryFlow{}
}

func (j publishJob) flow() publishFlowPolicy { return publishFlowFor(j.Flow) }

// publishOrdinaryFlow 普通稿（文章那条线、测试站手工提交的）：核心的默认做法，不多做什么。
type publishOrdinaryFlow struct{}

func (publishOrdinaryFlow) seedIntake(*publishJob)                {}
func (publishOrdinaryFlow) onNewContent(*publishJob)              {}
func (publishOrdinaryFlow) onEnriched(*publishJob, bool)          {}
func (publishOrdinaryFlow) onSiteDuplicate(*publishJob)           {}
func (publishOrdinaryFlow) onApprove(*publishJob, string, string) {}
func (publishOrdinaryFlow) rejectVersionOK(publishJob, string) bool {
	return true
}
func (publishOrdinaryFlow) onReject(*publishJob, string, string, string) {}
func (publishOrdinaryFlow) stageEvidence(context.Context, *publishPipeline, publishJob, foodTalksAPI) (reviewEvidence, bool) {
	return reviewEvidence{}, false
}
func (publishOrdinaryFlow) mayReview(*publishPipeline, publishJob, string, string) bool { return true }
func (publishOrdinaryFlow) beforePublicize(context.Context, *publishPipeline, *publishJob) (bool, bool, error) {
	return false, false, nil
}
func (publishOrdinaryFlow) siteContent(content string, _ publishJob) string { return content }
func (publishOrdinaryFlow) onUnpublishRequest(*publishJob, []string)        {}
func (publishOrdinaryFlow) notOriginal() string                             { return "" }
func (publishOrdinaryFlow) opsChat() bool                                   { return false }
func (publishOrdinaryFlow) batchesReviewCards() bool                        { return true }
func (publishOrdinaryFlow) articleAutoPublish() bool                        { return true }
func (publishOrdinaryFlow) opsSummary(publishJob) *OpsSummary               { return nil }
func (publishOrdinaryFlow) recordOps([]publishJob, *publishJob, publishJob) {}
func (publishOrdinaryFlow) onRecover(*publishPipeline, publishJob) bool     { return true }
func (publishOrdinaryFlow) rejectedToast() string                           { return "已驳回" }
func (publishOrdinaryFlow) unpublishUnlimited(publishJob) bool              { return false }

// gradeAtEntry 普通文章：第一次进审核、离建单不到一天（文章那条线的「自动发布」开关，publish_auto_publish.go）。
func (publishOrdinaryFlow) gradeAtEntry(j *publishJob, _ reviewEvidence, now time.Time) {
	j.AutoPublishEligible = publishAutoPublishEligible(j, now)
}

func (publishOrdinaryFlow) firstReviewCard(p *publishPipeline, j publishJob) {
	p.schedulePublishNotification(j.ID)
	p.maybeAutoPublish(j.ID)
}

// publishManualEditorFlow 编辑在网站编辑器里手动贴链接直发正式站的流程：
// 不发飞书审核卡、不走文章线自动外发或首页轮播图，保留完整发布闸门、8 小时下线与人工直发回执。
type publishManualEditorFlow struct {
	publishOrdinaryFlow
}

func (publishManualEditorFlow) opsChat() bool            { return false }
func (publishManualEditorFlow) batchesReviewCards() bool { return false }
func (publishManualEditorFlow) articleAutoPublish() bool { return false }
func (publishManualEditorFlow) siteContent(content string, job publishJob) string {
	return withReprintEditorLine(content, job.reprintEditor())
}
