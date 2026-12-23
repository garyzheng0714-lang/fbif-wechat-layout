package durable

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type sampleDoc struct {
	Version int      `json:"version"`
	Items   []string `json:"items"`
}

func newTestDoc(path string) *Doc[sampleDoc] {
	return &Doc[sampleDoc]{
		Path: path,
		Spec: Spec[sampleDoc]{
			Tmp:     ".sample-*.tmp",
			DirPerm: 0o755,
			Fresh:   func() sampleDoc { return sampleDoc{Version: 1} },
			Fail:    Corrupt("样例文档"),
		},
	}
}

func TestWriteFileFullSyncAndAtomicRename(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "sub", "data.json")
	if _, err := writeFile(path, ".data-*.tmp", []byte("{\"ok\":true}\n"), 0o755, true); err != nil {
		t.Fatalf("writeFile(syncDisk=true) failed: %v", err)
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != "{\"ok\":true}\n" {
		t.Fatalf("unexpected file content: %q err=%v", got, err)
	}
}

func TestDocCacheHitAndExternalInvalidation(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "doc.json")
	doc := newTestDoc(path)

	writes := 0
	doc.OnWrite(func() { writes++ })

	doc.Mu.Lock()
	err := doc.WriteLocked(sampleDoc{Version: 2, Items: []string{"a"}})
	doc.Mu.Unlock()
	if err != nil || writes != 1 {
		t.Fatalf("WriteLocked err=%v writes=%d", err, writes)
	}

	// Read returns an independent copy (mutating caller slice must not corrupt cache).
	got1, err := doc.Read()
	if err != nil || len(got1.Items) != 1 || got1.Items[0] != "a" {
		t.Fatalf("first read: %+v err=%v", got1, err)
	}
	got1.Items[0] = "mutated"
	got2, err := doc.Read()
	if err != nil || got2.Items[0] != "a" {
		t.Fatalf("cache was polluted by caller mutation: %+v err=%v", got2, err)
	}

	// External overwrite (different size + future mtime) must invalidate cache immediately.
	if err := os.WriteFile(path, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	future := time.Now().Add(2 * time.Second)
	_ = os.Chtimes(path, future, future)
	if _, err := doc.Read(); err == nil || !strings.Contains(err.Error(), "样例文档损坏") {
		t.Fatalf("expected corrupt error after external overwrite, got %v", err)
	}
}

func TestDocFirstReadMigrateAndSnapshot(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "legacy.json")
	if err := os.WriteFile(path, []byte("{\"version\":0,\"items\":[\"x\"]}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	migrated := 0
	doc := newTestDoc(path)
	doc.Spec.Migrate = func(d *sampleDoc) bool {
		if d.Version == 0 {
			d.Version = 2
			migrated++
			return true
		}
		return false
	}

	// Snapshot must not trigger migration.
	snap, err := doc.Snapshot()
	if err != nil || snap.Version != 0 || migrated != 0 {
		t.Fatalf("Snapshot should not migrate: %+v migrated=%d err=%v", snap, migrated, err)
	}
	// Read triggers migration once and writes back.
	got, err := doc.Read()
	if err != nil || got.Version != 2 || migrated != 1 {
		t.Fatalf("Read should migrate once: %+v migrated=%d err=%v", got, migrated, err)
	}
	got2, err := doc.Read()
	if err != nil || got2.Version != 2 || migrated != 1 {
		t.Fatalf("second Read should not re-migrate: %+v migrated=%d err=%v", got2, migrated, err)
	}
}

func TestDocCacheInvalidatesOnSameSizeSameMtimeAtomicRename(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	path := filepath.Join(dir, "doc.json")
	doc := newTestDoc(path)

	doc.Mu.Lock()
	err := doc.WriteLocked(sampleDoc{Version: 2, Items: []string{"aaa"}})
	doc.Mu.Unlock()
	if err != nil {
		t.Fatalf("WriteLocked: %v", err)
	}
	origInfo, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat orig: %v", err)
	}
	if got, err := doc.Read(); err != nil || len(got.Items) != 1 || got.Items[0] != "aaa" {
		t.Fatalf("primed read: %+v err=%v", got, err)
	}

	// Simulate an external process replacing the file via atomic rename with the exact same
	// byte length and mtime (e.g. coarse ext4 mtime tick or cp -p): inode changed, so cache must miss.
	origBytes, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read orig: %v", err)
	}
	replaced := strings.Replace(string(origBytes), `"aaa"`, `"bbb"`, 1)
	if len(replaced) != len(origBytes) {
		t.Fatalf("replacement byte length mismatch: %d vs %d", len(replaced), len(origBytes))
	}
	tmpPath := filepath.Join(dir, "external.tmp")
	if err := os.WriteFile(tmpPath, []byte(replaced), 0o600); err != nil {
		t.Fatalf("write tmp: %v", err)
	}
	if err := os.Chtimes(tmpPath, origInfo.ModTime(), origInfo.ModTime()); err != nil {
		t.Fatalf("chtimes tmp: %v", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		t.Fatalf("rename tmp: %v", err)
	}
	newInfo, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat replaced: %v", err)
	}
	if os.SameFile(origInfo, newInfo) {
		t.Fatalf("expected different inode after atomic rename")
	}
	if newInfo.Size() != origInfo.Size() || !newInfo.ModTime().Equal(origInfo.ModTime()) {
		t.Fatalf("precondition failed: size/mtime differed (%d/%v vs %d/%v)",
			newInfo.Size(), newInfo.ModTime(), origInfo.Size(), origInfo.ModTime())
	}

	got, err := doc.Read()
	if err != nil || len(got.Items) != 1 || got.Items[0] != "bbb" {
		t.Fatalf("stale cache hit after same-size/same-mtime rename: %+v err=%v", got, err)
	}
}

func TestDocConcurrentReadWrite(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "concurrent.json")
	doc := newTestDoc(path)

	doc.Mu.Lock()
	err := doc.WriteLocked(sampleDoc{Version: 1, Items: []string{"v1"}})
	doc.Mu.Unlock()
	if err != nil {
		t.Fatalf("initial write: %v", err)
	}

	const writers = 4
	const readers = 4
	const iters = 25
	var wg sync.WaitGroup
	errCh := make(chan error, writers+readers)

	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < iters; i++ {
				doc.Mu.Lock()
				cur, err := doc.ReadLocked()
				if err != nil {
					doc.Mu.Unlock()
					errCh <- err
					return
				}
				cur.Version++
				cur.Items = []string{fmt.Sprintf("w%d-%d", id, cur.Version)}
				err = doc.WriteLocked(cur)
				doc.Mu.Unlock()
				if err != nil {
					errCh <- err
					return
				}
			}
		}(w)
	}

	for r := 0; r < readers; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < iters*2; i++ {
				got, err := doc.Read()
				if err != nil {
					errCh <- err
					return
				}
				if got.Version < 1 || len(got.Items) != 1 {
					errCh <- fmt.Errorf("inconsistent read: %+v", got)
					return
				}
			}
		}()
	}

	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent error: %v", err)
	}
	final, err := doc.Read()
	if err != nil {
		t.Fatalf("final read: %v", err)
	}
	if want := 1 + writers*iters; final.Version != want {
		t.Fatalf("final version = %d, want %d", final.Version, want)
	}
}
