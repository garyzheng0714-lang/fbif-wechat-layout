package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
)

type reprintPolicyRequest struct {
	Account string `json:"account"`
	Origin  string `json:"origin"`
	URL     string `json:"url"`
	Fresh   bool   `json:"fresh"`
}

type reprintPermission struct {
	Genre    string            `json:"genre,omitempty"`
	Action   string            `json:"action"`
	Reason   string            `json:"reason"`
	Category string            `json:"category,omitempty"`
	Aliases  map[string]string `json:"aliases"`
	Event    string            `json:"event_id"`
	Relation string            `json:"relation"`
}

func fetchReprintPermission(ctx context.Context, input reprintPolicyRequest) (reprintPermission, error) {
	// 飞书品牌表需要逐页读取，预留多页的请求时间。上层取消仍立即生效。
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	var result reprintPermission
	req, err := newFeedRequest(ctx, "/api/internal/reprint-check", input)
	if err != nil {
		return result, err
	}
	resp, err := (&http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}).Do(req)
	if err != nil {
		return result, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return result, errors.New("转载核对服务不可用")
	}
	err = json.NewDecoder(resp.Body).Decode(&result)
	return result, err
}

func (p *publishPipeline) reprintEvidence(ctx context.Context, j publishJob, ft foodTalksAPI, fresh bool) reviewEvidence {
	return p.collectReprintEvidence(ctx, j, ft, fresh, false)
}

// recordReprintPermission 记录名单结论，返回是否还需查重。
func recordReprintPermission(ev *reviewEvidence, perm reprintPermission, forcedRelease bool) bool {
	switch perm.Action {
	case "block":
		ev.prohibited = perm.Reason
		// 强制审批可放行名单阻断，确定重复仍须拦截。
		return forcedRelease
	case "review":
		ev.manual = perm.Reason
	}
	return true
}

func (p *publishPipeline) collectReprintEvidence(ctx context.Context, j publishJob, ft foodTalksAPI, fresh, forcedRelease bool) reviewEvidence {
	ev := reprintReviewEvidence(j, reprintOpsLine.policy())
	check := p.checkReprint
	if check == nil {
		check = fetchReprintPermission
	}
	_, source, _ := publishArticleProvenance(j)
	input := reprintPolicyRequest{strings.TrimSpace(j.SourceName), strings.TrimSpace(source), j.SourceURL, fresh}
	perm, err := check(ctx, input)
	if err != nil || perm.Reason == "" || (perm.Action != "allow" && perm.Action != "review" && perm.Action != "block") || len(perm.Aliases) == 0 {
		ev.unavailable = "转载名单或实际出处核对未完成，暂不公开"
		return ev
	}
	if !recordReprintPermission(&ev, perm, fresh && forcedRelease) {
		return ev
	}
	q := newsCandidate(j)
	q.strict = newReprintMatcher(perm.Aliases)
	q.event = perm.Event
	q.followup = perm.Relation == "followup" && officialResponse.MatchString(q.title+"\n"+q.lead)
	q.strict.analysis = perm.Genre == "analysis" || perm.Genre == "interview" || perm.Genre == "report"
	q.strict.prepare(q)
	ev.event, ev.followup = q.event, q.followup
	reader, _ := ft.(reprintReader)
	editorStep(ctx, "permission_done")
	editorStep(ctx, "duplicates")
	ev.duplicate, ev.lookupErr = p.catalog.matchOps(ctx, reader, q, j.ID, pipelineNow(p), fresh)
	editorStep(ctx, "duplicates_done")
	return ev
}

func (p *publishPipeline) checkReprintRelease(ctx context.Context, job publishJob, ft foodTalksAPI) (bool, error) {
	ev := p.collectReprintEvidence(ctx, job, ft, true, job.ReviewForced)
	hold := func(reason string) (bool, error) {
		return true, p.returnReprint(job, machineReview{reviewHold, reason}, nil)
	}
	if !job.ReviewForced {
		if ev.unavailable != "" {
			return hold(ev.unavailable)
		}
		if ev.prohibited != "" {
			return true, p.returnReprint(job, machineReview{reviewBlock, ev.prohibited}, nil)
		}
	}
	if ev.lookupErr != nil && !job.ReviewForced {
		return hold("官网已发布稿或本地待审稿查重未完成，暂不公开")
	}
	if job.GroupApproved && ev.problem != "" {
		return hold(ev.problem)
	}
	manual := job.ReviewedBy != "" && job.ReviewedBy != publishAutoPublishActor && !job.GroupApproved
	if match := ev.duplicate; match.found() {
		if !match.Kind.needsReview() {
			return true, p.returnReprint(job, machineReview{reviewBlock, match.reason()}, &match)
		}
		if !job.ReviewForced && (!manual || job.CrossDuplicate == nil || *job.CrossDuplicate != match) {
			return true, p.returnReprint(job, machineReview{reviewHold, match.reason()}, &match)
		}
	}
	if !job.ReviewForced && ev.manual != "" && (!manual || job.ReprintReviewReason != ev.manual) {
		job.ReprintReviewReason = ev.manual
		return true, p.returnReprint(job, machineReview{reviewHold, ev.manual}, nil)
	}
	if job.GroupApproved && !p.opsChatCards(foodTalksAutoOpsChatID()).verifyGroupRelease(ctx, job.Group, opsReprint) {
		return hold("未能核实发稿群或发稿人当前权限，请人工确认")
	}
	return false, nil
}

// earlyReprintPolicyCheck 抓取完成后的快速权限预检，仅用于在进度卡第 2 步提前反馈结果，
// 不替代进站前结合 AI 识别出处的权威复核。
func (p *publishPipeline) earlyReprintPolicyCheck(ctx context.Context, j publishJob) (state, note string) {
	if !reprintOpsLine.owns(j) || j.Group == nil || strings.TrimSpace(j.SourceName) == "" {
		return "", ""
	}
	check := p.checkReprint
	if check == nil {
		check = fetchReprintPermission
	}
	_, source, _ := publishArticleProvenance(j)
	if strings.TrimSpace(source) == "" {
		source = strings.TrimSpace(j.SourceName)
	}
	checkCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	perm, err := check(checkCtx, reprintPolicyRequest{
		Account: strings.TrimSpace(j.SourceName),
		Origin:  strings.TrimSpace(source),
		URL:     j.SourceURL,
		Fresh:   false,
	})
	if err != nil {
		return "", ""
	}
	switch perm.Action {
	case "allow":
		return "done", "白名单通过"
	case "review":
		return "warn", "需人工核实"
	case "block":
		if perm.Category == "banned" || strings.Contains(perm.Reason, "禁转") {
			return "blocked", perm.Reason
		}
		if perm.Category == "conditional" || strings.Contains(perm.Reason, "要求") || strings.Contains(perm.Reason, "授权") {
			return "warn", "需确认授权"
		}
		return "warn", "不在白名单"
	default:
		return "", ""
	}
}
