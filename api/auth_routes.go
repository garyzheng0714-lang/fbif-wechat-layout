package main

// auth_routes.go — 接口的门在注册处套上（withPublishAdmin、withRuleAdmin、withSuperAdmin、
// withServiceToken、withSubmitOrAdmin），看 mux.HandleFunc 那一行就知道谁能调。
// 登录、角色类错误回什么状态码和代码只在 authFailures 一张表，各接口只按场景换提示语；
// 凭证比对只走 constantTimeCredentialMatch；任务和配置里记的「谁干的」只由 authActor 推。

import (
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"

	"fbif-wechat-layout/api/internal/plaintext"
)

// authFailures 登录服务核对不了这个人回 503，不当没登录（auth_service.go errLoginUnavailable）。
var authFailures = []struct {
	err    error
	status int
	code   string
}{
	{errAuthenticationRequired, http.StatusUnauthorized, "authentication_required"},
	{errLoginUnavailable, http.StatusServiceUnavailable, "login_service_unavailable"},
	{errFeishuLoginRequired, http.StatusForbidden, "feishu_login_required"},
	{errFeishuGrantRequired, http.StatusForbidden, "feishu_grant_required"},
	{errRuleAdminRequired, http.StatusForbidden, "rule_admin_required"},
	{errSuperAdminRequired, http.StatusForbidden, "super_admin_required"},
	{errFoodTalksPublishRequired, http.StatusForbidden, "foodtalks_publish_required"},
}

func authErrorStatus(err error) (int, string, bool) {
	for _, f := range authFailures {
		if errors.Is(err, f.err) {
			return f.status, f.code, true
		}
	}
	return 0, "", false
}

// authErrorResponse 给自带提示语的接口用：表里有、这个接口也写了提示语才算认得，其余由接口自己兜。
func authErrorResponse(err error, messages map[string]string) (int, string, string, bool) {
	status, code, ok := authErrorStatus(err)
	if !ok {
		return 0, "", "", false
	}
	message, ok := messages[code]
	if !ok {
		return 0, "", "", false
	}
	return status, code, message, true
}

// writeRuleAdminAccessError 后台接口回 {"error":代码}；表外的错（读用户库失败）回 500 原文。
func writeRuleAdminAccessError(w http.ResponseWriter, err error) {
	if status, code, ok := authErrorStatus(err); ok {
		writeError(w, status, code)
		return
	}
	writeError(w, http.StatusInternalServerError, err.Error())
}

func constantTimeCredentialMatch(got, want string) bool {
	return want != "" && len(got) == len(want) &&
		subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// ciAdminToken CI 操作令牌（X-Publish-Admin-Token）在哪类接口算管理员。
type ciAdminToken int

const (
	// ciTokenAnyEnv 发布接口：部署事务在正式服务器上拿它查 readiness（红线 27），所以哪个环境都认、先于会话看。
	ciTokenAnyEnv ciAdminToken = iota
	// ciTokenUnitTestOnly 规则接口：只给没装登录的单元测试 mux，正式入口总带 authService，只认登录角色。
	ciTokenUnitTestOnly
)

func requireAdmin(w http.ResponseWriter, r *http.Request, auth *authService, policy ciAdminToken) bool {
	ciToken := func() bool {
		return constantTimeCredentialMatch(strings.TrimSpace(r.Header.Get(publishAdminServiceHeader)), publishAdminServiceToken())
	}
	if policy == ciTokenAnyEnv && ciToken() {
		return true
	}
	if auth != nil {
		if _, err := auth.requireRuleAdmin(r); err != nil {
			writeRuleAdminAccessError(w, err)
			return false
		}
		return true
	}
	if policy == ciTokenUnitTestOnly && !productionRuntime() && ciToken() {
		return true
	}
	writeError(w, http.StatusUnauthorized, "authentication_required")
	return false
}

func requirePublishServiceToken(w http.ResponseWriter, r *http.Request) bool {
	if !publishSyncServiceTokenConfigured() {
		writeError(w, http.StatusServiceUnavailable, publishSyncServiceTokenEnv+" is not configured")
		return false
	}
	if !constantTimeCredentialMatch(strings.TrimSpace(r.Header.Get(publishSyncServiceHeader)), publishSyncServiceToken()) {
		writeError(w, http.StatusUnauthorized, "publish sync service token required")
		return false
	}
	return true
}

// requirePublishSubmitOrAdmin 给机器调用方最小的 submit/status 权限；人工操作
// 使用登录会话角色，机器凭证不能借此进入 review/retry/reconcile/rules 管理面。
func requirePublishSubmitOrAdmin(w http.ResponseWriter, r *http.Request, auth *authService) bool {
	if strings.TrimSpace(r.Header.Get(publishSyncServiceHeader)) != "" {
		return requirePublishServiceToken(w, r)
	}
	return requireAdmin(w, r, auth, ciTokenAnyEnv)
}

func requireSuperAdminRequest(w http.ResponseWriter, r *http.Request, auth *authService) bool {
	if auth == nil {
		writeRuleAdminAccessError(w, errAuthenticationRequired)
		return false
	}
	if _, err := auth.requireSuperAdmin(r); err != nil {
		writeRuleAdminAccessError(w, err)
		return false
	}
	return true
}

func requireFoodTalksPublisherRequest(w http.ResponseWriter, r *http.Request, auth *authService) bool {
	if auth == nil {
		writeRuleAdminAccessError(w, errAuthenticationRequired)
		return false
	}
	if _, err := auth.requireFoodTalksPublisher(r); err != nil {
		writeRuleAdminAccessError(w, err)
		return false
	}
	return true
}

func gated(gate func(http.ResponseWriter, *http.Request) bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if gate(w, r) {
			next(w, r)
		}
	}
}

// withPublishAdmin 发布后台：规则管理员，或 CI 操作令牌（任何环境）。
func withPublishAdmin(auth *authService, next http.HandlerFunc) http.HandlerFunc {
	return gated(func(w http.ResponseWriter, r *http.Request) bool {
		return requireAdmin(w, r, auth, ciTokenAnyEnv)
	}, next)
}

// withRuleAdmin 规则后台：规则管理员；CI 操作令牌只在没装登录的单元测试里认。
func withRuleAdmin(auth *authService, next http.HandlerFunc) http.HandlerFunc {
	return gated(func(w http.ResponseWriter, r *http.Request) bool {
		return requireAdmin(w, r, auth, ciTokenUnitTestOnly)
	}, next)
}

// withSuperAdmin 只放超级管理员；普通管理员和服务令牌都不行。
func withSuperAdmin(auth *authService, next http.HandlerFunc) http.HandlerFunc {
	return gated(func(w http.ResponseWriter, r *http.Request) bool {
		return requireSuperAdminRequest(w, r, auth)
	}, next)
}

// withFoodTalksPublisher 只放具备官网发稿/审改权限的编辑（fail-closed）。
func withFoodTalksPublisher(auth *authService, next http.HandlerFunc) http.HandlerFunc {
	return gated(func(w http.ResponseWriter, r *http.Request) bool {
		return requireFoodTalksPublisherRequest(w, r, auth)
	}, next)
}

// withServiceToken 只放持 PUBLISH_SYNC_SERVICE_TOKEN 的机器调用方。
func withServiceToken(next http.HandlerFunc) http.HandlerFunc {
	return gated(requirePublishServiceToken, next)
}

// withSubmitOrAdmin 带了服务令牌头就只按服务令牌认，否则按发布后台认。
func withSubmitOrAdmin(auth *authService, next http.HandlerFunc) http.HandlerFunc {
	return gated(func(w http.ResponseWriter, r *http.Request) bool {
		return requirePublishSubmitOrAdmin(w, r, auth)
	}, next)
}

// authActor 这次请求是谁，写进任务、配置记录用；没登录（含 CI 令牌）时 ok=false。
type authActor struct {
	user authUser
	ok   bool
}

func requestActor(r *http.Request, auth *authService) authActor {
	if auth == nil {
		return authActor{}
	}
	user, err := auth.currentUser(r)
	return authActor{user: user, ok: err == nil}
}

// feishuOpenID 飞书登录的人的 open_id；不是飞书登录的空。
func (a authActor) feishuOpenID() string {
	if !a.ok || feishuAppFor(a.user.ID) == "" {
		return ""
	}
	return strings.TrimSpace(a.user.FeishuOpenID)
}

// id 发布链路配置、手改周报记 open_id，没有就记账号 id，没登录记空。
func (a authActor) id() string {
	if !a.ok {
		return ""
	}
	return plaintext.FirstNonEmpty(a.feishuOpenID(), strings.TrimSpace(a.user.ID))
}

// openIDOr 下线、重新发布、更新到最新记 open_id；CI 令牌或非飞书登录记 fallback。
func (a authActor) openIDOr(fallback string) string {
	return plaintext.FirstNonEmpty(a.feishuOpenID(), fallback)
}

// label 外发改稿给人看的「名字（open_id）」，没有 open_id 就只记名字或账号 id。
func (a authActor) label() string {
	name := strings.TrimSpace(a.user.Name)
	if id := strings.TrimSpace(a.user.FeishuOpenID); id != "" {
		return plaintext.FirstNonEmpty(name, "飞书用户") + "（" + id + "）"
	}
	return plaintext.FirstNonEmpty(name, a.user.ID)
}
