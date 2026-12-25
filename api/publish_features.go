package main

// publish_features.go — 文章这条线上的各项功能挂到核心的钩子，一处登记、按顺序调。
// 核心（启动、启动恢复扫描、登记接口、发布后跟进、监控、叫醒看门狗）只循环这张表，不点名哪项功能；加一项功能在表里加一行。
// 顺序就是启动和恢复的先后（TestPublishRecoveryOrder、TestPublishFeatureOrder 守着），挪行要先想清楚。

import (
	"net/http"
	"time"
)

type publishFeature struct {
	name string
	// install 装配（newPublishPipeline 里、核心装好之后）：接上这项功能的默认实现和存储；deps.server 才是服务进程。
	install func(p *publishPipeline, deps publishPipelineDeps)
	// start 非暂停态启动时起后台（main 在接手端口后调 publishPipeline.start）。
	start func(p *publishPipeline)
	// recoverBegin / recoverJob / recoverEnd 启动恢复扫描：扫之前、每一篇（核心按阶段续跑之前）、扫完。
	// recoverJob 回 false 这篇这次先不推进（后面的功能和核心都跳过它）。
	recoverBegin func(p *publishPipeline)
	recoverJob   func(p *publishPipeline, job publishJob) bool
	recoverEnd   func(p *publishPipeline)
	// published 一篇刚公开（流水线公开、管理员对账确认已公开、后台手工发布认领）后接着做的。
	published func(p *publishPipeline)
	// routes 这项功能自己的管理接口。
	routes func(mux *http.ServeMux, p *publishPipeline, auth *authService)
	// monitorLine 别的任务库、后台循环里要找人的（填进 currentPublishMonitoring 的 lines）。
	monitorLine func(p *publishPipeline, lines *publishLineFailures, now time.Time)
	// monitorJob 每篇稿在这项功能里的样子记进监控；一篇稿算不算处理中、待发通知、失败记进 watch，核心汇总、每篇只数一次。
	monitorJob func(status *publishMonitoringStatus, watch *publishJobWatch, job publishJob, now time.Time, age int64)
	// signals 这项功能的告警信号（Issues、Warnings、AlertIssues 最后统一排序，先后无所谓）。
	signals func(status *publishMonitoringStatus) []publishMonitoringSignal
	// monitorHTTP 只在监控接口里记、不叫醒看门狗。
	monitorHTTP func(p *publishPipeline, status *publishMonitoringStatus)
	// watch 告警可能变了就叫一声（任务库写盘之外的来源：凭证结论翻转、抽查失败）。
	watch func(p *publishPipeline, notify func())
}

// publishFeatures 文章这条线的全部功能，顺序即启动、恢复的先后。p 是测试拼出来的半套时，没装的功能钩子自己跳过。
func publishFeatures() []publishFeature {
	return []publishFeature{
		{name: "monitor-wake", start: (*publishPipeline).startPublishMonitorWake,
			routes: func(mux *http.ServeMux, p *publishPipeline, auth *authService) {
				registerPublishMonitoringRoutes(mux, p, auth)
				registerPublishMonitorAlertRoutes(mux, p)
			}},
		{name: "review-table", start: (*publishPipeline).startReviewTable,
			monitorLine: func(p *publishPipeline, lines *publishLineFailures, _ time.Time) {
				lines.ReviewTableFailures = int(p.reviewTable.failures.Load())
			},
			signals: reviewTableMonitoringSignals,
			watch:   func(p *publishPipeline, notify func()) { p.reviewTable.notify = notify }},
		{name: "flash", start: func(p *publishPipeline) { p.flash.recover() },
			monitorLine: func(p *publishPipeline, lines *publishLineFailures, now time.Time) {
				lines.Flash, lines.FlashSafety = p.flash.monitorFlash(now)
			},
			signals: flashMonitoringSignals},
		{name: "contrib", start: func(p *publishPipeline) { p.contrib.recover() },
			monitorLine: func(p *publishPipeline, lines *publishLineFailures, _ time.Time) {
				lines.Contrib = p.contrib.monitoringFailures()
			},
			signals: contribMonitoringSignals},
		{name: "article", start: (*publishPipeline).recoverJobs},
		{name: "repost-sources", install: installRepostSources, recoverBegin: (*publishPipeline).recoverRepostSourceSubscribe},
		{name: "status-callbacks",
			install: func(p *publishPipeline, deps publishPipelineDeps) {
				// 任务状态推给资讯订阅：挂在任务库上，写盘即排队；非暂停态启动时才发送。
				if deps.store != nil {
					newPublishStatusCallbacks(deps.store)
					p.manualPublishCallbacks = newManualPublishCallbacks(deps.store)
				}
			},
			start: func(p *publishPipeline) {
				p.store.Callbacks.StartSending()
				p.manualPublishCallbacks.StartSending()
			},
			recoverJob: func(p *publishPipeline, job publishJob) bool {
				p.store.Callbacks.Enqueue(job.ID, job.StatusCallback) // 没送达的那一版补推
				p.manualPublishCallbacks.Enqueue(job.ID, job.ManualPublishCallback)
				return true
			},
			monitorJob: monitorStatusCallbackJob,
			signals:    statusCallbackMonitoringSignals},
		{name: "flow", recoverJob: func(p *publishPipeline, job publishJob) bool { return job.flow().onRecover(p, job) }},
		{name: "cms-sync", start: (*publishPipeline).startCMSPublicationSync,
			routes: func(mux *http.ServeMux, p *publishPipeline, auth *authService) {
				registerManualCMSRoutes(mux, p, auth)
			}},
		{name: "notifications",
			recoverJob: func(p *publishPipeline, job publishJob) bool { p.recoverPublishNotification(job); return true },
			routes: func(mux *http.ServeMux, p *publishPipeline, auth *authService) {
				registerPublishDeliverySettingsRoutes(mux, p, auth)
				registerPublishNotificationRoutes(mux, p, auth)
			},
			monitorJob: monitorNotificationJob,
			signals:    notificationMonitoringSignals},
		{name: "reprint-expiry", start: (*publishPipeline).startReviewExpiry, routes: registerStaleReviewRoutes,
			monitorLine: func(p *publishPipeline, lines *publishLineFailures, _ time.Time) {
				lines.ReviewExpiryFailures = int(p.staleReviews.expiry.failures.Load())
			},
			signals: reviewExpiryMonitoringSignals,
			watch:   func(p *publishPipeline, notify func()) { p.staleReviews.expiry.notify = notify }},
		{name: "external-distribution",
			install: installExternalDistribution,
			start:   (*publishPipeline).startExternalAutoDistribution,
			recoverJob: func(p *publishPipeline, job publishJob) bool {
				if !reprintOpsLine.owns(job) {
					p.recoverExternalDistribution(job)
				}
				return true
			},
			published:  (*publishPipeline).kickExternalAutoDistribution,
			routes:     registerExternalDistributionRoutes,
			monitorJob: monitorExternalDistributionJob,
			signals:    externalDistributionMonitoringSignals},
		{name: "proofread",
			recoverJob: func(p *publishPipeline, job publishJob) bool { p.recoverProofreadReminder(job); return true },
			routes:     registerPublishProofreadRoutes,
			monitorJob: monitorProofreadJob},
		{name: "source-resync", routes: registerSourceResyncRoutes, monitorJob: monitorSourceResyncJob},
		{name: "edit-report", start: (*publishPipeline).startPublishEditReport,
			install:     func(p *publishPipeline, deps publishPipelineDeps) { p.editReports = deps.editReports },
			routes:      registerPublishEditReportRoutes,
			monitorHTTP: (*publishPipeline).applyPublishEditReportMonitoring},
		{name: "spotcheck", start: func(p *publishPipeline) { p.spotchecks.start() },
			monitorLine: func(p *publishPipeline, lines *publishLineFailures, _ time.Time) {
				if p.spotchecks != nil {
					lines.SpotcheckFailures = int(p.spotchecks.failures.Load())
				}
			},
			signals: spotcheckMonitoringSignals,
			watch: func(p *publishPipeline, notify func()) {
				if p.spotchecks != nil {
					p.spotchecks.notify = notify
				}
			}},
		{name: "home-banner", install: installHomeBanners,
			recoverEnd: (*publishPipeline).kickHomeBanners, published: (*publishPipeline).kickHomeBanners,
			routes:     registerHomeBannerRoutes,
			monitorJob: monitorHomeBannerJob,
			signals:    homeBannerMonitoringSignals},
		{name: "credential-wait", recoverEnd: (*publishPipeline).resumeCredentialWaitersOnStart,
			watch: func(p *publishPipeline, notify func()) { p.foodTalksAuth.OnFlip(notify) }},
		{name: "wechat-meta", routes: registerPublishWechatMetaRoutes},
		{name: "repair-links", routes: registerRepairLinksRoutes},
		{name: "trailer-repair",
			recoverJob: func(p *publishPipeline, job publishJob) bool { p.recoverTrailerRepair(job); return true },
			routes:     registerTrailerRepairRoutes,
			monitorJob: monitorTrailerRepairJob},
	}
}

// start 非暂停态启动：按登记顺序起各项功能的后台（先叫醒看门狗的基线，再恢复各条线，最后起各个循环）。
func (p *publishPipeline) start() {
	for _, f := range publishFeatures() {
		if f.start != nil {
			f.start(p)
		}
	}
}

// kickPublishedFollowUps 一篇刚公开：各项功能接着做自己的（自动外发、首页轮播图）。
func (p *publishPipeline) kickPublishedFollowUps() {
	for _, f := range publishFeatures() {
		if f.published != nil {
			f.published(p)
		}
	}
}

// registerPublishFeatureRoutes 各项功能自己的管理接口。
func registerPublishFeatureRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	for _, f := range publishFeatures() {
		if f.routes != nil {
			f.routes(mux, p, auth)
		}
	}
}

// watchPublishFeatures 任务库写盘之外、各项功能自己会让告警变的地方，变了就 notify。
func (p *publishPipeline) watchPublishFeatures(notify func()) {
	for _, f := range publishFeatures() {
		if f.watch != nil {
			f.watch(p, notify)
		}
	}
}
