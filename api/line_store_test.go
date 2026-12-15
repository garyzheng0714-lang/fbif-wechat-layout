package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/durable"
)

// testdata/stores 里的样例是改成共用任务库之前的代码写出来的：读出来原样写回，盘上一字不差。
func TestStoreFilesRoundTripByteIdentical(t *testing.T) {
	cases := []struct {
		file string
		save func(path string) error
	}{
		{"publish-jobs.json", func(path string) error { return roundTrip(&newPublishJobStore(path).Doc) }},
		{"flash-jobs.json", func(path string) error { return roundTrip(&newFlashJobStore(path).Doc) }},
		{"contrib-jobs-test.json", func(path string) error {
			return roundTrip(&newContribJobStore(contribLine{name: "test"}, path).Doc)
		}},
		{"publish-repost-sources.json", func(path string) error { return roundTrip(&newPublishRepostSourceStore(path).Doc) }},
		{"publish-edit-reports.json", func(path string) error { return roundTrip(&newPublishEditReportStore(path).Doc) }},
		{"publish-delivery.json", func(path string) error {
			s := newPublishDeliverySettingsStore(path)
			settings, err := s.Read()
			if err != nil {
				return err
			}
			return s.write(settings)
		}},
	}
	for _, tc := range cases {
		t.Run(tc.file, func(t *testing.T) {
			want, err := os.ReadFile(filepath.Join("testdata", "stores", tc.file))
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), tc.file)
			if err := os.WriteFile(path, want, 0o600); err != nil {
				t.Fatal(err)
			}
			if err := tc.save(path); err != nil {
				t.Fatal(err)
			}
			got, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(got, want) {
				t.Fatalf("写回后和原文件不一样：\n%s", got)
			}
		})
	}
}

func roundTrip[D any](d *durable.Doc[D]) error {
	d.Mu.Lock()
	defer d.Mu.Unlock()
	doc, err := d.ReadLocked()
	if err != nil {
		return err
	}
	return d.WriteLocked(doc)
}

// 旧版代码写下的样子（云梭旧 lane 没走完、过期卡进了死信）打开任务库时改一遍并写回，之后每次读不再重跑。
func TestPublishJobStoreMigratesOnOpen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "publish-jobs.json")
	legacy := `{"next_id": 2, "jobs": [{"id": 1, "stage": "published", "notification_state": "dead_letter", "notification_error": "飞书 code=230031",
		"external_distribution_lanes": [{"account_id": "recLegacy", "name": "头条号", "state": "queued"}]}]}`
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	store := newPublishJobStore(path)
	writes := 0
	store.OnWrite(func() { writes++ })
	for range 2 {
		job, err := store.ByID(1)
		if err != nil {
			t.Fatal(err)
		}
		if job.NotificationState != publishNotificationStateExpired || job.ExternalDistributionLanes[0].State != publishExternalDistributionReconciliationRequired {
			t.Fatalf("打开时应迁好：%+v", job)
		}
	}
	if writes != 1 {
		t.Fatalf("迁移只在打开时写回一次，写了 %d 次", writes)
	}
	disk, _ := os.ReadFile(path)
	if !strings.Contains(string(disk), `"notification_state": "expired"`) || strings.Contains(string(disk), "230031") {
		t.Fatalf("迁好的要落盘：%s", disk)
	}
}
