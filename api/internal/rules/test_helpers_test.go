package rules

import (
	"net/http"
	"strings"

	"fbif-wechat-layout/api/internal/httpx"
)

func registerTestRuleHandlers(mux *http.ServeMux, store *Store, adminToken string) {
	RegisterHandlers(mux, store, RouteOptions{
		AdminGuard: func(next http.HandlerFunc) http.HandlerFunc {
			return func(w http.ResponseWriter, r *http.Request) {
				got := strings.TrimSpace(r.Header.Get("X-Publish-Admin-Token"))
				if !httpx.ConstantTimeMatch(got, adminToken) {
					httpx.WriteError(w, http.StatusUnauthorized, "unauthorized")
					return
				}
				next(w, r)
			}
		},
	})
}
