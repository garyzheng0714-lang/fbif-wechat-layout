package jobline

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestIndexKeepsIndependentJobsAndDurableFormat(t *testing.T) {
	type record struct {
		ID   int64
		Data map[string][]string
	}
	s := &Store[record]{}
	s.Setup(filepath.Join(t.TempDir(), "jobs.json"), Spec[record]{
		IndexJobs: true, ID: func(j record) int64 { return j.ID }, Tmp: ".tmp-*",
		Stamp: func(*record) bool { return false }, Changed: func([]record, *record, record, time.Time) {},
	})
	doc := Doc[record]{NextID: 3, Jobs: []record{{1, map[string][]string{"title": {"饮品 & 茶"}}}, {2, nil}}}
	if err := s.WriteLocked(doc); err != nil {
		t.Fatal(err)
	}
	writes := 0
	s.OnWrite(func() { writes++ })
	first, err := s.ByID(1)
	if err != nil {
		t.Fatal(err)
	}
	first.Data["title"][0] = "不能泄漏"
	if _, ok, err := s.UpdateIf(1, func(j record) bool { j.Data["title"][0] = "冲突"; return false }, nil); ok || err != nil {
		t.Fatal(ok, err)
	}
	for _, id := range []int64{2, 1, 2} {
		doc.Jobs[id-1].Data = map[string][]string{"title": {"<新稿>"}}
		got, err := s.Update(id, func(j *record) { j.Data = map[string][]string{"title": {"<新稿>"}} })
		if err != nil {
			t.Fatal(err)
		}
		got.Data["title"][0] = "外部修改"
		want, _ := json.MarshalIndent(doc, "", "  ")
		data, err := os.ReadFile(s.Path)
		if err != nil || !bytes.Equal(data, append(want, '\n')) {
			t.Fatal("任务串改或磁盘格式变化", err, string(data))
		}
	}
	if writes != 3 {
		t.Fatal("写后通知次数", writes)
	}
	s.Spec.Tmp = "missing/invalid"
	if _, err := s.Update(1, func(j *record) { j.Data = nil }); err == nil || writes != 3 {
		t.Fatal("写失败不能发通知", err, writes)
	}
	if j, err := s.ByID(1); err != nil || j.Data == nil {
		t.Fatal("未落盘改动进入缓存", j, err)
	}
}

func TestIndexRecognizesReplacementAndCorruption(t *testing.T) {
	s := newTestStore(t)
	s.Line.IndexJobs = true
	doc := Doc[testJob]{NextID: 2, Jobs: []testJob{{ID: 1, Stage: "old"}}}
	if err := s.WriteLocked(doc); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(s.Path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.ByID(1); err != nil {
		t.Fatal(err)
	}
	doc.Jobs[0].Stage = "new"
	if err := s.WriteLocked(doc); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(s.Path, before.ModTime(), before.ModTime()); err != nil {
		t.Fatal(err)
	}
	if j, err := s.ByID(1); err != nil || j.Stage != "new" {
		t.Fatal("相同大小和时间的替换被忽略", j, err)
	}
	if err := os.WriteFile(s.Path, []byte("{"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadOnlyJobs(); err == nil {
		t.Fatal("文件损坏时仍然放行")
	}
	if _, err := s.Update(1, func(*testJob) {}); err == nil {
		t.Fatal("覆盖了损坏的任务库")
	}
}
