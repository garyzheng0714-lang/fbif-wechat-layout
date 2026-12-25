package main

import (
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	opsFlash    = "flash"
	opsReprint  = "reprint"
	reviewPass  = "pass"
	reviewHold  = "hold"
	reviewBlock = "block"
)

// 人工仍按原流程操作。自动决定只在第一次进审核时算一次，不能从现有待审队列领取。
type machineReview struct {
	MachineReview       string `json:"machine_review,omitempty"`
	MachineReviewReason string `json:"machine_review_reason,omitempty"`
}

type opsDecision struct {
	machineReview
	RejectReason    string `json:"reject_reason,omitempty"`
	RejectNote      string `json:"reject_note,omitempty"`
	UnpublishReason string `json:"unpublish_reason,omitempty"`
	UnpublishedBy   string `json:"unpublished_by,omitempty"`
}

type OpsSummary struct {
	opsDecision
	AutoPublished bool `json:"auto_published"`
}

func (r opsRecord) summary() *OpsSummary {
	return &OpsSummary{opsDecision: r.opsDecision, AutoPublished: r.AutoPublished}
}

type opsRecord struct {
	opsDecision
	// 群指令只在建单时写入，绝不附到已存在的稿件。通过检查、记录发稿意图后才记 GroupApproved。
	Group           *groupintake.Origin `json:"group_request,omitempty"`
	GroupReplyID    string              `json:"group_reply_id,omitempty"`
	GroupApproved   bool                `json:"group_approved,omitempty"`
	AutoPublished   bool                `json:"auto_published,omitempty"`
	PausedAt        string              `json:"auto_paused_at,omitempty"`
	AutoIntake      bool                `json:"auto_intake,omitempty"`
	Retried         bool                `json:"ops_retried,omitempty"`
	AutoApprovedAt  string              `json:"auto_approved_at,omitempty"`
	AutoPublishedAt string              `json:"auto_published_at,omitempty"`
	PendingReason   string              `json:"pending_unpublish_reason,omitempty"`
	History         []opsAction         `json:"ops_history,omitempty"`
}

func (r opsRecord) groupMayPublish(line string, now time.Time) bool {
	g := r.Group
	if g == nil || r.AutoIntake || r.Retried || r.MachineReview != reviewPass {
		return false
	}
	app, ok := defaultFeishuNotificationApp()
	return ok && g.AppID == app.AppID && g.MessageID != "" && (g.ChoiceCard != "" || g.Actor == g.Sender) &&
		withinAutoPublishAge(g.SentAt, now) && groupPublisherAllowed(g.ReviewChat(), g.Actor, line)
}

func (r opsRecord) otherGroup() bool { return r.Group != nil && r.Group.CrossChat() }

// 非运营群的回执没有审核按钮，即使转发了运营群的卡，也只接受原群原卡的操作；
// 一对一机器人私聊仅允许原发稿本人操作其专属回执卡，并由回调再次核验运营群成员资格。
func (r opsRecord) reviewCardMatches(ev cardEvent, id string) bool {
	if !r.otherGroup() {
		return true
	}
	if id != "" && ev.messageID == id && ev.chat == r.Group.ReviewChat() && ev.chat == foodTalksAutoOpsChatID() {
		return true
	}
	return r.directCardMatches(ev)
}

func (r opsRecord) directCardMatches(ev cardEvent) bool {
	g := r.Group
	return g != nil && g.Direct && r.GroupReplyID != "" && ev.messageID == r.GroupReplyID && ev.chat == g.ChatID && ev.actor == g.Sender
}

type opsAction struct {
	Action string `json:"action"`
	By     string `json:"by"`
	At     string `json:"at"`
	Reason string `json:"reason,omitempty"`
}

type opsPolicy struct {
	enabled bool
	editor  string
	limit   int
}

type reviewEvidence struct {
	prohibited, unavailable, manual, event string
	followup                               bool
	risk, created                          string
	first, retried                         bool
	problem                                string
	duplicate                              siteMatch
	lookupErr                              error
}

func (ev reviewEvidence) grade(now time.Time) machineReview {
	switch {
	case ev.prohibited != "" && ev.risk == riskcheck.LevelBlock:
		return machineReview{reviewBlock, ev.prohibited + "；且风险检查判定不能发"}
	case ev.prohibited != "":
		return machineReview{reviewBlock, ev.prohibited}
	case ev.risk == riskcheck.LevelBlock:
		return machineReview{reviewBlock, "风险检查判定不能发"}
	case ev.unavailable != "":
		return machineReview{reviewHold, ev.unavailable}
	case ev.duplicate.Kind.needsReview():
		return machineReview{reviewHold, ev.duplicate.reason()}
	case ev.duplicate.found():
		return machineReview{reviewBlock, ev.duplicate.reason()}
	case ev.manual != "":
		return machineReview{reviewHold, ev.manual}
	case ev.problem != "":
		return machineReview{reviewHold, ev.problem}
	case ev.risk != riskcheck.LevelPass:
		return machineReview{reviewHold, "风险检查没有通过，请核对卡片上的提示"}
	case ev.lookupErr != nil:
		return machineReview{reviewHold, "FoodTalks 查重没完成，请核实后再发"}
	case !ev.first:
		return machineReview{reviewHold, "这篇稿以前进过审核，请人工确认"}
	case ev.retried:
		return machineReview{reviewHold, "这篇稿补跑或重试过，请人工确认"}
	case !withinAutoPublishAge(ev.created, now):
		return machineReview{reviewHold, "建单时间不在最近 24 小时内"}
	}
	return machineReview{reviewPass, "首次审核通过，风险检查通过，未发现重复"}
}

func flashReviewEvidence(j flashJob) reviewEvidence {
	ev := reviewEvidence{first: j.ReviewEnteredAt == "" && j.CardMessageID == "" && j.ReviewedAt == "" && j.ReviewedBy == "", created: j.CreatedAt, retried: j.Retried || j.Failures != 0 || j.PublishAttempts != 0}
	c := j.Checks
	if c == nil || c.Version != j.Version || c.CheckedAt == "" || j.Draft == nil || j.Source == nil {
		ev.problem = "这一版还没有检查完"
		return ev
	}
	ev.risk = c.Risk.Level
	switch {
	case j.Group != nil && (j.SpecNote != "" || j.SpecRevision == 0):
		ev.problem = "未能确认最新快讯规范，请人工核实"
	case j.Group != nil && !j.sameGroupSource(*j.Source):
		ev.problem = "原文身份或正文未核实"
	case j.Version != 1 || j.EditedBy != "" || j.PublishAfterCheck != "":
		ev.problem = "稿子改过了，请人工确认这一版"
	case len(c.Unsupported) > 0:
		ev.problem = "有说法和原文对不上"
	case len(c.Avoid) > 0:
		ev.problem = "用了规范不推荐的说法"
	case len(j.Draft.Hints) > 0 || j.Source.hasFlag("verify") || j.Source.hasFlag("controversy"):
		ev.problem = "还有内容需要核实"
	}
	return ev
}

func reprintReviewEvidence(j publishJob, cfg opsPolicy) reviewEvidence {
	ev := reviewEvidence{first: publishFirstReviewEntry(&j), created: j.CreatedAt, risk: j.RiskLevel, retried: j.Retried || j.StageRetries != 0}
	ev.problem = reprintSourceProblem(j)
	if cfg.enabled && cfg.editor == "" {
		if ev.problem != "" {
			ev.problem += "。"
		}
		ev.problem += "本站还没配自动转载的审核人，请人工确认"
	}
	return ev
}

// 白名单认的是来稿公众号。原号、AI、正文声明的优先级和自家号判断都沿用排版时的出处。
func reprintSourceProblem(j publishJob) string {
	if !reprintOpsLine.owns(j) {
		return ""
	}
	_, source, _ := publishArticleProvenance(j)
	// 只去掉名称外的书名号，不能截到第一个标点就把两个号当成同一个。
	source = strings.Trim(strings.TrimSpace(source), "《》")
	account := strings.Trim(strings.TrimSpace(j.SourceName), "《》")
	sourceKey, accountKey := foodtalks.NormalizeSourceName(source), foodtalks.NormalizeSourceName(account)
	if sourceKey == "" || accountKey == "" {
		return "没认出来稿公众号或出处，请人工确认"
	}
	if sourceKey != accountKey {
		return "来稿公众号是" + account + "，出处是" + source + "，请确认能不能转载"
	}
	if !j.ReprintSourceChecked {
		return "出处还没核实，请人工确认"
	}
	return ""
}

func (r *opsRecord) approve(at string) {
	r.AutoApprovedAt = at
	r.History = append(r.History, opsAction{"approve", publishAutoPublishActor, at, ""})
}
func (r *opsRecord) published(at string) {
	if r.AutoApprovedAt != "" && !r.AutoPublished {
		r.AutoPublished = true
		r.AutoPublishedAt = at
	}
}

func (r *opsRecord) offline(by, at string) {
	r.UnpublishReason, r.UnpublishedBy = r.PendingReason, by
	r.History = append(r.History, opsAction{"offline", by, at, r.PendingReason})
	r.PendingReason = ""
}

func (r *opsRecord) reject(by, at, reason string) {
	r.RejectReason = reason
	if by == publishStaleCleanupActor {
		r.RejectReason = "" // 系统关卡的说明只进操作记录和原卡，不记为编辑不发的原因。
	}
	r.History = append(r.History, opsAction{"reject", by, at, reason})
}

// 仅任务内部使用 -1 表示自动转载下线不限时。网站规则仍只接受 0 到 720 小时。
const autoReprintUnpublishHours = -1

// unpublishUnlimited 系统自动发出的转载下线不限时（2026-12-13 用户定：机器自动发出的随时可以下线）。
func (*reprintOps) unpublishUnlimited(job publishJob) bool {
	return job.AutoPublished &&
		job.UnpublishPolicySet && job.UnpublishWindowHours == autoReprintUnpublishHours
}

type opsLineStatus struct {
	Line           string `json:"line"`
	Site           string `json:"site"`
	Enabled        bool   `json:"enabled"`
	Paused         bool   `json:"paused"`
	DailyLimit     int    `json:"daily_limit"`
	PublishedToday int    `json:"published_today"`
}
