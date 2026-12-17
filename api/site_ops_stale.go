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

	"fbif-wechat-layout/api/internal/statuscallback"
)

const reprintReviewTimeout = 30 * time.Hour

// 按号和到期关卡只读文章库。任务号在不同库里可能相同。
func (j publishJob) reviewCloseBlocked() string {
	switch {
	case !reprintOpsLine.owns(j):
		return "不是自动转载"
	case j.FoodTalksSite != foodTalksSiteTest || !j.draftOnTestSite():
		return "不属于测试站"
	case j.Stage != publishStageAwaitingReview:
		return "已不在待审核状态"
	case j.ReviewedBy != "" || j.ReviewedAt != "" || j.ReviewAction != "":
		return "已有审核决定"
	case j.TrailerRepairState != "":
		return "排版修复尚未完成"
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
	Site     string  `json:"site"`
	JobIDs   []int64 `json:"job_ids"`
	DryRun   *bool   `json:"dry_run"`
	Expected struct {
		Reprint *int `json:"reprint"`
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

// 排队只记任务号和卡片版本，不留整篇正文。
type staleReviewTask struct {
	id      int64
	version string
}

type staleReviewSkip struct {
	ID     int64  `json:"id"`
	Reason string `json:"reason"`
}

type staleReviewPlan struct {
	Reprint staleReviewList   `json:"reprint"`
	Skipped []staleReviewSkip `json:"skipped"`
	tasks   []staleReviewTask
}

func (p *publishPipeline) staleReviewPlan(ids []int64) (staleReviewPlan, error) {
	empty := staleReviewIDs{IDs: []int64{}}
	plan := staleReviewPlan{
		Reprint: staleReviewList{staleReviewIDs: empty, MissingCallback: empty, GoneCallback: empty},
		Skipped: []staleReviewSkip{},
	}
	doc, err := p.store.Snapshot()
	if err != nil {
		return plan, err
	}
	jobs := doc.Jobs
	byID := make(map[int64]*publishJob, len(jobs))
	for i := range jobs {
		byID[jobs[i].ID] = &jobs[i]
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
			why = "未找到文章任务"
		default:
			why = j.reviewCloseBlocked()
		}
		seen[id] = true
		if why != "" {
			plan.Skipped = append(plan.Skipped, staleReviewSkip{id, why})
			continue
		}
		plan.Reprint.addJob(id, j.StatusCallback)
		plan.tasks = append(plan.tasks, staleReviewTask{id, publishReviewCardVersion(*j)})
	}
	return plan, nil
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
}

type staleReviewProgress struct {
	State      string               `json:"state"`
	StartedAt  string               `json:"started_at,omitempty"`
	FinishedAt string               `json:"finished_at,omitempty"`
	Reprint    staleReviewCounts    `json:"reprint"`
	ClosedIDs  []int64              `json:"closed_ids,omitempty"`
	Skipped    []staleReviewSkip    `json:"skipped"`
	Errors     []staleReviewFailure `json:"errors,omitempty"`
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
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.DryRun == nil || len(req.JobIDs) == 0 {
		writeError(w, http.StatusBadRequest, "请提交一份 JSON，写明 site、非空的 job_ids 和布尔值 dry_run")
		return
	}
	if req.Site != foodTalksSiteTest {
		writeError(w, http.StatusBadRequest, "只允许关闭测试站自动转载审核卡")
		return
	}
	if p.store == nil {
		writeError(w, http.StatusServiceUnavailable, "文章任务库不可用")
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
	plan, err := p.staleReviewPlan(req.JobIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if *req.DryRun {
		writeJSON(w, http.StatusOK, plan)
		return
	}
	if req.Expected.Reprint == nil || *req.Expected.Reprint != plan.Reprint.Count {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "请核对最新条数后再执行", "actual": plan})
		return
	}
	c.progress = staleReviewProgress{
		State: "running", StartedAt: pipelineNow(p).Format(time.RFC3339),
		Reprint: staleReviewCounts{Total: len(req.JobIDs), Skipped: len(plan.Skipped)}, Skipped: plan.Skipped,
	}
	go p.closeStaleReviews(context.Background(), plan.tasks, false)
	writeJSON(w, http.StatusAccepted, c.progress)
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
		switch {
		case err != nil:
			c.progress.Reprint.Failed++
			c.progress.Errors = append(c.progress.Errors, staleReviewFailure{task.id, err.Error()})
		case why != "":
			c.progress.Reprint.Skipped++
			c.progress.Skipped = append(c.progress.Skipped, staleReviewSkip{task.id, why})
		default:
			c.progress.Reprint.Closed++
			c.progress.ClosedIDs = append(c.progress.ClosedIDs, task.id)
		}
		c.mu.Unlock()
	}
	if timedOut {
		if closed > 0 {
			log.Printf("publish: 测试站自动转载超时关闭 %d 张审核卡", closed)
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
	var why string
	_, changed, err := p.store.UpdateIf(task.id, func(j publishJob) bool {
		why = j.reviewCloseBlocked()
		if why != "" {
			return false
		}
		switch {
		case publishWorkersPaused():
			why = "部署期间暂停写入"
		case task.version != publishReviewCardVersion(j):
			why = "审核版本已变更"
		case timedOut && !j.reviewExpired(pipelineNow(p)):
			why = "未到关闭时间或时间无法核实"
		}
		return why == ""
	}, func(j *publishJob) {
		reason := "编辑部统一清理，系统已关闭"
		if timedOut {
			reason = fmt.Sprintf("满 %d 小时无人处理，系统已关闭", reprintReviewTimeout/time.Hour)
		}
		j.rejectReview(publishStaleCleanupActor, pipelineNow(p).Format(time.RFC3339), reason, "")
	})
	if changed {
		p.dispatchPublishNotification(task.id)
	}
	return why, err
}
