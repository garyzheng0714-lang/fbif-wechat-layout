package main

// publish_reprint.go — 自动转载（2026-11-30 用户定：资讯订阅从运营转载白名单里挑稿，每天最多 10 篇，先发 FoodTalks 测试站）。
//
// 资讯订阅照旧经 POST /api/publish/site-sync 只交链接，多带 "flow":"auto_reprint"（约定写在
// docs/publish-intake-contract.md）。不带 flow 的请求和以前一字不差。带了的：
//   - 建单时定站点：中台 REPRINT_FOODTALKS_TARGET 只有写 production 才发正式站，别的一律测试站，
//     测试站凭证缺了就报错、不拿正式站的顶（foodtalks_site.go）；
//   - 一律算转载（publishArticleProvenance），不外发，独立开关按站生效，审核卡发网站自动运营群；
//   - 照《互联网新闻信息服务管理规定》第十五条注明来源、原作者、原标题（渲染器已有：开头署名、文末「本文为X原创《原标题》」），
//     人工取点通过的人在审核群里的名字，系统批准取本站配置的署名，公开那一刻写进正文「责任编辑：X」；
//   - 待审核的卡和快讯卡一样简单（用户 2026-11-30：「也改成一样简单的」）：发布、不发，旁边一个原文。

import (
	"context"
	"errors"
	"fmt"
	"html"
	"log"
	"regexp"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const publishFlowAutoReprint = "auto_reprint"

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

// publishFlowSite 这条流程的稿发哪个站；建单时调一次，记在任务上，之后改中台也不影响已建的单。
func publishFlowSite(flow string) string {
	if flow != publishFlowAutoReprint {
		return foodTalksSiteMain
	}
	return foodTalksSiteNamed(reprintFoodTalksTarget()).key
}

// seedIntake 建单那一刻按本站开关记下要不要自动接手，之后改开关不影响已建的单。
func (r *reprintOps) seedIntake(j *publishJob) {
	j.AutoIntake = r.policy(j.FoodTalksSite).enabled
}

// onRecover 自动接手的转载在审核前、或系统批准后公开途中重启：记下补跑过（抽查清单要列出来）。
// 记不上就这次先不推进这篇。
func (*reprintOps) onRecover(p *publishPipeline, job publishJob) bool {
	if !job.AutoIntake || job.Retried ||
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

// ReviewedByName 也是两种意思：人点通过的是这个人在审核群里的真名（reprintEditorName 读来记下），
// 系统批的是本站配置的系统署名（点通过时记下）。正文「责任编辑：」两种都署（reprintEditor）。
func (j publishJob) reprintEditor() string { return j.ReviewedByName }

// systemEditor 系统批的转载记下的本站系统署名；人点的空。
func (j publishJob) systemEditor() string {
	if j.reprintSystemApproved() {
		return j.ReviewedByName
	}
	return ""
}

// reprintEditorName 自动转载稿已经记下本站系统署名就复用，否则取点通过的人在审核群里的名字。公开前调一次，读到就记在任务上，
// 下线、重新发布、重同步都用同一个名字。读不到就报错、不公开：第十五条要写编辑真实姓名。
func (p *publishPipeline) reprintEditorName(ctx context.Context, job publishJob) (string, error) {
	if name := strings.TrimSpace(job.reprintEditor()); name != "" {
		return name, nil
	}
	openID := strings.TrimSpace(job.ReviewedBy)
	if !feishu.OpenIDSafe(openID) {
		return "", errors.New("自动转载稿要在审核卡上点通过，才署得上责任编辑的真实姓名")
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
		return "", errors.New("审核群里找不到点通过的那个人，署不上责任编辑，先不公开")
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

// awaitingButtonRow 自动转载待审核的按钮：发布（风险判了不能发时是强制发布、检查没跑完时置灰）和原文，不发在独立表单中填写具体理由；不在待审核回 nil，照文章卡的按钮走。不发就是驳回：任务终止，测试站草稿不公开。
func (*reprintOps) awaitingButtonRow(job publishJob) map[string]any {
	if job.Stage != publishStageAwaitingReview {
		return nil
	}
	buttons := []map[string]any{}
	if publish, _ := reviewBatchAwaitingActionButton(job); publish != nil {
		buttons = append(buttons, publish)
	}
	if job.editableTestReprint() {
		b := reviewBatchButton("改好重审", "default", "")
		b["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{"action": recheckReprint, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}}}
		buttons = append(buttons, b)
	}
	if source := reviewBatchSourceButton(job); source != nil {
		source["type"] = "text"
		buttons = append(buttons, source)
	}
	return feishucard.InlineButtons(buttons...)
}

// 正文里这几行由这里写、siteBody 跨线查重时去掉，改字两边一起跟着变。
const (
	siteTipTitle        = "提示："   // 网站模板文末提示段的标题（public/js/templates/foodtalks-site.js 的 tip，规则默认值）
	reprintEditorPrefix = "责任编辑：" // 自动转载公开时写进正文的那一行
)

// reprintTipParagraphRe 网站模板文末「提示：」那一段。
var reprintTipParagraphRe = regexp.MustCompile(`<p style="text-align: justify;"><strong><span style="color: [^"]*;"><em><span style="font-size: \d+px;">` +
	regexp.QuoteMeta(siteTipTitle) + `</span></em></span></strong></p>`)

const reprintBlankLine = `<p style="text-align: justify;"><br></p>` // 网站模板的 BLANK_LINE

// withReprintEditorLine 把「责任编辑：X」放在文末「提示：」前一段（正文最后），没有提示段就放最后。
func withReprintEditorLine(content, editor string) string {
	editor = strings.TrimSpace(editor)
	if editor == "" {
		return content
	}
	line := `<p style="text-align: justify;"><span style="color: #7f7f7f; font-size: 14px;">` + reprintEditorPrefix + html.EscapeString(editor) + `</span></p>`
	if loc := reprintTipParagraphRe.FindStringIndex(content); loc != nil {
		at := loc[0]
		if strings.HasSuffix(content[:at], reprintBlankLine) {
			at -= len(reprintBlankLine) // 提示段前那个空行留在责任编辑和提示之间
		}
		return content[:at] + line + content[at:]
	}
	return content + line
}

func reprintRejectButton(job publishJob) map[string]any {
	skip := reviewBatchButton("不发", "default", "")
	skip["behaviors"] = []any{map[string]any{"type": "callback", "value": map[string]any{
		"action": feishuCardActionReject, "job_id": job.ID, "review_version": publishReviewCardVersion(job),
	}}}
	return skip
}

// 以下是自动转载在核心几处的做法（publishFlowPolicy，publish_flow.go）。

func (*reprintOps) opsChat() bool            { return true }
func (*reprintOps) batchesReviewCards() bool { return false }

// articleAutoPublish 文章那条线的「自动发布」开关不管自动转载：它按本站自己的开关机审（gradeAtEntry）。
func (*reprintOps) articleAutoPublish() bool { return false }

func (*reprintOps) notOriginal() string { return "资讯订阅的自动转载" }

// 驳回在这条线上叫「不发」（卡上的按钮也是）。
func (*reprintOps) rejectedToast() string { return "不发了" }

func (*reprintOps) rejectedStatus(job publishJob) string {
	if job.ReviewedBy == publishStaleCleanupActor {
		return "不发 · 系统清理"
	}
	return "不发"
}

func (*reprintOps) opsSummary(job publishJob) *OpsSummary { return job.summary() }

// onNewContent 换了一版正文：进过审核或不是第一版就算补跑过；上一版的机审结论和出处核验作废。
func (*reprintOps) onNewContent(j *publishJob) {
	if j.ReviewEnteredAt != "" || j.ContentVersion > 1 {
		j.Retried = true
	}
	j.machineReview = machineReview{}
	j.ReprintSourceChecked = false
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
	cfg := r.policy(job.FoodTalksSite)
	evidence := p.reprintEvidence(ctx, job, ft, false)
	if job.AutoIntake && cfg.enabled && evidence.problem == "" {
		if jobs, readErr := p.store.All(); readErr == nil {
			evidence.problem = reprintSafety(jobs, pipelineNow(p)).hold(cfg)
		} else {
			evidence.problem = "读不到自动发布记录，请人工核实"
		}
	}

	reject := job.FoodTalksNewsID == 0 && (evidence.prohibited != "" || (evidence.duplicate.found() && !evidence.duplicate.Kind.needsReview()) || (job.AutoIntake && evidence.first && cfg.enabled && evidence.grade(pipelineNow(p)).MachineReview == reviewBlock))
	return evidence, reject
}

// mayReview 机审挡下的自动稿不能点通过；系统批准只给自动接手、机审和风险都过、卡发出过一次、没补跑过、没过期的。
func (r *reprintOps) mayReview(p *publishPipeline, current publishJob, reviewedBy, expectedRiskVersion string) bool {
	if current.TrailerRepairState != "" || current.AutoIntake && current.MachineReview == reviewBlock {
		return false
	}
	if reviewedBy == publishAutoPublishActor {
		cfg := r.policy(current.FoodTalksSite)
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
		j.ReviewedByName = r.policy(j.FoodTalksSite).editor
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

// beforePublicize 系统批的第一次放出去前再查一遍能不能放（不能就退回审核）；公开前取好责任编辑的名字。
func (*reprintOps) beforePublicize(ctx context.Context, p *publishPipeline, job *publishJob) (bool, bool, error) {
	systemRelease := job.ReviewedBy == publishAutoPublishActor && !job.AutoPublished
	if systemRelease {
		if why := p.reprintReleaseProblem(*job); why != "" {
			return systemRelease, true, p.returnReprint(*job, machineReview{reviewHold, why}, nil)
		}
	}
	name, nameErr := p.reprintEditorName(ctx, *job)
	if nameErr != nil {
		return systemRelease, true, nameErr
	}
	job.ReviewedByName = name
	return systemRelease, false, nil
}

// siteContent 第十五条：编辑真实姓名（公开前才有）。
func (*reprintOps) siteContent(content string, job publishJob) string {
	return withReprintEditorLine(content, job.reprintEditor())
}
