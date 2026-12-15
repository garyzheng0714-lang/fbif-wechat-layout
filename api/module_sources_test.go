package main

import (
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"testing"
)

// moduleGoSources 读源码的守卫测试只经这里找文件：api/ 下连子目录（api/internal/...）的全部非测试 .go 文件，
// 路径相对 api/、用 /；testdata、node_modules 不算。按文件名认，文件搬进哪个子包守卫都照样查得到。
func moduleGoSources(t *testing.T) []string {
	t.Helper()
	var out []string
	err := filepath.WalkDir(".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			if p != "." && (d.Name() == "testdata" || d.Name() == "node_modules" || strings.HasPrefix(d.Name(), ".")) {
				return filepath.SkipDir
			}
			return nil
		}
		if strings.HasSuffix(p, ".go") && !strings.HasSuffix(p, "_test.go") {
			out = append(out, filepath.ToSlash(p))
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(out) < 150 {
		t.Fatalf("只找到 %d 个源码文件，走目录的办法坏了？", len(out))
	}
	return out
}

// moduleGoSourcesMatching 文件名（不看目录）合 pattern（path.Match 写法）的源码。
func moduleGoSourcesMatching(t *testing.T, patterns ...string) []string {
	t.Helper()
	var out []string
	for _, file := range moduleGoSources(t) {
		for _, pattern := range patterns {
			if ok, err := path.Match(pattern, path.Base(file)); err != nil {
				t.Fatal(err)
			} else if ok {
				out = append(out, file)
				break
			}
		}
	}
	return out
}

// readModuleGoSource 叫这个名字的源码（不管在哪个包）；一个都没有就失败，免得守卫因为文件搬走白过。
func readModuleGoSource(t *testing.T, name string) map[string][]byte {
	t.Helper()
	out := map[string][]byte{}
	for _, file := range moduleGoSourcesMatching(t, name) {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		out[file] = raw
	}
	if len(out) == 0 {
		t.Fatalf("找不到 %s", name)
	}
	return out
}
