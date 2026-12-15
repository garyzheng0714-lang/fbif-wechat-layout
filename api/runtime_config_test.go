package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"strings"
	"testing"
)

// TestEnvReadOnlyInRuntimeConfig 环境变量只在 runtime_config.go 读，api/internal 下的包也一样（值由 main 传进去）；
// 按表取名的只有投稿两条线和后台循环间隔两张表。internal/login、internal/feishugrant 照抄统一登录模板，不归这里管。
func TestEnvReadOnlyInRuntimeConfig(t *testing.T) {
	tableUsers := map[string]bool{"runtime_config.go": true, "contrib_line.go": true, "main.go": true}
	fset := token.NewFileSet()
	for _, path := range moduleGoSources(t) {
		if strings.HasPrefix(path, "internal/login/") || strings.HasPrefix(path, "internal/feishugrant/") {
			continue
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.SelectorExpr:
				pkg, ok := n.X.(*ast.Ident)
				if !ok || path == "runtime_config.go" {
					return true
				}
				if (pkg.Name == "os" && (n.Sel.Name == "Getenv" || n.Sel.Name == "LookupEnv" || n.Sel.Name == "Environ")) ||
					(pkg.Name == "syscall" && n.Sel.Name == "Getenv") {
					t.Errorf("%s 直接读环境变量（%s.%s），要在 runtime_config.go 加一个读取函数", fset.Position(n.Pos()), pkg.Name, n.Sel.Name)
				}
			case *ast.Ident:
				if n.Name == "tableEnv" && !tableUsers[path] {
					t.Errorf("%s 用了 tableEnv：只给投稿两条线和后台循环间隔两张表用", fset.Position(n.Pos()))
				}
			}
			return true
		})
	}
}
