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
