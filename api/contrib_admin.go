package main

// contrib_admin.go — 客户投稿管理后台的本线接口（2026-12-22 用户授权挂在本线投稿端口，由投稿站代理转发）：
//   - 鉴权双重校验：本线 X-Contrib-Token + 投稿站从 FBIF 登录中心验完透传的 X-FBIF-Admin-User（必须 company_code == FJY632B9P3E）
//   - 两线物理隔离：测试线 9011 只读写 contrib-jobs.json，正式线 9012 只读写 contrib-prod-jobs.json
//   - 审批与退回同步刷新飞书群审核卡片；给客户实时发反馈走 statuscallback 自动推回投稿站

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"

	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const contribAdminUserHeader = "X-FBIF-Admin-User"

func parseContribAdminCaller(r *http.Request) (contribAdminCaller, bool) {
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(r.Header.Get(contribAdminUserHeader)))
	if err != nil || len(raw) == 0 {
		return contribAdminCaller{}, false
	}
	var caller contribAdminCaller
	if json.Unmarshal(raw, &caller) != nil {
		return contribAdminCaller{}, false
	}
	caller.ID = strings.TrimSpace(caller.ID)
	caller.Name = strings.TrimSpace(caller.Name)
	caller.CompanyCode = strings.TrimSpace(caller.CompanyCode)
	if caller.ID == "" || caller.CompanyCode != contribAdminCompanyCode {
		return contribAdminCaller{}, false
	}
	return caller, true
}

func (cp *contribPipeline) adminService() *contribAdminService {
	if cp.admin != nil {
		return cp.admin
	}
	return &contribAdminService{now: cp.now}
}

type contribAdminCtx struct {
	staff  contribAdminStaff
	access contribAdminAccess
	extras []string
}

type contribAdminRouter struct {
	cp *contribPipeline
}

func registerContribAdminRoutes(mux *http.ServeMux, cp *contribPipeline, auth func(http.HandlerFunc) http.HandlerFunc) {
	h := &contribAdminRouter{cp: cp}
	withAdmin := func(next func(http.ResponseWriter, *http.Request, contribAdminCtx)) http.HandlerFunc {
		return auth(func(w http.ResponseWriter, r *http.Request) {
			caller, ok := parseContribAdminCaller(r)
			if !ok {
				contribError(w, http.StatusForbidden, "internal_only", "仅限公司内部飞书账号访问")
				return
			}
			staff, access, extras := cp.adminService().resolveCaller(caller)
			next(w, r, contribAdminCtx{staff: staff, access: access, extras: extras})
		})
	}

	mux.HandleFunc("GET /api/contrib/v1/admin/me", withAdmin(h.handleMe))
	mux.HandleFunc("GET /api/contrib/v1/admin/access", withAdmin(h.handleGetAccess))
	mux.HandleFunc("PUT /api/contrib/v1/admin/access", withAdmin(h.handlePutAccess))
	mux.HandleFunc("GET /api/contrib/v1/admin/submissions", withAdmin(h.handleListSubmissions))
	mux.HandleFunc("GET /api/contrib/v1/admin/submissions/{draftId}/final", withAdmin(h.handleGetFinal))
	mux.HandleFunc("GET /api/contrib/v1/admin/submissions/{draftId}/edit", withAdmin(h.handleFlashEdit))
	mux.HandleFunc("POST /api/contrib/v1/admin/submissions/{draftId}/edit", withAdmin(h.handleFlashEdit))
	mux.HandleFunc("POST /api/contrib/v1/admin/submissions/{draftId}/decide", withAdmin(h.handleDecide))
	mux.HandleFunc("POST /api/contrib/v1/admin/submissions/{draftId}/retry", withAdmin(h.handleRetry))
	mux.HandleFunc("POST /api/contrib/v1/admin/submissions/{draftId}/comments", withAdmin(h.handleAddComment))
}

// handleMe 纯内存返回当前操作人身份与权限（绝不查询 HR 组织架构），保证打开审稿首页零外部依赖、零额外延迟。
func (h *contribAdminRouter) handleMe(w http.ResponseWriter, _ *http.Request, ac contribAdminCtx) {
	writeJSON(w, http.StatusOK, map[string]any{
		"staff":  ac.staff,
		"access": ac.access,
		"line":   h.cp.line.name,
	})
}

// handleGetAccess 仅权限管理页调用：按需读取同机 HR 独立只读组织端口的实时在职名录和特批名单。
func (h *contribAdminRouter) handleGetAccess(w http.ResponseWriter, r *http.Request, ac contribAdminCtx) {
	if !ac.access.CanViewAccess {
		contribError(w, http.StatusForbidden, "forbidden", "仅可审批人员可查看权限名单")
		return
	}
	dir, degraded, err := h.cp.adminService().directorySnapshot(r.Context())
	if dir == nil {
		dir = []contribAdminStaff{}
	}
	resp := map[string]any{
		"extraAdminIds":     ac.extras,
		"directory":         dir,
		"directoryDegraded": degraded,
	}
	if err != nil {
		resp["directoryWarning"] = "组织架构服务暂时不可用，当前无法加载成员列表，请稍后重试"
	} else if degraded {
		resp["directoryWarning"] = "组织架构服务暂时不可用，当前展示最近一次缓存名录，暂不可保存修改"
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *contribAdminRouter) handlePutAccess(w http.ResponseWriter, r *http.Request, ac contribAdminCtx) {
	if !ac.access.CanManageAccess {
		contribError(w, http.StatusForbidden, "forbidden", "仅超级管理员可修改审批权限")
		return
	}
	if publishWorkersPaused() {
		contribError(w, http.StatusServiceUnavailable, "paused", "排版工具正在部署，稍后再试")
		return
	}
	var req struct {
		ExtraAdminIDs *[]string `json:"extraAdminIds"`
	}
	if !contribDecode(w, r, &req) {
		return
	}
	if req.ExtraAdminIDs == nil {
		contribError(w, http.StatusBadRequest, "bad_request", "必须提供 extraAdminIds 人员数组")
		return
	}
	saved, dir, err := h.cp.adminService().setExtraAdminIDs(r.Context(), *req.ExtraAdminIDs, ac.staff.ID)
	if err != nil {
		switch {
		case errors.Is(err, errContribOrgUnavailable):
			contribError(w, http.StatusServiceUnavailable, "org_unavailable", "组织架构服务暂时不可用，未修改特批名单，请稍后重试")
		case errors.Is(err, errContribInvalidMember):
			contribError(w, http.StatusBadRequest, "invalid_member", err.Error())
		default:
			contribError(w, http.StatusInternalServerError, "internal", err.Error())
		}
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"extraAdminIds": saved,
		"directory":     dir,
	})
}

// item 交给页面的一篇稿，并记下这个人看到的是哪一次失败，重跑时要核对（retryAs）。
func (h *contribAdminRouter) item(ac contribAdminCtx, j contribJob) contribAdminSubmissionDTO {
	h.cp.showFailure(ac.staff.ID, j)
	return toContribAdminSubmission(j)
}

func (h *contribAdminRouter) handleListSubmissions(w http.ResponseWriter, _ *http.Request, ac contribAdminCtx) {
	jobs, err := h.cp.store.all()
	if err != nil {
		contribError(w, http.StatusInternalServerError, "internal", "")
		return
	}
	items := make([]contribAdminSubmissionDTO, 0, len(jobs))
	for _, j := range jobs {
		items = append(items, h.item(ac, j))
	}
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].ReceivedAt > items[j].ReceivedAt
	})
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *contribAdminRouter) handleGetFinal(w http.ResponseWriter, r *http.Request, _ contribAdminCtx) {
	job, ok := contribLookup(w, h.cp, r.PathValue("draftId"))
	if !ok {
		return
	}
	if job.FinalHash == "" {
		contribError(w, http.StatusConflict, "not_ready", "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"html":    job.HTML,
		"version": job.Version,
		"hash":    job.FinalHash,
	})
}

func (h *contribAdminRouter) handleDecide(w http.ResponseWriter, r *http.Request, ac contribAdminCtx) {
	if !ac.access.CanReview {
		contribError(w, http.StatusForbidden, "forbidden", "你没有投稿审批权限")
		return
	}
	if publishWorkersPaused() {
		contribError(w, http.StatusServiceUnavailable, "paused", "排版工具正在部署，稍后再试")
		return
	}
	job, ok := contribLookup(w, h.cp, r.PathValue("draftId"))
	if !ok {
		return
	}
	var req struct {
		Action    string `json:"action"`
		Version   int    `json:"version"`
		CardBatch int    `json:"cardBatch"`
		Reason    string `json:"reason"`
	}
	if !contribDecode(w, r, &req) {
		return
	}
	var (
		updated contribJob
		err     error
	)
	switch req.Action {
	case "approve":
		updated, err = h.cp.approveWithName(job.ID, req.Version, req.CardBatch, ac.staff.ID, ac.staff.Name)
	case "return":
		reason := strings.TrimSpace(req.Reason)
		if reason == "" {
			reason = summarizeContribCustomerFeedbacks(job)
		}
		if reason == "" {
			contribError(w, http.StatusBadRequest, "reason_required", "退回修改需填写原因或先给客户发修改反馈")
			return
		}
		updated, err = h.cp.returnForRevisionWithName(job.ID, req.Version, req.CardBatch, reason, ac.staff.ID, ac.staff.Name)
	default:
		contribError(w, http.StatusBadRequest, "bad_request", "不支持的审批动作")
		return
	}
	if err != nil {
		contribError(w, http.StatusConflict, "stale_card", err.Error())
		return
	}
	h.cp.refreshCard(updated)
	writeJSON(w, http.StatusOK, map[string]any{"item": h.item(ac, updated)})
}

func (h *contribAdminRouter) handleRetry(w http.ResponseWriter, r *http.Request, ac contribAdminCtx) {
	if !ac.access.CanReview {
		contribError(w, http.StatusForbidden, "forbidden", "你没有投稿审批权限")
		return
	}
	if publishWorkersPaused() {
		contribError(w, http.StatusServiceUnavailable, "paused", "排版工具正在部署，稍后再试")
		return
	}
	job, ok := contribLookup(w, h.cp, r.PathValue("draftId"))
	if !ok {
		return
	}
	updated, err := h.cp.retryAs(ac.staff.ID, job.ID)
	if err != nil {
		contribError(w, http.StatusConflict, "bad_state", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": h.item(ac, updated)})
}

func (h *contribAdminRouter) handleAddComment(w http.ResponseWriter, r *http.Request, ac contribAdminCtx) {
	job, ok := contribLookup(w, h.cp, r.PathValue("draftId"))
	if !ok {
		return
	}
	var req struct {
		Visibility string `json:"visibility"`
		Body       string `json:"body"`
	}
	if !contribDecode(w, r, &req) {
		return
	}
	visibility := strings.TrimSpace(req.Visibility)
	if visibility == "" {
		visibility = "internal"
	}
	if visibility != "internal" && visibility != "customer" {
		contribError(w, http.StatusBadRequest, "bad_request", "visibility 只支持 internal 或 customer")
		return
	}
	body := plaintext.TruncateRunes(strings.TrimSpace(req.Body), 1000)
	if body == "" {
		contribError(w, http.StatusBadRequest, "comment_required", "反馈内容不能为空")
		return
	}
	if visibility == "customer" {
		if !ac.access.CanReview {
			contribError(w, http.StatusForbidden, "forbidden", "仅审批人可向客户发送修改反馈")
			return
		}
		if publishWorkersPaused() {
			contribError(w, http.StatusServiceUnavailable, "paused", "排版工具正在部署，稍后再试")
			return
		}
		if job.Stage != contribStageAwaitingReview && job.Stage != contribStageReturned && job.Stage != contribStageReceived && job.Stage != contribStageStaging {
			contribError(w, http.StatusConflict, "bad_state", "当前稿件状态不支持给客户发反馈")
			return
		}
	}
	prefix := "cmt_"
	if visibility == "customer" {
		prefix = "fb_"
	}
	cmt := contribComment{
		ID:         newContribCommentID(prefix),
		AuthorID:   ac.staff.ID,
		Author:     ac.staff.Name,
		Department: ac.staff.Department,
		Role:       ac.access.Label,
		Visibility: visibility,
		Version:    job.Version,
		Body:       body,
		At:         h.cp.now().UTC().Format("2006-01-02T15:04:05Z07:00"),
	}
	updated, err := h.cp.store.Update(job.ID, func(j *contribJob) {
		j.Comments = append(j.Comments, cmt)
	})
	if err != nil {
		contribError(w, http.StatusInternalServerError, "internal", "")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"comment": cmt,
		"item":    h.item(ac, updated),
	})
}

func newContribCommentID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

func summarizeContribCustomerFeedbacks(job contribJob) string {
	var parts []string
	for _, c := range job.Comments {
		if c.Visibility == "customer" && c.Version == job.Version && strings.TrimSpace(c.Body) != "" {
			parts = append(parts, strings.TrimSpace(c.Body))
		}
	}
	return plaintext.TruncateRunes(strings.Join(parts, "\n"), 500)
}

type contribAdminRiskItemDTO struct {
	Certainty string `json:"certainty"`
	Reason    string `json:"reason"`
	Evidence  string `json:"evidence,omitempty"`
}

type contribAdminRiskDTO struct {
	Level    string                    `json:"level"`
	Headline string                    `json:"headline"`
	Items    []contribAdminRiskItemDTO `json:"items,omitempty"`
}

type contribAdminDupDTO struct {
	Title string `json:"title"`
	URL   string `json:"url"`
}

type contribAdminReturnDTO struct {
	Version int    `json:"version"`
	Reason  string `json:"reason"`
	By      string `json:"by,omitempty"`
	At      string `json:"at"`
}

type contribAdminSubmissionDTO struct {
	DraftID          string                  `json:"draftId"`
	Kind             string                  `json:"kind"`
	Subtype          string                  `json:"subtype,omitempty"`
	Title            string                  `json:"title"`
	Summary          string                  `json:"summary,omitempty"`
	SourceName       string                  `json:"sourceName,omitempty"`
	Author           string                  `json:"author,omitempty"`
	CoverImageID     string                  `json:"coverImageId,omitempty"`
	CoverURL         string                  `json:"coverUrl,omitempty"`
	Company          string                  `json:"company,omitempty"`
	Member           string                  `json:"member,omitempty"`
	Version          int                     `json:"version"`
	Hash             string                  `json:"hash"`
	CardBatch        int                     `json:"cardBatch"`
	Status           string                  `json:"status"`
	Reason           string                  `json:"reason,omitempty"`
	URL              string                  `json:"url,omitempty"`
	FlashEditable    bool                    `json:"flashEditable,omitempty"`
	EditCount        int                     `json:"editCount,omitempty"`
	FinalHash        string                  `json:"finalHash,omitempty"`
	EditedByEditor   bool                    `json:"editedByEditor,omitempty"`
	ReceivedAt       string                  `json:"receivedAt"`
	ReviewedBy       string                  `json:"reviewedBy,omitempty"`
	ReviewedAt       string                  `json:"reviewedAt,omitempty"`
	PublishedAt      string                  `json:"publishedAt,omitempty"`
	Risk             *contribAdminRiskDTO    `json:"risk,omitempty"`
	Duplicate        *contribAdminDupDTO     `json:"duplicate,omitempty"`
	Returns          []contribAdminReturnDTO `json:"returns,omitempty"`
	Comments         []contribComment        `json:"comments,omitempty"`
	FailedStage      string                  `json:"failedStage,omitempty"`
	ErrorMsg         string                  `json:"errorMsg,omitempty"`
	SimulationEvents []string                `json:"simulationEvents"`
}

func contribAdminStatusOf(j contribJob) string {
	switch j.Stage {
	case contribStagePublishing:
		return "publishing"
	case contribStagePublished:
		return "published"
	case contribStageReturned:
		return "returned"
	case contribStageFailed:
		return "failed"
	default:
		return "pending"
	}
}

func toContribAdminSubmission(j contribJob) contribAdminSubmissionDTO {
	kind := "news"
	if j.flash() {
		kind = "flash"
	}
	dto := contribAdminSubmissionDTO{
		DraftID:          j.DraftID,
		Kind:             kind,
		Subtype:          j.Content.Subtype,
		Title:            j.reviewContent().Title,
		SourceName:       contribSourceName(j),
		Author:           strings.TrimSpace(j.Content.Author),
		CoverImageID:     strings.TrimSpace(j.Content.CoverImageID),
		Company:          j.Member.Company,
		Member:           j.Member.Name,
		Version:          j.Version,
		Hash:             j.Hash,
		CardBatch:        j.CardBatch,
		Status:           contribAdminStatusOf(j),
		Reason:           j.Reason,
		URL:              j.ArticleURL,
		ReceivedAt:       j.CreatedAt,
		ReviewedBy:       plaintext.FirstNonEmpty(j.ReviewedByName, j.ReviewedBy),
		ReviewedAt:       j.ReviewedAt,
		PublishedAt:      j.PublishedAt,
		Comments:         j.Comments,
		FailedStage:      j.FailedStage,
		ErrorMsg:         j.Error,
		SimulationEvents: []string{},
	}
	if j.flash() {
		dto.FlashEditable = j.flashEditable()
		dto.FinalHash = j.FinalHash
		if review := j.flashReview(); review != nil {
			dto.EditCount = len(review.History)
			dto.EditedByEditor = true
		}
	} else {
		dto.Summary = contribSummary(j)
	}
	if j.Risk != nil {
		level := "pass"
		switch j.Risk.Level {
		case riskcheck.LevelWarning:
			level = "warning"
		case riskcheck.LevelBlock:
			level = "block"
		}
		r := &contribAdminRiskDTO{Level: level, Headline: j.Risk.Headline}
		for _, it := range j.Risk.Items {
			cert := "confirmed"
			if it.Certainty == riskcheck.CertaintyUnverified {
				cert = "unverified"
			}
			r.Items = append(r.Items, contribAdminRiskItemDTO{
				Certainty: cert,
				Reason:    it.Reason,
				Evidence:  it.Evidence,
			})
		}
		dto.Risk = r
	}
	if j.Duplicate != nil && j.Duplicate.found() {
		title := "官网已有相似稿件"
		if lbl := j.Duplicate.Kind.label(); lbl != "" {
			title = "官网已有" + lbl + "的稿件"
		}
		dto.Duplicate = &contribAdminDupDTO{Title: title, URL: j.Duplicate.Link}
	}
	for _, ret := range j.Returns {
		dto.Returns = append(dto.Returns, contribAdminReturnDTO{
			Version: ret.Version,
			Reason:  ret.Reason,
			By:      plaintext.FirstNonEmpty(ret.ByName, ret.By),
			At:      ret.At,
		})
	}
	return dto
}
