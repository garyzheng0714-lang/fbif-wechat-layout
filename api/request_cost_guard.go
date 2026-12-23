package main

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/httpx"
)

const (
	costGuardAllowed     = httpx.CostGuardAllowed
	costGuardRateLimited = httpx.CostGuardRateLimited
	costGuardBusy        = httpx.CostGuardBusy
)

type requestCostGuard = httpx.CostGuard

func newRequestCostGuard(limit int, window time.Duration, maxConcurrent int) *requestCostGuard {
	return httpx.NewCostGuard(limit, window, maxConcurrent)
}

var (
	imageUploadCostGuard = newRequestCostGuard(120, time.Minute, 6)
	docConvertCostGuard  = newRequestCostGuard(10, 10*time.Minute, 2)
)

func validExpensiveCredential(r *http.Request) bool {
	want := expensiveAPIToken()
	got := strings.TrimSpace(r.Header.Get("X-Expensive-API-Token"))
	if got == "" {
		got = bearerCredential(r)
	}
	if constantTimeCredentialMatch(got, want) {
		return true
	}
	// 网站发布服务本来就持有 RENDER_TOKEN，只对图片转存这一条路复用该服务凭证。
	return r.URL.Path == "/api/oss-upload" &&
		constantTimeCredentialMatch(bearerCredential(r), renderToken())
}

func bearerCredential(r *http.Request) string { return httpx.BearerToken(r) }

func expensiveRoute(auth *authService, guard *requestCostGuard, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !validExpensiveCredential(r) {
			if status, code, message := expensiveSessionDenial(auth, r); status != 0 {
				writeAuthError(w, status, code, message)
				return
			}
		}

		release, reason := guard.Acquire(expensiveClientKey(r), time.Now())
		switch reason {
		case costGuardRateLimited:
			w.Header().Set("Retry-After", "60")
			writeError(w, http.StatusTooManyRequests, "请求过于频繁，请稍后重试")
			return
		case costGuardBusy:
			w.Header().Set("Retry-After", "2")
			writeError(w, http.StatusServiceUnavailable, "服务正忙，请稍后重试")
			return
		}
		defer release()
		next(w, r)
	}
}

func expensiveSessionDenial(auth *authService, r *http.Request) (int, string, string) {
	if auth == nil {
		return http.StatusUnauthorized, "authentication_required", "请先登录"
	}
	if _, err := auth.currentUser(r); err != nil {
		if errors.Is(err, errAuthenticationRequired) {
			return http.StatusUnauthorized, "authentication_required", "请先登录"
		}
		return http.StatusServiceUnavailable, "auth_unavailable", "账号服务暂不可用，请稍后重试"
	}
	if !sameOrigin(r) {
		return http.StatusForbidden, "invalid_request_origin", "请求来源无效，请刷新页面后重试"
	}
	return 0, "", ""
}

func expensiveClientKey(r *http.Request) string { return httpx.ClientKey(r) }
