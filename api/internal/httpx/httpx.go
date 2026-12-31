// Package httpx 汇总各业务域共用的轻量 HTTP 工具：JSON 响应、同源与安全头、站点前缀、常量时间令牌比对、免登录链接签名与高开销限流守卫。
package httpx

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

const ForwardedPrefixHeader = "X-Forwarded-Prefix"

var forwardedPrefixPattern = regexp.MustCompile(`^/[a-z0-9-]+$`)

func WriteJSON(w http.ResponseWriter, status int, v any) error {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(v)
}

func WriteError(w http.ResponseWriter, status int, msg string) {
	WriteJSON(w, status, map[string]string{"error": msg})
}

func HandleUnknownAPI(w http.ResponseWriter, _ *http.Request) {
	WriteJSON(w, http.StatusNotFound, map[string]string{
		"error": "API endpoint not found",
		"code":  "api_not_found",
	})
}

func WithSecurityHeaders(next http.Handler) http.Handler {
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

func NoStore(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		next(w, r)
	}
}

// SameOrigin 只防浏览器跨站借 cookie：Origin/Referer 谁都能填，不能当登录。缺这两个头一律不算同源。
func SameOrigin(r *http.Request) bool {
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

func ConstantTimeMatch(got, want string) bool {
	return want != "" && len(got) == len(want) &&
		subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

func BearerToken(r *http.Request) string {
	const bearer = "Bearer "
	authorization := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authorization) <= len(bearer) || !strings.EqualFold(authorization[:len(bearer)], bearer) {
		return ""
	}
	return strings.TrimSpace(authorization[len(bearer):])
}

// SiteBase 这次请求的页面挂在哪段路径下：根上是 "/"，经 work.fbif.com/layout/ 来的是 "/layout/"。
func SiteBase(r *http.Request) string {
	if prefix := r.Header.Get(ForwardedPrefixHeader); forwardedPrefixPattern.MatchString(prefix) {
		return prefix + "/"
	}
	return "/"
}

// SitePath 浏览器在这次请求里看到的站内地址：p 按站点根写（/auth/login），挂在 /layout/ 下就成 /layout/auth/login。
func SitePath(r *http.Request, p string) string {
	return SiteBase(r) + strings.TrimPrefix(p, "/")
}

// SiteOrigin 人用界面的源（协议加域名）。
func SiteOrigin(site string) string {
	u, err := url.Parse(site)
	if err != nil || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

func IsHTTPURL(raw string) bool {
	u := strings.TrimSpace(raw)
	return strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://")
}

// LinkSignature 免登录链接的签名：HMAC-SHA256，钥匙由 secret 按用途派生独立子密钥（"fbif-"+purpose）。
func LinkSignature(secret, purpose string, parts ...string) string {
	if secret == "" {
		return ""
	}
	derived := sha256.Sum256(append([]byte("fbif-"+purpose+"\x00"), []byte(secret)...))
	mac := hmac.New(sha256.New, derived[:])
	mac.Write([]byte(purpose + ":" + strings.Join(parts, ":")))
	return hex.EncodeToString(mac.Sum(nil))
}
