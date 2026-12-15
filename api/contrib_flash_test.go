package main

// 客户快讯（2026-12-14，框架方案 9.6 节）的回归：内容规矩和投稿系统对得上；从收稿、出卡、拒绝、交新版、点通过一直走到
// 建成快讯、读回、状态推回投稿系统；结果不明、读回失败、后台拒绝都不会建第二条；同站资讯和快讯同号也认得开。
// FoodTalks、飞书群、投稿系统收状态都是内存里的假的，不连任何真接口。

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// 投稿系统 internal/blocks/testdata/customer-flash.json 那份规范 JSON 抄在这里（测试不读别的仓库的文件），
// 两边改了算法要一起改。
const contribCustomerFlashCanonical = `{"author":"林晓","blocks":[{"k":"txt","runs":[{"text":"12月14日，示例食品在上海推出一款燕麦饮品，售价12元。","type":"txt"}]}],"coverImageId":"","kind":"flash","sourceName":"示例食品","subtype":"new_product","summary":"","title":"示例食品推出燕麦饮品"}`

func TestContribFlashCanonicalMatchesSubmissionSystem(t *testing.T) {
	c, err := parseContribContent(json.RawMessage(contribCustomerFlashCanonical), contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	if got := string(c.canonical()); got != contribCustomerFlashCanonical {
		t.Fatalf("快讯规范 JSON 和投稿系统的不一样：\n排版工具 %s\n投稿系统 %s", got, contribCustomerFlashCanonical)
	}
	sum := sha256.Sum256([]byte(contribCustomerFlashCanonical))
	if got, want := c.hash(), "sha256:"+hex.EncodeToString(sum[:]); got != want {
		t.Fatalf("快讯内容哈希 %s，应为 %s", got, want)
	}
	if !c.flash() || c.missing() != "" {
		t.Fatalf("这份样例是一条交得上的快讯：%v %q", c.flash(), c.missing())
	}

	// 资讯明写 kind:news 和不写一样：规范 JSON 不带 kind，老稿哈希不变。
	vec := loadContribVector(t)
	var m map[string]any
	if err := json.Unmarshal(vec.Content, &m); err != nil {
		t.Fatal(err)
	}
	m["kind"] = "news"
	n, err := parseContribContent(mustJSON(m), contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	if string(n.canonical()) != vec.Canonical || n.hash() != vec.Hash || n.flash() {
		t.Fatalf("写了 kind:news 的资讯哈希变了：%s", n.canonical())
	}
}

func TestContribFlashContentRules(t *testing.T) {
	doc := func(kind, subtype, cover, title string, blocks string) json.RawMessage {
		return json.RawMessage(fmt.Sprintf(`{"kind":%q,"title":%q,"subtype":%q,"summary":"","sourceName":"","author":"","coverImageId":%q,"blocks":%s}`,
			kind, title, subtype, cover, blocks))
	}
	const para = `[{"k":"txt","runs":[{"type":"txt","text":"一段正文"}]}]`
	for name, raw := range map[string]json.RawMessage{
		"不认识的类型":     doc("video", "other", "", "t", para),
		"快讯带封面":      doc("flash", "new_product", "img_c1", "t", para),
		"快讯用资讯子类型":   doc("flash", "industry_trend", "", "t", para),
		"资讯用快讯子类型":   doc("news", "new_product", "img_c1", "t", para),
		"不写类型用快讯子类型": doc("", "pop_up", "img_c1", "t", para),
	} {
		if _, err := parseContribContent(raw, contribRefStored); !errors.Is(err, errContribContent) {
			t.Errorf("%s：应该拒收，结果 %v", name, err)
		}
	}
	for _, kind := range []string{"", "news", "flash"} {
		cover := "img_c1"
		if kind == "flash" {
			cover = ""
		}
		if _, err := parseContribContent(doc(kind, "other", cover, "t", para), contribRefStored); err != nil {
			t.Errorf("%q 类型选「其他」两边都有：%v", kind, err)
		}
	}
	for _, sub := range []string{"new_product", "pop_up", "store_opening", "company_news", "other"} {
		if _, err := parseContribContent(doc("flash", sub, "", "t", para), contribRefStored); err != nil {
			t.Errorf("快讯子类型 %s 应该收：%v", sub, err)
		}
	}

	missing := func(title, blocks string) string {
		t.Helper()
		c, err := parseContribContent(doc("flash", "new_product", "", title, blocks), contribRefStored)
		if err != nil {
			t.Fatal(err)
		}
		return c.missing()
	}
	// 标题：去掉首尾空白和不可见的格式字符后按码位数，30 个收、31 个拦。
	title30 := " \u200b" + strings.Repeat("新", 29) + "，\ufe0f\u2060 "
	if got := missing(title30, para); got != "" {
		t.Fatalf("30 字标题（带不可见字符和空白）应该收：%s", got)
	}
	if got := missing(strings.Repeat("新", 31), para); got != "快讯标题超过 30 字" {
		t.Fatalf("31 字标题：%q", got)
	}
	if got := missing("\u200b \ufe0f", para); got != "没写标题" {
		t.Fatalf("只有不可见字符的标题算没写：%q", got)
	}

	// 正文：段落、列表、小标题、表格每格、图注都算，空白和不可见字符不算，标点算。
	body := func(n int) string {
		// 小标题 10 + 段落 2×(…) + 列表 10 + 两格表格 10 + 图注 10 = n
		rest := n - 40
		half := rest / 2
		run := func(s string) string { return `{"type":"txt","text":"` + s + `"}` }
		return `[{"k":"h","level":2,"text":"` + strings.Repeat("标", 10) + `"},` +
			`{"k":"txt","runs":[` + run(strings.Repeat("字", half)) + `,` + run("\\n") + `,` + run(" \u200b ") + `]},` +
			`{"k":"txt","runs":[` + run(strings.Repeat("，", rest-half)) + `]},` +
			`{"k":"li","runs":[` + run(strings.Repeat("项", 10)) + `]},` +
			`{"k":"table","rows":[[{"runs":[` + run(strings.Repeat("格", 5)) + `]},{"runs":[` + run(strings.Repeat("格", 5)) + `]}]]},` +
			`{"k":"img","src":"contrib-image:img_b1"},{"k":"cap","text":"` + strings.Repeat("注", 10) + `"}]`
	}
	if got := missing("标题", body(500)); got != "" {
		t.Fatalf("正文正好 500 字应该收：%s", got)
	}
	if got := missing("标题", body(501)); got != "快讯正文超过 500 字" {
		t.Fatalf("正文 501 字：%q", got)
	}
	if got := missing("标题", `[{"k":"h","level":2,"text":"只有小标题"},{"k":"img","src":"contrib-image:img_b1"},{"k":"cap","text":"和图注"}]`); got != "正文没有字" {
		t.Fatalf("只有小标题和图注算没正文：%q", got)
	}
	if got := missing("标题", `[{"k":"txt","runs":[{"type":"txt","text":" \u200b "}]}]`); got != "正文没有字" {
		t.Fatalf("段落里只有空白和不可见字符算没正文：%q", got)
	}
	if got := missing("标题", `[{"k":"table","rows":[[{"runs":[{"type":"txt","text":"只有表格"}]}]]}]`); got != "" {
		t.Fatalf("只有表格也算有正文：%q", got)
	}
	c, err := parseContribContent(doc("flash", "", "", "标题", para), contribRefStored)
	if err != nil || c.missing() != "没选子类型" {
		t.Fatalf("快讯没选子类型：%v %q", err, c.missing())
	}
}

// ---------- 全流程 ----------

// flashSub 一版客户快讯：一段正文、一张正文图带图注，没有封面、没有视频；图在投稿系统的审稿图地址上。
func (env *contribTestEnv) flashSub(t *testing.T, version int, subtype string) contribSubmission {
	t.Helper()
	raw := `{"kind":"flash","title":"示例食品推出燕麦饮品","subtype":"` + subtype + `","summary":"","sourceName":"示例食品","author":"林晓","coverImageId":"","blocks":[` +
		`{"k":"txt","runs":[{"type":"txt","text":"12月14日，示例食品在上海推出一款燕麦饮品，售价12元。"}]},` +
		`{"k":"img","src":"contrib-image:img_body01"},{"k":"cap","text":"新品包装"}]}`
	c, err := parseContribContent(json.RawMessage(raw), contribRefStored)
	if err != nil {
		t.Fatal(err)
	}
	u := fmt.Sprintf("https://%s%sd_flash/%d/img_body01?sig=ab&x=1", contribSiteHost, env.line.reviewImagePrefix, version)
	env.mu.Lock()
	env.files[u] = contribJPG
	env.mu.Unlock()
	return contribSubmission{DraftID: "d_flash", Version: version, Hash: c.hash(),
		Member:  contribMember{Issuer: "fbif", ID: "m2", Name: "林晓", Company: "示例食品有限公司"},
		Content: c, Images: map[string]contribImage{"img_body01": {URL: u, SHA256: sha256Hex(contribJPG), Width: 10, Height: 10}},
		Videos: map[string]contribVideo{}}
}

// contribStatusSink 假的投稿系统收状态：核对签名，按收到的顺序记下每一份。
type contribStatusSink struct {
	mu   sync.Mutex
	key  []byte
	got  []contribState
	errs []string
}

func (s *contribStatusSink) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b, _ := io.ReadAll(r.Body)
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte(r.Header.Get("webhook-id") + "." + r.Header.Get("webhook-timestamp") + "."))
	mac.Write(b)
	s.mu.Lock()
	defer s.mu.Unlock()
	if want := "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil)); r.Header.Get("webhook-signature") != want {
		s.errs = append(s.errs, "签名不对："+string(b))
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	var st contribState
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&st); err != nil {
		s.errs = append(s.errs, "请求体多了或少了字段："+string(b))
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	s.got = append(s.got, st)
	_, _ = w.Write([]byte(`{"accepted":true}`))
}

// latest 把排着的状态都推出去，回最后收到的一份。
func (s *contribStatusSink) latest(t *testing.T, env *contribTestEnv) contribState {
	t.Helper()
	env.p.store.callbacks.drain(context.Background())
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.errs) > 0 {
		t.Fatalf("推回投稿系统的状态有问题：%v", s.errs)
	}
	if len(s.got) == 0 {
		t.Fatal("一份状态都没推")
	}
	for i := 1; i < len(s.got); i++ {
		if s.got[i].Seq <= s.got[i-1].Seq {
			t.Fatalf("序号要一直往上走：%+v", s.got)
		}
	}
	return s.got[len(s.got)-1]
}

func contribFlashClick(pp *publishPipeline, id int64, action string, version, batch int, reason string) reviewCardOutcome {
	raw, _ := json.Marshal(map[string]any{"action": action, "line": "test", "contrib_id": id, "version": version, "batch": batch})
	form := map[string]any{}
	if reason != "" {
		form[contribReasonField] = reason
	}
	return pp.routeCardAction(context.Background(), cardEvent{actor: "ou_abcdefghijklmnop", chat: "oc_contrib_test", value: raw, form: form})
}

func TestContribFlashReviewPublishAndReceipts(t *testing.T) {
	const tok = "contrib-test-token-0123456789"
	t.Setenv(contribLineTest.tokenEnv, tok)
	key := bytes.Repeat([]byte{9}, 32)
	t.Setenv(contribLineTest.webhookEnv, "whsec_"+base64.StdEncoding.EncodeToString(key))
	t.Setenv("AUTH_SESSION_SECRET", "contrib-flash-test-secret")
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "")
	sink := &contribStatusSink{key: key}
	srv := httptest.NewServer(sink)
	defer srv.Close()
	env := newContribTestEnv(t)
	env.p.store.callbackURL = srv.URL + "/internal/contrib/status"
	pp := &publishPipeline{contrib: contribLines{env.p}}
	h := contribHandler(env.p)
	call := func(method, path string, body any) (int, map[string]any) {
		var r io.Reader
		if body != nil {
			r = bytes.NewReader(mustJSON(body))
		}
		req := httptest.NewRequest(method, path, r)
		req.Header.Set(contribTokenHeader, tok)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	post := func(sub contribSubmission) (int, map[string]any) {
		return call("POST", "/api/contrib/v1/submissions", map[string]any{"draftId": sub.DraftID, "version": sub.Version, "hash": sub.Hash,
			"member": sub.Member, "content": sub.Content, "images": sub.Images, "videos": sub.Videos})
	}

	// 字数只在交稿时拦：排版预览照排，交稿回 incomplete。
	long := env.flashSub(t, 1, "new_product")
	long.Content.Title = strings.Repeat("长", 31)
	long.Hash = long.Content.hash()
	placeholders := strings.NewReplacer(contribImagePrefix, contribImagePlaceholder)
	if code, out := call("POST", "/api/contrib/v1/render", map[string]any{
		"content": json.RawMessage(placeholders.Replace(string(mustJSON(long.Content)))), "member": long.Member}); code != 200 || out["html"] == "" {
		t.Fatalf("超字数的快讯也能排版预览：%d %v", code, out)
	}
	if code, out := post(long); code != 400 || out["error"] != "incomplete" {
		t.Fatalf("超字数的快讯交稿要拦：%d %v", code, out)
	}

	// 第一版：收下、出卡，待审期间一点不碰 FoodTalks。
	v1 := env.flashSub(t, 1, "new_product")
	if code, out := post(v1); code != 200 || out["status"] != "pending" {
		t.Fatalf("收快讯 %d %v", code, out)
	}
	job, err := env.p.store.byDraft("d_flash")
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	news := env.site.snapshot()
	flashes, creates := env.site.flashSnapshot()
	if len(news) != 0 || len(flashes) != 0 || len(creates) != 0 || job.NewsID != 0 || job.FlashID != 0 {
		t.Fatalf("待审的快讯不该碰 FoodTalks：资讯 %d 次、快讯 %d 次", len(news), len(creates))
	}
	if env.cards.sentCount() != 1 || job.CardBatch != 1 {
		t.Fatalf("应该发一张审核卡：%d 张，批次 %d", env.cards.sentCount(), job.CardBatch)
	}
	card := env.p.card(job)
	text := contribCardText(t, card)
	for _, want := range []string{"客户快讯", "食品新品", "示例食品推出燕麦饮品", "风险检查通过", "审核通过这条客户快讯？"} {
		if !strings.Contains(text, want) {
			t.Fatalf("快讯卡上缺 %s：%s", want, text)
		}
	}
	for _, gone := range []string{"客户投稿", "12月14日，示例食品在上海", "行业趋势", "封面"} {
		if strings.Contains(text, gone) {
			t.Fatalf("快讯卡上不该有 %s（资讯专属或摘要）：%s", gone, text)
		}
	}
	if img := contribCardFind(card["body"], func(m map[string]any) bool { return m["tag"] == "img" }); img != nil {
		t.Fatalf("快讯卡上不放封面：%v", img)
	}
	if s := sink.latest(t, env); s.Status != "pending" || s.Version != 1 || s.Hash != v1.Hash || s.DraftID != "d_flash" {
		t.Fatalf("推回投稿系统应是待审核：%+v", s)
	}

	// 预览：没有 FoodTalks 草稿，走本地预览页，图是审稿图地址。
	mux := http.NewServeMux()
	registerContribRoutes(mux, pp, nil)
	rec := httptest.NewRecorder()
	previewURL := contribPreviewURL("test", job.ID, job.Version)
	mux.ServeHTTP(rec, httptest.NewRequest("GET", previewURL[strings.Index(previewURL, "/preview/"):], nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "示例食品推出燕麦饮品") ||
		!strings.Contains(rec.Body.String(), "/test/files/review/d_flash/1/img_body01") || strings.Contains(rec.Body.String(), contribImagePlaceholder) {
		t.Fatalf("快讯预览页 %d：%s", rec.Code, rec.Body.String())
	}

	// 拒绝写原因 → 投稿人看到原因。
	if out := contribFlashClick(pp, job.ID, contribCardActionReturn, 1, 1, "补一下上市时间"); out.toastType != "success" {
		t.Fatalf("拒绝：%+v", out)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageReturned)
	if s := sink.latest(t, env); s.Status != "returned" || s.Reason != "补一下上市时间" {
		t.Fatalf("推回投稿系统应是退回加原因：%+v", s)
	}

	// 退回后改成资讯交不进来；同类换个子类型可以。
	asNews := env.sub(t, 2, "示例食品推出燕麦饮品")
	asNews.DraftID = "d_flash"
	if code, out := post(asNews); code != 409 || out["error"] != "kind_changed" {
		t.Fatalf("快讯退回后改成资讯要拒：%d %v", code, out)
	}
	v2 := env.flashSub(t, 2, "pop_up")
	if code, out := post(v2); code != 200 || out["status"] != "pending" {
		t.Fatalf("第二版快讯 %d %v", code, out)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if job.Version != 2 || job.CardBatch != 2 || env.cards.sentCount() != 2 {
		t.Fatalf("第二版发一张新卡：版本 %d 批次 %d 卡 %d", job.Version, job.CardBatch, env.cards.sentCount())
	}
	if text := contribCardText(t, env.p.card(job)); !strings.Contains(text, "快闪活动") || !strings.Contains(text, "补一下上市时间") {
		t.Fatalf("新卡写新子类型、列出上次的拒绝原因：%s", text)
	}
	if s := sink.latest(t, env); s.Status != "pending" || s.Version != 2 {
		t.Fatalf("第二版待审核：%+v", s)
	}
	if _, _, err := env.p.store.submit(env.flashSub(t, 2, "pop_up")); err != nil {
		t.Fatalf("同版同内容重送回原样：%v", err)
	}

	// 旧卡点不动；新卡点通过 → 建成快讯、读回、推已发布。
	if out := contribFlashClick(pp, job.ID, contribCardActionApprove, 1, 1, ""); out.toastType != "error" {
		t.Fatalf("上一版的卡不该认：%+v", out)
	}
	if out := contribFlashClick(pp, job.ID, contribCardActionApprove, 2, job.CardBatch, ""); out.toastType != "success" {
		t.Fatalf("点通过：%+v", out)
	}
	job = waitContribStage(t, env.p, job.ID, contribStagePublished)
	flashes, creates = env.site.flashSnapshot()
	if len(creates) != 1 || len(flashes) != 1 || len(env.site.snapshot()) != 0 {
		t.Fatalf("只建一条快讯、不碰资讯：快讯 %d 次，资讯 %d 次", len(creates), len(env.site.snapshot()))
	}
	got := creates[0]
	if !got.Publish || got.Title != "示例食品推出燕麦饮品" || got.SourceURL != "" ||
		!strings.Contains(got.Content, "https://oss.example.com/contrib-d_flash-img_body01.jpg") ||
		strings.Contains(got.Content, "mp.foodtalks.cn") || strings.Contains(got.Content, "contrib.invalid") ||
		strings.Contains(got.Content, flashAINote) || !strings.Contains(got.Content, "新品包装") {
		t.Fatalf("建的快讯不对：%+v", got)
	}
	if job.FlashID != 1 || job.NewsID != 0 || job.ArticleURL != foodTalksTestFrontURL+"/flash/1" || job.Mirrored["img_body01"] == "" {
		t.Fatalf("快讯编号 %d、资讯编号 %d、链接 %s", job.FlashID, job.NewsID, job.ArticleURL)
	}
	if s := sink.latest(t, env); s.Status != "published" || s.URL != foodTalksTestFrontURL+"/flash/1" || s.Version != 2 || s.Seq != job.StatusCallback.Seq {
		t.Fatalf("推回投稿系统应是已发布、链接 /flash/：%+v（任务序号 %d）", s, job.StatusCallback.Seq)
	}
	if job, _ = env.p.store.byID(job.ID); job.StatusCallback.DeliveredSeq != job.StatusCallback.Seq {
		t.Fatalf("送达没记账：%+v", job.StatusCallback)
	}
	if code, out := call("GET", "/api/contrib/v1/submissions/d_flash", nil); code != 200 || out["status"] != "published" || out["url"] != foodTalksTestFrontURL+"/flash/1" {
		t.Fatalf("对账 %d %v", code, out)
	}
	if code, out := call("GET", "/api/contrib/v1/submissions/d_flash/final", nil); code != 200 || out["hash"] != job.FinalHash || out["version"] != float64(2) {
		t.Fatalf("最终稿 %d %v", code, out)
	}

	// 发布以后：同版重送、再叫流水线都不会再建。
	if code, out := post(v2); code != 200 || out["status"] != "published" {
		t.Fatalf("发布后同版重送回原样 %d %v", code, out)
	}
	env.p.kick(job.ID)
	waitContribStage(t, env.p, job.ID, contribStagePublished)
	if _, creates = env.site.flashSnapshot(); len(creates) != 1 {
		t.Fatalf("发布以后不该再建：%d 次", len(creates))
	}
}

// 指纹：快讯不算封面和摘要、另带 kind，和同样内容的资讯分得开。
func TestContribFlashFinalHashSeparatesKinds(t *testing.T) {
	env := newContribTestEnv(t)
	sub := env.flashSub(t, 1, "new_product")
	j := contribJob{Content: sub.Content, Images: sub.Images, Videos: sub.Videos}
	flashHash := contribFinalHash(j)
	j.Content.Kind = ""
	if contribFinalHash(j) == flashHash {
		t.Fatal("同样内容的资讯和快讯指纹应该不一样")
	}
}

// ---------- 出错不重发 ----------

func approveContribFlash(t *testing.T, env *contribTestEnv) contribJob {
	t.Helper()
	job, _, err := env.p.submit(env.flashSub(t, 1, "new_product"))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if _, err := env.p.approve(job.ID, job.Version, job.CardBatch, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	return job
}

func waitContribFailures(t *testing.T, p *contribPipeline, id int64, n int) contribJob {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		job, err := p.store.byID(id)
		if err != nil {
			t.Fatal(err)
		}
		if job.Failures >= n && !p.busy(id) {
			return job
		}
		if time.Now().After(deadline) {
			t.Fatalf("投稿 #%d 等不到第 %d 次失败：%+v", id, n, job)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestContribFlashAmbiguousCreateNeverPublishesTwice(t *testing.T) {
	t.Run("建成了但没回音：下次按标题认回，不再建", func(t *testing.T) {
		env := newContribTestEnv(t)
		env.site.mu.Lock()
		env.site.flashFault = "created"
		env.site.mu.Unlock()
		job := approveContribFlash(t, env)
		job = waitContribFailures(t, env.p, job.ID, 1)
		if job.Stage != contribStagePublishing || job.FlashID != 0 || job.PublishIntent == "" || job.FlashIntentAt == "" ||
			!strings.Contains(job.Error, "结果不明") || contribStatus(job) != "publishing" {
			t.Fatalf("结果不明要记着尝试、等重试：%+v", job)
		}
		env.p.kick(job.ID)
		job = waitContribStage(t, env.p, job.ID, contribStagePublished)
		flashes, creates := env.site.flashSnapshot()
		if len(creates) != 1 || len(flashes) != 1 || job.FlashID != 1 || job.ArticleURL != foodTalksTestFrontURL+"/flash/1" {
			t.Fatalf("认回上次那条，不再建：建 %d 次、%d 条，编号 %d", len(creates), len(flashes), job.FlashID)
		}
	})

	t.Run("没建成也没回音：认不回就停下等人，人核对后重跑才建", func(t *testing.T) {
		env := newContribTestEnv(t)
		env.site.mu.Lock()
		env.site.flashFault = "lost"
		env.site.mu.Unlock()
		job := approveContribFlash(t, env)
		waitContribFailures(t, env.p, job.ID, 1)
		env.p.kick(job.ID)
		job = waitContribStage(t, env.p, job.ID, contribStageFailed)
		if !strings.Contains(job.Error, "不会再建") || contribStatus(job) != "publishing" {
			t.Fatalf("要停下等人：%+v", job)
		}
		env.p.kick(job.ID)
		waitContribStage(t, env.p, job.ID, contribStageFailed)
		if _, creates := env.site.flashSnapshot(); len(creates) != 1 {
			t.Fatalf("停下以后再叫也不建：%d 次", len(creates))
		}
		if _, err := env.p.retry(job.ID); err != nil {
			t.Fatal(err)
		}
		job = waitContribStage(t, env.p, job.ID, contribStagePublished)
		flashes, creates := env.site.flashSnapshot()
		if len(creates) != 2 || len(flashes) != 1 || job.FlashID != 1 {
			t.Fatalf("人点重跑才再建一次，站上只有一条：建 %d 次、%d 条", len(creates), len(flashes))
		}
	})

	t.Run("后台回业务错：停下等人，人点重跑才再建一次", func(t *testing.T) {
		env := newContribTestEnv(t)
		env.site.mu.Lock()
		env.site.flashFault = "rejected"
		env.site.mu.Unlock()
		job := approveContribFlash(t, env)
		job = waitContribStage(t, env.p, job.ID, contribStageFailed)
		if job.PublishIntent == "" || job.FlashIntentAt == "" || job.FailedStage != contribStagePublishing || !strings.Contains(job.Error, "内容不合规") {
			t.Fatalf("业务错要停下等人、留着尝试、原话带上：%+v", job)
		}
		if _, err := env.p.retry(job.ID); err != nil {
			t.Fatal(err)
		}
		job = waitContribStage(t, env.p, job.ID, contribStagePublished)
		if flashes, creates := env.site.flashSnapshot(); len(creates) != 2 || len(flashes) != 1 {
			t.Fatalf("建 %d 次、%d 条", len(creates), len(flashes))
		}
	})

	t.Run("建好了读回失败：只再读，不再建", func(t *testing.T) {
		env := newContribTestEnv(t)
		env.site.mu.Lock()
		env.site.flashGetFails = 1
		env.site.mu.Unlock()
		job := approveContribFlash(t, env)
		job = waitContribFailures(t, env.p, job.ID, 1)
		if job.FlashID != 1 || job.Stage != contribStagePublishing {
			t.Fatalf("建好就要记下编号：%+v", job)
		}
		env.p.kick(job.ID)
		job = waitContribStage(t, env.p, job.ID, contribStagePublished)
		if _, creates := env.site.flashSnapshot(); len(creates) != 1 || job.ArticleURL != foodTalksTestFrontURL+"/flash/1" {
			t.Fatalf("建 %d 次，链接 %s", len(creates), job.ArticleURL)
		}
	})

	t.Run("建好了被人下架：停下等人", func(t *testing.T) {
		env := newContribTestEnv(t)
		env.site.mu.Lock()
		env.site.flashGetFails = 1
		env.site.mu.Unlock()
		job := approveContribFlash(t, env)
		waitContribFailures(t, env.p, job.ID, 1)
		env.site.mu.Lock()
		env.site.flashes[0].IsBanned = 1
		env.site.mu.Unlock()
		env.p.kick(job.ID)
		job = waitContribStage(t, env.p, job.ID, contribStageFailed)
		if !strings.Contains(job.Error, "下架") {
			t.Fatalf("被下架要停下：%+v", job)
		}
		if _, creates := env.site.flashSnapshot(); len(creates) != 1 {
			t.Fatalf("不该再建：%d 次", len(creates))
		}
	})
}

// ---------- 查重 ----------

// 站上已有同题资讯：点通过后先回待审、卡上标出资讯链接，人再点一次才建快讯；资讯 1 号和快讯 1 号两边认得开。
func TestContribFlashCrossTypeDuplicateAndSameIDs(t *testing.T) {
	env := newContribTestEnv(t)
	env.site.mu.Lock()
	env.site.nextID = 1
	env.site.news = map[int64]foodTalksNewsDetail{1: {ID: 1, Title: "示例食品推出燕麦饮品", Content: "<p>别家写的同一件事。</p>", PublishStatus: 1}}
	env.site.mu.Unlock()
	job := approveContribFlash(t, env)
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if job.Duplicate == nil || !strings.HasSuffix(job.Duplicate.Link, "/news/1") || job.CardBatch != 2 {
		t.Fatalf("同题资讯要拦回待审、标出资讯链接：%+v 批次 %d", job.Duplicate, job.CardBatch)
	}
	if _, creates := env.site.flashSnapshot(); len(creates) != 0 {
		t.Fatalf("查到同题不该建：%d 次", len(creates))
	}
	if text := contribCardText(t, env.p.card(job)); !strings.Contains(text, "/news/1") {
		t.Fatalf("卡上要有核对链接：%s", text)
	}
	if _, err := env.p.approve(job.ID, job.Version, job.CardBatch, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStagePublished)
	if flashes, creates := env.site.flashSnapshot(); len(creates) != 1 || len(flashes) != 1 || job.FlashID != 1 {
		t.Fatalf("人看过再点通过就建：%d 次", len(creates))
	}
	if writes := env.site.snapshot(); len(writes) != 0 {
		t.Fatalf("同号的资讯 1 号不能被碰：%+v", writes)
	}

	// 本线经手的资讯 1 号、快讯 1 号都在查重底账里，各是各的。
	newsJob, _, err := env.p.store.submit(env.sub(t, 1, "另一篇资讯"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.p.store.update(newsJob.ID, func(j *contribJob) { j.Stage, j.NewsID = contribStagePublished, 1 }); err != nil {
		t.Fatal(err)
	}
	pp := &publishPipeline{store: newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json")), contrib: contribLines{env.p}}
	local, err := pp.publishedCandidates(env.line.site.key)
	if err != nil {
		t.Fatal(err)
	}
	if local[siteRef{Flash: true, ID: 1}].title != "示例食品推出燕麦饮品" || local[siteRef{ID: 1}].title != "另一篇资讯" {
		t.Fatalf("资讯 1 号和快讯 1 号要分开记：%+v", local)
	}

	// 第二条同样的客户快讯：查到的是快讯 1 号（/flash/1），不是资讯。
	env2 := env.flashSub(t, 1, "new_product")
	env2.DraftID = "d_flash2"
	second, _, err := env.p.submit(env2)
	if err != nil {
		t.Fatal(err)
	}
	second = waitContribStage(t, env.p, second.ID, contribStageAwaitingReview)
	if _, err := env.p.approve(second.ID, 1, second.CardBatch, "ou_reviewer"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for second.Duplicate == nil || env.p.busy(second.ID) {
		if time.Now().After(deadline) {
			t.Fatalf("等不到查重结果：%+v", second)
		}
		time.Sleep(10 * time.Millisecond)
		second, _ = env.p.store.byID(second.ID)
	}
	if second.Stage != contribStageAwaitingReview || !strings.HasSuffix(second.Duplicate.Link, "/flash/1") || second.Duplicate.Kind != "相同正文" {
		t.Fatalf("同样的快讯要指到快讯 1 号：%+v", second.Duplicate)
	}
	if _, creates := env.site.flashSnapshot(); len(creates) != 1 {
		t.Fatalf("重复的那条不该建：%d 次", len(creates))
	}
}
