package jobline

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"slices"
)

// 任务库按临时文件写完后原子替换。索引仅在持锁、同一个文件且未被改写时有效。
// 只缓存一代，记录的引用不交给改单回调。全库编辑、导入或迁移换文件后自动重读。
type jobIndex[J any] struct {
	file os.FileInfo
	doc  Doc[J]
	rows [][]byte
}

func (s *Store[J]) viewLocked() (Doc[J], error) {
	if !s.Line.IndexJobs {
		return s.ReadLocked()
	}
	f, err := os.Open(s.Path)
	if err != nil {
		s.index = nil
		return s.ReadLocked()
	}
	info, err := f.Stat()
	f.Close()
	if err != nil {
		return Doc[J]{}, err
	}
	cache := s.index
	if cache == nil || !os.SameFile(cache.file, info) || info.Size() != cache.file.Size() || !info.ModTime().Equal(cache.file.ModTime()) {
		s.index = nil
		doc, err := s.ReadLocked()
		if err != nil {
			return Doc[J]{}, err
		}
		// 首次读可能迁移并原子替换文件；不能把旧快照绑到新文件。
		cache = &jobIndex[J]{file: info, doc: doc, rows: make([][]byte, len(doc.Jobs))}
		s.index = cache
	}
	doc := cache.doc
	doc.Jobs = slices.Clone(doc.Jobs)
	return doc, nil
}

// ReadOnlyJobs 用于查重。返回的任务只读（含嵌套切片、指针和映射）。
func (s *Store[J]) ReadOnlyJobs() ([]J, error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.viewLocked()
	return doc.Jobs, err
}

// 单条读取和更新都给调用方一份独立的副本。
func (s *Store[J]) detach(i int, job J) (J, error) {
	if s.index == nil {
		return job, nil
	}
	// RawMessage（如状态回执快照）也必须与读盘相同，不能压掉内部换行和缩进。
	var out J
	b := s.index.rows[i]
	if b == nil {
		data, err := json.MarshalIndent(job, "    ", "  ")
		if err != nil {
			return out, err
		}
		b = data
		s.index.rows[i] = data
	}
	err := json.Unmarshal(b, &out)
	return out, err
}

// 和 json.MarshalIndent(doc, "", "  ") 逐字相同。每次只重新编码改动的那一条，
// 仍然整份原子替换，写失败时不提交内存改动。
func (s *Store[J]) commitIndexedLocked(doc Doc[J], i int) (J, bool, error) {
	var zero J
	queued := s.Line.Stamp(&doc.Jobs[i])
	index := s.index
	rows := slices.Clone(index.rows)
	var buf bytes.Buffer
	buf.Grow(int(index.file.Size()) + 4096)
	fmt.Fprintf(&buf, "{\n  \"next_id\": %d,\n  \"jobs\": [\n", doc.NextID)
	for k := range doc.Jobs {
		if k > 0 {
			buf.WriteString(",\n")
		}
		if k == i || rows[k] == nil {
			raw, err := json.MarshalIndent(doc.Jobs[k], "    ", "  ")
			if err != nil {
				return zero, false, err
			}
			rows[k] = raw
		}
		buf.WriteString("    ")
		buf.Write(rows[k])
	}
	buf.WriteString("\n  ]\n}\n")
	var saved J
	if err := json.Unmarshal(rows[i], &saved); err != nil {
		return zero, false, err
	}
	s.index = nil
	var info os.FileInfo
	if err := s.WriteEncodedLocked(buf.Bytes(), &info); err != nil {
		return zero, false, err
	}
	if info != nil {
		index.rows, index.file = rows, info
		index.doc.Jobs[i] = saved
		s.index = index
	}
	return doc.Jobs[i], queued, nil
}
