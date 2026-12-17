package main

// publish_stages.go — 文章任务的每个阶段是哪一类、在这一类里停多久算卡住、失败停在这一步时点重试要满足什么、审核卡上怎么写。
// 监控（publish_monitoring.go）、预览（publish_preview.go）、sync-status 摘要（publish_http.go）、retry() 和审核卡状态
// （reviewBatchStatus）只读这一张表，不再各写一份阶段清单（以前监控那份漏了下线、重新发布，卡住了不告警）。

import "time"

// publishStageClass 一个阶段属于哪一类。零值是不认识的阶段：哪一类都不算。
type publishStageClass uint8

const (
	publishStageClassUnknown     publishStageClass = iota
	publishStageClassQueued                        // 收下了、还没开始做
	publishStageClassWorking                       // 流水线正在做，还没发出 FoodTalks 写（重启能接着做）
	publishStageClassAwaiting                      // 等人在卡片上点
	publishStageClassWriteWindow                   // 已落 intent、FoodTalks 写可能已发出：断了只能人工核对
	publishStageClassReconcile                     // 等人工核对
	publishStageClassFailed                        // 失败，等人点重试
	publishStageClassDone                          // 终态
)

// processing 监控算「处理中」的：排队的也算（排队另有自己的告警）。
func (c publishStageClass) processing() bool {
	return c == publishStageClassQueued || c == publishStageClassWorking
}

// needsReconcile 监控、sync 摘要算「待核对」的。
func (c publishStageClass) needsReconcile() bool {
	return c == publishStageClassWriteWindow || c == publishStageClassReconcile
}

// stuckAfter 停在这一类多久算卡住、要告警；零值是不按时间告警。
func (c publishStageClass) stuckAfter() time.Duration {
	switch c {
	case publishStageClassQueued:
		return publishQueueCriticalAfter
	case publishStageClassWorking:
		return publishProcessingCriticalAfter
	case publishStageClassWriteWindow, publishStageClassReconcile:
		return publishReconciliationCriticalAfter
	}
	return 0
}

type publishStageInfo struct {
	class publishStageClass
	// previewable 正文已定型、能给预览链接（failed 不给：可能停在半成品）。
	previewable bool
	// retryBlocked 失败停在这一步、点重试从这一步接着做时要满足的条件；返回非空就是不能重试的原因（sync 摘要原样给出）。
	retryBlocked func(job publishJob, now time.Time) string
	// label、color 审核卡上的状态字和标签颜色：橙=要人处理，蓝=进行中，绿=已发布，灰=已下线，红=驳回或失败。
	// 空的（还没出卡的阶段、失败）卡上写「处理失败」。
	label, color string
}

var publishStageTable = map[string]publishStageInfo{
	publishStageCreated:                         {class: publishStageClassQueued},
	publishStageFetching:                        {class: publishStageClassWorking},
	publishStageRendering:                       {class: publishStageClassWorking},
	publishStageMirroring:                       {class: publishStageClassWorking},
	publishStageEnriching:                       {class: publishStageClassWorking},
	publishStageAssessing:                       {class: publishStageClassWorking},
	publishStageAssessingReview:                 {class: publishStageClassWorking},
	publishStageStaging:                         {class: publishStageClassWorking, retryBlocked: publishStagingRetryBlocked},
	publishStageStagingCreating:                 {class: publishStageClassWriteWindow, label: "待人工核对", color: "orange"},
	publishStageReconciliationRequired:          {class: publishStageClassReconcile, label: "待人工核对", color: "orange"},
	publishStageAwaitingReview:                  {class: publishStageClassAwaiting, previewable: true},
	publishStagePublicizing:                     {class: publishStageClassWorking, previewable: true, retryBlocked: publishPublicizeRetryBlocked, label: "发布中", color: "blue"},
	publishStagePublicizingUpdating:             {class: publishStageClassWriteWindow, label: "发布中", color: "blue"},
	publishStagePublicizeReconciliationRequired: {class: publishStageClassReconcile, label: "待人工核对", color: "orange"},
	publishStagePublished:                       {class: publishStageClassDone, previewable: true, label: "已发布", color: "green"},
	publishStageUnpublishing:                    {class: publishStageClassWorking, retryBlocked: publishUnpublishRetryBlocked, label: "下线中", color: "blue"},
	publishStageUnpublishingUpdating:            {class: publishStageClassWriteWindow, label: "下线中", color: "blue"},
	publishStageUnpublishReconciliationRequired: {class: publishStageClassReconcile, label: "待人工核对", color: "orange"},
	publishStageOffline:                         {class: publishStageClassDone, label: "已下线", color: "neutral"},
	publishStageRepublishing:                    {class: publishStageClassWorking, retryBlocked: publishRepublishRetryBlocked, label: "重新发布中", color: "blue"},
	publishStageRepublishingUpdating:            {class: publishStageClassWriteWindow, label: "重新发布中", color: "blue"},
	publishStageRepublishReconciliationRequired: {class: publishStageClassReconcile, label: "待人工核对", color: "orange"},
	publishStageRejected:                        {class: publishStageClassDone, previewable: true, label: "已驳回", color: "red"},
	publishStageSupersededDuplicate:             {class: publishStageClassDone, label: "重复终止", color: "red"},
	publishStageFailed:                          {class: publishStageClassFailed},
	publishStageAbandoned:                       {class: publishStageClassDone},
}

func publishStageClassOf(stage string) publishStageClass { return publishStageTable[stage].class }

// publicizing 重试也是公开动作，必须存在已持久化 approve 授权凭据。
func publishPublicizeRetryBlocked(job publishJob, _ time.Time) string {
	if reprintOpsLine.owns(job) && job.FoodTalksNewsID == 0 && job.StagingIntentKey != "" {
		return "建稿结果待核对"
	}
	if !validPersistedPublishApproval(job) || job.PublicizeIntentKey != "" {
		return "publicize approval is missing, stale, or already entered the external-call window"
	}
	return ""
}

func publishUnpublishRetryBlocked(job publishJob, now time.Time) string {
	if job.UnpublishIntentKey != "" || job.RepublishIntentKey != "" {
		return "unpublish intent is already in the external-call window"
	}
	if !publishUnpublishWindowOpen(job, now) {
		return "unpublish window has expired"
	}
	return ""
}

func publishRepublishRetryBlocked(job publishJob, _ time.Time) string {
	if job.UnpublishIntentKey != "" || job.RepublishIntentKey != "" || !validPersistedPublishApproval(job) {
		return "republish approval is missing, stale, or already entered the external-call window"
	}
	return ""
}

// 旧数据若在 staging failed 上已有 intent，也必须人工对账，不可重发 POST。
func publishStagingRetryBlocked(job publishJob, _ time.Time) string {
	if job.StagingIntentKey != "" && job.FoodTalksNewsID == 0 {
		return "CreateNews may already have been executed; reconciliation is required"
	}
	return ""
}

// publishRetryRestages 失败单的 FoodTalks 草稿建在别的环境（测试站旧锚点）：点重试改走摘锚重暂存，不回原来那一步撞同一面墙。
func publishRetryRestages(job publishJob) bool {
	return !reprintOpsLine.owns(job) && job.Stage == publishStageFailed && job.FoodTalksNewsID > 0 &&
		publishStagingTargetMismatch(job) != nil && publishContentRerenderable(job)
}

// publishRetryTarget 失败单点重试从哪一步接着做；blocked 非空就是不能重试的原因。
func publishRetryTarget(job publishJob, now time.Time) (target, blocked string) {
	if job.Stage != publishStageFailed {
		return "", "job is not in failed stage"
	}
	target = job.FailedStage
	if target == "" || target == publishStageCreated {
		target = publishStageFetching
	}
	if rule := publishStageTable[target].retryBlocked; rule != nil {
		blocked = rule(job, now)
	}
	return target, blocked
}

// publishJobRetryability sync 摘要的 retryable：和 retry() 走同一条规则（先看摘锚重暂存，再看续跑那一步）。
func publishJobRetryability(job publishJob, now time.Time) (bool, string) {
	if publishRetryRestages(job) {
		return true, ""
	}
	_, blocked := publishRetryTarget(job, now)
	return blocked == "", blocked
}
