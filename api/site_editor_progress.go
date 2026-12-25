package main

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// 同一次 POST 依次返回进度、原接口的状态码和结果。只有主动订阅的编辑器走流式响应。
// 进度只属于本次请求，不启动后台任务；流中断绝不能导致重发。
type editorResponse struct {
	w         http.ResponseWriter
	stream    bool
	catalog   *siteCatalog
	mu        sync.Mutex
	keepAlive *time.Timer
}
type editorResponseKey struct{}

func startEditorResponse(w http.ResponseWriter, r *http.Request, catalog *siteCatalog) (context.Context, *editorResponse) {
	out := &editorResponse{w: w, catalog: catalog, stream: r.Header.Get("Accept") == "application/x-ndjson"}
	ctx := context.WithValue(r.Context(), editorResponseKey{}, out)
	if !out.stream {
		return ctx, out
	}
	w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	out.mu.Lock()
	out.keepAlive = time.AfterFunc(articleCheckWait, out.keepOpen)
	out.mu.Unlock()
	editorStep(ctx, "prepare")
	return ctx, out
}

// 长稿可能超过服务写超时。等待同一次请求时写空行，保持代理连接，既不查状态也不推进步骤。
func (out *editorResponse) keepOpen() {
	out.mu.Lock()
	defer out.mu.Unlock()
	if out.keepAlive == nil {
		return
	}
	controller := http.NewResponseController(out.w)
	_ = controller.SetWriteDeadline(time.Now().Add(2 * articleCheckWait))
	if _, err := out.w.Write([]byte("\n")); err == nil && controller.Flush() == nil {
		out.keepAlive.Reset(articleCheckWait)
	}
}

func (out *editorResponse) close() {
	out.mu.Lock()
	defer out.mu.Unlock()
	if out.keepAlive != nil {
		out.keepAlive.Stop()
		out.keepAlive = nil
	}
}

func (out *editorResponse) result(status int, data any) {
	if !out.stream {
		writeJSON(out.w, status, data)
		return
	}
	out.close()
	_ = json.NewEncoder(out.w).Encode(map[string]any{"status": status, "result": data})
}

func editorStep(ctx context.Context, step string) {
	out, _ := ctx.Value(editorResponseKey{}).(*editorResponse)
	if out == nil || !out.stream {
		return
	}
	out.mu.Lock()
	defer out.mu.Unlock()
	if out.keepAlive == nil {
		return
	}
	if json.NewEncoder(out.w).Encode(map[string]string{"step": step}) == nil {
		_ = http.NewResponseController(out.w).Flush()
	}
}

// 预检各项互不写入，只在全部返回后按固定顺序合并提示。
type editorCheck struct {
	step string
	run  func(*siteEditorPrecheckResponse)
}

func runEditorChecks(ctx context.Context, resp *siteEditorPrecheckResponse, checks ...editorCheck) {
	var wg sync.WaitGroup
	results := make([]siteEditorPrecheckResponse, len(checks))
	for i, check := range checks {
		editorStep(ctx, check.step)
		wg.Go(func() {
			check.run(&results[i])
			if check.step == "risk" && results[i].ArticleCheck.Status == articleCheckFailed {
				editorStep(ctx, "risk_failed")
				return
			}
			editorStep(ctx, check.step+"_done")
		})
	}
	wg.Wait()
	for _, r := range results {
		resp.Blockers = append(resp.Blockers, r.Blockers...)
		resp.Warnings = append(resp.Warnings, r.Warnings...)
		if r.RiskLevel != "" {
			resp.RiskLevel, resp.ArticleCheck, resp.UnresolvedProofread = r.RiskLevel, r.ArticleCheck, r.UnresolvedProofread
		}
		if r.CompanyOptions != nil {
			resp.CompanyOptions, resp.CompanyIDs = r.CompanyOptions, r.CompanyIDs
		}
		if r.ResolvedTags != nil {
			resp.ResolvedTags = r.ResolvedTags
			resp.LockedTags = r.LockedTags
		}
	}
	resp.CanPublish = len(resp.Blockers) == 0
}

func (p *publishPipeline) editorTagCheck(ctx context.Context, job publishJob, req siteEditorDraftPayload) editorCheck {
	return editorCheck{"tags", func(out *siteEditorPrecheckResponse) {
		tags, locked := p.resolveSiteNewsTags(ctx, job)
		out.ResolvedTags = newsTagNames(tags, nil)
		out.LockedTags = locked
		options, selected, err := p.editorCompanies(ctx, job, req)
		out.CompanyOptions, out.CompanyIDs = options, companyMatchIDs(selected)
		if err != nil {
			out.Blockers = append(out.Blockers, err.Error())
		}
	}}
}
