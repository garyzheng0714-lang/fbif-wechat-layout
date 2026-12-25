package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func testPNGBytesForSeed(seed string) []byte {
	sum := sha256.Sum256([]byte(seed))
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: sum[0], G: sum[1], B: sum[2], A: 255})
	img.Set(1, 0, color.RGBA{R: sum[3], G: sum[4], B: sum[5], A: 255})
	img.Set(0, 1, color.RGBA{R: sum[6], G: sum[7], B: sum[8], A: 255})
	img.Set(1, 1, color.RGBA{R: sum[9], G: sum[10], B: sum[11], A: 255})
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return buf.Bytes()
}

const testPublishSourceURL = "https://mp.weixin.qq.com/s?__biz=MzTest&mid=123&idx=1&sn=test-signature"

const testPublishBlocksJSON = `[{"k":"p","text":"正文"},{"k":"img","src":"https://mmbiz.qpic.cn/a.jpg"},{"k":"img","src":"https://mmbiz.qpic.cn/b.jpg"}]`

// 渲染 fake 的输出：正文两张 mmbiz 外链图，mirroring 必须全部转存重写。
const testPublishRenderedHTML = `<p>正文</p><img src="https://mmbiz.qpic.cn/a.jpg"><img src="https://mmbiz.qpic.cn/b.jpg">`

// 转载卡缺选稿依据时会回查询问资讯订阅；找转载原文时也会检索外网网页。整个测试进程默认
// 只走本机离线桩、不打真外网且不做真实退避空等；需要验证外网桩回包的用例各自临时覆盖并恢复。
func runTestMain(m *testing.M) int {
	feed := httptest.NewServer(http.NotFoundHandler())
	defer feed.Close()
	if err := os.Setenv("FOODTALKS_FEED_BASE_URL", feed.URL); err != nil {
		panic(err)
	}
	searchOriginalArticleURLs = func(context.Context, string, string) []string { return nil }
	fetchOriginalArticlePage = func(string) ([]byte, string, error) {
		return nil, "", errors.New("offline in unit tests")
	}
	articleFetchBackoffs = []time.Duration{0, 0, 0}
	return m.Run()
}

func TestMain(m *testing.M) {
	os.Exit(runTestMain(m))
}

func TestPublishFixtureUsesLocalFeed(t *testing.T) {
	newReprintTestEnv(t)
	if !strings.HasPrefix(foodTalksFeedBaseURL(), "http://127.0.0.1:") {
		t.Fatal("测试转载缺选稿依据时只能查询本机的资讯订阅替身")
	}
}

// ftStub FoodTalks API 的 httptest 桩：记录收到的 POST/PUT 与 publishStatus，
// 按契约返回 {"code":0,"msg":"success","data":<id>}。
type ftStub struct {
	// 供发布回归在真实 HTTP 边界记录请求及注入故障；返回 true 表示已写响应。
	intercept          func(http.ResponseWriter, *http.Request) bool
	uploadIntercept    func(*http.Request) (*http.Response, error)
	mu                 sync.Mutex
	createStatuses     []int // 每次 POST 收到的 publishStatus
	updateStatuses     []int // 每次 PUT 收到的 publishStatus
	updateIDs          []int64
	signCalls          int
	uploadCalls        int
	uploadedKeys       []string
	lastIsLatest       int
	lastSourceID       int64
	lastCreateContent  string         // 最近一次 POST 的正文
	lastPut            foodtalks.News // 最近一次 PUT 的完整业务字段
	forbidPublish      bool           // true 时收到 publishStatus=1 直接判失败（红线守卫）
	searchRecords      []foodtalks.NewsListItem
	searchCalls        int
	searchAuthFail     bool // true 时标题检索按生产形态回 401 并回显 token
	writeAuthFail      bool // true 时建稿、改稿按生产形态回 401（凭证被 FoodTalks 作废），不记这次写
	authRejectedWrites int  // writeAuthFail 时被 401 拒掉的建稿、改稿次数
	newsByID           map[int64]foodtalks.NewsDetail
	keepTestDraft      bool
	// putDelay 每次 PUT 先等这么久再应答；searchSeesPublished 时，翻公开成功的稿会出现在标题检索里
	// （同题并发测试用，默认都关）。
	putDelay            time.Duration
	searchSeesPublished bool
	published           []foodtalks.NewsListItem
	t                   *testing.T
}

func (s *ftStub) counts() (create, update int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.createStatuses), len(s.updateStatuses)
}

type ftStubRoundTripper func(*http.Request) (*http.Response, error)

func (f ftStubRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func (s *ftStub) uploadClient() *http.Client {
	return &http.Client{
		Transport: ftStubRoundTripper(func(r *http.Request) (*http.Response, error) {
			if s.uploadIntercept != nil {
				if resp, err := s.uploadIntercept(r); resp != nil || err != nil {
					return resp, err
				}
			}
			key := ""
			if _, params, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err == nil && params["boundary"] != "" {
				mr := multipart.NewReader(r.Body, params["boundary"])
				for {
					p, err := mr.NextPart()
					if err != nil {
						break
					}
					if p.FormName() == "key" {
						b, _ := io.ReadAll(p)
						key = string(b)
					}
					p.Close()
				}
			}
			s.mu.Lock()
			s.uploadCalls++
			if key != "" {
				s.uploadedKeys = append(s.uploadedKeys, key)
			}
			s.mu.Unlock()
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    r,
			}, nil
		}),
	}
}

// newFTStub 起 FoodTalks 桩并把凭证 env 指向它（newFoodTalksClientFromEnv 走真实客户端
// 代码，顺带验证 S3 搬入的请求构造 / 响应解析逐行保真）。
func newFTStub(t *testing.T) *ftStub {
	t.Helper()
	stub := &ftStub{forbidPublish: true, t: t}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if stub.intercept != nil && stub.intercept(w, r) {
			return
		}
		if r.URL.Path == foodtalks.AliyunSignPath {
			stub.mu.Lock()
			stub.signCalls++
			authFail := stub.writeAuthFail
			if authFail {
				stub.authRejectedWrites++
			}
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			if authFail {
				w.WriteHeader(http.StatusUnauthorized)
				fmt.Fprint(w, `{"code":401,"msg":"error","data":"`+r.Header.Get("Authorization")+`"}`)
				return
			}
			fmt.Fprintf(w, `{"code":0,"msg":"success","data":{"uploadHost":"%s","fileHost":"%s","signature":"test-sig","policy":"test-policy","accessKeyId":"test-ak"}}`,
				foodtalks.DefaultUploadHost, foodtalks.DefaultFileHost)
			return
		}
		if r.URL.Path == "/basic/tag/page" {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"code":0,"msg":"success","data":{"records":[]}}`)
			return
		}
		if r.URL.Path == "/basic/admin/tag/by-name" {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"code":0,"msg":"success","data":99001}`)
			return
		}
		if r.URL.Path == foodtalks.FlashPagePath {
			fmt.Fprint(w, `{"code":0,"data":{"records":[],"total":0}}`)
			return
		}
		if r.URL.Path == "/news/admin/news/page" {
			// 同题防重 / 后台已发布对账：默认无同名已发布稿，测试可注入 searchRecords。
			stub.mu.Lock()
			stub.searchCalls++
			if stub.searchAuthFail {
				stub.mu.Unlock()
				w.WriteHeader(http.StatusUnauthorized)
				fmt.Fprint(w, `{"code":401,"msg":"error","data":"`+r.Header.Get("Authorization")+`"}`)
				return
			}
			records := append([]foodtalks.NewsListItem{}, stub.searchRecords...)
			if stub.searchSeesPublished {
				records = append(records, stub.published...)
			}
			payload, err := json.Marshal(map[string]any{
				"code": 0, "msg": "success",
				"data": map[string]any{"records": records, "total": len(records)},
			})
			stub.mu.Unlock()
			if err != nil {
				t.Errorf("FoodTalks 桩序列化标题检索失败: %v", err)
				http.Error(w, "marshal", http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write(payload)
			return
		}
		if r.URL.Path == "/company/companies/search" {
			// 公司库关联检索（2026-08-17）：默认无命中，不影响主链路断言
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"code":0,"msg":"success","data":{"records":[]}}`)
			return
		}
		if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/news/admin/news/") {
			id, err := strconv.ParseInt(strings.TrimPrefix(r.URL.Path, "/news/admin/news/"), 10, 64)
			stub.mu.Lock()
			news, ok := stub.newsByID[id]
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			if err != nil || !ok || news.ID == 0 {
				fmt.Fprint(w, `{"code":1,"msg":"不存在该资讯","data":null}`)
				return
			}
			payload, marshalErr := json.Marshal(map[string]any{"code": 0, "msg": "success", "data": news})
			if marshalErr != nil {
				t.Errorf("FoodTalks 桩序列化资讯详情失败: %v", marshalErr)
				http.Error(w, "marshal", http.StatusInternalServerError)
				return
			}
			w.Write(payload)
			return
		}
		if r.URL.Path != "/news/admin/news" {
			t.Errorf("FoodTalks 桩收到意外路径 %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		// 契约 §1 固定头必须在场（缺任一真实网关直接 403）。
		if r.Header.Get("Origin") == "" || r.Header.Get("Referer") == "" || r.Header.Get("Authorization") == "" {
			t.Errorf("FoodTalks 桩收到缺头请求 Origin=%q Referer=%q", r.Header.Get("Origin"), r.Header.Get("Referer"))
		}
		var body struct {
			ID json.RawMessage `json:"id"`
			foodtalks.News
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("FoodTalks 桩解析请求体失败: %v", err)
		}
		stub.mu.Lock()
		if stub.writeAuthFail {
			stub.authRejectedWrites++
			stub.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"code":401,"msg":"error","data":"`+r.Header.Get("Authorization")+`"}`)
			return
		}
		if stub.forbidPublish && body.PublishStatus == foodtalks.PublishStatusPublished {
			// 🚨 红线守卫：无 approve 的路径发出了翻公开请求。
			stub.t.Errorf("红线违规：收到 publishStatus=1（%s），但本测试场景没有 review approve", r.Method)
		}
		var respID int64 = 7240
		switch r.Method {
		case http.MethodPost:
			if string(body.ID) != `""` {
				stub.t.Errorf("CreateNews 的 id 字面形态应为 \"\"，收到 %s", string(body.ID))
			}
			stub.createStatuses = append(stub.createStatuses, body.PublishStatus)
			stub.lastCreateContent = body.Content
			if stub.keepTestDraft {
				if stub.newsByID == nil {
					stub.newsByID = map[int64]foodtalks.NewsDetail{}
				}
				stub.newsByID[respID] = foodtalks.NewsDetail{ID: respID, Title: body.Title, Content: body.Content, CoverImg: body.CoverImg, Author: body.Author, Summary: body.Summary, SourceType: body.SourceType, SourceName: body.SourceName, PublishStatus: body.PublishStatus, TOC: body.TOC}
			}
		case http.MethodPut:
			var id int64
			if err := json.Unmarshal(body.ID, &id); err != nil || id <= 0 {
				stub.t.Errorf("UpdateNews 的 id 应为正整数字面量，收到 %s", string(body.ID))
			}
			stub.updateStatuses = append(stub.updateStatuses, body.PublishStatus)
			stub.updateIDs = append(stub.updateIDs, id)
			stub.lastIsLatest = body.IsLatest
			stub.lastSourceID = body.SourceID
			stub.lastPut = body.News
			respID = id
			if delay := stub.putDelay; delay > 0 {
				stub.mu.Unlock()
				time.Sleep(delay)
				stub.mu.Lock()
			}
			if body.PublishStatus == foodtalks.PublishStatusPublished {
				stub.published = append(stub.published, foodtalks.NewsListItem{ID: id, Title: body.Title, PublishStatus: foodtalks.PublishStatusPublished})
			}
		default:
			stub.t.Errorf("FoodTalks 桩收到意外方法 %s", r.Method)
		}
		stub.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"code":0,"msg":"success","data":%d}`, respID)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("FOODTALKS_BASE_URL", srv.URL)
	t.Setenv("FOODTALKS_TOKEN", "test-token")
	t.Setenv("FOODTALKS_ORIGIN", "https://layout.test")
	return stub
}

// publishTestEnv 状态机测试装配：fetch/render/oss 用 fake（记录调用），FoodTalks 走
// httptest 桩 + 真实客户端，spawn 同步执行保证确定性。
type publishTestEnv struct {
	pipeline   *publishPipeline
	store      *publishJobStore
	ft         *ftStub
	fetchCalls int
	ossCalls   [][]string
	// ossResults 每次 ossUpload 的应答（按调用序消费，耗尽后全量成功）。
	ossResults []map[string]string
	notified   []string
	notifyErr  error
}

func ossURLFor(src string) string {
	return "https://oss.example.com/" + strings.TrimPrefix(src, "https://mmbiz.qpic.cn/")
}

func testPublishResolvedRule() publishResolvedRule {
	return publishResolvedRule{
		AccountID:  foodTalksSiteRuleAccountID,
		PresetID:   foodTalksSiteDefaultRulePresetID,
		Revision:   7,
		ConfigHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		Source:     "server",
	}
}

func successfulPublishRenderResult(html string, rule publishResolvedRule) publishRenderResult {
	return publishRenderResult{
		HTML:             html,
		ResolvedRule:     rule,
		RendererBuildSHA: "test-render-build",
		OutputHash:       publishRenderOutputHash(html),
	}
}

// submit 按 site-sync 的默认参数（网站规则包、无分类元数据）建单，测试里代替 HTTP 入口。
func (p *publishPipeline) submit(sourceURL string) (publishJob, bool, error) {
	return p.submitWithRulePackAndMetadataContext(context.Background(), sourceURL, sitePublishRulePackID, "", "", "", "")
}

func newPublishTestEnv(t *testing.T) *publishTestEnv {
	t.Helper()
	t.Setenv(runtimeConfigSchemaEnv, runtimeConfigSchemaVersion)
	// 本机若开着到分发服务的通道，测试也不能连过去。
	t.Setenv(distributionAPIURLEnv, "")
	t.Setenv(distributionAPITokenEnv, "")
	env := &publishTestEnv{
		store: newPublishJobStore(filepath.Join(t.TempDir(), "publish-jobs.json")),
		ft:    newFTStub(t),
	}
	env.pipeline = &publishPipeline{
		checkReprint: func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
			return reprintPermission{Action: "allow", Reason: "测试放行", Aliases: map[string]string{"样例": "样例"}}, nil
		},
		store:     env.store,
		publicDir: "../public",
		fetch: func(ctx context.Context, articleURL string) (publishFetchedArticle, error) {
			env.fetchCalls++
			return publishFetchedArticle{Title: "测试标题", SourceName: "测试公众号", CanonicalURL: articleURL, BlocksJSON: testPublishBlocksJSON}, nil
		},
		render: func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
			return successfulPublishRenderResult(testPublishRenderedHTML, testPublishResolvedRule()), nil
		},
		ossUpload: func(ctx context.Context, urls []string) (map[string]string, error) {
			env.ossCalls = append(env.ossCalls, append([]string{}, urls...))
			if len(env.ossResults) > 0 {
				out := env.ossResults[0]
				env.ossResults = env.ossResults[1:]
				return out, nil
			}
			out := map[string]string{}
			for _, u := range urls {
				out[u] = ossURLFor(u)
			}
			return out, nil
		},
		reprintMediaFetch: func(_ context.Context, rawURL string) ([]byte, error) {
			return testPNGBytesForSeed(rawURL), nil
		},
		foodTalks: func() (foodTalksAPI, error) {
			cli, err := newFoodTalksClientFromEnv()
			if err != nil {
				return nil, err
			}
			cli.UploadClient = env.ft.uploadClient()
			return cli, nil
		},
		notify: func(ctx context.Context, text string) error {
			env.notified = append(env.notified, text)
			return env.notifyErr
		},
		spawn:             func(f func()) { f() }, // 同步推进：测试断言无竞态
		retryNotification: func(time.Duration, func()) {},
		now:               time.Now,
		// 后台选人读头像、部门不连真飞书。
		publishExternalState: publishExternalState{
			distributionOwnerProfiler: func(context.Context, string, []string) (map[string]publishOwnerProfile, error) { return nil, nil },
		},
	}
	return env
}

// 环境守卫看正式站域名，所有实际请求仍交给本机桩。
func (env *publishTestEnv) simulateProduction(t *testing.T) {
	t.Helper()
	local, err := newFoodTalksClientFromEnv()
	if err != nil {
		t.Fatal(err)
	}
	local.UploadClient = env.ft.uploadClient()
	env.pipeline.foodTalks = func() (foodTalksAPI, error) { return local, nil }
	t.Setenv("FOODTALKS_BASE_URL", "https://api-we.foodtalks.cn")
}

func newPublishedTestJob(t *testing.T) (*publishTestEnv, publishJob) {
	t.Helper()
	env := newPublishTestEnv(t)
	env.ft.forbidPublish = false
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "ou_original_reviewer", ""); err != nil {
		t.Fatalf("publish: %v", err)
	}
	published, err := env.store.ByID(job.ID)
	if err != nil || published.Stage != publishStagePublished {
		t.Fatalf("准备已发布稿失败：%+v err=%v", published, err)
	}
	return env, published
}
