package main

import (
	"encoding/json"
	"os"
	"path/filepath"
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
