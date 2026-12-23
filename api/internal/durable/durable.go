// Package durable 服务器上的 JSON 真相文件怎么落盘：临时文件、fsync、原子改名、同步目录，
// 以及整份读写的文档（锁、首读迁移、出错怎么说）。
package durable

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// WriteFile 临时文件 + rename 原子替换，再同步目录。rename 原子但不等于掉电持久，
// 目录也同步了，「先落 intent、再外调」的顺序才成立。临时文件是 0600；dirPerm 是目录不存在时新建的权限。
// 单测进程内跳过硬件 fsync 屏障（仍保留临时文件原子改名），大幅提速测试；生产始终强同步。
func WriteFile(path, tmpPattern string, body []byte, dirPerm os.FileMode) error {
	_, err := writeFile(path, tmpPattern, body, dirPerm, !testing.Testing())
	return err
}

func writeFile(path, tmpPattern string, body []byte, dirPerm os.FileMode, syncDisk bool) (os.FileInfo, error) {
	dirPath := filepath.Dir(path)
	if err := os.MkdirAll(dirPath, dirPerm); err != nil {
		return nil, err
	}
	tmp, err := os.CreateTemp(dirPath, tmpPattern)
	if err != nil {
		return nil, err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(body); err != nil {
		tmp.Close()
		return nil, err
	}
	if syncDisk {
		if err := tmp.Sync(); err != nil {
			tmp.Close()
			return nil, err
		}
	}
	info, statErr := tmp.Stat()
	if err := tmp.Close(); err != nil {
		return nil, err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return nil, err
	}
	if syncDisk {
		dir, err := os.Open(dirPath)
		if err != nil {
			return nil, err
		}
		defer dir.Close()
		if err := dir.Sync(); err != nil {
			return nil, err
		}
	}
	if statErr != nil {
		return nil, nil
	}
	return info, nil
}

// WriteJSON 把 v 缩进写成 JSON（末尾换行），目录不存在时按 0755 建。
func WriteJSON(path, tmpPattern string, v any) error {
	body, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return WriteFile(path, tmpPattern, append(body, '\n'), 0755)
}

// Doc 一个整份读写的 JSON 文件：在锁里读出整份、改、原子写回（WriteFile），
// 文件就是两格缩进的 JSON 加换行。各库只定临时文件名、缺省值和出错时怎么说（Spec）。
type Doc[D any] struct {
	Mu      sync.Mutex
	Path    string
	Written func() // 每次写盘成功后在锁里调一下（叫醒看门狗的告警重算），不许堵
	Spec    Spec[D]
	opened  bool // 旧数据已迁移并写回

	// 写穿字节缓存：校验文件 dev/inode + size + mtime 未变时跳过 os.ReadFile，仍走 json.Unmarshal 保证调用方拿到独立副本、零并发竞态。
	cacheInfo os.FileInfo
	cacheRaw  []byte
}

// Spec 一个库自己定的部分：临时文件名、缺省值、读出后的整理、旧数据迁移、出错怎么说。
type Spec[D any] struct {
	Tmp     string      // 临时文件名样式
	DirPerm os.FileMode // 目录不存在时新建的权限
	Fresh   func() D    // 解析的底子；路径为空、文件还没有时就是它
	Missing func() D    // 文件还没有时另给一份（nil 用 Fresh）
	EmptyOK bool        // 空文件当没内容；否则按解析失败报
	Loaded  func(D) (D, error)
	// Migrate 打开后第一次读时跑一遍，改了就写回：只为旧版代码写下的数据，之后写进去的不会再是旧样子。
	Migrate func(*D) bool
	Fail    func(op Op, path string, err error) error // 出错时怎么说；nil 原样返回
}

// Op 出错时正在做哪一步。
type Op uint8

const (
	OpRead Op = iota
	OpDecode
	OpEncode
	OpWrite
)

// Corrupt 只给解析失败加一句「X损坏（路径）」：存储损坏必须 fail loud，静默重置会丢掉没走完的任务。
func Corrupt(what string) func(Op, string, error) error {
	return func(op Op, path string, err error) error {
		if op == OpDecode {
			return fmt.Errorf("%s损坏（%s）: %w", what, path, err)
		}
		return err
	}
}

func (d *Doc[D]) failed(op Op, err error) error {
	if d.Spec.Fail == nil {
		return err
	}
	return d.Spec.Fail(op, d.Path, err)
}

// ReadLocked 调用方持锁。解析失败时也把解析出的那部分交回去（发布通知配置读回显示时用）。
func (d *Doc[D]) ReadLocked() (D, error) {
	doc := d.Spec.Fresh()
	if strings.TrimSpace(d.Path) == "" {
		return doc, nil
	}
	body, err := d.readBytesLocked()
	if errors.Is(err, os.ErrNotExist) {
		d.invalidateCacheLocked()
		d.opened = true
		if d.Spec.Missing != nil {
			return d.Spec.Missing(), nil
		}
		return doc, nil
	}
	if err != nil {
		d.invalidateCacheLocked()
		return doc, d.failed(OpRead, err)
	}
	if len(body) == 0 && d.Spec.EmptyOK {
		return doc, nil
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		d.invalidateCacheLocked()
		return doc, d.failed(OpDecode, err)
	}
	if d.Spec.Loaded != nil {
		if doc, err = d.Spec.Loaded(doc); err != nil {
			return doc, err
		}
	}
	if !d.opened {
		// 写回失败下次读再迁一遍，这一次照样交出迁好的。
		d.opened = d.Spec.Migrate == nil || !d.Spec.Migrate(&doc) || d.WriteLocked(doc) == nil
	}
	return doc, nil
}

func (d *Doc[D]) readBytesLocked() ([]byte, error) {
	info, err := os.Stat(d.Path)
	if err != nil {
		return nil, err
	}
	if d.cacheInfo != nil && os.SameFile(info, d.cacheInfo) &&
		info.Size() == d.cacheInfo.Size() && info.ModTime().Equal(d.cacheInfo.ModTime()) {
		return d.cacheRaw, nil
	}
	body, err := os.ReadFile(d.Path)
	if err != nil {
		return nil, err
	}
	// 读取后再核对一次 stat（含 dev/inode、mtime、size），避免 TOCTOU 缓存投毒或半截内容。
	if after, err := os.Stat(d.Path); err == nil &&
		os.SameFile(info, after) &&
		after.ModTime().Equal(info.ModTime()) &&
		after.Size() == int64(len(body)) {
		d.cacheInfo = after
		d.cacheRaw = body
	} else {
		d.invalidateCacheLocked()
	}
	return body, nil
}

func (d *Doc[D]) invalidateCacheLocked() {
	d.cacheInfo = nil
	d.cacheRaw = nil
}

// WriteLocked 调用方持锁：整份写回，成功后刷新缓存并调 Written。
func (d *Doc[D]) WriteLocked(doc D) error {
	body, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return d.failed(OpEncode, err)
	}
	full := append(body, '\n')
	info, err := writeFile(d.Path, d.Spec.Tmp, full, d.Spec.DirPerm, !testing.Testing())
	if err != nil {
		d.invalidateCacheLocked()
		return d.failed(OpWrite, err)
	}
	if info != nil && info.Size() == int64(len(full)) {
		d.cacheInfo = info
		d.cacheRaw = full
	} else {
		d.invalidateCacheLocked()
	}
	if d.Written != nil {
		d.Written()
	}
	return nil
}

// Read 加锁读整份。
func (d *Doc[D]) Read() (D, error) {
	d.Mu.Lock()
	defer d.Mu.Unlock()
	return d.ReadLocked()
}

// Snapshot 只读磁盘现状。演练时不触发首读迁移，也不占用正式打开时的迁移机会。
func (d *Doc[D]) Snapshot() (D, error) {
	d.Mu.Lock()
	defer d.Mu.Unlock()
	return d.SnapshotLocked()
}

// SnapshotLocked 调用方持锁，供需要同时核对两本任务库的演练使用。
func (d *Doc[D]) SnapshotLocked() (D, error) {
	view := Doc[D]{Path: d.Path, Spec: d.Spec, opened: true}
	return view.ReadLocked()
}

// OnWrite 登记写盘后的回调；锁里改，免得和正在写盘的 goroutine 抢。
func (d *Doc[D]) OnWrite(fn func()) {
	d.Mu.Lock()
	defer d.Mu.Unlock()
	d.Written = fn
}

// WriteFileAtomic 先写同目录的「名字.tmp」再改名换上：读的人只看到旧的或新的整份。不 fsync，
// 比 WriteFile 弱；智能体入口的记录和屏蔽名单用它（重启丢了最多让人重排一次）。
func WriteFileAtomic(name string, data []byte) error {
	tmp := name + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, name)
}
