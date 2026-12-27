package main

import (
	"context"
	"net/http"
	"reflect"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

// 一个客户版本对应一组编辑记录。退回后重交不继承上一版的改稿。
type contribFlashReview struct {
	Version      int                    `json:"version"`
	Original     contribFlashText       `json:"original"`
	OriginalHTML string                 `json:"original_html"`
	OriginalHash string                 `json:"original_hash"`
	History      []contribFlashRevision `json:"history"`
}

type contribFlashText struct {
	Title  string         `json:"title"`
	Blocks []contribBlock `json:"blocks"`
}

type contribFlashChange struct {
	contribFlashText
	At string `json:"at"`
	By string `json:"by"`
}

// 操作人编号只存后台审计，不随改稿记录返回给浏览器。
type contribFlashRevision struct {
	contribFlashChange
	ByID string `json:"by_id"`
}

func (j contribJob) flashReview() *contribFlashReview {
	if !j.flash() || len(j.FlashReviews) == 0 {
		return nil
	}
	latest := &j.FlashReviews[len(j.FlashReviews)-1]
	if latest.Version != j.Version || len(latest.History) == 0 {
		return nil
	}
	return latest
}

func (j contribJob) reviewContent() contribContent {
	c := j.Content
	if review := j.flashReview(); review != nil {
		latest := review.History[len(review.History)-1]
		c.Title, c.Blocks = latest.Title, latest.Blocks
	}
	return c
}

func (j contribJob) flashEditable() bool {
	return j.flash() && j.Stage == contribStageAwaitingReview && j.FinalHash != "" && j.PublishIntent == "" && j.FlashIntentAt == "" && j.FlashID == 0
}

func (j contribJob) customerFinal() map[string]any {
	out := map[string]any{"html": j.HTML, "version": j.Version, "hash": j.FinalHash}
	if review := j.flashReview(); review != nil {
		if j.Stage == contribStagePublished {
			out["title"] = j.reviewContent().Title
		} else {
			out["html"], out["hash"] = review.OriginalHTML, review.OriginalHash
		}
	}
	return out
}

func (j contribJob) flashEditorView() map[string]any {
	current := j.reviewContent()
	history := []contribFlashChange{}
	if review := j.flashReview(); review != nil {
		for _, revision := range review.History {
			history = append(history, revision.contribFlashChange)
		}
	}
	return map[string]any{
		"version": j.Version, "cardBatch": j.CardBatch, "title": current.Title, "blocks": current.Blocks,
		"original": contribFlashText{Title: j.Content.Title, Blocks: j.Content.Blocks}, "history": history,
	}
}

func (j *contribJob) recordFlashEdit(content contribContent, staff contribAdminStaff, at time.Time) {
	review := j.flashReview()
	if review == nil {
		j.FlashReviews = append(j.FlashReviews, contribFlashReview{
			Version: j.Version, Original: contribFlashText{Title: j.Content.Title, Blocks: j.Content.Blocks},
			OriginalHTML: j.HTML, OriginalHash: j.FinalHash,
		})
		review = &j.FlashReviews[len(j.FlashReviews)-1]
	}
	review.History = append(review.History, contribFlashRevision{
		ByID: staff.ID,
		contribFlashChange: contribFlashChange{
			contribFlashText: contribFlashText{Title: content.Title, Blocks: content.Blocks},
			At:               at.UTC().Format(time.RFC3339Nano), By: staff.Name,
		},
	})
	j.CardBatch++
	j.ReviewedBy, j.ReviewedByName, j.ReviewedAt = "", "", ""
}

// 只允许改文字和排版。图片、视频及其封面与尺寸必须逐个和客户原稿一致。
func contribFlashMedia(blocks []contribBlock) []contribBlock {
	var media []contribBlock
	for _, b := range blocks {
		if b.K == "img" || b.K == "video" {
			media = append(media, b)
		}
	}
	return media
}

func (j contribJob) validateFlashEdit(text contribFlashText) (contribContent, string) {
	c := j.Content
	c.Title, c.Blocks = strings.TrimSpace(text.Title), text.Blocks
	c, err := validateContribContent(c, contribRefStored)
	if err != nil {
		return contribContent{}, err.Error()
	}
	if reason := c.missing(); reason != "" {
		return contribContent{}, reason
	}
	if !reflect.DeepEqual(contribFlashMedia(c.Blocks), contribFlashMedia(j.Content.Blocks)) {
		return contribContent{}, "请保留原图和视频，不要增删、替换或调整媒体顺序"
	}
	if c.hash() == j.reviewContent().hash() {
		return contribContent{}, "标题和正文没有变化"
	}
	return c, ""
}

const contribEditTimeout = 6 * time.Minute

func (h *contribAdminRouter) handleFlashEdit(w http.ResponseWriter, r *http.Request, ac contribAdminCtx) {
	if !ac.access.CanReview {
		contribError(w, http.StatusForbidden, "forbidden", "你没有投稿审批权限")
		return
	}
	job, ok := contribLookup(w, h.cp, r.PathValue("draftId"))
	if !ok {
		return
	}
	if !job.flashEditable() {
		contribError(w, http.StatusConflict, "not_editable", "只能修改待审核的客户快讯，请刷新列表")
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		writeJSON(w, http.StatusOK, job.flashEditorView())
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "GET, HEAD, POST")
		contribError(w, http.StatusMethodNotAllowed, "method_not_allowed", "")
		return
	}
	if publishWorkersPaused() {
		contribError(w, http.StatusServiceUnavailable, "paused", "排版工具正在部署，稍后再试")
		return
	}
	var req struct {
		Version   int  `json:"version"`
		CardBatch *int `json:"cardBatch"`
		contribFlashText
	}
	if !contribDecode(w, r, &req) {
		return
	}
	stale := func() {
		contribError(w, http.StatusConflict, "stale_card", "稿件已更新，请刷新后核对最新内容")
	}
	if req.CardBatch == nil || contribDecisionBlocked(job, req.Version, *req.CardBatch) != "" {
		stale()
		return
	}
	content, reason := job.validateFlashEdit(req.contribFlashText)
	if reason != "" {
		contribError(w, http.StatusUnprocessableEntity, "invalid_content", reason)
		return
	}

	// 服务的常规写超时比深度检查短，只延长本次保存。检查期间不持有稿件锁。
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(contribEditTimeout + 10*time.Second))
	ctx, cancel := context.WithTimeout(r.Context(), contribEditTimeout)
	defer cancel()
	prepared, err := h.cp.prepareContrib(ctx, job, content)
	if err != nil || ctx.Err() != nil || !riskcheck.LevelKnown(prepared.risk.Level) || riskcheck.HasSystemFailure(prepared.risk.Items) {
		contribError(w, http.StatusServiceUnavailable, "recheck_failed", "排版或风险检查未完成，本次修改未保存，请重试")
		return
	}
	var match siteMatch
	site, err := h.cp.site()
	if err == nil {
		match, err = h.cp.checkFlashDuplicate(ctx, site, content.Title, prepared.html)
	}
	if err != nil || ctx.Err() != nil {
		contribError(w, http.StatusServiceUnavailable, "recheck_failed", "查重未完成，本次修改未保存，请重试")
		return
	}
	updated, swapped, err := h.cp.store.UpdateIf(job.ID, func(j contribJob) bool {
		return ctx.Err() == nil && j.flashEditable() && j.FinalHash == job.FinalHash && contribDecisionBlocked(j, job.Version, job.CardBatch) == ""
	}, func(j *contribJob) {
		j.recordFlashEdit(content, ac.staff, h.cp.now())
		prepared.apply(j)
		j.Duplicate = nil
		if match.found() {
			j.Duplicate = &match
		}
	})
	if err != nil {
		contribError(w, http.StatusInternalServerError, "internal", "保存失败，请刷新确认后重试")
		return
	}
	if !swapped {
		stale()
		return
	}
	// 只刷新本版已有的通知。沿用任务队列读取最新状态，避免慢卡片拖住保存或覆盖后续审批。
	if updated.CardVersion == updated.Version && h.cp.cardInReviewChat(updated) &&
		!h.cp.delivery().Current(updated.cardPost(), h.cp.card(updated)) {
		h.cp.Kick(updated.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": toContribAdminSubmission(updated)})
}

func (p *contribPipeline) checkFlashDuplicate(ctx context.Context, site contribSiteAPI, title, html string) (siteMatch, error) {
	return p.catalog.lookup(ctx, p.line.site.key, site, siteCandidate{siteRef: siteRef{Flash: true}, title: title, body: siteBody(html)}, p.now())
}
