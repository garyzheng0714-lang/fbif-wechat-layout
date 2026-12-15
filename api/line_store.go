package main

// line_store.go — 一条线一个任务库（文章、快讯、两条投稿线各一个文件）：{"next_id","jobs"} 整份读写（durableDoc），
// 编号只增不复用。改一条在同一把锁、同一份快照里先比较再改（updateIf），写盘前各线盖时间、记自己的账（lineSpec.changed），
// 摘要变了就排上一版状态推送，放锁后再叫醒发送器——调用方不用管推送。

import (
	"fmt"
	"sort"
	"time"
)

type lineDoc[J any] struct {
	NextID int64 `json:"next_id"`
	Jobs   []J   `json:"jobs"`
}

type lineSpec[J any] struct {
	what     string // 报错里的叫法：「快讯任务」
	tmp      string // 临时文件名样式
	id       func(J) int64
	callback func(*J) *publishStatusCallback
	stamp    func(*J) bool // 摘要变了就记成新的一版，返回要不要叫醒发送器
	// changed 每次改完、写盘前：盖更新时间，各功能记自己的账。was 是改之前的样子。
	changed func(jobs []J, j *J, was J, now time.Time)
	migrate func(*J) bool // 旧版代码写下的数据，打开后第一次读时改一遍
}

type lineStore[J any] struct {
	durableDoc[lineDoc[J]]
	line      lineSpec[J]
	callbacks *publishStatusCallbacks // nil 时不推（测试装配默认如此）
	now       func() time.Time
}

func (s *lineStore[J]) setup(path string, spec lineSpec[J]) {
	s.path, s.line, s.now = path, spec, time.Now
	s.spec = durableSpec[lineDoc[J]]{
		tmp:     spec.tmp,
		dirPerm: 0755,
		fresh:   func() lineDoc[J] { return lineDoc[J]{NextID: 1} },
		loaded: func(doc lineDoc[J]) (lineDoc[J], error) {
			if doc.NextID < 1 {
				doc.NextID = 1
			}
			for _, j := range doc.Jobs {
				if id := spec.id(j); id >= doc.NextID {
					doc.NextID = id + 1
				}
			}
			return doc, nil
		},
		fail: durableCorrupt(spec.what + "存储"),
	}
	if spec.migrate != nil {
		s.spec.migrate = func(doc *lineDoc[J]) bool {
			changed := false
			for i := range doc.Jobs {
				changed = spec.migrate(&doc.Jobs[i]) || changed
			}
			return changed
		}
	}
}

func (s *lineStore[J]) notFound(id int64) error {
	return fmt.Errorf("%s #%d 不存在", s.line.what, id)
}

func (s *lineStore[J]) byID(id int64) (J, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.readLocked()
	if err != nil {
		var zero J
		return zero, err
	}
	for _, j := range doc.Jobs {
		if s.line.id(j) == id {
			return j, nil
		}
	}
	var zero J
	return zero, s.notFound(id)
}

// all 存储里的全部任务，按文件里的顺序（建单先后）。调用方不得改返回切片里的切片。
func (s *lineStore[J]) all() ([]J, error) {
	doc, err := s.read()
	if err != nil {
		return nil, err
	}
	return append([]J(nil), doc.Jobs...), nil
}

// list 从新到旧。
func (s *lineStore[J]) list() ([]J, error) {
	jobs, err := s.all()
	if err != nil {
		return nil, err
	}
	sort.Slice(jobs, func(a, b int) bool { return s.line.id(jobs[a]) > s.line.id(jobs[b]) })
	return jobs, nil
}

// readWith 读出全部任务交给 fn，fn 跑完才放锁：要和另一条线的库在同一时刻读时用（site_ops_stale.go）。
func (s *lineStore[J]) readWith(fn func(jobs []J) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.readLocked()
	if err != nil {
		return err
	}
	return fn(doc.Jobs)
}

// commitLocked 给第 i 条排上新的一版状态再写盘；返回写好的这条和要不要叫醒发送器（放锁后交给 push）。
func (s *lineStore[J]) commitLocked(doc lineDoc[J], i int) (J, bool, error) {
	queued := s.line.stamp(&doc.Jobs[i])
	if err := s.writeLocked(doc); err != nil {
		var zero J
		return zero, false, err
	}
	return doc.Jobs[i], queued, nil
}

func (s *lineStore[J]) push(job J, queued bool) {
	if queued {
		s.callbacks.enqueue(s.line.id(job), *s.line.callback(&job))
	}
}

// updateIf 存储层的比较再改：cond 与 mutate 在同一把锁、同一份快照里跑；cond 不成立（swapped=false）
// 回当前任务、不写盘，供审核、重试报冲突。cond 为 nil 直接改。
func (s *lineStore[J]) updateIf(id int64, cond func(J) bool, mutate func(*J)) (job J, swapped bool, err error) {
	queued := false
	job, swapped, queued, err = s.updateIfLocked(id, cond, mutate)
	s.push(job, queued)
	return job, swapped, err
}

func (s *lineStore[J]) updateIfLocked(id int64, cond func(J) bool, mutate func(*J)) (job J, swapped, queued bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.readLocked()
	if err != nil {
		return job, false, false, err
	}
	for i := range doc.Jobs {
		if s.line.id(doc.Jobs[i]) != id {
			continue
		}
		if cond != nil && !cond(doc.Jobs[i]) {
			return doc.Jobs[i], false, false, nil
		}
		was := doc.Jobs[i]
		mutate(&doc.Jobs[i])
		s.line.changed(doc.Jobs, &doc.Jobs[i], was, s.now())
		job, queued, err = s.commitLocked(doc, i)
		return job, err == nil, queued, err
	}
	return job, false, false, s.notFound(id)
}

// update 锁内读改写：mutate 只改业务字段，更新时间由存储统一盖。
func (s *lineStore[J]) update(id int64, mutate func(*J)) (J, error) {
	job, _, err := s.updateIf(id, nil, mutate)
	return job, err
}

// updateStatusCallback 推送发送器记账（statusCallbackLedger）。
func (s *lineStore[J]) updateStatusCallback(id int64, cond func(publishStatusCallback) bool, mutate func(*publishStatusCallback)) error {
	_, _, err := s.updateIf(id, func(j J) bool { return cond(*s.line.callback(&j)) }, func(j *J) { mutate(s.line.callback(j)) })
	return err
}

// requeueStatusCallbacks 启动时把没送达的排回去。
func (s *lineStore[J]) requeueStatusCallbacks() {
	jobs, err := s.list()
	if err != nil {
		return
	}
	for _, j := range jobs {
		s.callbacks.enqueue(s.line.id(j), *s.line.callback(&j))
	}
}
