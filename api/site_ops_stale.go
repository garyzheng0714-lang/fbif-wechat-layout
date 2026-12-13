package main

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// 2026-12-13 北京时间 18:04 开了自动发布。即使把日期填错，也不能关掉之后留给人看的稿子。
var staleReviewCutoff = time.Date(2026, 12, 13, 18, 4, 0, 0, beijing)

type staleReviewRequest struct {
	Site     string    `json:"site"`
	Before   time.Time `json:"before"`
	DryRun   *bool     `json:"dry_run"`
	Expected struct {
		Flash   *int `json:"flash"`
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

func (s *staleReviewList) addJob(id int64, cb publishStatusCallback) {
	s.add(id)
	switch {
	case strings.TrimSpace(cb.URL) == "":
		s.MissingCallback.add(id)
	case cb.State == publishStatusCallbackGone:
		s.GoneCallback.add(id)
	}
}

// 只把编号和审核版本留在队列里，不让几百篇正文一直占着内存。
type staleReviewTask struct {
	line           string
	id             int64
	flashVersion   int
	reprintVersion string
}

type staleReviewPlan struct {
	Flash   staleReviewList `json:"flash"`
	Reprint staleReviewList `json:"reprint"`
	tasks   []staleReviewTask
}

func enteredBefore(entered, created string, before time.Time) bool {
	if entered == "" {
		entered = created
	}
	at, err := time.Parse(time.RFC3339, entered)
	return err == nil && !at.IsZero() && at.Before(before)
}

func (j flashJob) staleReview(before time.Time) bool {
	return j.target() == foodTalksSiteTest && j.Stage == flashStageAwaitingReview &&
		enteredBefore(j.ReviewEnteredAt, j.CreatedAt, before)
}

func (j publishJob) staleReview(before time.Time) bool {
	return publishJobIsAutoReprint(j) && j.FoodTalksSite == foodTalksSiteTest &&
		(j.StagingTarget == "" || j.StagingTarget == foodTalksSiteTest) && j.Stage == publishStageAwaitingReview &&
		enteredBefore(j.ReviewEnteredAt, j.CreatedAt, before)
}

func (p *publishPipeline) staleReviewPlan(before time.Time) (staleReviewPlan, error) {
	empty := staleReviewIDs{IDs: []int64{}}
	list := staleReviewList{staleReviewIDs: empty, MissingCallback: empty, GoneCallback: empty}
	plan := staleReviewPlan{Flash: list, Reprint: list}
	// 先读较大的文章库，读完快讯库再放锁。两边条数来自同一时刻，读完就能继续人审。
	p.store.mu.Lock()
	articles, err := p.store.readLocked()
	if err != nil {
		p.store.mu.Unlock()
		return plan, err
	}
	flashes, err := p.flash.store.list()
	p.store.mu.Unlock()
	if err != nil {
		return plan, err
	}
	for _, j := range flashes {
		if j.staleReview(before) {
			plan.Flash.addJob(j.ID, j.StatusCallback)
			plan.tasks = append(plan.tasks, staleReviewTask{line: opsFlash, id: j.ID, flashVersion: j.Version})
		}
	}
	for _, j := range articles.Jobs {
		if j.staleReview(before) {
			plan.Reprint.addJob(j.ID, j.StatusCallback)
			plan.tasks = append(plan.tasks, staleReviewTask{line: opsReprint, id: j.ID, reprintVersion: publishReviewCardVersion(j)})
		}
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
	Line  string `json:"line"`
	ID    int64  `json:"id"`
	Error string `json:"error"`
}

type staleReviewProgress struct {
	State      string               `json:"state"`
	Before     string               `json:"before,omitempty"`
	StartedAt  string               `json:"started_at,omitempty"`
	FinishedAt string               `json:"finished_at,omitempty"`
	Flash      staleReviewCounts    `json:"flash"`
	Reprint    staleReviewCounts    `json:"reprint"`
	Errors     []staleReviewFailure `json:"errors,omitempty"`
}

// 任务库只有一个写进程。进度只记本次运行，重启后重新空跑，以两本任务库里的实际状态为准。
type staleReviewCleanup struct {
	mu       sync.Mutex
	progress staleReviewProgress
}

func (c *staleReviewCleanup) snapshot() staleReviewProgress {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.progress
	if out.State == "" {
		out.State = "idle"
	}
	out.Errors = slices.Clone(out.Errors)
	return out
}

func registerStaleReviewRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	const path = "/api/publish/ops/close-stale-reviews"
	// 不用 requirePublishAdmin，普通管理员和服务令牌都不能执行或查看清理。
	superAdmin := func(handler http.HandlerFunc) http.HandlerFunc {
		return noStoreHandler(func(w http.ResponseWriter, r *http.Request) {
			if auth == nil {
				writeRuleAdminAccessError(w, errAuthenticationRequired)
				return
			}
			if _, err := auth.requireSuperAdmin(r); err != nil {
				writeRuleAdminAccessError(w, err)
				return
			}
			handler(w, r)
		})
	}
	mux.HandleFunc("GET "+path, superAdmin(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, p.staleReviews.snapshot())
	}))
	mux.HandleFunc("POST "+path, superAdmin(p.startStaleReviews))
}

func (p *publishPipeline) startStaleReviews(w http.ResponseWriter, r *http.Request) {
	if !requireDeploymentWritesActive(w) {
		return
	}
	var req staleReviewRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || req.DryRun == nil {
		writeError(w, http.StatusBadRequest, "请提交一份 JSON，写明 site、before 和布尔值 dry_run")
		return
	}
	if req.Site != foodTalksSiteTest {
		writeError(w, http.StatusBadRequest, "只允许清理测试站旧卡")
		return
	}
	if req.Before.IsZero() || req.Before.After(pipelineNow(p)) || req.Before.After(staleReviewCutoff) {
		writeError(w, http.StatusBadRequest, "before 必填，不能晚于当前时间或测试站开启自动发布的时间")
		return
	}
	if p.flash == nil || p.flash.store == nil || p.store == nil {
		writeError(w, http.StatusServiceUnavailable, "快讯和转载任务库必须都可用")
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
	plan, err := p.staleReviewPlan(req.Before)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if *req.DryRun {
		writeJSON(w, http.StatusOK, plan)
		return
	}
	expected := req.Expected
	if expected.Flash == nil || expected.Reprint == nil || *expected.Flash != plan.Flash.Count || *expected.Reprint != plan.Reprint.Count {
		writeJSON(w, http.StatusConflict, map[string]any{"error": "请核对最新条数后再执行", "actual": plan})
		return
	}
	start := staleReviewProgress{
		State: "running", Before: req.Before.UTC().Format(time.RFC3339Nano), StartedAt: pipelineNow(p).Format(time.RFC3339),
		Flash: staleReviewCounts{Total: plan.Flash.Count}, Reprint: staleReviewCounts{Total: plan.Reprint.Count},
	}
	c.progress = start
	go p.closeStaleReviews(req.Before, plan.tasks)
	writeJSON(w, http.StatusAccepted, start)
}

func (p *publishPipeline) closeStaleReviews(before time.Time, tasks []staleReviewTask) {
	c := &p.staleReviews
	state := "done"
	for i, task := range tasks {
		if i > 0 {
			time.Sleep(time.Second / 2) // 上一条处理完再等半秒，慢请求返回后也不补赶。
		}
		if publishWorkersPaused() {
			state = "paused"
			break
		}
		closed, err := p.closeStaleReview(task, before)
		c.mu.Lock()
		counts := &c.progress.Flash
		if task.line == opsReprint {
			counts = &c.progress.Reprint
		}
		switch {
		case err != nil:
			counts.Failed++
			c.progress.Errors = append(c.progress.Errors, staleReviewFailure{task.line, task.id, err.Error()})
		case closed:
			counts.Closed++
		default:
			counts.Skipped++
		}
		c.mu.Unlock()
	}
	c.mu.Lock()
	c.progress.State = state
	c.progress.FinishedAt = pipelineNow(p).Format(time.RFC3339)
	c.mu.Unlock()
}

// 和人点不发共用写锁。只关仍在等同一版的稿，不拿排队前的快照覆盖人。
func (p *publishPipeline) closeStaleReview(task staleReviewTask, before time.Time) (bool, error) {
	if task.line == opsFlash {
		j, changed, err := p.flash.rejectIf(task.id, task.flashVersion, publishStaleCleanupActor, "", before)
		if changed {
			if p.flash.busy(j.ID) {
				p.flash.kick(j.ID) // 等正在送的旧卡送完再改，不让旧样子盖回去。
			} else if j.pendingCleanupCard() {
				p.flash.refreshCard(j)
			}
		}
		return changed, err
	}
	if task.line != opsReprint {
		return false, nil
	}
	at := pipelineNow(p).Format(time.RFC3339)
	_, changed, err := p.rejectIf(task.id, task.reprintVersion, publishStaleCleanupActor, at, "", before)
	if changed {
		p.dispatchPublishNotification(task.id)
	}
	return changed, err
}
