package main

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/durable"
)

func TestPublishEditReportRetryAfterPrewriteFailure(t *testing.T) {
	t.Setenv(publishNotificationAppsEnv, `[{"id":"test","name":"合成应用","app_id":"cli_test","app_secret":"test-only"}]`)
	p := newPublishTestEnv(t).pipeline
	p.deliverySettings = newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	if err := p.deliverySettings.write(publishDeliverySettings{
		AppProfileID: "test", ChatIDs: []string{"oc_test"}, EditReportOwnersApp: "test",
		EditReportOwners: []publishDistributionOwner{{OpenID: "ou_test", Name: "测试"}},
	}); err != nil {
		t.Fatal(err)
	}
	store := newPublishEditReportStore(filepath.Join(t.TempDir(), "reports.json"))
	p.editReports = store
	now := time.Date(2026, 10, 12, 5, 0, 0, 0, time.UTC)
	p.now = func() time.Time { return now }
	start, end := publishEditReportLastWeek(now)
	sends := 0
	p.editReportSender = func(context.Context, string, map[string]any) (string, error) {
		sends++
		return "om_test", nil
	}

	// 首次记录尝试成功后，只让下一次创建临时文件失败。最终的失败状态仍能正常落盘。
	pattern := store.Spec.Tmp
	failures := 0
	store.OnWrite(func() {
		if failures == 0 {
			store.Spec.Tmp = "invalid/path-*"
		}
	})
	store.Spec.Fail = func(op durable.Op, _ string, err error) error {
		if op == durable.OpWrite {
			failures++
			store.Spec.Tmp = pattern
		}
		return err
	}
	ctx := context.Background()
	first, _, err := p.deliverPublishEditReport(ctx, start, end, "", false)
	if err == nil || failures != 1 || sends != 0 || first.State != publishEditReportStateFailed {
		t.Fatalf("预写失败前不得发送，failures=%d sends=%d state=%s err=%v", failures, sends, first.State, err)
	}
	saved, ok, err := store.get(first.Week)
	if err != nil || !ok || saved.Attempts != 1 || saved.State != publishEditReportStateFailed ||
		len(first.Unconfirmed) != 0 || len(saved.Unconfirmed) != 0 || len(saved.MessageIDs) != 0 {
		t.Errorf("未尝试发送的人不能被记成回执不明，err=%v saved=%+v", err, saved)
	}

	now = now.Add(time.Hour)
	retry, _, err := p.deliverPublishEditReport(ctx, start, end, "", false)
	if err != nil || sends != 1 || retry.Attempts != 2 || retry.State != publishEditReportStateSent || retry.MessageIDs["ou_test"] != "om_test" {
		t.Fatalf("未发送应能在去重期后正常重试一次，sends=%d err=%v retry=%+v", sends, err, retry)
	}
}
