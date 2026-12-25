package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/jobline"
	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	reprintReviewTimeout = 30 * time.Hour
	staleReviewReason    = "编辑部统一清理，系统已关闭"
)

func timedOutReviewReason() string {
	return fmt.Sprintf("满 %d 小时无人处理，系统已关闭", reprintReviewTimeout/time.Hour)
}

// 转载可以按号关或到期关，快讯只能按号关。
func (j publishJob) reviewCloseBlocked() string {
	switch {
	case !reprintOpsLine.owns(j):
		return "不是自动转载"
	case j.retiredOps():
		return "不属于正式站"
	case j.Stage != publishStageAwaitingReview:
		return "已不在待审核状态"
	case j.ReviewedBy != "" || j.ReviewedAt != "" || j.ReviewAction != "":
		return "已有审核决定"
	case j.TrailerRepairState != "":
		return "排版修复尚未完成"
	}
	return ""
}

func (j flashJob) reviewCloseBlocked() string {
	switch {
	case j.retiredOps():
		return "不属于正式站"
	case j.Stage != flashStageAwaitingReview:
		return "已不在待审核状态"
	case j.ReviewedBy != "" || j.ReviewedAt != "" || j.PublishAfterCheck != "" || j.PublishIntentAt != "" || j.AutoApprovedAt != "":
		return "已有审核决定"
	}
	return ""
}

// 第一次进审核的时刻不会因重排或改稿重置。只有缺值才回退到建单时间。
func (j publishJob) reviewDeadline() time.Time {
	if j.reviewCloseBlocked() != "" {
		return time.Time{}
	}
	entered := j.ReviewEnteredAt
	if entered == "" {
		entered = j.CreatedAt
	}
	at, err := time.Parse(time.RFC3339, entered)
	if err != nil || at.IsZero() {
		return time.Time{}
	}
	return at.Add(reprintReviewTimeout)
}

func (j publishJob) reviewExpired(now time.Time) bool {
	at := j.reviewDeadline()
	return !at.IsZero() && !at.After(now)
}

type staleReviewRequest struct {
	Site        string  `json:"site"`
	JobIDs      []int64 `json:"job_ids"`
	FlashJobIDs []int64 `json:"flash_job_ids"`
	DryRun      *bool   `json:"dry_run"`
	Expected    struct {
		Reprint *int `json:"reprint"`
		Flash   *int `json:"flash"`
	} `json:"expected"`
}

type staleReviewIDs struct {
	Count int     `json:"count"`
	IDs   []int64 `json:"ids"`
}

func (s *staleReviewIDs) add(id int64) {
	s.IDs = append(s.IDs, id)
	s.Count = len(s.IDs)
}

type staleReviewList struct {
	staleReviewIDs
	MissingCallback staleReviewIDs `json:"missing_callback"`
	GoneCallback    staleReviewIDs `json:"gone_callback"`
}

func (s *staleReviewList) addJob(id int64, cb statuscallback.Record) {
	s.add(id)
	switch {
	case strings.TrimSpace(cb.URL) == "":
		s.MissingCallback.add(id)
	case cb.State == statuscallback.Gone:
		s.GoneCallback.add(id)
	}
}

// 两本任务库各自编号，排队时连同来源和各自的审核版本一起记，不留正文。
type staleReviewTask struct {
	line           string
	id             int64
	reprintVersion string
	flashVersion   int
}

func (j publishJob) reviewCloseTask() staleReviewTask {
	return staleReviewTask{line: opsReprint, id: j.ID, reprintVersion: publishReviewCardVersion(j)}
}

func (j flashJob) reviewCloseTask() staleReviewTask {
	return staleReviewTask{line: opsFlash, id: j.ID, flashVersion: j.Version}
}

type staleReviewSkip struct {
	ID     int64  `json:"id"`
	Reason string `json:"reason"`
	Line   string `json:"line,omitempty"`
}

type staleReviewPlan struct {
	Reprint staleReviewList   `json:"reprint"`
	Flash   staleReviewList   `json:"flash,omitzero"`
	Skipped []staleReviewSkip `json:"skipped"`
	tasks   []staleReviewTask
}

func (p *publishPipeline) staleReviewPlan(ids, flashIDs []int64) (staleReviewPlan, error) {
	empty := staleReviewIDs{IDs: []int64{}}
	list := staleReviewList{staleReviewIDs: empty, MissingCallback: empty, GoneCallback: empty}
	plan := staleReviewPlan{Reprint: list, Skipped: []staleReviewSkip{}}
	// 混合请求先锁文章库，取完快讯快照再放锁。两边条数来自同一时刻，演练不触发迁移。
	if len(ids) > 0 {
		p.store.Mu.Lock()
		defer p.store.Mu.Unlock()
		doc, err := p.store.SnapshotLocked()
		if err != nil {
			return plan, err
		}
		line := "" // 只传文章任务号时沿用原来的跳过项格式。
		if len(flashIDs) > 0 {
			line = opsReprint
		}
		addStaleReviewJobs(&plan, line, ids, doc.Jobs, p.store.Line)
	}
	if len(flashIDs) > 0 {
		doc, err := p.flash.store.Snapshot()
		if err != nil {
			return plan, err
		}
		plan.Flash = list
		addStaleReviewJobs(&plan, opsFlash, flashIDs, doc.Jobs, p.flash.store.Line)
	}
	return plan, nil
}

type staleReviewJob interface {
	reviewCloseBlocked() string
	reviewCloseTask() staleReviewTask
}

func addStaleReviewJobs[J staleReviewJob](plan *staleReviewPlan, line string, ids []int64, jobs []J, spec jobline.Spec[J]) {
	list, missing := &plan.Reprint, "未找到文章任务"
	if line == opsFlash {
		list, missing = &plan.Flash, "未找到快讯任务"
	}
	byID := make(map[int64]*J, len(jobs))
	for i := range jobs {
		byID[spec.ID(jobs[i])] = &jobs[i]
	}
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		j := byID[id]
		var why string
		switch {
		case id <= 0:
			why = "任务号必须是正整数"
		case seen[id]:
			why = "任务号重复"
		case j == nil:
			why = missing
		default:
			why = (*j).reviewCloseBlocked()
		}
		seen[id] = true
		if why != "" {
			plan.Skipped = append(plan.Skipped, staleReviewSkip{id, why, line})
			continue
		}
		list.addJob(id, *spec.Callback(j))
		plan.tasks = append(plan.tasks, (*j).reviewCloseTask())
	}
}

type staleReviewCounts struct {
	Total   int `json:"total"`
	Closed  int `json:"closed"`
	Skipped int `json:"skipped"`
	Failed  int `json:"failed"`
}

type staleReviewFailure struct {
	ID    int64  `json:"id"`
	Error string `json:"error"`
	Line  string `json:"line,omitempty"`
}

type staleReviewProgress struct {
	State          string               `json:"state"`
	StartedAt      string               `json:"started_at,omitempty"`
	FinishedAt     string               `json:"finished_at,omitempty"`
	Reprint        staleReviewCounts    `json:"reprint"`
	ClosedIDs      []int64              `json:"closed_ids,omitempty"`
	Flash          staleReviewCounts    `json:"flash,omitzero"`
	FlashClosedIDs []int64              `json:"flash_closed_ids,omitempty"`
	Skipped        []staleReviewSkip    `json:"skipped"`
	Errors         []staleReviewFailure `json:"errors,omitempty"`
}

// 自动关与按号关串行。GET 只看管理员发起的这一批，重启后以任务库为准。
type staleReviewCleanup struct {
	runMu    sync.Mutex
	mu       sync.Mutex
	progress staleReviewProgress
	expiry   reviewExpiry
}

func (c *staleReviewCleanup) snapshot() staleReviewProgress {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.progress
	if out.State == "" {
		out.State = "idle"
	}
	out.ClosedIDs = slices.Clone(out.ClosedIDs)
	out.FlashClosedIDs = slices.Clone(out.FlashClosedIDs)
	out.Skipped = slices.Clone(out.Skipped)
	out.Errors = slices.Clone(out.Errors)
	return out
}

func registerStaleReviewRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	const path = "/api/publish/ops/close-stale-reviews"
	// 只放超级管理员：普通管理员和服务令牌都不能执行或查看清理。
	mux.HandleFunc("GET "+path, noStoreHandler(withSuperAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, p.staleReviews.snapshot())
	})))
	mux.HandleFunc("POST "+path, noStoreHandler(withSuperAdmin(auth, p.startStaleReviews)))
}

func (p *publishPipeline) startStaleReviews(w http.ResponseWriter, r *http.Request) {
	if !requireDeploymentWritesActive(w) {
		return
	}
	var req staleReviewRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.DryRun == nil || len(req.JobIDs)+len(req.FlashJobIDs) == 0 {
		writeError(w, http.StatusBadRequest, "请写明 site 和布尔值 dry_run，job_ids 和 flash_job_ids 至少一个非空")
		return
	}
	if req.Site != foodTalksMain.name {
		writeError(w, http.StatusBadRequest, "只允许关闭正式站自动转载和快讯审核卡")
		return
	}
	if len(req.JobIDs) > 0 && p.store == nil {
		writeError(w, http.StatusServiceUnavailable, "文章任务库不可用")
		return
	}
	if len(req.FlashJobIDs) > 0 && (p.flash == nil || p.flash.store == nil) {
		writeError(w, http.StatusServiceUnavailable, "快讯任务库不可用")
		return
	}
	c := &p.staleReviews
	if !*req.DryRun {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.progress.State == "running" {
			writeError(w, http.StatusConflict, "已有一次清理在跑")
			return
		}
	}
	plan, err := p.staleReviewPlan(req.JobIDs, req.FlashJobIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if *req.DryRun {
		writeJSON(w, http.StatusOK, plan)
		return
	}
	if !plan.Reprint.confirmed(req.JobIDs, req.Expected.Reprint) || !plan.Flash.confirmed(req.FlashJobIDs, req.Expected.Flash) {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "请核对最新条数后再执行", "actual": plan})
		return
	}
	c.progress = staleReviewProgress{
		State: "running", StartedAt: pipelineNow(p).Format(time.RFC3339),
		Reprint: staleReviewCounts{Total: len(req.JobIDs), Skipped: len(req.JobIDs) - plan.Reprint.Count},
		Flash:   staleReviewCounts{Total: len(req.FlashJobIDs), Skipped: len(req.FlashJobIDs) - plan.Flash.Count},
		Skipped: plan.Skipped,
	}
	go p.closeStaleReviews(context.Background(), plan.tasks, false)
	writeJSON(w, http.StatusAccepted, c.progress)
}

// 只省略未提交任务号的那条线。提交了但全部跳过时，也要明确确认 0 张。
func (s staleReviewList) confirmed(ids []int64, expected *int) bool {
	if expected == nil {
		return len(ids) == 0
	}
	return *expected == s.Count
}

func (s *staleReviewProgress) record(task staleReviewTask, why string, err error) {
	counts, closed := &s.Reprint, &s.ClosedIDs
	line := task.line
	if line == opsFlash {
		counts, closed = &s.Flash, &s.FlashClosedIDs
	} else if s.Flash.Total == 0 {
		line = "" // 只交文章任务号时保持原有回包。
	}
	switch {
	case err != nil:
		counts.Failed++
		s.Errors = append(s.Errors, staleReviewFailure{task.id, err.Error(), line})
	case why != "":
		counts.Skipped++
		s.Skipped = append(s.Skipped, staleReviewSkip{task.id, why, line})
	default:
		counts.Closed++
		*closed = append(*closed, task.id)
	}
}

func (p *publishPipeline) closeStaleReviews(ctx context.Context, tasks []staleReviewTask, timedOut bool) error {
	c := &p.staleReviews
	c.runMu.Lock()
	defer c.runMu.Unlock()
	state := "done"
	var firstErr error
	closed := 0
	for i, task := range tasks {
		if (i > 0 && !sleepCtx(ctx, time.Second/2)) || ctx.Err() != nil || publishWorkersPaused() {
			state = "paused"
			break
		}
		why, err := p.closeStaleReview(task, timedOut)
		if err != nil && firstErr == nil {
			firstErr = fmt.Errorf("任务 %d 关卡失败：%w", task.id, err)
		}
		if err == nil && why == "" {
			closed++
		}
		if timedOut {
			continue
		}
		c.mu.Lock()
		c.progress.record(task, why, err)
		c.mu.Unlock()
	}
	if timedOut {
		if closed > 0 {
			log.Printf("publish: 正式站自动转载超时关闭 %d 张审核卡", closed)
		}
	} else {
		c.mu.Lock()
		c.progress.State = state
		c.progress.FinishedAt = pipelineNow(p).Format(time.RFC3339)
		c.mu.Unlock()
	}
	return firstErr
}

// 和人点不发共用写锁。写入前重读同一版，避免排队时覆盖编辑决定。
func (p *publishPipeline) closeStaleReview(task staleReviewTask, timedOut bool) (string, error) {
	if task.line == opsFlash {
		if timedOut {
			return "快讯不自动关闭", nil
		}
		return p.flash.closeStaleReview(task)
	}
	var why string
	_, changed, err := p.store.UpdateIf(task.id, func(j publishJob) bool {
		why = reviewWriteBlocked(j, task)
		if why == "" && timedOut && !j.reviewExpired(pipelineNow(p)) {
			why = "未到关闭时间或时间无法核实"
		}
		return why == ""
	}, func(j *publishJob) {
		reason := staleReviewReason
		if timedOut {
			reason = timedOutReviewReason()
		}
		j.rejectReview(publishStaleCleanupActor, pipelineNow(p).Format(time.RFC3339), reason, "")
	})
	if changed {
		p.dispatchPublishNotification(task.id)
	}
	return why, err
}

func reviewWriteBlocked(j staleReviewJob, task staleReviewTask) string {
	if why := j.reviewCloseBlocked(); why != "" {
		return why
	}
	if publishWorkersPaused() {
		return "部署期间暂停写入"
	}
	if j.reviewCloseTask() != task {
		return "审核版本已变更"
	}
	return ""
}

func (p *flashPipeline) closeStaleReview(task staleReviewTask) (string, error) {
	var why string
	j, changed, err := p.store.UpdateIf(task.id, func(j flashJob) bool {
		why = reviewWriteBlocked(j, task)
		return why == ""
	}, func(j *flashJob) {
		j.rejectReview(publishStaleCleanupActor, p.now().UTC().Format(time.RFC3339), staleReviewReason)
	})
	if changed {
		if j.CardMessageID == "" || p.Busy(j.ID) {
			p.Kick(j.ID) // 原卡还在送，等它记下消息号再改，避免旧样子盖回来。
		} else if j.pendingCleanupCard() {
			p.refreshCard(j)
		}
	}
	return why, err
}
