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
	"regexp"
	"strings"
	"time"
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

func publishJobIsAutoReprint(job publishJob) bool { return job.Flow == publishFlowAutoReprint }

// seedReprintIntake 建单那一刻按本站开关记下要不要自动接手，之后改开关不影响已建的单。放在建单的 seed 最后。
func seedReprintIntake(j *publishJob) {
	if publishJobIsAutoReprint(*j) {
		j.AutoIntake = loadOpsPolicy(opsReprint, j.FoodTalksSite).enabled
	}
}

// recordReprintOps 自动转载的运营账，每次改任务写盘前记：重试过；系统批准的发出去了；
// 人点下线（24 小时内两篇自动稿被下线就暂停这条线）。
func recordReprintOps(jobs []publishJob, j *publishJob, was publishJob) {
	if !publishJobIsAutoReprint(*j) {
		return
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
	return !publishJobOnMainSite(j) || publishJobIsAutoReprint(j)
}

// AutoPublishEligible 一个字段按时刻有不同意思，读的地方用下面两个名字：
//   - systemMayApprove 待审核时系统能不能替人点通过。普通文章是第一次进审核、离建单不到一天
//     （publishAutoPublishEligible）；自动转载是自动来的稿、机器审过、本站开关开着（gradeAtEntry）。
//   - reprintSystemApproved 自动转载点了通过以后：是系统批的，不是人点的（reviewWithRiskVersion 改写）。
func (j publishJob) systemMayApprove() bool { return j.AutoPublishEligible }

func (j publishJob) reprintSystemApproved() bool {
	return publishJobIsAutoReprint(j) && j.AutoPublishEligible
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
	if !feishuOpenIDSafe(openID) {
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
	updated, err := p.store.update(job.ID, func(current *publishJob) {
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

// reprintAwaitingButtonRow 自动转载待审核的按钮：发布（风险判了不能发时是强制发布、检查没跑完时置灰）、不发，
// 旁边一个原文；不是自动转载或不在待审核回 nil，照文章卡的按钮走。不发就是驳回：任务终止，测试站草稿不公开。
func reprintAwaitingButtonRow(job publishJob) map[string]any {
	if !publishJobIsAutoReprint(job) || job.Stage != publishStageAwaitingReview {
		return nil
	}
	buttons := []map[string]any{}
	if publish, _ := reviewBatchAwaitingActionButton(job); publish != nil {
		buttons = append(buttons, publish)
	}
	if !job.AutoIntake {
		buttons = append(buttons, reprintRejectButton(job))
	}
	if source := reviewBatchSourceButton(job); source != nil {
		source["type"] = "text"
		buttons = append(buttons, source)
	}
	return reviewBatchInlineButtons(buttons...)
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
