package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

type siteEditorRouter struct {
	p    *publishPipeline
	auth *authService
}

func registerSiteEditorPublishRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	if p == nil {
		return
	}
	h := &siteEditorRouter{p: p, auth: auth}
	mount := func(pattern string, fn http.HandlerFunc) {
		mux.HandleFunc(pattern, noStoreHandler(withFoodTalksPublisher(auth, fn)))
	}
	mount("GET /api/foodtalks/publish/meta", h.handlePublishMeta)
	mount("GET /api/foodtalks/publish/tags", h.handleSearchTags)
	mount("GET /api/foodtalks/reprints/{id}", h.handleGetReprint)
	mount("GET /api/foodtalks/reprints/{id}/basis", h.handleReprintBasis)
	mount("PUT /api/foodtalks/reprints/{id}", h.handleSaveReprint)
	mount("POST /api/foodtalks/reprints/{id}/precheck", h.handlePrecheckReprint)
	mount("POST /api/foodtalks/reprints/{id}/publish", h.handlePublishReprint)
	mount("POST /api/foodtalks/reprints/{id}/reject", h.handleRejectReprint)
	mount("POST /api/foodtalks/reprints/{id}/unpublish", h.handleUnpublishReprint)
	mount("POST /api/foodtalks/manual/enrich", h.handleEnrichManual)
	mount("POST /api/foodtalks/manual/precheck", h.handlePrecheckManual)
	mount("POST /api/foodtalks/manual/publish", h.handlePublishManual)
	mount("POST /api/foodtalks/manual/{id}/unpublish", h.handleUnpublishManual)
}

func (h *siteEditorRouter) handlePublishMeta(w http.ResponseWriter, r *http.Request) {
	user, _ := h.auth.currentUser(r)
	cats, origKey, repostKey := siteEditorCategories()
	writeJSON(w, http.StatusOK, map[string]any{
		"categories":                cats,
		"default_original_category": origKey,
		"default_repost_category":   repostKey,
		"reject_reasons":            siteEditorRejectReasons(),
		"publisher":                 siteEditorPublisher(user),
		"target":                    currentFoodTalksTarget(),
	})
}

func (h *siteEditorRouter) handleSearchTags(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	tags, err := h.p.searchSiteNewsTags(ctx, q)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"tags": tags,
	})
}

func (h *siteEditorRouter) handleGetReprint(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, false, "自动转载任务")
	if !ok {
		return
	}
	job, err := h.p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(job) || job.retiredOps() {
		writeError(w, http.StatusNotFound, "找不到这篇自动转载任务")
		return
	}
	user, _ := h.auth.currentUser(r)
	writeJSON(w, http.StatusOK, h.p.buildReprintEditorResponse(job, user))
}

func (h *siteEditorRouter) handleReprintBasis(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, false, "自动转载任务")
	if !ok {
		return
	}
	job, err := h.p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(job) || job.retiredOps() {
		writeError(w, http.StatusNotFound, "找不到这篇自动转载任务")
		return
	}
	version := reprintFeedbackVersion(job)
	if version == "" {
		writeJSON(w, http.StatusOK, map[string]any{"basis": "", "unavailable": true, "message": "这篇稿件暂无入选依据"})
		return
	}
	actor := requestActor(r, h.auth)
	ctx, cancel := context.WithTimeout(r.Context(), siteFeedbackBudget)
	defer cancel()
	req := siteFeedbackRequest{
		Action:     siteFeedbackActionBasis,
		Site:       foodTalksMain.name,
		Line:       opsReprint,
		JobID:      job.ID,
		Version:    version,
		Actor:      actor.openIDOr(actor.id()),
		OccurredAt: pipelineNow(h.p).Format(time.RFC3339Nano),
	}
	msgID := fmt.Sprintf("editor-basis-%d-%d", job.ID, pipelineNow(h.p).UnixNano())
	outcome := sendSiteFeedback(ctx, req, msgID)
	if outcome.toastType == "error" {
		writeJSON(w, http.StatusOK, map[string]any{"basis": "", "unavailable": true, "message": outcome.toastContent})
		return
	}
	basis := strings.TrimPrefix(outcome.toastContent, "入选依据：")
	writeJSON(w, http.StatusOK, map[string]any{"basis": basis, "unavailable": false})
}

func (h *siteEditorRouter) handleSaveReprint(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, true, "自动转载任务")
	if !ok {
		return
	}
	var req siteEditorDraftPayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求内容格式不对")
		return
	}
	user, _ := h.auth.currentUser(r)
	actor := requestActor(r, h.auth)
	updated, status, err := h.p.saveReprintEditorDraft(r.Context(), id, req, actor, user)
	if err != nil {
		if status == http.StatusConflict {
			writeJSON(w, http.StatusConflict, map[string]any{
				"error": err.Error(),
				"job":   h.p.buildReprintEditorResponse(updated, user),
			})
			return
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, h.p.buildReprintEditorResponse(updated, user))
}

func (h *siteEditorRouter) handlePrecheckReprint(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, false, "自动转载任务")
	if !ok {
		return
	}
	var req siteEditorDraftPayload
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req)
	}
	user, _ := h.auth.currentUser(r)
	ctx, out := startEditorResponse(w, r, h.p.catalog)
	defer out.close()
	resp, status, err := h.p.precheckReprintEditor(ctx, id, req, user)
	if err != nil {
		out.result(status, map[string]string{"error": err.Error()})
		return
	}
	out.result(http.StatusOK, resp)
}

func (h *siteEditorRouter) handlePublishReprint(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, true, "自动转载任务")
	if !ok {
		return
	}
	var req siteEditorDraftPayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求内容格式不对")
		return
	}
	if !req.Confirmed {
		writeError(w, http.StatusBadRequest, "请先在发布确认弹窗核对信息后再确认发布")
		return
	}
	user, _ := h.auth.currentUser(r)
	actor := requestActor(r, h.auth)
	ctx, out := startEditorResponse(w, r, h.p.catalog)
	defer out.close()
	job, status, err := h.p.publishReprintFromEditor(ctx, id, req, actor, user)
	if err != nil {
		payload := map[string]any{"error": err.Error()}
		if job.ID > 0 {
			payload["job"] = h.p.buildReprintEditorResponse(job, user)
		}
		out.result(status, payload)
		return
	}
	out.result(http.StatusOK, h.p.buildReprintEditorResponse(job, user))
}

func (h *siteEditorRouter) handleRejectReprint(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, true, "自动转载任务")
	if !ok {
		return
	}
	var req struct {
		ReviewVersion string `json:"review_version"`
		Reason        string `json:"reason"`
		RejectNote    string `json:"reject_note"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求内容格式不对")
		return
	}
	refusal := reviewRefusal{code: strings.TrimSpace(req.Reason), note: strings.Join(strings.Fields(req.RejectNote), " ")}
	if !refusal.validNote() {
		writeError(w, http.StatusBadRequest, errReprintNote.Error())
		return
	}
	user, _ := h.auth.currentUser(r)
	actor := requestActor(r, h.auth)
	job, err := h.p.rejectReprintFromEditor(r.Context(), id, req.ReviewVersion, actor.openIDOr(actor.id()), strings.TrimSpace(user.Name), refusal)
	if err != nil {
		status := http.StatusConflict
		if strings.Contains(err.Error(), "不存在") || strings.Contains(err.Error(), "找不到") {
			status = http.StatusNotFound
		}
		payload := map[string]any{"error": err.Error()}
		if job.ID > 0 {
			payload["job"] = h.p.buildReprintEditorResponse(job, user)
		}
		writeJSON(w, status, payload)
		return
	}
	writeJSON(w, http.StatusOK, h.p.buildReprintEditorResponse(job, user))
}

func (h *siteEditorRouter) handleUnpublishReprint(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, true, "自动转载任务")
	if !ok {
		return
	}
	var req struct {
		LifecycleVersion string `json:"lifecycle_version"`
		Reason           string `json:"reason"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req)
	}
	user, _ := h.auth.currentUser(r)
	actor := requestActor(r, h.auth)
	job, status, err := h.p.unpublishFromEditor(r.Context(), id, true, actor.openIDOr(actor.id()), req.LifecycleVersion, req.Reason)
	if err != nil {
		payload := map[string]any{"error": err.Error()}
		if job.ID > 0 {
			payload["job"] = h.p.buildReprintEditorResponse(job, user)
		}
		writeJSON(w, status, payload)
		return
	}
	writeJSON(w, http.StatusOK, h.p.buildReprintEditorResponse(job, user))
}

func (h *siteEditorRouter) handleEnrichManual(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title           string   `json:"title"`
		SourceName      string   `json:"source_name"`
		SourceURL       string   `json:"source_url"`
		SourceCoverURL  string   `json:"source_cover_url"`
		SourceDigest    string   `json:"source_digest"`
		Author          string   `json:"author"`
		ContentHTML     string   `json:"content_html"`
		CandidateImages []string `json:"candidate_images"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求内容格式不对")
		return
	}
	resp := h.p.enrichManualArticle(r.Context(), req.Title, req.SourceName, req.SourceURL, req.SourceCoverURL, req.SourceDigest, req.Author, req.ContentHTML, req.CandidateImages)
	writeJSON(w, http.StatusOK, resp)
}

func (h *siteEditorRouter) handlePrecheckManual(w http.ResponseWriter, r *http.Request) {
	var req siteEditorDraftPayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求内容格式不对")
		return
	}
	user, _ := h.auth.currentUser(r)
	ctx, out := startEditorResponse(w, r, h.p.catalog)
	defer out.close()
	resp, status, err := h.p.precheckManualPublish(ctx, req, user)
	if err != nil {
		out.result(status, map[string]string{"error": err.Error()})
		return
	}
	out.result(http.StatusOK, resp)
}

func (h *siteEditorRouter) handlePublishManual(w http.ResponseWriter, r *http.Request) {
	if !requireDeploymentWritesActive(w) {
		return
	}
	var req siteEditorDraftPayload
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "请求内容格式不对")
		return
	}
	if !req.Confirmed {
		writeError(w, http.StatusBadRequest, "请先在发布确认弹窗核对信息后再确认发布")
		return
	}
	user, _ := h.auth.currentUser(r)
	actor := requestActor(r, h.auth)
	ctx, out := startEditorResponse(w, r, h.p.catalog)
	defer out.close()
	job, status, err := h.p.publishManualFromEditor(ctx, req, actor, user)
	if err != nil {
		payload := map[string]any{"error": err.Error()}
		if job.ID > 0 {
			payload["job_id"] = job.ID
			payload["stage"] = job.Stage
			payload["foodtalks_news_id"] = job.FoodTalksNewsID
		}
		out.result(status, payload)
		return
	}
	out.result(http.StatusOK, map[string]any{
		"job_id":                 job.ID,
		"stage":                  job.Stage,
		"foodtalks_news_id":      job.FoodTalksNewsID,
		"article_url":            job.ArticleURL,
		"published_at":           job.PublishedAt,
		"unpublish_window_until": job.UnpublishWindowUntil,
		"can_unpublish":          publishUnpublishAvailable(job, pipelineNow(h.p)),
		"lifecycle_version":      publishLifecycleCardVersion(job),
	})
}

func (h *siteEditorRouter) handleUnpublishManual(w http.ResponseWriter, r *http.Request) {
	id, ok := adminPathID(w, r, true, "手动发布任务")
	if !ok {
		return
	}
	var req struct {
		LifecycleVersion string `json:"lifecycle_version"`
		Reason           string `json:"reason"`
	}
	if r.Body != nil {
		_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req)
	}
	actor := requestActor(r, h.auth)
	job, status, err := h.p.unpublishFromEditor(r.Context(), id, false, actor.openIDOr(actor.id()), req.LifecycleVersion, req.Reason)
	if err != nil {
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"job_id":            job.ID,
		"stage":             job.Stage,
		"unpublished_at":    job.UnpublishedAt,
		"can_unpublish":     false,
		"lifecycle_version": publishLifecycleCardVersion(job),
	})
}
