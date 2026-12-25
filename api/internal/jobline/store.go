// store.go — 一条线一个任务库（文章、快讯、两条投稿线各一个文件）：{"next_id","jobs"} 整份读写（durable.Doc），
// 编号只增不复用。改一条在同一把锁、同一份快照里先比较再改（UpdateIf），写盘前各线盖时间、记自己的账（Spec.Changed），
// 摘要变了就排上一版状态推送，放锁后再叫醒发送器——调用方不用管推送。

package jobline

import (
	"fmt"
	"sort"
	"time"

	"fbif-wechat-layout/api/internal/durable"
	"fbif-wechat-layout/api/internal/statuscallback"
)

type Doc[J any] struct {
	NextID int64 `json:"next_id"`
	Jobs   []J   `json:"jobs"`
}

type Spec[J any] struct {
	// 大库的单条更新可复用其他行。启用时 Changed 只读其他行，不能改它们。
	IndexJobs bool
	ReadOnly  func(J) bool // 历史只读任务不参与迁移、推送、恢复及任何写入。
	What      string       // 报错里的叫法：「快讯任务」
	Tmp       string       // 临时文件名样式
	ID        func(J) int64
	Callback  func(*J) *statuscallback.Record
	Stamp     func(*J) bool // 摘要变了就记成新的一版，返回要不要叫醒发送器
	// changed 每次改完、写盘前：盖更新时间，各功能记自己的账。was 是改之前的样子。
	Changed func(jobs []J, j *J, was J, now time.Time)
	Migrate func(*J) bool // 旧版代码写下的数据，打开后第一次读时改一遍
}

type Store[J any] struct {
	durable.Doc[Doc[J]]
	index     *jobIndex[J]
	updated   func(J) // 持锁、成功写盘后，只供订阅方摘取这一条的摘要。
	Line      Spec[J]
	Callbacks *statuscallback.Sender // nil 时不推（测试装配默认如此）
	Now       func() time.Time
}

func (s *Store[J]) readOnly(j J) bool { return s.Line.ReadOnly != nil && s.Line.ReadOnly(j) }

func (s *Store[J]) Setup(path string, spec Spec[J]) {
	s.index = nil
	s.updated = nil
	s.Path, s.Line, s.Now = path, spec, time.Now
	s.Spec = durable.Spec[Doc[J]]{
		Tmp:     spec.Tmp,
		DirPerm: 0755,
		Fresh:   func() Doc[J] { return Doc[J]{NextID: 1} },
		Loaded: func(doc Doc[J]) (Doc[J], error) {
			if doc.NextID < 1 {
				doc.NextID = 1
			}
			for _, j := range doc.Jobs {
				if id := spec.ID(j); id >= doc.NextID {
					doc.NextID = id + 1
				}
			}
			return doc, nil
		},
		Fail: durable.Corrupt(spec.What + "存储"),
	}
	if spec.Migrate != nil {
		s.Spec.Migrate = func(doc *Doc[J]) bool {
			changed := false
			for i := range doc.Jobs {
				if s.readOnly(doc.Jobs[i]) {
					continue
				}
				changed = spec.Migrate(&doc.Jobs[i]) || changed
			}
			return changed
		}
	}
}

func (s *Store[J]) notFound(id int64) error {
	return fmt.Errorf("%s #%d 不存在", s.Line.What, id)
}

func (s *Store[J]) ByID(id int64) (J, error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.viewLocked()
	if err != nil {
		var zero J
		return zero, err
	}
	for i, j := range doc.Jobs {
		if s.Line.ID(j) == id {
			return s.detach(i, j)
		}
	}
	var zero J
	return zero, s.notFound(id)
}

// all 存储里的全部任务，按文件里的顺序（建单先后）。调用方不得改返回切片里的切片。
func (s *Store[J]) All() ([]J, error) {
	doc, err := s.Read()
	if err != nil {
		return nil, err
	}
	return append([]J(nil), doc.Jobs...), nil
}

// list 从新到旧。
func (s *Store[J]) List() ([]J, error) {
	jobs, err := s.All()
	if err != nil {
		return nil, err
	}
	sort.Slice(jobs, func(a, b int) bool { return s.Line.ID(jobs[a]) > s.Line.ID(jobs[b]) })
	return jobs, nil
}

// ReadWith 在锁内读任务，fn 只保留需要的摘要，避免把整份正文留在队列里。
func (s *Store[J]) ReadWith(fn func(jobs []J) error) error {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.ReadLocked()
	if err != nil {
		return err
	}
	return fn(doc.Jobs)
}

// ObserveUpdates 先读现状，再接收 Update、UpdateIf 成功落盘的变动，两者之间不漏写。
// fn 在任务锁内按落盘顺序调用，只能读值和排队，不能做网络请求、回读任务库或修改任务。
func (s *Store[J]) ObserveUpdates(fn func(J)) error {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.viewLocked()
	if err != nil {
		return err
	}
	for _, j := range doc.Jobs {
		if !s.readOnly(j) {
			fn(j)
		}
	}
	s.updated = fn
	return nil
}

// commitLocked 给第 i 条排上新的一版状态再写盘；返回写好的这条和要不要叫醒发送器（放锁后交给 push）。
func (s *Store[J]) CommitLocked(doc Doc[J], i int) (J, bool, error) {
	queued := s.Line.Stamp(&doc.Jobs[i])
	if err := s.WriteLocked(doc); err != nil {
		var zero J
		return zero, false, err
	}
	return doc.Jobs[i], queued, nil
}

func (s *Store[J]) Push(job J, queued bool) {
	if queued {
		s.Callbacks.Enqueue(s.Line.ID(job), *s.Line.Callback(&job))
	}
}

// updateIf 存储层的比较再改：cond 与 mutate 在同一把锁、同一份快照里跑；cond 不成立（swapped=false）
// 回当前任务、不写盘，供审核、重试报冲突。cond 为 nil 直接改。
func (s *Store[J]) UpdateIf(id int64, cond func(J) bool, mutate func(*J)) (job J, swapped bool, err error) {
	queued := false
	job, swapped, queued, err = s.updateIfLocked(id, cond, mutate)
	s.Push(job, queued)
	return job, swapped, err
}

func (s *Store[J]) updateIfLocked(id int64, cond func(J) bool, mutate func(*J)) (job J, swapped, queued bool, err error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.viewLocked()
	if err != nil {
		return job, false, false, err
	}
	for i := range doc.Jobs {
		if s.Line.ID(doc.Jobs[i]) != id {
			continue
		}
		if s.index != nil {
			doc.Jobs[i], err = s.detach(i, doc.Jobs[i])
			if err != nil {
				return job, false, false, err
			}
		}
		if cond != nil && !cond(doc.Jobs[i]) {
			return doc.Jobs[i], false, false, nil
		}
		if s.readOnly(doc.Jobs[i]) {
			return doc.Jobs[i], false, false, fmt.Errorf("%s #%d 仅供查看", s.Line.What, id)
		}
		was := doc.Jobs[i]
		mutate(&doc.Jobs[i])
		s.Line.Changed(doc.Jobs, &doc.Jobs[i], was, s.Now())
		if s.index != nil {
			job, queued, err = s.commitIndexedLocked(doc, i)
		} else {
			job, queued, err = s.CommitLocked(doc, i)
		}
		if err == nil && s.updated != nil {
			s.updated(job)
		}
		return job, err == nil, queued, err
	}
	return job, false, false, s.notFound(id)
}

// update 锁内读改写：mutate 只改业务字段，更新时间由存储统一盖。
func (s *Store[J]) Update(id int64, mutate func(*J)) (J, error) {
	job, _, err := s.UpdateIf(id, nil, mutate)
	return job, err
}

// updateStatusCallback 推送发送器记账（statuscallback.Ledger）。
func (s *Store[J]) UpdateStatusCallback(id int64, cond func(statuscallback.Record) bool, mutate func(*statuscallback.Record)) error {
	_, _, err := s.UpdateIf(id, func(j J) bool { return cond(*s.Line.Callback(&j)) }, func(j *J) { mutate(s.Line.Callback(j)) })
	return err
}

// requeueStatusCallbacks 启动时把没送达的排回去。
func (s *Store[J]) requeueStatusCallbacks() {
	jobs, err := s.List()
	if err != nil {
		return
	}
	for _, j := range jobs {
		if s.readOnly(j) {
			continue
		}
		s.Callbacks.Enqueue(s.Line.ID(j), *s.Line.Callback(&j))
	}
}
