package rules

import (
	"encoding/json"
	"net/http"

	"fbif-wechat-layout/api/internal/httpx"
)

func writeRulePresetDocument(w http.ResponseWriter, status int, doc rulePresetDocument) {
	httpx.WriteJSON(w, status, struct {
		ActiveID  string               `json:"active_id"`
		Presets   []rulePreset         `json:"presets"`
		Accounts  []ruleAccountBinding `json:"accounts"`
		UpdatedAt string               `json:"updated_at"`
	}{
		ActiveID:  doc.ActiveID,
		Presets:   doc.Presets,
		Accounts:  doc.Accounts,
		UpdatedAt: doc.UpdatedAt,
	})
}

func writeRuleRevisionConflict(w http.ResponseWriter, conflict *ruleRevisionConflictError) {
	httpx.WriteJSON(w, http.StatusConflict, map[string]any{
		"error":             conflict.Error(),
		"code":              "revision_conflict",
		"rule_id":           conflict.RuleID,
		"expected_revision": conflict.ExpectedRevision,
		"current_revision":  conflict.CurrentRevision,
		"changed_paths":     conflict.ChangedPaths,
	})
}

func writeAccountRevisionConflict(w http.ResponseWriter, conflict *accountRevisionConflictError) {
	httpx.WriteJSON(w, http.StatusConflict, map[string]any{
		"error":             conflict.Error(),
		"code":              "binding_revision_conflict",
		"account_id":        conflict.AccountID,
		"expected_revision": conflict.ExpectedRevision,
		"current_revision":  conflict.CurrentRevision,
		"current_active_id": conflict.CurrentActiveID,
		"changed_paths":     []string{"active_rule"},
	})
}

// RouteOptions 规则接口装配时由主入口注入的鉴权与写暂停门禁。
type RouteOptions struct {
	AdminGuard   func(http.HandlerFunc) http.HandlerFunc
	WritesActive func(http.ResponseWriter) bool
}

func RegisterHandlers(mux *http.ServeMux, store *Store, opts RouteOptions) {
	guard := opts.AdminGuard
	if guard == nil {
		guard = func(next http.HandlerFunc) http.HandlerFunc { return next }
	}
	writesActive := opts.WritesActive
	if writesActive == nil {
		writesActive = func(http.ResponseWriter) bool { return true }
	}

	mux.HandleFunc("GET /api/rules/active", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		preset, err := store.activeForAccount(r.URL.Query().Get("account"))
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, err.Error())
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"preset": preset})
	})

	mux.HandleFunc("GET /api/rules/presets", func(w http.ResponseWriter, r *http.Request) {
		doc, err := store.list()
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeRulePresetCatalog(w, http.StatusOK, doc)
	})

	mux.HandleFunc("POST /api/rules/admin/login", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteError(w, http.StatusGone, "规则后台密码入口已移除，请使用已登录账号和角色权限")
	})

	mux.HandleFunc("GET /api/rules/admin/presets", guard(func(w http.ResponseWriter, r *http.Request) {
		doc, err := store.list()
		if err != nil {
			httpx.WriteError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeRulePresetDocument(w, http.StatusOK, doc)
	}))

	mux.HandleFunc("POST /api/rules/admin/presets", guard(func(w http.ResponseWriter, r *http.Request) {
		if !writesActive(w) {
			return
		}
		var req rulePreset
		r.Body = http.MaxBytesReader(w, r.Body, 128<<10)
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		if err := validateRulePresetPayload(req); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		if req.BaseRevision == nil {
			httpx.WriteJSON(w, http.StatusPreconditionRequired, map[string]any{
				"error": "缺少 base_revision；请重新加载规则后再保存",
				"code":  "precondition_required",
			})
			return
		}
		if *req.BaseRevision < 0 {
			httpx.WriteError(w, http.StatusBadRequest, "base_revision 不能小于 0")
			return
		}
		doc, err := store.upsertAtRevision(req, *req.BaseRevision)
		if err != nil {
			if conflict, ok := err.(*ruleRevisionConflictError); ok {
				writeRuleRevisionConflict(w, conflict)
				return
			}
			httpx.WriteError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeRulePresetDocument(w, http.StatusOK, doc)
	}))

	mux.HandleFunc("PUT /api/rules/admin/active", guard(func(w http.ResponseWriter, r *http.Request) {
		if !writesActive(w) {
			return
		}
		var req struct {
			ID           string `json:"id"`
			AccountID    string `json:"account_id"`
			BaseRevision *int   `json:"base_revision"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpx.WriteError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		if req.BaseRevision == nil {
			httpx.WriteJSON(w, http.StatusPreconditionRequired, map[string]any{
				"error": "缺少 base_revision；请重新加载账号绑定后再操作",
				"code":  "precondition_required",
			})
			return
		}
		if *req.BaseRevision < 0 {
			httpx.WriteError(w, http.StatusBadRequest, "base_revision 不能小于 0")
			return
		}
		doc, err := store.setActiveForAccountAtRevision(req.AccountID, req.ID, *req.BaseRevision)
		if err != nil {
			if conflict, ok := err.(*accountRevisionConflictError); ok {
				writeAccountRevisionConflict(w, conflict)
				return
			}
			httpx.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeRulePresetDocument(w, http.StatusOK, doc)
	}))

	mux.HandleFunc("DELETE /api/rules/admin/presets/{id}", guard(func(w http.ResponseWriter, r *http.Request) {
		if !writesActive(w) {
			return
		}
		doc, err := store.delete(r.PathValue("id"))
		if err != nil {
			httpx.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeRulePresetDocument(w, http.StatusOK, doc)
	}))
}
