package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
)

func handleUnknownAPI(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusNotFound, map[string]string{
		"error": "API endpoint not found",
		"code":  "api_not_found",
	})
}

func withSecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
		w.Header().Set("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
		proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
		if comma := strings.IndexByte(proto, ','); comma >= 0 {
			proto = strings.TrimSpace(proto[:comma])
		}
		if r.TLS != nil || proto == "https" {
			w.Header().Set("Strict-Transport-Security", "max-age=31536000")
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// sameOrigin 只防浏览器跨站借 cookie：Origin/Referer 谁都能填，不能当登录。
// 缺这两个头一律不算同源。
func sameOrigin(r *http.Request) bool {
	expectedScheme := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
	if comma := strings.IndexByte(expectedScheme, ','); comma >= 0 {
		expectedScheme = strings.TrimSpace(expectedScheme[:comma])
	}
	if expectedScheme != "http" && expectedScheme != "https" {
		if r.TLS != nil {
			expectedScheme = "https"
		} else {
			expectedScheme = "http"
		}
	}
	check := func(raw string) (matched, decided bool) {
		if raw == "" {
			return false, false
		}
		u, err := url.Parse(raw)
		if err != nil || u.Host == "" {
			return false, true
		}
		return u.Scheme == expectedScheme && strings.EqualFold(u.Host, r.Host), true
	}
	if ok, decided := check(r.Header.Get("Origin")); decided {
		return ok
	}
	if ok, decided := check(r.Header.Get("Referer")); decided {
		return ok
	}
	return false
}
