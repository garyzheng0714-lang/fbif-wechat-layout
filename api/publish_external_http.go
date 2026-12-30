package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

// registerExternalDistributionRoutes 外发的管理接口：替人点卡片、对账后重存、下线、补发、登记人工已发、改稿页、负责人。
func registerExternalDistributionRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	registerExternalDistributionEditRoutes(mux, p, auth)
	registerPublishDistributionOwnerRoutes(mux, p, auth)
	mux.HandleFunc("POST /api/publish/jobs/{id}/external/update", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		p.handleExternalUpdate(w, r, auth)
	}))
	mux.HandleFunc("POST /api/publish/jobs/{id}/retry-external-distribution", withPublishAdmin(auth, p.handleExternalRetry))
	mux.HandleFunc("POST /api/publish/jobs/{id}/external-distribution/sync", withPublishAdmin(auth, p.handleExternalSync))
	mux.HandleFunc("POST /api/publish/jobs/{id}/external-distribution/unpublish", withPublishAdmin(auth, p.handleExternalUnpublish))
	mux.HandleFunc("POST /api/publish/external-distribution/auto-backfill", withPublishAdmin(auth, p.handleExternalAutoBackfill))
	mux.HandleFunc("POST /api/publish/jobs/{id}/external-distribution/manual", withPublishAdmin(auth, p.handleExternalManual))
}

// 管理员预演与执行共用入口，拒绝拼错的字段和尾随内容。
func decodeExternalAdminBody(w http.ResponseWriter, r *http.Request, dst any, allowEmpty bool) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return allowEmpty && errors.Is(err, io.EOF)
	}
	return dec.Decode(&struct{}{}) == io.EOF
}

func (p *publishPipeline) handleExternalUpdate(w http.ResponseWriter, r *http.Request, auth *authService) {
	id, ok := publishJobIDFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		DryRun bool `json:"dry_run"`
	}
	if !decodeExternalAdminBody(w, r, &body, true) {
		writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"dry_run\":true}，或不带请求体")
		return
	}
	job, err := p.store.ByID(id)
	if err != nil {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if body.DryRun {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Minute)
		defer cancel()
		lanes, err := p.previewExternalUpdates(ctx, id)
		if err != nil {
			writeAdminRefused(w, http.StatusConflict, err, "job", newPublishSyncJobSummary(job))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "dry_run": true, "lanes": lanes})
		return
	}
	if !requireDeploymentWritesActive(w) {
		return
	}
	job, err = p.requestExternalUpdates(id, requestActor(r, auth).openIDOr("admin"))
	if err != nil {
		writeAdminRefused(w, http.StatusConflict, err, "job", newPublishSyncJobSummary(job))
		return
	}
	lanes := []map[string]any{}
	for _, lane := range job.ExternalDistributionLanes {
		if lane.Update.State != "" {
			lanes = append(lanes, map[string]any{"account_id": lane.AccountID, "name": lane.Name, "update_state": lane.Update.State, "update_error": lane.Update.Error})
		}
	}
	writeJSON(w, http.StatusAccepted, map[string]any{"job": newPublishSyncJobSummary(job), "lanes": lanes})
}

func (p *publishPipeline) handleExternalRetry(w http.ResponseWriter, r *http.Request) {
	if !requireDeploymentWritesActive(w) {
		return
	}
	id, ok := publishJobIDFromPath(w, r)
	if !ok {
		return
	}
	job, err := p.queueExternalDistribution(id, publishExternalAdminRetryActor, "", externalQueueReplaceReconcile, nil)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "retried": true})
}

func (p *publishPipeline) handleExternalSync(w http.ResponseWriter, r *http.Request) {
	if !requireDeploymentWritesActive(w) {
		return
	}
	id, ok := publishJobIDFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		AccountID string `json:"account_id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil || strings.TrimSpace(body.AccountID) == "" {
		writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"account_id\":\"rec…\"}（多维表格「平台账号」的 record_id）")
		return
	}
	job, err := p.syncExternalAccountAsAdmin(id, body.AccountID)
	if err != nil {
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "queued": true})
}

func (p *publishPipeline) handleExternalUnpublish(w http.ResponseWriter, r *http.Request) {
	id, ok := publishJobIDFromPath(w, r)
	if !ok {
		return
	}
	var body struct {
		AccountID string `json:"account_id"`
		Reason    string `json:"reason"`
		DryRun    bool   `json:"dry_run"`
	}
	if !decodeExternalAdminBody(w, r, &body, false) ||
		strings.TrimSpace(body.AccountID) == "" || strings.TrimSpace(body.Reason) == "" {
		writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"account_id\":\"rec…\",\"reason\":\"为什么下线（写在卡片上）\",\"dry_run\":true}")
		return
	}
	if !body.DryRun && !requireDeploymentWritesActive(w) {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Minute)
	defer cancel()
	lane, err := p.unpublishExternalAccount(ctx, id, body.AccountID, strings.TrimSpace(body.Reason), publishExternalAdminUnpublishActor, body.DryRun)
	summary := map[string]any{"account_id": lane.AccountID, "name": lane.Name, "state": lane.State, "url": lane.URL}
	switch {
	case errors.Is(err, errExternalUnpublishPending):
		writeJSON(w, http.StatusAccepted, map[string]any{"error": err.Error(), "lane": summary})
	case err != nil:
		writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "lane": summary})
	default:
		writeJSON(w, http.StatusOK, map[string]any{"dry_run": body.DryRun, "lane": summary})
	}
}

func (p *publishPipeline) handleExternalAutoBackfill(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Since  string `json:"since"`
		DryRun bool   `json:"dry_run"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"since\":\"2026-09-01T00:00:00+08:00\",\"dry_run\":true}")
		return
	}
	since, err := time.Parse(time.RFC3339, strings.TrimSpace(body.Since))
	if err != nil {
		writeError(w, http.StatusBadRequest, "since 必须是 RFC3339 时间")
		return
	}
	if !body.DryRun && !requireDeploymentWritesActive(w) {
		return
	}
	jobs, err := p.markExternalAutoBackfill(since, body.DryRun)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	items := make([]map[string]any, 0, len(jobs))
	for _, job := range jobs {
		items = append(items, map[string]any{"id": job.ID, "title": job.Title, "published_at": job.PublishedAt})
	}
	writeJSON(w, http.StatusOK, map[string]any{"dry_run": body.DryRun, "count": len(items), "jobs": items})
}

func (p *publishPipeline) handleExternalManual(w http.ResponseWriter, r *http.Request) {
	id, ok := publishJobIDFromPath(w, r)
	if !ok {
		return
	}
	var body externalManualRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"account_id\":\"…\",\"url\":\"https://…\"}，或 {\"account_id\":\"…\",\"lookup\":true,\"dry_run\":true}")
		return
	}
	if !body.DryRun && !requireDeploymentWritesActive(w) {
		return
	}
	res, err := p.registerExternalDistributionManual(r.Context(), id, body)
	if err != nil {
		status := http.StatusConflict
		if errors.Is(err, errExternalArticleNotFound) {
			status = http.StatusNotFound
		}
		writeJSON(w, status, map[string]any{"error": err.Error(), "result": res})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"result": res})
}
