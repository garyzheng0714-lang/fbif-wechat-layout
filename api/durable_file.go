package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// writeDurableFile 临时文件 + rename 原子替换，再同步目录。rename 原子但不等于掉电持久，
// 目录也同步了，「先落 intent、再外调」的顺序才成立。临时文件是 0600；dirPerm 是目录不存在时新建的权限。
func writeDurableFile(path, tmpPattern string, body []byte, dirPerm os.FileMode) error {
	dirPath := filepath.Dir(path)
	if err := os.MkdirAll(dirPath, dirPerm); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dirPath, tmpPattern)
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if _, err := tmp.Write(body); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	dir, err := os.Open(dirPath)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

// writeDurableJSON 把 v 缩进写成 JSON（末尾换行），目录不存在时按 0755 建。
func writeDurableJSON(path, tmpPattern string, v any) error {
	body, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return writeDurableFile(path, tmpPattern, append(body, '\n'), 0755)
}

// durableDoc 一个整份读写的 JSON 文件：在锁里读出整份、改、原子写回（writeDurableFile），
// 文件就是两格缩进的 JSON 加换行。各库只定临时文件名、缺省值和出错时怎么说（durableSpec）。
type durableDoc[D any] struct {
	mu      sync.Mutex
	path    string
	written func() // 每次写盘成功后在锁里调一下（叫醒看门狗的告警重算），不许堵
	spec    durableSpec[D]
	opened  bool // 旧数据已迁移并写回
}

type durableSpec[D any] struct {
	tmp     string      // 临时文件名样式
	dirPerm os.FileMode // 目录不存在时新建的权限
	fresh   func() D    // 解析的底子；路径为空、文件还没有时就是它
	missing func() D    // 文件还没有时另给一份（nil 用 fresh）
	emptyOK bool        // 空文件当没内容；否则按解析失败报
	loaded  func(D) (D, error)
	// migrate 打开后第一次读时跑一遍，改了就写回：只为旧版代码写下的数据，之后写进去的不会再是旧样子。
	migrate func(*D) bool
	fail    func(op durableOp, path string, err error) error // 出错时怎么说；nil 原样返回
}

type durableOp uint8

const (
	durableRead durableOp = iota
	durableDecode
	durableEncode
	durableWrite
)

// durableCorrupt 只给解析失败加一句「X损坏（路径）」：存储损坏必须 fail loud，静默重置会丢掉没走完的任务。
func durableCorrupt(what string) func(durableOp, string, error) error {
	return func(op durableOp, path string, err error) error {
		if op == durableDecode {
			return fmt.Errorf("%s损坏（%s）: %w", what, path, err)
		}
		return err
	}
}

func (d *durableDoc[D]) failed(op durableOp, err error) error {
	if d.spec.fail == nil {
		return err
	}
	return d.spec.fail(op, d.path, err)
}

// readLocked 调用方持锁。解析失败时也把解析出的那部分交回去（发布通知配置读回显示时用）。
func (d *durableDoc[D]) readLocked() (D, error) {
	doc := d.spec.fresh()
	if strings.TrimSpace(d.path) == "" {
		return doc, nil
	}
	body, err := os.ReadFile(d.path)
	if errors.Is(err, os.ErrNotExist) {
		d.opened = true
		if d.spec.missing != nil {
			return d.spec.missing(), nil
		}
		return doc, nil
	}
	if err != nil {
		return doc, d.failed(durableRead, err)
	}
	if len(body) == 0 && d.spec.emptyOK {
		return doc, nil
	}
	if err := json.Unmarshal(body, &doc); err != nil {
		return doc, d.failed(durableDecode, err)
	}
	if d.spec.loaded != nil {
		if doc, err = d.spec.loaded(doc); err != nil {
			return doc, err
		}
	}
	if !d.opened {
		// 写回失败下次读再迁一遍，这一次照样交出迁好的。
		d.opened = d.spec.migrate == nil || !d.spec.migrate(&doc) || d.writeLocked(doc) == nil
	}
	return doc, nil
}

func (d *durableDoc[D]) writeLocked(doc D) error {
	body, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return d.failed(durableEncode, err)
	}
	if err := writeDurableFile(d.path, d.spec.tmp, append(body, '\n'), d.spec.dirPerm); err != nil {
		return d.failed(durableWrite, err)
	}
	if d.written != nil {
		d.written()
	}
	return nil
}

func (d *durableDoc[D]) read() (D, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.readLocked()
}

// onWrite 登记写盘后的回调；锁里改，免得和正在写盘的 goroutine 抢。
func (d *durableDoc[D]) onWrite(fn func()) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.written = fn
}

// writeFileAtomic 先写同目录的「名字.tmp」再改名换上：读的人只看到旧的或新的整份。不 fsync，
// 比 writeDurableFile 弱；智能体入口的记录和屏蔽名单用它（重启丢了最多让人重排一次）。
func writeFileAtomic(name string, data []byte) error {
	tmp := name + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, name)
}
