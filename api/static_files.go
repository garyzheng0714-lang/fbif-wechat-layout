package main

import (
	"net/http"
	"os"
	"strings"
)

// resolvePublicDir 静态文件目录：-public / PUBLIC_DIR 优先，否则 ../public，再否则 public（相对当前目录）。
func resolvePublicDir(configured string) string {
	if configured != "" {
		return configured
	}
	if _, err := os.Stat("../public"); err != nil {
		return "public"
	}
	return "../public"
}

const (
	appShellCacheControl        = "no-cache"
	versionedAssetCacheControl  = "public, max-age=31536000, immutable"
	shortLivedAssetCacheControl = "public, max-age=86400"
)

// cacheStatic keeps the app shell deployment-sensitive while avoiding repeat
// revalidation for assets whose URL already carries the deploy version. Bare
// nested JS/CSS stays no-cache because those imports do not carry ?v=<commit>.
func cacheStatic(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		switch {
		case p == "/" || p == "/version.json" || strings.HasSuffix(p, ".html"):
			w.Header().Set("Cache-Control", appShellCacheControl)
		case isVersionedStaticAsset(r):
			w.Header().Set("Cache-Control", versionedAssetCacheControl)
		case strings.HasPrefix(p, "/ui-assets/"):
			// 界面打包的文件名带内容指纹，内容变了地址就变
			w.Header().Set("Cache-Control", versionedAssetCacheControl)
		case isImageAssetPath(p):
			w.Header().Set("Cache-Control", shortLivedAssetCacheControl)
		case isScriptOrStylePath(p):
			w.Header().Set("Cache-Control", appShellCacheControl)
		}
		next.ServeHTTP(w, r)
	})
}

func isVersionedStaticAsset(r *http.Request) bool {
	version := strings.TrimSpace(r.URL.Query().Get("v"))
	if version == "" || strings.EqualFold(version, "dev") || strings.HasPrefix(strings.ToLower(version), "dev-") {
		return false
	}
	return isScriptOrStylePath(r.URL.Path)
}

func isScriptOrStylePath(p string) bool {
	return strings.HasSuffix(p, ".js") || strings.HasSuffix(p, ".mjs") || strings.HasSuffix(p, ".css")
}

func isImageAssetPath(p string) bool {
	for _, suffix := range []string{".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ico"} {
		if strings.HasSuffix(p, suffix) {
			return true
		}
	}
	return false
}

// registerChannelRoutes 注册整页路由（都经 serveHTMLPage 写上 <base href>，见 site_base.go 的 htmlPages）：
//
//	编辑器和规则后台是同一个单页应用 app.html（frontend/ 构建出来），页面里按地址分：
//	/mp/<账号> 公众号、/ft/<账号> FoodTalks、/admin/<页> 规则后台；/app、/app.html、/site.html 是老地址
//	/distribute.html 外发改稿页
//	/ 跳公众号编辑器（挂在 /layout/ 下跳 /layout/mp/fbif）
//
// 没登录打开由入口（nginx 问登录中心）当场跳去登录，不先把页面发下来；这里不再判。
// 路径下的 channel/packId 解析由前端完成（frontend/src/lib/route.ts、rule-packs/url.js）。
func registerChannelRoutes(mux *http.ServeMux, publicDir string) {
	serveApp := serveHTMLPage(publicDir, "app.html")
	for _, pattern := range []string{
		"GET /app", "GET /app.html", "GET /site.html",
		"GET /mp", "GET /mp/{packId}",
		"GET /ft", "GET /ft/{packId}",
		"GET /admin", "GET /admin/{section}",
	} {
		mux.Handle(pattern, serveApp)
	}
	mux.Handle("GET /distribute.html", serveHTMLPage(publicDir, "distribute.html"))

	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, requestSitePath(r, "/mp/fbif"), http.StatusFound)
	})
}
