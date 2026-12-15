package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strings"
	"testing"
)

// TestEnvReadOnlyInRuntimeConfig 环境变量只在 runtime_config.go 读；按表取名的只有投稿两条线和后台循环间隔两张表。
// internal/login、internal/feishugrant 照抄统一登录模板，不归这里管。
func TestEnvReadOnlyInRuntimeConfig(t *testing.T) {
	tableUsers := map[string]bool{"runtime_config.go": true, "contrib_line.go": true, "main.go": true}
	fset := token.NewFileSet()
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			switch filepath.ToSlash(path) {
			case "internal/login", "internal/feishugrant", "testdata", "node_modules":
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			return err
		}
		slash := filepath.ToSlash(path)
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.SelectorExpr:
				pkg, ok := n.X.(*ast.Ident)
				if !ok || slash == "runtime_config.go" {
					return true
				}
				if (pkg.Name == "os" && (n.Sel.Name == "Getenv" || n.Sel.Name == "LookupEnv" || n.Sel.Name == "Environ")) ||
					(pkg.Name == "syscall" && n.Sel.Name == "Getenv") {
					t.Errorf("%s 直接读环境变量（%s.%s），要在 runtime_config.go 加一个读取函数", fset.Position(n.Pos()), pkg.Name, n.Sel.Name)
				}
			case *ast.Ident:
				if n.Name == "tableEnv" && !tableUsers[slash] {
					t.Errorf("%s 用了 tableEnv：只给投稿两条线和后台循环间隔两张表用", fset.Position(n.Pos()))
				}
			}
			return true
		})
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
