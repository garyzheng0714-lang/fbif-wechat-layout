package main

// 人用的界面挂在哪（2026-11-30 界面搬到 work.fbif.com/layout/）。同一个进程同时给两个地址用：
//   - https://work.fbif.com/layout/：人用的界面。nginx 去掉 /layout 再转来，带 X-Forwarded-Prefix: /layout；
//   - https://fbifmp-layout.foodtalks.cn：根上，别的程序调的接口、签名预览页等；这个头是空的。
// 所以页面挂在哪段路径下（base）每个请求按这个头定：只认空或 /小写字母数字横线，别的一律当根。
// Go 发整页只经 serveHTMLPage，把 base 写成 <head> 里的 <base href>，网页的相对地址都按它解析，
// 网页代码拼站内地址用的 BASE 也只读它（public/js/site-base.js）。
// 后台生成、给人点的链接（智能体给的编辑器链接）没有请求可看，用一个配置 SITE_URL（人用界面的完整地址）。

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const forwardedPrefixHeader = "X-Forwarded-Prefix"

var forwardedPrefixPattern = regexp.MustCompile(`^/[a-z0-9-]+$`)

// requestSiteBase 这次请求的页面挂在哪段路径下：根上是 "/"，经 work.fbif.com/layout/ 来的是 "/layout/"。
func requestSiteBase(r *http.Request) string {
	if prefix := r.Header.Get(forwardedPrefixHeader); forwardedPrefixPattern.MatchString(prefix) {
		return prefix + "/"
	}
	return "/"
}

// requestSitePath 浏览器在这次请求里看到的站内地址：p 按站点根写（/auth/login），挂在 /layout/ 下就成 /layout/auth/login。
// 后端回给浏览器的跳转、Location、要它去打开或请求的地址都经它。
func requestSitePath(r *http.Request, p string) string {
	return requestSiteBase(r) + strings.TrimPrefix(p, "/")
}

// htmlPages 是 Go 发的整页（编辑器和规则后台的单页应用、外发改稿页，都由 frontend/ 构建进 public）；
// public 下别的 .html 是片段（footer.html）或不会被打开的（index.html：/index.html 由静态文件服务跳回 ./，/ 由 Go 跳去编辑器）。
var htmlPages = []string{"app.html", "distribute.html"}

var headOpenTag = regexp.MustCompile(`(?i)<head(?:\s[^>]*)?>`)

// withBaseHref 在 <head> 开头写上 <base href>，要在页面里所有用到地址的标签前面。
func withBaseHref(page []byte, base string) ([]byte, error) {
	at := headOpenTag.FindIndex(page)
	if at == nil {
		return nil, errors.New("页面没有 <head>，写不进 <base href>")
	}
	tag := `<base href="` + html.EscapeString(base) + `">`
	out := make([]byte, 0, len(page)+len(tag))
	out = append(out, page[:at[1]]...)
	out = append(out, tag...)
	return append(out, page[at[1]:]...), nil
}

// serveHTMLPage 发 public 下的一整页：每次从盘上读（部署换了文件立刻生效），写上这次请求的 <base href>。
// 同一个文件两个地址发出来不一样，所以按内容给 ETag、声明随 X-Forwarded-Prefix 变。
func serveHTMLPage(publicDir, name string) http.Handler {
	file := filepath.Join(publicDir, name)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		info, err := os.Stat(file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		raw, err := os.ReadFile(file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		page, err := withBaseHref(raw, requestSiteBase(r))
		if err != nil {
			log.Printf("serve %s: %v", name, err)
			http.Error(w, "页面坏了", http.StatusInternalServerError)
			return
		}
		sum := sha256.Sum256(page)
		w.Header().Set("Cache-Control", appShellCacheControl)
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("ETag", `"`+hex.EncodeToString(sum[:12])+`"`)
		w.Header().Add("Vary", forwardedPrefixHeader)
		http.ServeContent(w, r, name, info.ModTime(), bytes.NewReader(page))
	})
}

const defaultSiteURL = "https://fbifmp-layout.foodtalks.cn"

// siteURL 人用界面的完整地址（不带结尾的 /）：部署时写进 API 的 .env（.github/workflows/deploy.yml 的 SITE_URL），
// 生产是 https://work.fbif.com/layout；没写是老域名。只给人点的链接用；程序调的地址（排版接口、MCP、预览页）不看它。
func siteURL() string {
	if v := strings.TrimRight(strings.TrimSpace(os.Getenv("SITE_URL")), "/"); v != "" {
		return v
	}
	return defaultSiteURL
}

// siteOriginOf 人用界面的源（协议加域名），授权确认页核对表单从哪提交时用。
func siteOriginOf(site string) string {
	u, err := url.Parse(site)
	if err != nil || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// validateSiteURL 启动时核一次 SITE_URL：要是 http(s) 的完整地址，不带用户名密码、? 和 #。
func validateSiteURL() error {
	raw := siteURL()
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || strings.Contains(raw, "#") {
		return fmt.Errorf("SITE_URL 要写人用界面的完整地址（如 https://work.fbif.com/layout），现在是 %q", raw)
	}
	return nil
}
