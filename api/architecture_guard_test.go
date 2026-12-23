package main

import (
	"bytes"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

const (
	internalPkgPrefix   = "fbif-wechat-layout/api/internal/"
	maxNonTestGoLines   = 1000
	maxMainNonTestFiles = 195
)

// foundationPackages are leaf building blocks that must never depend on higher-level
// domain or integration packages under api/internal/.
var foundationPackages = []string{
	"beijing",
	"blocks",
	"durable",
	"httpx",
	"login",
	"outbound",
	"plaintext",
	"workerpool",
}

func TestBackendFoundationPackagesStayLeaf(t *testing.T) {
	t.Parallel()
	fset := token.NewFileSet()
	for _, pkg := range foundationPackages {
		dir := filepath.Join("internal", pkg)
		entries, err := os.ReadDir(dir)
		if err != nil {
			t.Fatalf("read %s: %v", dir, err)
		}
		for _, entry := range entries {
			name := entry.Name()
			if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
				continue
			}
			full := filepath.Join(dir, name)
			parsed, err := parser.ParseFile(fset, full, nil, parser.ImportsOnly)
			if err != nil {
				t.Fatalf("parse %s: %v", full, err)
			}
			for _, imp := range parsed.Imports {
				path, err := strconv.Unquote(imp.Path.Value)
				if err != nil {
					continue
				}
				if strings.HasPrefix(path, internalPkgPrefix) {
					t.Errorf("foundation package %s (%s) must not import internal package %s", pkg, full, path)
				}
			}
		}
	}
}

func TestBackendNonTestFileSizeCeiling(t *testing.T) {
	t.Parallel()
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			if d.Name() == "vendor" || d.Name() == "testdata" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(d.Name(), ".go") || strings.HasSuffix(d.Name(), "_test.go") {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		lines := bytes.Count(raw, []byte{'\n'})
		if len(raw) > 0 && raw[len(raw)-1] != '\n' {
			lines++
		}
		if lines > maxNonTestGoLines {
			t.Errorf("%s has %d lines (limit %d); split cohesive responsibilities instead of growing a god file", path, lines, maxNonTestGoLines)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk api tree: %v", err)
	}
}

func TestBackendMainPackageFileCountCeiling(t *testing.T) {
	t.Parallel()
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatalf("read api dir: %v", err)
	}
	count := 0
	for _, entry := range entries {
		name := entry.Name()
		if entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		count++
	}
	if count > maxMainNonTestFiles {
		t.Errorf("package main has %d non-test Go files (limit %d); place new independent domains under api/internal/", count, maxMainNonTestFiles)
	}
}
