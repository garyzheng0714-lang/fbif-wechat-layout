package main

import "testing"

func TestReprintForcedReleaseKeepsBlockAndChecksDuplicates(t *testing.T) {
	var ev reviewEvidence
	perm := reprintPermission{Action: "block", Reason: "测试名单阻断", Aliases: map[string]string{"示例": "示例"}}
	if !recordReprintPermission(&ev, perm, true) {
		t.Error("强制审批进入发布时仍需查重")
	}
	if ev.prohibited != perm.Reason || ev.manual != "" {
		t.Errorf("应保留原阻断结论，prohibited=%q manual=%q", ev.prohibited, ev.manual)
	}
}

func TestReprintNonForcedPermissionDecisions(t *testing.T) {
	var blocked, manual, allowed reviewEvidence
	perm := reprintPermission{Action: "block", Reason: "名单禁止", Aliases: map[string]string{"示例": "示例"}}
	if recordReprintPermission(&blocked, perm, false) || blocked.prohibited != perm.Reason {
		t.Error("普通名单阻断仍应立即返回")
	}
	perm.Action, perm.Reason = "review", "需要人工确认"
	if !recordReprintPermission(&manual, perm, false) || manual.manual != perm.Reason {
		t.Error("人工确认仍需查重并保留原因")
	}
	perm.Action, perm.Reason = "allow", "允许"
	if !recordReprintPermission(&allowed, perm, false) || allowed.manual != "" || allowed.prohibited != "" {
		t.Error("名单通过仍需查重")
	}
}
