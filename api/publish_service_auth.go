package main

import (
	"fmt"
	"regexp"
	"strings"
)

const (
	publishSyncServiceHeader  = "X-Publish-Sync-Token"
	publishAdminServiceHeader = "X-Publish-Admin-Token"
)

var publishClassifierVersionPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`)

func publishSyncServiceTokenConfigured() bool {
	return publishSyncServiceToken() != ""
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
