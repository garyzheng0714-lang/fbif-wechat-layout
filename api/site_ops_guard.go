package main

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func opsToday(raw string, now time.Time) bool {
	at, err := time.Parse(time.RFC3339, raw)
	return err == nil && at.In(beijing.Zone).Format(time.DateOnly) == now.In(beijing.Zone).Format(time.DateOnly)
}

// 保险跟着任务一起写盘。第二次下线的那张卡记录暂停，重启或过一天都不能解除。
type opsSafety struct {
	today      int
	reserved   int
	paused     bool
	lastResume time.Time
	offline    []time.Time
}

func (s *opsSafety) add(r opsRecord, now time.Time) {
	if !r.AutoPublished {
		return
	}
	if opsToday(r.AutoPublishedAt, now) {
		s.today++
	}
	if r.PausedAt != "" {
		s.paused = true
	}
	var latest time.Time
	for _, a := range r.History {
		when, err := time.Parse(time.RFC3339, a.At)
		if err != nil {
			continue
		}
		if a.Action == "resume" && when.After(s.lastResume) {
			s.lastResume = when
		}
		if a.Action == "offline" && when.After(latest) {
			latest = when
		}
	}
	if !latest.IsZero() && !latest.After(now) && now.Sub(latest) <= 24*time.Hour {
		s.offline = append(s.offline, latest)
	}
}

func (s opsSafety) stopIfNeeded(r *opsRecord, now time.Time) {
	if s.paused || !r.AutoPublished {
		return
	}
	n := 0
	for _, at := range s.offline {
		if at.After(s.lastResume) {
			n++
		}
	}
	if n >= 2 {
		r.PausedAt = now.UTC().Format(time.RFC3339Nano)
		r.History = append(r.History, opsAction{"pause", publishAutoPublishActor, r.PausedAt, "24 小时内两篇自动发布稿被下线"})
	}
}

func (s opsSafety) hold(cfg opsPolicy) string {
	if s.paused {
		return "24 小时内两篇自动稿被下线，这条线已暂停自动发布"
	}
	if s.today+s.reserved >= cfg.limit {
		if s.reserved > 0 {
			return "今天的自动发布额度已用完，含等待网站确认的稿件"
		}
		return fmt.Sprintf("今天已自动发布 %d 篇，达到上限，请人工确认", cfg.limit)
	}
	return ""
}

// count 一篇稿算进这条线的保险；系统批准、写站意图（intentAt，还没落就空）今天落下、还没确认发出的占着当天额度。
func (s *opsSafety) count(r opsRecord, reviewedBy, intentAt string, now time.Time) {
	s.add(r, now)
	if !r.AutoPublished && reviewedBy == publishAutoPublishActor && intentAt != "" && opsToday(intentAt, now) {
		s.reserved++
	}
}

// reprintSafety 自动转载的写站意图是落了公开意图。
func reprintSafety(jobs []publishJob, now time.Time) opsSafety {
	var state opsSafety
	for _, j := range jobs {
		if !reprintOpsLine.owns(j) || j.retiredOps() {
			continue
		}
		intent := ""
		if j.PublicizeIntentKey != "" {
			intent = j.PublicizeIntentAt
		}
		state.count(j.opsRecord, j.ReviewedBy, intent, now)
	}
	return state
}

// flashSafety 快讯的写站意图是至少发过一次。
func flashSafety(jobs []flashJob, now time.Time) opsSafety {
	var state opsSafety
	for _, j := range jobs {
		if j.retiredOps() {
			continue
		}
		intent := ""
		if j.PublishAttempts > 0 {
			intent = j.PublishIntentAt
		}
		state.count(j.opsRecord, j.ReviewedBy, intent, now)
	}
	return state
}

func (r *opsRecord) resume(by string, now time.Time) {
	r.History = append(r.History, opsAction{"resume", by, now.UTC().Format(time.RFC3339Nano), ""})
	r.PausedAt = ""
}

func (p *flashPipeline) autoApproveFlash(job flashJob) error {
	now := p.now()
	cfg := flashOpsLine.policy()
	jobs, err := p.store.List()
	if err != nil {
		return err
	}
	reason := flashSafety(jobs, now).hold(cfg)
	_, _, err = p.store.UpdateIf(job.ID, func(j flashJob) bool {
		return j.AutoIntake && j.MachineReview == reviewPass && j.Version == 1 && job.Version == j.Version && j.ReviewedBy == "" &&
			flashApproveBlocked(j, job.Version) == "" && j.Checks.Risk.Level == riskcheck.LevelPass
	}, func(j *flashJob) {
		switch {
		case !cfg.enabled || publishWorkersPaused():
			reason = "自动发布已关闭，请人工确认"
		case !p.cardInReviewChat(*j):
			reason = "审核卡还没送达，留给人确认"
		case !withinAutoPublishAge(j.CreatedAt, now):
			reason = "稿件已超过 24 小时"
		}
		if reason != "" {
			j.machineReview = machineReview{reviewHold, reason}
			return
		}
		stamp := now.UTC().Format(time.RFC3339)
		j.Stage = flashStagePublishing
		j.ReviewedBy, j.ReviewedAt, j.PublishIntentAt = publishAutoPublishActor, stamp, stamp
		j.opsRecord.approve(stamp)
	})
	return err
}

func (p *flashPipeline) flashReleaseProblem(j flashJob) string {
	cfg := flashOpsLine.policy()
	if !j.AutoIntake || !cfg.enabled || publishWorkersPaused() {
		return "自动发布已关闭，需要人确认"
	}
	if j.AutoApprovedAt == "" || j.AutoApprovedAt != j.ReviewedAt || j.ReviewedAt != j.PublishIntentAt || j.MachineReview != reviewPass || !p.cardInReviewChat(j) {
		return "系统审核记录不完整，请人工核实"
	}
	ev := flashReviewEvidence(j)
	ev.first = true // 已经落下首次进入和系统批准记录
	if grade := ev.grade(p.now()); grade.MachineReview != reviewPass {
		return grade.MachineReviewReason
	}
	jobs, err := p.store.List()
	if err != nil {
		return "读不到自动发布记录，请人工核实"
	}
	return flashSafety(jobs, p.now()).hold(cfg)
}

func (j flashJob) sameGroupSource(src flashSourceDoc) bool {
	key, err := normalizeSiteSourceKey(j.SourceURL)
	actual, actualErr := normalizeSiteSourceKey(src.Article.URL)
	return err == nil && actualErr == nil && key == actual && j.ArticleID == src.Article.ID &&
		strings.TrimSpace(src.Article.Text) != "" && strings.TrimSpace(src.Article.SourceName) != "" && strings.TrimSpace(src.Article.Title) != ""
}

func (p *flashPipeline) groupFlashReleaseProblem(j flashJob) string {
	if !j.groupMayPublish(opsFlash, p.now()) || j.siteKey() != foodTalksSiteMain || j.Group.Actor != j.ReviewedBy ||
		j.ReviewedAt == "" || j.ReviewedAt != j.PublishIntentAt || j.PublishAttempts != 0 {
		return "本次发布指令已失效，请人工确认"
	}
	ev := flashReviewEvidence(j)
	ev.first = true
	if grade := ev.grade(p.now()); grade.MachineReview != reviewPass {
		return grade.MachineReviewReason
	}
	return ""
}

func (p *flashPipeline) holdFlash(j flashJob, reason string) error {
	_, _, err := p.store.UpdateIf(j.ID, func(cur flashJob) bool {
		return cur.Stage == flashStagePublishing && cur.Version == j.Version && cur.PublishAttempts == 0
	}, func(cur *flashJob) {
		cur.machineReview = machineReview{reviewHold, reason}
		cur.GroupApproved = false
		cur.Stage = flashStageAwaitingReview
		cur.ReviewedBy, cur.ReviewedAt, cur.PublishIntentAt = "", "", ""
	})
	return err
}

func (p *publishPipeline) reprintReleaseProblem(j publishJob) string {
	cfg := reprintOpsLine.policy()
	switch {
	case !cfg.enabled || !j.AutoIntake || publishWorkersPaused():
		return "自动发布已关闭，需要人确认"
	case j.AutoApprovedAt == "" || j.AutoApprovedAt != j.ReviewedAt || j.ReviewCardMsgID == "" || !j.reprintSystemApproved() || j.MachineReview != reviewPass || j.RiskLevel != riskcheck.LevelPass:
		return "系统审核或送卡记录不完整，请人工核实"
	case j.Retried || !withinAutoPublishAge(j.CreatedAt, pipelineNow(p)):
		return "稿件重试过或已超过 24 小时，请人工确认"
	case cfg.editor == "" || cfg.editor != j.systemEditor():
		return "本站审核人未配置或已变更，请人工确认"
	}
	if why := reprintSourceProblem(j); why != "" {
		return why
	}
	jobs, err := p.store.All()
	if err != nil {
		return "读不到自动发布记录，请人工核实"
	}
	return reprintSafety(jobs, pipelineNow(p)).hold(cfg)
}

// 只有这一次暂存的调用栈能申请系统批准，恢复、补卡和旧待审卡不会进入此函数。
func (*reprintOps) firstReviewCard(p *publishPipeline, j publishJob) {
	if !j.systemMayApprove() {
		p.schedulePublishNotification(j.ID)
		return
	}
	p.spawn(func() {
		p.dispatchPublishNotification(j.ID)
		sent, err := p.store.ByID(j.ID)
		if err != nil || sent.Stage != publishStageAwaitingReview || sent.NotificationSeq != j.NotificationSeq {
			return
		}
		if sent.NotificationAttempts != 1 || sent.NotificationSentAt == "" || sent.ReviewCardMsgID == "" || sent.NotificationState != "" || sent.SiteDuplicateNewsID > 0 {
			_, _, saveErr := p.store.UpdateIf(j.ID, func(cur publishJob) bool {
				return cur.Stage == publishStageAwaitingReview && cur.NotificationSeq == j.NotificationSeq && cur.systemMayApprove()
			}, func(cur *publishJob) {
				cur.AutoPublishEligible = false
				cur.machineReview = machineReview{reviewHold, "首次送卡没确认成功，请人工核对"}
				if cur.SiteDuplicateNewsID > 0 {
					cur.machineReview = machineReview{reviewBlock, "FoodTalks 已有同标题的资讯"}
				}
			})
			if saveErr != nil {
				log.Printf("publish: 转载 #%d 写审核原因失败 %v", j.ID, saveErr)
			}
			return
		}
		if _, err = p.reviewWithRiskVersion(context.Background(), sent.ID, publishReviewApprove, publishAutoPublishActor, publishReviewCardVersion(j)); err != nil {
			log.Printf("publish: 转载 #%d 未自动放行，留给人审核：%v", j.ID, err)
		}
	})
}

func (p *publishPipeline) returnReprint(j publishJob, grade machineReview, match *siteMatch) error {
	_, changed, err := p.store.UpdateIf(j.ID, func(cur publishJob) bool {
		return cur.Stage == publishStagePublicizing && cur.PublicizeIntentKey == "" && cur.ApprovedRiskVersion == j.ApprovedRiskVersion
	}, func(cur *publishJob) {
		cur.machineReview = grade
		cur.ReprintReviewReason = j.ReprintReviewReason
		cur.Stage = publishStageAwaitingReview
		cur.CrossDuplicate = match
		cur.AutoPublishEligible = false
		cur.ReviewedBy, cur.ReviewedByName, cur.ReviewedAt, cur.ApprovedRiskVersion, cur.ReviewAction = "", "", "", "", ""
		cur.GroupApproved = false
		kind := publishNotificationReviewPending
		if grade.MachineReview == reviewBlock {
			cur.Stage = publishStageRejected
			if match != nil {
				cur.Stage = publishStageSupersededDuplicate
			}
			kind = publishNotificationRejected
		}
		enqueuePublishNotification(cur, kind)
	})
	if changed {
		p.schedulePublishNotification(j.ID)
	}
	return err
}

// gradeAtEntry 按本站开关机审：自动接手的、机审过了、开关开着，系统才能替人点通过。
func (r *reprintOps) gradeAtEntry(j *publishJob, ev reviewEvidence, now time.Time) {
	ev.first = ev.first && publishFirstReviewEntry(j)
	ev.retried = ev.retried || j.Retried
	ev.risk = j.RiskLevel
	j.machineReview = ev.grade(now)
	j.ReprintReviewReason = ev.manual
	j.ReprintEvent, j.ReprintFollowup = ev.event, ev.followup
	j.CrossDuplicate = nil
	if ev.duplicate.found() {
		j.CrossDuplicate = &ev.duplicate
	}
	j.AutoPublishEligible = j.AutoIntake && j.MachineReview == reviewPass && r.policy().enabled
}
