package main

import (
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strings"
)

const (
	publishSyncServiceTokenEnv  = "PUBLISH_SYNC_SERVICE_TOKEN"
	publishSyncServiceHeader    = "X-Publish-Sync-Token"
	publishAdminServiceTokenEnv = "PUBLISH_ADMIN_SERVICE_TOKEN"
	publishAdminServiceHeader   = "X-Publish-Admin-Token"
	publishHTTPReviewEnv        = "PUBLISH_HTTP_REVIEW_ENABLED"
	publishHTTPReviewerEnv      = "PUBLISH_HTTP_REVIEWER_OPEN_ID"
)

var publishClassifierVersionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

func publishSyncServiceToken() string {
	return strings.TrimSpace(os.Getenv(publishSyncServiceTokenEnv))
}

func publishSyncServiceTokenConfigured() bool {
	return publishSyncServiceToken() != ""
}

func publishAdminServiceToken() string {
	return strings.TrimSpace(os.Getenv(publishAdminServiceTokenEnv))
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
	return requirePublishAdmin(w, r, auth)
}

func publishHTTPReviewEnabled() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(publishHTTPReviewEnv))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

func publishHTTPReviewerOpenID() string {
	return strings.TrimSpace(os.Getenv(publishHTTPReviewerEnv))
}

// validatePublishMachineEvidence 机器入口只收链接（红线 33），监控端给出「普通文章」的分类证据，
// 正文由本服务按链接自己抓。
func validatePublishMachineEvidence(contentKind, classification, classifierVersion string) error {
	if contentKind != "article" || classification != "ordinary_confirmed" {
		return fmt.Errorf("machine sync requires positive ordinary article classification evidence")
	}
	classifierVersion = strings.TrimSpace(classifierVersion)
	if !publishClassifierVersionPattern.MatchString(classifierVersion) {
		return fmt.Errorf("machine sync requires a valid classifier version")
	}
	return nil
}
