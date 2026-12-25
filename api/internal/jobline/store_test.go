package jobline

import (
	"path/filepath"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/statuscallback"
)

type testJob struct {
	ID       int64                 `json:"id"`
	Stage    string                `json:"stage"`
	ReadOnly bool                  `json:"read_only,omitempty"`
	Updated  string                `json:"updated,omitempty"`
	Callback statuscallback.Record `json:"callback,omitzero"`
}

func newTestStore(t *testing.T) *Store[testJob] {
	t.Helper()
	var s Store[testJob]
	s.Setup(filepath.Join(t.TempDir(), "jobs.json"), Spec[testJob]{
		What:     "测试任务",
		Tmp:      ".jobs-*.tmp",
		ReadOnly: func(j testJob) bool { return j.ReadOnly },
		ID:       func(j testJob) int64 { return j.ID },
		Callback: func(j *testJob) *statuscallback.Record { return &j.Callback },
		Stamp:    func(*testJob) bool { return false },
		Changed: func(_ []testJob, j *testJob, _ testJob, now time.Time) {
			j.Updated = now.UTC().Format(time.RFC3339)
		},
		Migrate: func(j *testJob) bool {
			if j.Stage == "legacy" {
				j.Stage = "migrated"
				return true
			}
			return false
		},
	})
	return &s
}

func TestObserveUpdatesOnlyAfterCommit(t *testing.T) {
	for _, indexed := range []bool{false, true} {
		s := newTestStore(t)
		s.Line.IndexJobs = indexed
		if err := s.WriteLocked(Doc[testJob]{Jobs: []testJob{{ID: 1, Stage: "ready"}, {ID: 2, Stage: "retired", ReadOnly: true}}}); err != nil {
			t.Fatal(err)
		}
		var notified int
		s.OnWrite(func() { notified++ })
		var stages []string
		if err := s.ObserveUpdates(func(j testJob) { stages = append(stages, j.Stage) }); err != nil {
			t.Fatal(err)
		}
		if len(stages) != 1 || stages[0] != "ready" {
			t.Fatalf("首次读取不应包含历史只读任务 %v", stages)
		}
		if _, ok, err := s.UpdateIf(1, func(testJob) bool { return false }, nil); err != nil || ok {
			t.Fatal("未通过条件的更新不应落盘")
		}
		if _, err := s.Update(1, func(j *testJob) { j.Stage = "approved" }); err != nil {
			t.Fatal(err)
		}
		s.Spec.Tmp = "invalid/temp-*"
		if _, err := s.Update(1, func(j *testJob) { j.Stage = "failed" }); err == nil {
			t.Fatal("应模拟写盘失败")
		}
		if len(stages) != 2 || stages[1] != "approved" || notified != 1 {
			t.Fatalf("只应收到成功写盘的变动，且原监控仍应收到通知 %v %d", stages, notified)
		}
	}
}

func TestStoreByIDListUpdateIfAndReadOnly(t *testing.T) {
	t.Parallel()
	s := newTestStore(t)

	s.Mu.Lock()
	err := s.WriteLocked(Doc[testJob]{
		NextID: 3,
		Jobs: []testJob{
			{ID: 1, Stage: "created"},
			{ID: 2, Stage: "archived", ReadOnly: true},
		},
	})
	s.Mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}

	got, err := s.ByID(1)
	if err != nil || got.Stage != "created" {
		t.Fatalf("ByID(1)=%+v err=%v", got, err)
	}
	if _, err := s.ByID(99); err == nil {
		t.Fatal("expected not found for missing id")
	}

	list, err := s.List()
	if err != nil || len(list) != 2 || list[0].ID != 2 || list[1].ID != 1 {
		t.Fatalf("List should be newest-first: %+v err=%v", list, err)
	}

	// UpdateIf condition false -> no swap, no write.
	_, swapped, err := s.UpdateIf(1, func(j testJob) bool { return j.Stage == "other" }, func(j *testJob) {
		j.Stage = "should_not_happen"
	})
	if err != nil || swapped {
		t.Fatalf("expected swapped=false err=nil, got swapped=%v err=%v", swapped, err)
	}

	// UpdateIf condition true -> swap succeeds and sets Updated.
	updated, swapped, err := s.UpdateIf(1, func(j testJob) bool { return j.Stage == "created" }, func(j *testJob) {
		j.Stage = "done"
	})
	if err != nil || !swapped || updated.Stage != "done" || updated.Updated == "" {
		t.Fatalf("unexpected UpdateIf result: %+v swapped=%v err=%v", updated, swapped, err)
	}

	// ReadOnly job refuses mutation.
	if _, err := s.Update(2, func(j *testJob) { j.Stage = "hacked" }); err == nil {
		t.Fatal("expected error mutating read-only job")
	}
}
