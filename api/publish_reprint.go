package main

// 资讯订阅经 site-sync 交链接和 auto_reprint。只发正式站，每篇一张运营群卡，实名审核信息仅记录在任务上。

import (
	"context"
	"errors"
	"fmt"
	"log"
	"regexp"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const publishFlowAutoReprint = "auto_reprint"

var errGroupNotArticle = errors.New("请发公众号文章原文链接，贴图、视频和未识别的页面不能发稿。")

func (p *publishPipeline) notifyGroupClosure(j publishJob) {
	if j.Group != nil && j.ReviewedAt == "" && j.NotificationState == publishNotificationStatePending &&
		(j.Stage == publishStageRejected || j.Stage == publishStageSupersededDuplicate || j.Stage == publishStageFailed) {
		p.schedulePublishNotification(j.ID)
	}
}

// 群指令只能给自己新建的转载任务授权。同一链接已有审核稿时只告知现状，不接手旧稿。
func (p *publishPipeline) submitGroupReprint(ctx context.Context, r groupintake.Request) map[string]any {
	j, created, err := p.submitSiteURL(ctx, r.URL, sitePublishRulePackID, "ordinary_confirmed", "wechat-page", "", publishFlowAutoReprint, &r.Origin)
	switch {
	case errors.Is(err, errGroupNotArticle):
		return groupintake.Notice("没有提交", err.Error(), "")
	case errors.Is(err, errPublishFlowConflict):
		return groupintake.Notice("已有稿件", "这篇原文已经交稿，请查看原来的任务。", "")
	case err != nil:
		return groupintake.Notice("文章没有提交", "无法核对公众号原文，请检查链接能否打开。", "")
	case created || j.Group != nil && j.Group.MessageID == r.MessageID:
		return nil
	case j.Stage == publishStagePublished:
		return groupintake.Notice("文章已发布", j.Title, j.ArticleURL)
	case r.CrossChat():
		return groupintake.Notice("已有稿件", "这篇原文已经交过，没有重复提交。", publicIntakeLink(j.duplicateLink()))
	case j.Stage == publishStageAwaitingReview:
		return groupintake.Notice("文章已在审核中", "请在原审核卡上处理，没有重复提交。", reprintEditorURL(j.ID))
	case j.Stage == publishStageSupersededDuplicate:
		return groupintake.Notice("已有重复稿件", j.Title, j.duplicateLink())
	default:
		return groupintake.Notice("文章已受理", "同一篇文章不会重复提交，请查看原任务。", "")
	}
}

func (j publishJob) duplicateLink() string {
	if j.SiteDuplicateNewsID > 0 {
		return fmt.Sprintf("%s/news/%d", publishJobFrontURL(j), j.SiteDuplicateNewsID)
	}
	if j.CrossDuplicate != nil {
		return j.CrossDuplicate.Link
	}
	return ""
}

// normalizePublishFlow 机器入口的 flow 只认空和 auto_reprint，别的 400：调用方写错了要马上知道，
// 不能悄悄按普通稿发到正式站。
func normalizePublishFlow(raw string) (string, error) {
	switch strings.TrimSpace(raw) {
	case "":
		return "", nil
	case publishFlowAutoReprint:
		return publishFlowAutoReprint, nil
	}
	return "", fmt.Errorf("flow 只认 %q，收到 %q", publishFlowAutoReprint, raw)
}

// seedIntake 建单那一刻按本站开关记下要不要自动接手，之后改开关不影响已建的单。
func (r *reprintOps) seedIntake(j *publishJob) {
	j.AutoIntake = j.Group == nil && r.policy().enabled
}

// onRecover 自动接手的转载在审核前、或系统批准后公开途中重启：记下补跑过（抽查清单要列出来）。
// 记不上就这次先不推进这篇。
func (*reprintOps) onRecover(p *publishPipeline, job publishJob) bool {
	if (!job.AutoIntake && job.Group == nil) || job.Retried ||
		!((job.ReviewEnteredAt == "" && job.MachineReview == "") || job.Stage == publishStagePublicizing && job.ReviewedBy == publishAutoPublishActor) {
		return true
	}
	if _, err := p.store.Update(job.ID, func(j *publishJob) { j.Retried = true }); err != nil {
		log.Printf("publish: 转载 #%d 重启后标记补跑失败，先不推进 %v", job.ID, err)
		return false
	}
	return true
}

// recordOps 自动转载的运营账，每次改任务写盘前记：重试过；系统批准的发出去了；
// 人点下线（24 小时内两篇自动稿被下线就暂停这条线）。
func (*reprintOps) recordOps(jobs []publishJob, j *publishJob, was publishJob) {
	if j.Group != nil && j.Stage != was.Stage && j.NotificationKind == "" && j.ReviewedAt == "" {
		// 未到待审就结束的普通订阅稿静默关单，群里点名的稿要交代结果。
		switch j.Stage {
		case publishStageRejected, publishStageSupersededDuplicate:
			enqueuePublishNotification(j, publishNotificationRejected)
		case publishStageFailed:
			enqueuePublishNotification(j, publishNotificationPublicizeFailed)
		}
	}
	if j.StageRetries > 0 || j.Stage == publishStageFailed || was.Stage == publishStageFailed {
		j.Retried = true
	}
	if j.Stage == publishStagePublished && j.ReviewedBy == publishAutoPublishActor && j.PublishedAt != "" && j.PublicationAction != publishPublicationActionManualCMS {
		j.published(j.PublishedAt)
	}
	if j.Stage == publishStageOffline && j.UnpublishedAt != "" && was.Stage != j.Stage && j.PublicationAction == publishPublicationActionUnpublish {
		j.offline(j.PublicationActor, j.UnpublishedAt)
		at, _ := time.Parse(time.RFC3339, j.UnpublishedAt)
		reprintSafety(jobs, at).stopIfNeeded(&j.opsRecord, at)
	}
}

// reviewedInOpsChat 审核卡发网站自动运营群、按运营群的规矩审：测试站的稿和自动转载都是，主站普通文章不是。
func (j publishJob) reviewedInOpsChat() bool {
	return !publishJobOnMainSite(j) || j.flow().opsChat()
}

// AutoPublishEligible 一个字段按时刻有不同意思，读的地方用下面两个名字：
//   - systemMayApprove 待审核时系统能不能替人点通过。普通文章是第一次进审核、离建单不到一天
//     （publishAutoPublishEligible）；自动转载是自动来的稿、机器审过、本站开关开着（gradeAtEntry）。
//   - reprintSystemApproved 自动转载点了通过以后：是系统批的，不是人点的（reviewWithRiskVersion 改写）。
func (j publishJob) systemMayApprove() bool { return j.AutoPublishEligible }

func (j publishJob) reprintSystemApproved() bool {
	return reprintOpsLine.owns(j) && j.AutoPublishEligible
}

// systemEditor 系统批的转载记下的本站系统署名；人点的空。
func (j publishJob) systemEditor() string {
	if j.reprintSystemApproved() {
		return j.ReviewedByName
	}
	return ""
}

// reprintEditorName 自动转载稿已经记下本站系统署名就复用，否则取点通过的人在审核群里的名字。公开前调一次，读到就记在任务上，
// 审核实名只留在任务上，读不到不公开。
func (p *publishPipeline) reprintEditorName(ctx context.Context, job publishJob) (string, error) {
	if name := strings.TrimSpace(job.ReviewedByName); name != "" {
		return name, nil
	}
	openID := strings.TrimSpace(job.ReviewedBy)
	if !feishu.OpenIDSafe(openID) {
		return "", errors.New("请先在审核卡上点通过，才能核验审核人的真实姓名")
	}
	if p == nil || p.reviewMemberName == nil {
		return "", errors.New("读不到审核人的名字：审核应用没配好")
	}
	lookupCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	name, err := p.reviewMemberName(lookupCtx, job, openID)
	if err != nil {
		return "", fmt.Errorf("读审核人的真实姓名失败，先不公开：%w", err)
	}
	if name = strings.TrimSpace(name); name == "" {
		return "", errors.New("审核群里查不到审核人真名，先不公开")
	}
	updated, err := p.store.Update(job.ID, func(current *publishJob) {
		if current.ReviewedBy == openID {
			current.ReviewedByName = name
		}
	})
	if err != nil {
		return "", err
	}
	if updated.ReviewedByName != name {
		return "", errors.New("审核人刚刚变了，请重试")
	}
	return name, nil
}

// lookupReviewMemberName 审核应用读这篇卡所在群的成员，按 open_id 找名字（飞书群成员接口回的是真名）。
func (p *publishPipeline) lookupReviewMemberName(ctx context.Context, job publishJob, openID string) (string, error) {
	settings, apps, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return "", err
	}
	for _, chatID := range settings.ChatIDs {
		notifier, err := p.configuredReviewNotifier(settings, apps, chatID)
		if err != nil {
			return "", err
		}
		members, err := notifier.listChatMembers(ctx, chatID)
		if err != nil {
			return "", err
		}
		for _, m := range members {
			if m.OpenID == openID {
				return m.Name, nil
			}
		}
	}
	return "", nil
}

// 识别模板拖尾和历史署名，用于正文清洗与跨线查重。
const (
	siteTipTitle        = "提示："   // 网站模板文末提示段的标题（public/js/templates/foodtalks-site.js 的 tip，规则默认值）
	reprintEditorPrefix = "责任编辑：" // 旧稿中系统加的独立署名
)

// reprintTipParagraphRe 网站模板文末「提示：」那一段。
var reprintTipParagraphRe = regexp.MustCompile(`<p style="text-align: justify;"><strong><span style="color: [^"]*;"><em><span style="font-size: \d+px;">` +
	regexp.QuoteMeta(siteTipTitle) + `</span></em></span></strong></p>`)

const reprintBlankLine = `<p style="text-align: justify;"><br></p>` // 网站模板的 BLANK_LINE

// 以下是自动转载在核心几处的做法（publishFlowPolicy，publish_flow.go）。

func (*reprintOps) opsChat() bool            { return true }
func (*reprintOps) batchesReviewCards() bool { return false }

// articleAutoPublish 文章那条线的「自动发布」开关不管自动转载：它按本站自己的开关机审（gradeAtEntry）。
func (*reprintOps) articleAutoPublish() bool { return false }

func (*reprintOps) notOriginal() string { return "资讯订阅的自动转载" }

// 驳回在这条线上叫「不发」（卡上的按钮也是）。
func (*reprintOps) rejectedToast() string { return "不发了" }

func (*reprintOps) opsSummary(job publishJob) *OpsSummary { return job.summary() }

// onNewContent 换了一版正文：进过审核或不是第一版就算补跑过；上一版的机审结论和出处核验作废。
func (*reprintOps) onNewContent(j *publishJob) {
	if j.ReviewEnteredAt != "" || j.ContentVersion > 1 {
		j.Retried = true
	}
	j.machineReview = machineReview{}
	j.ReprintPolicyBlock = ""
	j.EarlyPolicyNote, j.EarlyPolicyState = "", ""
	j.ReprintSourceChecked = false
	j.ReprintNews, j.ReprintSourceID, j.ReprintSiteMedia = nil, 0, nil
	j.ReprintSitePublishTime = ""
	j.AutoPublishEligible = false
	j.CrossDuplicate = nil
}

// onEnriched 只有现抓原文、AI 明确回答过这一版的出处，空出处才能当作没有另署来源。
func (*reprintOps) onEnriched(j *publishJob, sourceChecked bool) {
	j.ReprintSourceChecked = sourceChecked && j.ContentSource == publishContentWebFetch
}

func (*reprintOps) onSiteDuplicate(j *publishJob) {
	j.machineReview = machineReview{reviewBlock, "FoodTalks 已有同标题的资讯"}
}

func (*reprintOps) onUnpublishRequest(j *publishJob, reasons []string) {
	j.PendingReason = optionalReason(reasons)
}

// stageEvidence 进站前按本站开关机审：出处、跨线查重、这条线的自动发布记录；自动接手的、第一次进站的判了挡下就不建草稿、直接退回。
func (r *reprintOps) stageEvidence(ctx context.Context, p *publishPipeline, job publishJob, ft foodTalksAPI) (reviewEvidence, bool) {
	cfg := r.policy()
	evidence := p.reprintEvidence(ctx, job, ft, false)
	if job.AutoIntake && cfg.enabled && evidence.problem == "" {
		if jobs, readErr := p.store.All(); readErr == nil {
			evidence.problem = reprintSafety(jobs, pipelineNow(p)).hold(cfg)
		} else {
			evidence.problem = "读不到自动发布记录，请人工核实"
		}
	}

	// 群里或私聊人工交来的转载稿：仅站上已有完全重复稿时自动关闭；
	// 禁转黑名单、非白名单、有条件授权、风险阻断一律留到待审拦截卡，保留「强制发布（确认弹窗）」路径。
	exactDup := evidence.duplicate.found() && !evidence.duplicate.Kind.needsReview()
	reject := job.FoodTalksNewsID == 0 && (exactDup || (job.Group == nil && (evidence.prohibited != "" || (job.AutoIntake && cfg.enabled && evidence.first && evidence.grade(pipelineNow(p)).MachineReview == reviewBlock))))
	return evidence, reject
}

// mayReview 机审挡下的自动稿不能点通过；系统批准只给自动接手、机审和风险都过、卡发出过一次、没补跑过、没过期的。
func (r *reprintOps) mayReview(p *publishPipeline, current publishJob, reviewedBy, expectedRiskVersion string) bool {
	if current.TrailerRepairState != "" || current.AutoIntake && current.MachineReview == reviewBlock {
		return false
	}
	if reviewedBy == publishAutoPublishActor {
		cfg := r.policy()
		if !current.AutoIntake || !cfg.enabled || cfg.editor == "" || current.Retried || current.ReviewedAt != "" || current.AutoApprovedAt != "" || current.NotificationAttempts != 1 ||
			current.MachineReview != reviewPass || current.RiskLevel != riskcheck.LevelPass || current.ReviewCardMsgID == "" || current.NotificationSentAt == "" || expectedRiskVersion == "" || !withinAutoPublishAge(current.CreatedAt, pipelineNow(p)) {
			return false
		}
	}
	return true
}

// onApprove 系统批的记本站系统署名和运营账；人点的署名公开前再读（reprintEditorName）。
func (r *reprintOps) onApprove(j *publishJob, reviewedBy, reviewedAt string) {
	j.AutoPublishEligible = reviewedBy == publishAutoPublishActor
	j.ReviewedByName = ""
	if j.AutoPublishEligible {
		j.ReviewedByName = r.policy().editor
		j.opsRecord.approve(reviewedAt)
	}
}

// rejectVersionOK 不发也要对得上卡片版本（没带版本的是后台清理）。
func (*reprintOps) rejectVersionOK(j publishJob, version string) bool {
	return j.TrailerRepairState == "" && (version == "" || version == publishReviewCardVersion(j))
}

func (*reprintOps) onReject(j *publishJob, by, at, reason string) {
	j.opsRecord.reject(by, at, reason)
}

// beforePublicize 系统批的第一次放出去前再查一遍能不能放（不能就退回审核）；公开前核验审核人实名。
func (*reprintOps) beforePublicize(ctx context.Context, p *publishPipeline, job *publishJob) (bool, bool, error) {
	systemRelease := job.ReviewedBy == publishAutoPublishActor && !job.AutoPublished
	if job.GroupApproved && (!job.groupMayPublish(opsReprint, pipelineNow(p)) || job.Group.Actor != job.ReviewedBy) {
		return false, true, p.returnReprint(*job, machineReview{reviewHold, "本次发稿授权已失效，请重新核对"}, nil)
	}
	if systemRelease {
		if why := p.reprintReleaseProblem(*job); why != "" {
			return systemRelease, true, p.returnReprint(*job, machineReview{reviewHold, why}, nil)
		}
	}
	name, nameErr := p.reprintEditorName(ctx, *job)
	if nameErr != nil {
		if job.GroupApproved {
			return false, true, p.returnReprint(*job, machineReview{reviewHold, "没有核实发稿人姓名，请在运营群确认"}, nil)
		}
		return systemRelease, true, nameErr
	}
	job.ReviewedByName = name
	return systemRelease, false, nil
}
