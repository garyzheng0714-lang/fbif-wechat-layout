package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/plaintext"
)

// editor_feedback.go — 全编辑器通用的 Shift Left「上下文智能反馈」接口：
//   - POST /api/editor/feedback：任何已登录用户均可提交，服务端强制写入登录态真实身份与时间戳，
//     全量结构化上下文落盘到 JSONL（绝不丢反馈）；其中「选稿质量」和「选稿漏选」自动同步回流
//     FoodTalks-资讯订阅 的 /api/internal/site-feedback。
//   - GET /api/admin/editor-feedback：管理员只读查询近期反馈记录，便于直接复现现场。

const (
	editorFeedbackMaxBodyBytes  = 256 << 10 // 256 KiB
	editorFeedbackSnapshotBytes = 64 << 10  // 原始粘贴 / 预览 HTML 快照各上限 64 KiB UTF-8
	editorFeedbackNoteMaxRunes  = 1000
	editorFeedbackMaxTags       = 10
	editorFeedbackTagMaxRunes   = 40
	editorFeedbackMaxQueryLimit = 200

	// JSON 转义一个输入字节最多占六字节，另留 64 KiB 给身份、时间等服务端字段。
	editorFeedbackMaxRecordBytes = 6*editorFeedbackMaxBodyBytes + (64 << 10)
)

var (
	editorFeedbackMu sync.Mutex
	// editorFeedbackFileOverride 供单测隔离持久化文件路径；生产为空，自动落到 PUBLISH_JOBS_PATH 同级目录或 data/editor_feedback.jsonl。
	editorFeedbackFileOverride string

	editorFeedbackValidKinds = map[string]bool{
		"selection":  true,
		"layout":     true,
		"missed":     true,
		"proofread":  true,
		"error":      true,
		"publish":    true,
		"suggestion": true,
	}

	editorFeedbackSelectionOpinions = map[string]bool{
		"right":       true,
		"edit":        true,
		"advert":      true,
		"weak":        true,
		"not_reprint": true,
		"other":       true,
	}
)

type editorFeedbackContext struct {
	PageURL             string              `json:"page_url,omitempty"`
	Channel             string              `json:"channel,omitempty"`
	AccountID           string              `json:"account_id,omitempty"`
	AccountName         string              `json:"account_name,omitempty"`
	Strategy            string              `json:"strategy,omitempty"`
	FooterPreset        string              `json:"footer_preset,omitempty"`
	RuleVersion         string              `json:"rule_version,omitempty"`
	Viewport            string              `json:"viewport,omitempty"`
	UserAgent           string              `json:"user_agent,omitempty"`
	ImportKind          string              `json:"import_kind,omitempty"`
	SourceURL           string              `json:"source_url,omitempty"`
	FileName            string              `json:"file_name,omitempty"`
	RawPasteSnapshot    string              `json:"raw_paste_snapshot,omitempty"`
	PublishJobID        int64               `json:"publish_job_id,omitempty"`
	PublishJobStage     string              `json:"publish_job_stage,omitempty"`
	Title               string              `json:"title,omitempty"`
	Author              string              `json:"author,omitempty"`
	Summary             string              `json:"summary,omitempty"`
	Tags                []string            `json:"tags,omitempty"`
	CoverURL            string              `json:"cover_url,omitempty"`
	CategoryKey         string              `json:"category_key,omitempty"`
	SourceName          string              `json:"source_name,omitempty"`
	PreviewHTMLSnapshot string              `json:"preview_html_snapshot,omitempty"`
	CheckSummary        string              `json:"check_summary,omitempty"`
	EditFields          []string            `json:"edit_fields,omitempty"`
	EditSummary         *publishEditSummary `json:"edit_summary,omitempty"`
	FoodTalksNewsID     int64               `json:"foodtalks_news_id,omitempty"`
	ArticleURL          string              `json:"article_url,omitempty"`
	LastError           string              `json:"last_error,omitempty"`
}

type editorFeedbackRequest struct {
	Kind    string                `json:"kind"`
	Opinion string                `json:"opinion,omitempty"`
	Tags    []string              `json:"tags,omitempty"`
	Note    string                `json:"note,omitempty"`
	Context editorFeedbackContext `json:"context"`
}

type editorFeedbackRecord struct {
	FeedbackID     string                `json:"feedback_id"`
	CreatedAt      string                `json:"created_at"`
	ActorID        string                `json:"actor_id"`
	ActorName      string                `json:"actor_name"`
	ActorOpenID    string                `json:"actor_open_id,omitempty"`
	Kind           string                `json:"kind"`
	Opinion        string                `json:"opinion,omitempty"`
	Tags           []string              `json:"tags,omitempty"`
	Note           string                `json:"note,omitempty"`
	Context        editorFeedbackContext `json:"context"`
	FeedSyncStatus string                `json:"feed_sync_status,omitempty"`
	FeedSyncError  string                `json:"feed_sync_error,omitempty"`
}

func registerEditorFeedbackRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	mux.HandleFunc("POST /api/editor/feedback", noStoreHandler(func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		if auth == nil {
			writeError(w, http.StatusUnauthorized, "请先登录后再提交反馈")
			return
		}
		user, err := auth.currentUser(r)
		if err != nil || strings.TrimSpace(user.ID) == "" {
			writeError(w, http.StatusUnauthorized, "请先登录后再提交反馈")
			return
		}
		var req editorFeedbackRequest
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, editorFeedbackMaxBodyBytes))
		if err := dec.Decode(&req); err != nil {
			var maxErr *http.MaxBytesError
			if errors.As(err, &maxErr) {
				writeError(w, http.StatusRequestEntityTooLarge, "反馈内容超过大小上限，请精简后再提交")
				return
			}
			writeError(w, http.StatusBadRequest, "反馈数据格式不对")
			return
		}
		rec, status, err := p.submitEditorFeedback(r.Context(), req, user)
		if err != nil {
			writeError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusCreated, map[string]any{
			"feedback_id":      rec.FeedbackID,
			"created_at":       rec.CreatedAt,
			"feed_sync_status": rec.FeedSyncStatus,
			"feed_sync_error":  rec.FeedSyncError,
		})
	}))

	mux.HandleFunc("GET /api/admin/editor-feedback", noStoreHandler(withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		kind := strings.TrimSpace(r.URL.Query().Get("kind"))
		if kind != "" && !editorFeedbackValidKinds[kind] {
			writeError(w, http.StatusBadRequest, "不支持的反馈类型筛选")
			return
		}
		limit := 50
		if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n > 0 {
				limit = min(n, editorFeedbackMaxQueryLimit)
			}
		}
		items, total, err := readEditorFeedbackRecords(editorFeedbackPath(p), kind, limit)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "读取反馈记录失败："+err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"items": items,
			"total": total,
		})
	})))
}

func editorFeedbackPath(p *publishPipeline) string {
	if strings.TrimSpace(editorFeedbackFileOverride) != "" {
		return editorFeedbackFileOverride
	}
	if p != nil && p.store != nil && strings.TrimSpace(p.store.Path) != "" {
		return filepath.Join(filepath.Dir(p.store.Path), "editor_feedback.jsonl")
	}
	if jobsPath := publishJobsPathSetting(); jobsPath != "" {
		return filepath.Join(filepath.Dir(jobsPath), "editor_feedback.jsonl")
	}
	return filepath.Join("data", "editor_feedback.jsonl")
}

func sanitizeEditorFeedbackText(raw string, maxRunes int) string {
	cleaned := strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' || !unicode.IsControl(r) {
			return r
		}
		return -1
	}, raw))
	if cleaned == "" {
		return ""
	}
	if maxRunes > 0 && utf8.RuneCountInString(cleaned) > maxRunes {
		return string([]rune(cleaned)[:maxRunes])
	}
	return cleaned
}

func truncateUTF8Bytes(raw string, maxBytes int) string {
	if len(raw) <= maxBytes {
		return raw
	}
	cut := raw[:maxBytes]
	for len(cut) > 0 && !utf8.ValidString(cut) {
		cut = cut[:len(cut)-1]
	}
	return cut
}

func sanitizeEditorFeedbackTags(tags []string) []string {
	if len(tags) == 0 {
		return nil
	}
	out := make([]string, 0, min(len(tags), editorFeedbackMaxTags))
	seen := make(map[string]bool, len(tags))
	for _, raw := range tags {
		tag := sanitizeEditorFeedbackText(raw, editorFeedbackTagMaxRunes)
		if tag == "" || seen[tag] {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
		if len(out) >= editorFeedbackMaxTags {
			break
		}
	}
	return out
}

func sanitizeEditorFeedbackContext(in editorFeedbackContext) editorFeedbackContext {
	out := editorFeedbackContext{
		PageURL:             sanitizeEditorFeedbackText(in.PageURL, 512),
		Channel:             sanitizeEditorFeedbackText(in.Channel, 16),
		AccountID:           sanitizeEditorFeedbackText(in.AccountID, 64),
		AccountName:         sanitizeEditorFeedbackText(in.AccountName, 64),
		Strategy:            sanitizeEditorFeedbackText(in.Strategy, 24),
		FooterPreset:        sanitizeEditorFeedbackText(in.FooterPreset, 64),
		RuleVersion:         sanitizeEditorFeedbackText(in.RuleVersion, 64),
		Viewport:            sanitizeEditorFeedbackText(in.Viewport, 32),
		UserAgent:           sanitizeEditorFeedbackText(in.UserAgent, 256),
		ImportKind:          sanitizeEditorFeedbackText(in.ImportKind, 32),
		SourceURL:           sanitizeEditorFeedbackText(in.SourceURL, siteFeedbackURLMaxBytes),
		FileName:            sanitizeEditorFeedbackText(in.FileName, 160),
		RawPasteSnapshot:    truncateUTF8Bytes(in.RawPasteSnapshot, editorFeedbackSnapshotBytes),
		PublishJobID:        in.PublishJobID,
		PublishJobStage:     sanitizeEditorFeedbackText(in.PublishJobStage, 48),
		Title:               sanitizeEditorFeedbackText(in.Title, 200),
		Author:              sanitizeEditorFeedbackText(in.Author, 80),
		Summary:             sanitizeEditorFeedbackText(in.Summary, 400),
		Tags:                sanitizeEditorFeedbackTags(in.Tags),
		CoverURL:            sanitizeEditorFeedbackText(in.CoverURL, siteFeedbackURLMaxBytes),
		CategoryKey:         sanitizeEditorFeedbackText(in.CategoryKey, 64),
		SourceName:          sanitizeEditorFeedbackText(in.SourceName, 120),
		PreviewHTMLSnapshot: truncateUTF8Bytes(in.PreviewHTMLSnapshot, editorFeedbackSnapshotBytes),
		CheckSummary:        sanitizeEditorFeedbackText(in.CheckSummary, 500),
		EditFields:          sanitizeEditorFeedbackTags(in.EditFields),
		EditSummary:         in.EditSummary,
		FoodTalksNewsID:     in.FoodTalksNewsID,
		ArticleURL:          sanitizeEditorFeedbackText(in.ArticleURL, siteFeedbackURLMaxBytes),
		LastError:           sanitizeEditorFeedbackText(in.LastError, 500),
	}
	return out
}

func newEditorFeedbackID(now time.Time) string {
	var buf [4]byte
	_, _ = rand.Read(buf[:])
	return fmt.Sprintf("fb_%d_%s", now.UnixMilli(), hex.EncodeToString(buf[:]))
}

func (p *publishPipeline) submitEditorFeedback(ctx context.Context, req editorFeedbackRequest, user authUser) (editorFeedbackRecord, int, error) {
	kind := strings.TrimSpace(req.Kind)
	if !editorFeedbackValidKinds[kind] {
		return editorFeedbackRecord{}, http.StatusBadRequest, errors.New("请选择反馈类型")
	}
	opinion := strings.TrimSpace(req.Opinion)
	if kind == "selection" {
		if opinion == "" {
			opinion = "other"
		}
		if !editorFeedbackSelectionOpinions[opinion] {
			return editorFeedbackRecord{}, http.StatusBadRequest, errors.New("选稿评价选项不在允许范围内")
		}
	}
	tags := sanitizeEditorFeedbackTags(req.Tags)
	note := sanitizeEditorFeedbackText(req.Note, editorFeedbackNoteMaxRunes)
	if opinion == "" && len(tags) == 0 && note == "" {
		return editorFeedbackRecord{}, http.StatusBadRequest, errors.New("请至少选择一个标签或填写一句说明")
	}

	fbCtx := sanitizeEditorFeedbackContext(req.Context)
	if kind == "missed" {
		if fbCtx.SourceURL == "" {
			return editorFeedbackRecord{}, http.StatusBadRequest, errors.New("反馈选稿漏选需要附带文章原文链接")
		}
		if why := siteFeedbackURLProblem(fbCtx.SourceURL); why != "" {
			return editorFeedbackRecord{}, http.StatusBadRequest, errors.New(why)
		}
	}

	now := pipelineNow(p).UTC()
	rec := editorFeedbackRecord{
		FeedbackID:  newEditorFeedbackID(now),
		CreatedAt:   now.Format(time.RFC3339),
		ActorID:     strings.TrimSpace(user.ID),
		ActorName:   strings.TrimSpace(user.Name),
		ActorOpenID: strings.TrimSpace(user.FeishuOpenID),
		Kind:        kind,
		Opinion:     opinion,
		Tags:        tags,
		Note:        note,
		Context:     fbCtx,
	}

	rec.FeedSyncStatus, rec.FeedSyncError = p.syncEditorFeedbackToFeed(ctx, rec, now)

	if err := appendEditorFeedbackRecord(editorFeedbackPath(p), rec); err != nil {
		return editorFeedbackRecord{}, http.StatusInternalServerError, fmt.Errorf("保存反馈失败：%w", err)
	}
	log.Printf("editor-feedback: id=%s kind=%s actor=%s job=%d feed_sync=%s", rec.FeedbackID, rec.Kind, rec.ActorName, rec.Context.PublishJobID, rec.FeedSyncStatus)
	return rec, http.StatusCreated, nil
}

func (p *publishPipeline) syncEditorFeedbackToFeed(ctx context.Context, rec editorFeedbackRecord, now time.Time) (status, errMsg string) {
	if rec.Kind != "selection" && rec.Kind != "missed" {
		return "not_applicable", ""
	}
	if strings.TrimSpace(foodTalksFeedBaseURL()) == "" || strings.TrimSpace(publishSyncServiceToken()) == "" {
		return "skipped_unconfigured", ""
	}
	actor := plaintext.FirstNonEmpty(rec.ActorOpenID, rec.ActorID)
	noteParts := make([]string, 0, 2)
	if len(rec.Tags) > 0 {
		noteParts = append(noteParts, strings.Join(rec.Tags, " / "))
	}
	if rec.Note != "" {
		noteParts = append(noteParts, rec.Note)
	}
	feedNote := sanitizeEditorFeedbackText(strings.Join(noteParts, "；"), siteFeedbackNoteMaxRunes)
	msgID := "editor-feedback-" + rec.FeedbackID

	syncCtx, cancel := context.WithTimeout(ctx, siteFeedbackBudget)
	defer cancel()

	switch rec.Kind {
	case "selection":
		if rec.Context.PublishJobID <= 0 || p == nil || p.store == nil {
			return "skipped_no_job", ""
		}
		job, err := p.store.ByID(rec.Context.PublishJobID)
		if err != nil || !reprintOpsLine.owns(job) {
			return "skipped_no_job", ""
		}
		version := plaintext.FirstNonEmpty(reprintFeedbackVersion(job), "editor")
		out := sendSiteFeedback(syncCtx, siteFeedbackRequest{
			Action:     siteFeedbackActionOpinion,
			Site:       siteForDisplay(job.FoodTalksSite).name,
			Line:       opsReprint,
			JobID:      job.ID,
			Version:    version,
			Actor:      actor,
			Opinion:    rec.Opinion,
			Note:       feedNote,
			OccurredAt: now.Format(time.RFC3339Nano),
		}, msgID)
		if out.toastType == "success" {
			return "synced", ""
		}
		return "failed", out.toastContent

	case "missed":
		out := sendSiteFeedback(syncCtx, siteFeedbackRequest{
			Action:     siteFeedbackActionMissed,
			Site:       "production",
			Line:       opsReprint,
			JobID:      0,
			Version:    "editor",
			Actor:      actor,
			Opinion:    "reprint",
			URL:        rec.Context.SourceURL,
			Note:       feedNote,
			OccurredAt: now.Format(time.RFC3339Nano),
		}, msgID)
		if out.toastType == "success" {
			return "synced", ""
		}
		return "failed", out.toastContent
	}
	return "not_applicable", ""
}

func appendEditorFeedbackRecord(path string, rec editorFeedbackRecord) error {
	cleanPath := filepath.Clean(path)
	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	if len(raw) > editorFeedbackMaxRecordBytes {
		return fmt.Errorf("反馈记录编码后超过 %d 字节", editorFeedbackMaxRecordBytes)
	}
	editorFeedbackMu.Lock()
	defer editorFeedbackMu.Unlock()
	if err := os.MkdirAll(filepath.Dir(cleanPath), 0o700); err != nil {
		return err
	}
	f, err := os.OpenFile(cleanPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.Write(append(raw, '\n')); err != nil {
		return err
	}
	return nil
}

func readEditorFeedbackRecords(path, kind string, limit int) ([]editorFeedbackRecord, int, error) {
	cleanPath := filepath.Clean(path)
	editorFeedbackMu.Lock()
	defer editorFeedbackMu.Unlock()
	f, err := os.Open(cleanPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []editorFeedbackRecord{}, 0, nil
		}
		return nil, 0, err
	}
	defer f.Close()

	var all []editorFeedbackRecord
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), editorFeedbackMaxRecordBytes+1) // 包含写入的换行符
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var rec editorFeedbackRecord
		if json.Unmarshal([]byte(line), &rec) != nil {
			continue
		}
		if kind != "" && rec.Kind != kind {
			continue
		}
		all = append(all, rec)
	}
	if err := sc.Err(); err != nil {
		return nil, 0, err
	}
	total := len(all)
	// 按提交时间倒序返回最近 limit 条。
	result := make([]editorFeedbackRecord, 0, min(total, limit))
	for i := total - 1; i >= 0 && len(result) < limit; i-- {
		result = append(result, all[i])
	}
	return result, total, nil
}
