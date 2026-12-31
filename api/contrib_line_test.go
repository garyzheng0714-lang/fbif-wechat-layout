package main

// 客户投稿两条线互不相通（2026-12-03 用户定开正式站）：站点客户端、口令、回调钥匙、任务库、卡片按钮、预览签名各走各的。

import (
	"bytes"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

const (
	contribTestProdBase = "https://api-we.foodtalks.cn"
	contribTestTestBase = "https://api-we-test.foodtalks.cn"
)

// 测试线只拿得到测试站客户端，正式线只拿得到正式站客户端；缺了自己那把凭证就报错，不拿另一个站的顶。
func TestContribLinesSiteClientsIsolated(t *testing.T) {
	base := func(t *testing.T, line contribLine) (string, error) {
		t.Helper()
		api, err := line.siteClient(foodTalksClients{})()
		if err != nil {
			return "", err
		}
		req := probeSiteRequest(t, api)
		return req.URL.Scheme + "://" + req.URL.Host, nil
	}
	setSites := func(t *testing.T, mainBase, mainToken, testToken string) {
		t.Setenv(foodTalksBaseURLEnv, mainBase)
		t.Setenv(foodTalksTokenEnv, mainToken)
		t.Setenv(foodTalksTestTokenEnv, testToken)
	}

	setSites(t, contribTestProdBase, "prod-token", "test-token")
	if got, err := base(t, contribLineTest); err != nil || got != foodTalksTestBaseURL {
		t.Fatalf("测试线要连测试站：%q %v", got, err)
	}
	if got, err := base(t, contribLineProd); err != nil || got != contribTestProdBase {
		t.Fatalf("正式线要连正式站：%q %v", got, err)
	}

	setSites(t, contribTestProdBase, "prod-token", "")
	if _, err := base(t, contribLineTest); err == nil {
		t.Fatal("测试站凭证缺了，测试线不能拿正式站的客户端顶")
	}

	setSites(t, "", "", "test-token")
	if _, err := base(t, contribLineProd); err == nil {
		t.Fatal("正式站没配，正式线不能拿测试站的客户端顶")
	}

	// 排版工具连的是测试环境（临时测试实例）：正式线不写，免得在别的环境里冒称正式站。
	setSites(t, contribTestTestBase, "some-token", "test-token")
	if _, err := base(t, contribLineProd); err == nil || !strings.Contains(err.Error(), "不是正式站") {
		t.Fatalf("连的不是正式站时正式线要拒：%v", err)
	}
}

// 投稿取 FoodTalks 客户端只在 contrib_line.go 的 siteClient，流水线只经 p.site；投稿任务不进文章任务库，
// 文章那边的外发、自动公开、首页轮播图、每周手改清单从结构上碰不到。
func TestContribSiteClientOnlyThroughLine(t *testing.T) {
	banned := regexp.MustCompile(`foodTalksClientForSite\(|newFoodTalksClientFromEnv\(|\.client\(foodTalks|\.lineClient\(|foodTalksSiteMain|foodTalksSiteTest|\bfoodTalks(Main|Test)\b|p\.siteAPI\(|mainSiteAPI|testFoodTalks|publishJobStore|p\.store\.create|externalDistribution`)
	for _, f := range moduleGoSourcesMatching(t, "contrib_*.go") {
		if path.Base(f) == "contrib_line.go" {
			continue
		}
		src, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if m := banned.Find(src); m != nil {
			t.Errorf("%s 用到了 %s：投稿取 FoodTalks 客户端只走 contribLine.siteClient", f, m)
		}
	}
	for _, src := range readModuleGoSource(t, "contrib_pipeline.go") {
		if n := bytes.Count(src, []byte("site:")); n != 1 || !regexp.MustCompile(`site:\s+line\.siteClient\(sites\),`).Match(src) {
			t.Fatal("流水线的站点客户端只能是这条线的 siteClient")
		}
	}
}

func contribTestWebhook(b byte) string {
	return "whsec_" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{b}, 32))
}

// 一条线的口令、回调钥匙没下发全就不装；两条线用了同一把口令或钥匙，后一条不装。
func TestContribLinesInstallOnlyWithOwnVars(t *testing.T) {
	t.Setenv(foodTalksAutoOpsChatEnv, "")
	install := func(t *testing.T) []string {
		t.Helper()
		lines := installContribLines(&publishPipeline{}, filepath.Join(t.TempDir(), "publish-jobs.json"))
		var names []string
		for _, cp := range lines {
			t.Cleanup(cp.Stop)
			names = append(names, cp.line.name)
		}
		return names
	}
	set := func(t *testing.T, testToken, testHook, prodToken, prodHook string) {
		t.Setenv(contribLineTest.tokenEnv, testToken)
		t.Setenv(contribLineTest.webhookEnv, testHook)
		t.Setenv(contribLineProd.tokenEnv, prodToken)
		t.Setenv(contribLineProd.webhookEnv, prodHook)
	}
	for _, c := range []struct {
		name                                     string
		testToken, testHook, prodToken, prodHook string
		want                                     string
	}{
		{"都没配", "", "", "", "", ""},
		{"只配了测试线", "t-token", contribTestWebhook(1), "", "", "test"},
		{"正式线缺回调钥匙", "t-token", contribTestWebhook(1), "p-token", "", "test"},
		{"正式线缺口令", "t-token", contribTestWebhook(1), "", contribTestWebhook(2), "test"},
		{"两条线都配全", "t-token", contribTestWebhook(1), "p-token", contribTestWebhook(2), "test,prod"},
		{"只配了正式线", "", "", "p-token", contribTestWebhook(2), "prod"},
		{"口令同一把", "same-token", contribTestWebhook(1), "same-token", contribTestWebhook(2), "test"},
		{"回调钥匙同一把", "t-token", contribTestWebhook(1), "p-token", contribTestWebhook(1), "test"},
	} {
		t.Run(c.name, func(t *testing.T) {
			set(t, c.testToken, c.testHook, c.prodToken, c.prodHook)
			if got := strings.Join(install(t), ","); got != c.want {
				t.Fatalf("装了 %q，应为 %q", got, c.want)
			}
		})
	}

	set(t, "t-token", contribTestWebhook(1), "p-token", contribTestWebhook(2))
	dir := t.TempDir()
	lines := installContribLines(&publishPipeline{}, filepath.Join(dir, "publish-jobs.json"))
	for _, cp := range lines {
		t.Cleanup(cp.Stop)
	}
	test, prod := lines.byName("test"), lines.byName("prod")
	if test.store.Path == prod.store.Path || filepath.Base(test.store.Path) != "contrib-jobs.json" || filepath.Base(prod.store.Path) != "contrib-prod-jobs.json" {
		t.Fatalf("两条线各一个任务库：%s / %s", test.store.Path, prod.store.Path)
	}
	if test.line.listenAddr != "127.0.0.1:9011" {
		t.Error("测试环境的监听端口与约定不符")
	}
	if prod.line.listenAddr != "127.0.0.1:9012" {
		t.Error("正式环境的监听端口与约定不符")
	}
	if test.store.callbackURL != "http://127.0.0.1:18230/internal/contrib/status" {
		t.Error("测试环境的回调地址与约定不符")
	}
	if prod.store.callbackURL != "http://127.0.0.1:18232/internal/contrib/status" {
		t.Error("正式环境的回调地址与约定不符")
	}
}

// 一条线的口令在另一条线的端口上一律 401。
func TestContribLineTokensRejectedAcrossPorts(t *testing.T) {
	const testTok, prodTok = "contrib-test-token-0123456789", "contrib-prod-token-0123456789"
	t.Setenv(contribLineTest.tokenEnv, testTok)
	t.Setenv(contribLineProd.tokenEnv, prodTok)
	handlers := map[string]http.Handler{
		"test": contribHandler(newContribTestEnvOn(t, contribLineTest).p),
		"prod": contribHandler(newContribTestEnvOn(t, contribLineProd).p),
	}
	call := func(line, token string) int {
		req := httptest.NewRequest("GET", "/api/contrib/v1/submissions/d_none", nil)
		req.Header.Set(contribTokenHeader, token)
		rec := httptest.NewRecorder()
		handlers[line].ServeHTTP(rec, req)
		return rec.Code
	}
	for _, c := range []struct {
		line, token string
		want        int
	}{
		{"test", testTok, 404}, {"prod", prodTok, 404},
		{"test", prodTok, 401}, {"prod", testTok, 401},
	} {
		if got := call(c.line, c.token); got != c.want {
			t.Errorf("%s 线带 %s 的口令：%d，应为 %d", c.line, c.token[:12], got, c.want)
		}
	}
}

// 正式线一条龙：只收正式站的审稿图，建正式站隐藏草稿、进首页最新资讯、开头结尾不加固定文字，通过后链接是正式站。
func TestContribProdLineSubmitToPublish(t *testing.T) {
	env := newContribTestEnvOn(t, contribLineProd)
	sub := env.sub(t, 1, "")
	if msg := contribImagesMismatch(contribLineProd, sub.Content, sub.Images); msg != "" {
		t.Fatalf("正式站的审稿图要收：%s", msg)
	}
	testEnv := newContribTestEnvOn(t, contribLineTest)
	if msg := contribImagesMismatch(contribLineProd, sub.Content, testEnv.sub(t, 1, "").Images); msg == "" {
		t.Fatal("测试站的审稿图不能进正式线")
	}
	job, _, err := env.p.submit(sub)
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	draft := env.site.snapshot()[0]
	if draft.PublishStatus != foodtalks.PublishStatusDraft || draft.IsLatest != 1 || !strings.HasPrefix(draft.CoverImg, "https://mp.foodtalks.cn/files/review/") {
		t.Fatalf("正式站隐藏草稿、进首页最新资讯、图用正式投稿站的审稿图：%+v", draft)
	}
	if req := contribRenderRequest(job.Content, job.Member, contribRefStored); req["withFooter"] != true {
		t.Fatalf("客户投稿资讯应带网站文末固定版式：%v", req["withFooter"])
	}
	if _, err := env.p.approve(job.ID, 1, 1, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStagePublished)
	if job.ArticleURL != siteFrontURL()+"/news/1" {
		t.Fatalf("文章链接要是正式站：%s", job.ArticleURL)
	}
	if testJobs, _ := testEnv.p.store.List(); len(testJobs) != 0 || len(testEnv.site.snapshot()) != 0 {
		t.Fatal("正式线的稿不该进测试线")
	}
}

// 2026-12-31 按运营参考 news/63680：客户投稿资讯开启页脚并传出来源出处（优先表单 sourceName，空则回落公司名）与署名；
// 客户快讯不加头尾（withFooter: false，不传 author）。
func TestContribRenderRequestNewsAndFlash(t *testing.T) {
	member := contribMember{ID: "foodtalks:u1", Name: "张晓荣", Company: "上海叮咚科技有限公司"}
	blocks := []contribBlock{{K: "txt", Runs: []contribRun{{Type: "txt", Text: "正文第一段。"}}}}

	newsNoAuthor := contribRenderRequest(contribContent{
		Title: "叮咚买菜选品走红", Subtype: "hot_take", SourceName: "叮咚买菜", CoverImageID: "img_c1", Blocks: blocks,
	}, member, contribRefStored)
	if newsNoAuthor["withFooter"] != true || newsNoAuthor["asWritten"] != true || newsNoAuthor["isRepost"] != false {
		t.Fatalf("客户资讯应开页脚且保留 asWritten：%#v", newsNoAuthor)
	}
	if prov, _ := newsNoAuthor["provenance"].(articleProvenance); prov.Original || prov.Source != "叮咚买菜" {
		t.Fatalf("来源应优先取表单 sourceName：%#v", newsNoAuthor["provenance"])
	}
	if _, hasAuthor := newsNoAuthor["author"]; hasAuthor {
		t.Fatalf("未填署名时不应传空 author：%#v", newsNoAuthor["author"])
	}

	newsWithAuthor := contribRenderRequest(contribContent{
		Title: "叮咚买菜选品走红", Subtype: "hot_take", SourceName: "", Author: " 张晓荣 ", CoverImageID: "img_c1", Blocks: blocks,
	}, member, contribRefStored)
	if prov, _ := newsWithAuthor["provenance"].(articleProvenance); prov.Source != "上海叮咚科技有限公司" {
		t.Fatalf("未填 sourceName 时应回落投稿人公司：%#v", newsWithAuthor["provenance"])
	}
	if newsWithAuthor["author"] != "张晓荣" {
		t.Fatalf("应传递去除首尾空白后的署名：%#v", newsWithAuthor["author"])
	}

	flashReq := contribRenderRequest(contribContent{
		Kind: contribKindFlash, Title: "新品快讯", Subtype: "new_product", SourceName: "叮咚买菜", Author: "张晓荣", Blocks: blocks,
	}, member, contribRefStored)
	if flashReq["withFooter"] != false {
		t.Fatalf("客户快讯不能带页脚：%#v", flashReq["withFooter"])
	}
	if _, hasAuthor := flashReq["author"]; hasAuthor {
		t.Fatalf("客户快讯不应传顶部署名 author：%#v", flashReq["author"])
	}
}

// 卡上一眼分清正式站、测试站；同号稿件的按钮只进各自的审核后台；预览签名不串线。
func TestContribCardsSeparateLines(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "contrib-card-test-secret")
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	testEnv, prodEnv := newContribTestEnvOn(t, contribLineTest), newContribTestEnvOn(t, contribLineProd)
	var jobs []contribJob
	for _, env := range []*contribTestEnv{testEnv, prodEnv} {
		job, _, _ := env.p.submit(env.sub(t, 1, ""))
		jobs = append(jobs, waitContribStage(t, env.p, job.ID, contribStageAwaitingReview))
	}
	if jobs[0].ID != jobs[1].ID {
		t.Fatalf("两条线编号各自从 1 起，这条测试就是要同号：%d %d", jobs[0].ID, jobs[1].ID)
	}
	for i, env := range []*contribTestEnv{testEnv, prodEnv} {
		card := env.p.card(jobs[i])
		header := card["header"].(map[string]any)
		title := header["title"].(map[string]any)["content"].(string)
		wantTitle, wantTemplate := "FoodTalks 测试站 客户投稿", "wathet"
		if env.line.name == "prod" {
			wantTitle, wantTemplate = "FoodTalks 正式站 客户投稿", "orange"
		}
		if title != wantTitle || header["template"] != wantTemplate {
			t.Fatalf("%s 线卡头：%q %v", env.line.name, title, header["template"])
		}
		if !strings.Contains(contribCardText(t, card), env.line.adminURL(jobs[i].DraftID)) {
			t.Fatalf("%s 跳转站点不对", env.line.name)
		}
	}
	if contribPreviewSig("test", 1, 1) == contribPreviewSig("prod", 1, 1) {
		t.Fatal("预览签名不能串线")
	}
}

// 预览页按线名找稿：测试线的签名打不开正式线的同号投稿。
func TestContribPreviewRouteByLine(t *testing.T) {
	t.Setenv("AUTH_SESSION_SECRET", "contrib-card-test-secret")
	testEnv, prodEnv := newContribTestEnvOn(t, contribLineTest), newContribTestEnvOn(t, contribLineProd)
	for _, env := range []*contribTestEnv{testEnv, prodEnv} {
		job, _, _ := env.p.submit(env.sub(t, 1, ""))
		waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
		// 不走官方预览，回落本地预览页（只看签名认不认）
		if _, err := env.p.store.Update(job.ID, func(j *contribJob) { j.NewsID = 0 }); err != nil {
			t.Fatal(err)
		}
	}
	mux := http.NewServeMux()
	registerContribRoutes(mux, &publishPipeline{contrib: contribLines{testEnv.p, prodEnv.p}}, nil)
	get := func(line, sigLine string) int {
		u := "/preview/contrib/" + line + "/1?v=1&t=" + url.QueryEscape(contribPreviewSig(sigLine, 1, 1))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("GET", u, nil))
		return rec.Code
	}
	for _, c := range []struct {
		line, sig string
		want      int
	}{{"test", "test", 200}, {"prod", "prod", 200}, {"prod", "test", 404}, {"test", "prod", 404}, {"nope", "nope", 404}} {
		if got := get(c.line, c.sig); got != c.want {
			t.Errorf("%s 线带 %s 线的签名：%d，应为 %d", c.line, c.sig, got, c.want)
		}
	}
}
