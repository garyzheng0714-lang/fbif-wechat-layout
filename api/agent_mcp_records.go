package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/durable"
)

type agentRecordStore struct {
	dir string
	now func() time.Time
	mu  sync.Mutex
}

func openAgentRecords(dir string, now func() time.Time) (*agentRecordStore, error) {
	if err := os.MkdirAll(filepath.Join(dir, "uploads"), 0o700); err != nil {
		return nil, err
	}
	s := &agentRecordStore{dir: dir, now: now}
	// 等着传的地址只在内存里：重启后旧的上传文件没人认了。
	if entries, err := os.ReadDir(filepath.Join(dir, "uploads")); err == nil {
		for _, e := range entries {
			_ = os.Remove(filepath.Join(dir, "uploads", e.Name()))
		}
	}
	s.mu.Lock()
	s.gcLocked()
	s.mu.Unlock()
	return s, nil
}

func (s *agentRecordStore) jsonPath(id string) string   { return filepath.Join(s.dir, id+".json") }
func (s *agentRecordStore) filePath(id string) string   { return filepath.Join(s.dir, id+".file") }
func (s *agentRecordStore) uploadPath(id string) string { return filepath.Join(s.dir, "uploads", id) }

func (s *agentRecordStore) save(rec agentRecord, file []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.gcLocked()
	if rec.Kind == agentKindWord {
		if err := durable.WriteFileAtomic(s.filePath(rec.ID), file); err != nil {
			return err
		}
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	return durable.WriteFileAtomic(s.jsonPath(rec.ID), raw)
}

func (s *agentRecordStore) update(id string, fn func(*agentRecord)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	rec, ok, err := s.loadLocked(id)
	if err != nil {
		return err
	}
	if !ok {
		return os.ErrNotExist
	}
	fn(&rec)
	raw, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	return durable.WriteFileAtomic(s.jsonPath(id), raw)
}

func (s *agentRecordStore) load(id string) (agentRecord, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked(id)
}

func (s *agentRecordStore) loadLocked(id string) (agentRecord, bool, error) {
	if !agentIDPattern.MatchString(id) {
		return agentRecord{}, false, nil
	}
	raw, err := os.ReadFile(s.jsonPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return agentRecord{}, false, nil
	}
	if err != nil {
		return agentRecord{}, false, err
	}
	var rec agentRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return agentRecord{}, false, err
	}
	if s.now().Sub(rec.CreatedAt) > agentRecordKeep {
		return agentRecord{}, false, nil
	}
	return rec, true, nil
}

func (s *agentRecordStore) writeUpload(id string, r io.Reader) (int64, error) {
	tmp := s.uploadPath(id) + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(f, r)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(tmp)
		return 0, err
	}
	return n, os.Rename(tmp, s.uploadPath(id))
}

// gcLocked 删过期的记录；全部合计超过上限时从最早的删起。
func (s *agentRecordStore) gcLocked() {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	type item struct {
		id    string
		mod   time.Time
		bytes int64
	}
	byID := map[string]*item{}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		id := strings.TrimSuffix(strings.TrimSuffix(name, ".tmp"), path.Ext(strings.TrimSuffix(name, ".tmp")))
		info, err := e.Info()
		if err != nil {
			continue
		}
		it := byID[id]
		if it == nil {
			it = &item{id: id}
			byID[id] = it
		}
		it.bytes += info.Size()
		if strings.HasSuffix(name, ".json") {
			it.mod = info.ModTime()
		}
	}
	now := s.now()
	var kept []*item
	var total int64
	for _, it := range byID {
		// 没有 .json 的（写到一半）按最早算，先被删。
		if !agentIDPattern.MatchString(it.id) || now.Sub(it.mod) > agentRecordKeep+time.Hour {
			s.removeLocked(it.id)
			continue
		}
		kept = append(kept, it)
		total += it.bytes
	}
	if total <= agentRecordsMaxBytes {
		return
	}
	sort.Slice(kept, func(i, j int) bool { return kept[i].mod.Before(kept[j].mod) })
	for _, it := range kept {
		if total <= agentRecordsMaxBytes {
			break
		}
		s.removeLocked(it.id)
		total -= it.bytes
	}
}

func (s *agentRecordStore) removeLocked(id string) {
	for _, name := range []string{id + ".json", id + ".file", id + ".json.tmp", id + ".file.tmp"} {
		_ = os.Remove(filepath.Join(s.dir, name))
	}
}
