package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"
)

// 界面挂在 work.fbif.com/layout/ 下（nginx 去掉 /layout、带 X-Forwarded-Prefix 转来），老域名在根上：
// 页面的 <base href>、后端回给浏览器的跳转和地址都按这次请求的头定，人点的链接按 SITE_URL。

func prefixed(method, target, prefix string) *http.Request {
	r := httptest.NewRequest(method, target, nil)
	if prefix != "" {
		r.Header.Set(forwardedPrefixHeader, prefix)
	}
	return r
}

func TestRequestSiteBaseOnlyTrustsStrictPrefix(t *testing.T) {
	for prefix, want := range map[string]string{
		"":               "/",
		"/layout":        "/layout/",
		"/a-1":           "/a-1/",
		"/Layout":        "/",
		"/layout/":       "/",
		"/a/b":           "/",
		"layout":         "/",
		"//evil.com":     "/",
		`/x"><script>`:   "/",
		"/layout?x=1":    "/",
		"/layout\r\nX:1": "/",
	} {
		if got := requestSiteBase(prefixed("GET", "/mp/fbif", prefix)); got != want {
			t.Errorf("X-Forwarded-Prefix %q：base = %q，应 %q", prefix, got, want)
		}
	}
	if got := requestSitePath(prefixed("GET", "/", "/layout"), "/auth/login"); got != "/layout/auth/login" {
		t.Errorf("requestSitePath = %q", got)
	}
	if got := requestSitePath(prefixed("GET", "/", ""), "/auth/login"); got != "/auth/login" {
		t.Errorf("根上 requestSitePath 应原样：%q", got)
	}
}

func TestWithBaseHrefEscapesAndNeedsHead(t *testing.T) {
	out, err := withBaseHref([]byte(`<!doctype html><HTML><Head lang="x"><title>t</title></head></html>`), `/a"><b>/`)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), `<Head lang="x"><base href="/a&#34;&gt;&lt;b&gt;/"><title>`) {
		t.Fatalf("base 要紧跟 <head>、转义：%s", out)
	}
	if _, err := withBaseHref([]byte(`<html><body></body></html>`), "/"); err == nil {
		t.Fatal("没有 <head> 应报错")
	}
	if _, err := withBaseHref([]byte(`<html><header></header></html>`), "/"); err == nil {
		t.Fatal("<header> 不是 <head>")
	}
}

// 界面整页的源文件在 frontend/，打包后才进 public/（打包产物不入库）。测试直接拿源文件当整页：
// 打包只往 <head> 里加标签，不动 <head> 本身。
func uiPagesDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, name := range htmlPages {
		raw, err := os.ReadFile(filepath.Join("../frontend", name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// 界面整页：每个路由都写上这次请求的 <base href>，在页面里第一个带地址的标签前面；两个地址发出去的
// 内容不同，ETag 也不同，声明随 X-Forwarded-Prefix 变。
func TestPagesCarryRequestBase(t *testing.T) {
	publicDir := uiPagesDir(t)
	mux := http.NewServeMux()
	registerChannelRoutes(mux, publicDir)
	firstRef := regexp.MustCompile(`(?i)<(?:link|script|img|a|form|meta http-equiv)[^>]*>`)
	for _, route := range []string{"/mp/fbif", "/mp", "/ft/ft-default", "/ft", "/admin/rules", "/app", "/app.html", "/site.html", "/distribute.html"} {
		etags := map[string]string{}
		for prefix, base := range map[string]string{"": "/", "/layout": "/layout/", "/a/b": "/"} {
			rec := httptest.NewRecorder()
			mux.ServeHTTP(rec, prefixed("GET", route+"?x=1", prefix))
			if rec.Code != http.StatusOK {
				t.Fatalf("%s（前缀 %q）应 200：%d", route, prefix, rec.Code)
			}
			body := rec.Body.String()
			tag := `<base href="` + base + `">`
			at := strings.Index(body, tag)
			if at < 0 || strings.Count(body, "<base ") != 1 {
				t.Fatalf("%s（前缀 %q）应只有一个 %s", route, prefix, tag)
			}
			if ref := firstRef.FindStringIndex(body); ref != nil && ref[0] < at {
				t.Fatalf("%s：<base> 要在第一个带地址的标签前面", route)
			}
			if !slices.Contains(rec.Header().Values("Vary"), forwardedPrefixHeader) || rec.Header().Get("ETag") == "" {
				t.Fatalf("%s：要带 ETag 和 Vary: %s：%v", route, forwardedPrefixHeader, rec.Header())
			}
			etags[base] = rec.Header().Get("ETag")

			again := prefixed("GET", route, prefix)
			again.Header.Set("If-None-Match", rec.Header().Get("ETag"))
			cached := httptest.NewRecorder()
			mux.ServeHTTP(cached, again)
			if cached.Code != http.StatusNotModified {
				t.Fatalf("%s：同一前缀带 ETag 再问应 304：%d", route, cached.Code)
			}
		}
		if etags["/"] == etags["/layout/"] {
			t.Fatalf("%s：根上和 /layout/ 下发出去的不一样，ETag 不能相同", route)
		}
	}
}

// public 下和 frontend/ 下带 <head> 的整页要么经 Go 写 <base>（htmlPages），要么是不会被打开的 index.html；新加整页忘了登记会在这里报。
func TestEveryPublicPageIsServedWithBase(t *testing.T) {
	files, err := filepath.Glob("../public/*.html")
	if err != nil {
		t.Fatal(err)
	}
	sources, err := filepath.Glob("../frontend/*.html")
	if err != nil {
		t.Fatal(err)
	}
	files = append(files, sources...)
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		name := filepath.Base(file)
		if !headOpenTag.Match(raw) || name == "index.html" {
			continue
		}
		if !slices.Contains(htmlPages, name) {
			t.Errorf("public/%s 是整页，要加进 htmlPages 并由 serveHTMLPage 发", name)
		}
	}
	for _, name := range htmlPages {
		raw, err := os.ReadFile(filepath.Join("../frontend", name))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(strings.ToLower(string(raw)), "<base") {
			t.Errorf("frontend/%s 自己不写 <base>，由 Go 按请求写", name)
		}
	}
}

func TestRedirectsAndLoginURLsCarryPrefix(t *testing.T) {
	mux := http.NewServeMux()
	registerChannelRoutes(mux, t.TempDir())
	for prefix, want := range map[string]string{"": "/mp/fbif", "/layout": "/layout/mp/fbif"} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, prefixed("GET", "/", prefix))
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != want {
			t.Fatalf("前缀 %q：/ 应跳 %s：%d %s", prefix, want, rec.Code, rec.Header().Get("Location"))
		}
	}

	service := newTestAuthService(t, nil)
	page := service.Page(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Fatal("没登录不该到页面") }))
	rec := httptest.NewRecorder()
	page.ServeHTTP(rec, prefixed("GET", "/oauth/authorize?client_id=c&state=s", "/layout"))
	loc, err := url.Parse(rec.Header().Get("Location"))
	if err != nil || loc.Path != "/layout/auth/login" || loc.Query().Get("next") != "/layout/oauth/authorize?client_id=c&state=s" {
		t.Fatalf("没登录打开授权页应去 /layout/auth/login、登完回 /layout/…：%q", rec.Header().Get("Location"))
	}

	guarded := service.requireLogin(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	for prefix, want := range map[string]string{"": "/auth/login", "/layout": "/layout/auth/login"} {
		for _, h := range []http.Handler{guarded, http.HandlerFunc(service.handleCurrentUser)} {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, prefixed("GET", "/api/auth/me", prefix))
			var body map[string]string
			_ = json.Unmarshal(rec.Body.Bytes(), &body)
			if rec.Code != http.StatusUnauthorized || body["login_url"] != want {
				t.Fatalf("前缀 %q：401 的 login_url 应是 %s：%d %s", prefix, want, rec.Code, rec.Body.String())
			}
		}
	}
}

func TestFeishuExportJobURLsCarryPrefix(t *testing.T) {
	provider := &fakeFeishuProvider{exportResult: feishuExportedFile{Filename: "a.docx", Content: []byte("PK\x03\x04")}}
	service := newTestAuthService(t, provider)
	session := feishuSessionForTestUser(t, service, "feishu:ou_prefix")
	service.putAccessToken("feishu:ou_prefix", "u-test", service.now().Add(time.Hour))
	mux := registerTestAuthMux(service)

	req := requestWithSession(http.MethodPost, "/api/feishu/docs/export/jobs", session, []byte(`{"token":"doxcn_prefix","type":"docx","title":"t"}`))
	req.Header.Set(forwardedPrefixHeader, "/layout")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	var status feishuExportJobStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil || rec.Code != http.StatusAccepted {
		t.Fatalf("建导出任务：%d %s", rec.Code, rec.Body.String())
	}
	base := "/layout/api/feishu/docs/export/jobs/" + status.JobID
	if status.StatusURL != base || status.ResultURL != base+"/result" || rec.Header().Get("Location") != base {
		t.Fatalf("进度、结果地址和 Location 都要带 /layout：%+v Location=%q", status, rec.Header().Get("Location"))
	}

	poll := requestWithSession(http.MethodGet, strings.TrimPrefix(status.StatusURL, "/layout"), session, nil)
	poll.Header.Set(forwardedPrefixHeader, "/layout")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, poll)
	var again feishuExportJobStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &again); err != nil || again.StatusURL != base {
		t.Fatalf("查进度回的地址也要带 /layout：%d %s", rec.Code, rec.Body.String())
	}
}

func TestSiteURLFeedsHumanLinksOnly(t *testing.T) {
	t.Setenv("SITE_URL", "")
	if siteURL() != "https://fbifmp-layout.foodtalks.cn" || validateSiteURL() != nil {
		t.Fatalf("没配 SITE_URL 应是老域名：%q", siteURL())
	}
	t.Setenv("SITE_URL", " https://work.fbif.com/layout/ ")
	if siteURL() != "https://work.fbif.com/layout" || validateSiteURL() != nil {
		t.Fatalf("SITE_URL 去掉首尾空白和结尾 /：%q", siteURL())
	}
	if siteOriginOf(siteURL()) != "https://work.fbif.com" {
		t.Fatalf("源：%q", siteOriginOf(siteURL()))
	}

	t.Setenv("AUTH_SESSION_SECRET", "test-secret")
	t.Setenv("WECHAT_UPLOAD_ORIGIN", "https://preview.test")
	if got := externalDistributionEditURL(7); !strings.HasPrefix(got, "https://work.fbif.com/layout/distribute.html?job=7&t=") {
		t.Fatalf("外发改稿页是人点的，走 SITE_URL：%q", got)
	}
	if got := publishPreviewURL(7); !strings.HasPrefix(got, "https://preview.test/preview/publish/7?") {
		t.Fatalf("签名预览页留在程序用的地址：%q", got)
	}

	for _, bad := range []string{"work.fbif.com/layout", "ftp://work.fbif.com", "https://u:p@work.fbif.com", "https://work.fbif.com/layout?x=1", "https://work.fbif.com/layout#x", "https://"} {
		t.Setenv("SITE_URL", bad)
		if validateSiteURL() == nil {
			t.Errorf("SITE_URL=%q 应启动时报错", bad)
		}
	}
}
