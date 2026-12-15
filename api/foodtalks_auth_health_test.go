package main

// 凭证失效必须直接进监控（2026-09-24 事故：token 失效 17 小时内监控全绿，
// 之后只能从「对账积压」间接看出，4 天没人认出是凭证问题）。
// 信号只跟「最近一次有鉴权结论的 FoodTalks 响应」走：401/JSON 403 置位，
// 任何 2xx（含业务 code!=0）清除；网络错、5xx 不是鉴权证据，不改状态。

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// redactionProbeToken 假 token（不是真凭证）；internal/foodtalks 的脱敏测试用同一个值。
const redactionProbeToken = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0"

// assertNoTokenFragment 任意 8 字符以上的 token 片段都算泄露（防截断切在 token 中间漏出前半截）。
func assertNoTokenFragment(t *testing.T, msg string) {
	t.Helper()
	for i := 0; i+8 <= len(redactionProbeToken); i++ {
		if frag := redactionProbeToken[i : i+8]; strings.Contains(msg, frag) {
			t.Fatalf("错误信息泄露 token 片段 %q：%s", frag, msg)
		}
	}
}

type foodTalksAuthStub struct {
	status atomic.Int32
	body   atomic.Value
}

func newFoodTalksAuthStub(t *testing.T) *foodTalksAuthStub {
	t.Helper()
	stub := &foodTalksAuthStub{}
	stub.set(http.StatusOK, `{"code":0,"msg":"success","data":{"records":[]}}`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(stub.status.Load()))
		_, _ = w.Write([]byte(stub.body.Load().(string)))
	}))
	t.Cleanup(srv.Close)
	t.Setenv("FOODTALKS_BASE_URL", srv.URL)
	t.Setenv("FOODTALKS_TOKEN", redactionProbeToken)
	t.Setenv("FOODTALKS_ORIGIN", "")
	return stub
}

func (s *foodTalksAuthStub) set(status int, body string) {
	s.status.Store(int32(status))
	s.body.Store(body)
}

func TestPublishMonitoringAlertsOnFoodTalksCredentialInvalid(t *testing.T) {
	t.Setenv(publishSyncServiceTokenEnv, "monitor-secret")
	t.Setenv(deploymentWritesPausedEnv, "0")
	stub := newFoodTalksAuthStub(t)
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	p := newPublishPipeline(publishPipelineDeps{store: store})
	mux := http.NewServeMux()
	registerPublishRoutes(mux, p)
	monitor := func() (map[string]any, string) {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/publish/monitoring", nil)
		req.Header.Set(publishSyncServiceHeader, "monitor-secret")
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("monitoring status=%d body=%s", rec.Code, rec.Body.String())
		}
		var wire map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &wire); err != nil {
			t.Fatal(err)
		}
		return wire, rec.Body.String()
	}
	search := func() {
		ft, err := p.foodTalks()
		if err != nil {
			t.Fatal(err)
		}
		_, _ = ft.SearchNewsByTitle(context.Background(), "标题")
	}

	// 无任何任务、无积压：凭证失效也必须立刻告警（事故里的 17 小时空窗）。
	stub.set(http.StatusUnauthorized, `{"code":401,"msg":"error","data":"`+redactionProbeToken+`"}`)
	search()
	wire, raw := monitor()
	if wire["ready"] != false || wire["foodtalks_credential_invalid"] != true {
		t.Fatalf("凭证失效时监控必须 ready=false 且标记 foodtalks_credential_invalid：%s", raw)
	}
	if !strings.Contains(raw, `"foodtalks_credential_invalid"`) || !publishMonitoringWireHas(wire["alert_issues"], "foodtalks_credential_invalid") {
		t.Fatalf("凭证失效必须进 alert_issues：%s", raw)
	}
	assertNoTokenFragment(t, raw)

	stub.set(http.StatusOK, `{"code":0,"msg":"success","data":{"records":[]}}`)
	search()
	wire, raw = monitor()
	if wire["foodtalks_credential_invalid"] != false || publishMonitoringWireHas(wire["alert_issues"], "foodtalks_credential_invalid") {
		t.Fatalf("换好 token 后信号必须清除：%s", raw)
	}
	if wire["ready"] != true {
		t.Fatalf("无任务且凭证恢复后应 ready：%s", raw)
	}
}

func publishMonitoringWireHas(list any, want string) bool {
	items, _ := list.([]any)
	for _, item := range items {
		if item == want {
			return true
		}
	}
	return false
}

// 快讯、客户投稿正式线写正式站收到 401，监控和文章那条线一样报凭证失效（以前这两条线的客户端没挂凭证状态，
// 正式站凭证坏了只有文章那条线报）；测试站的 401 不算正式凭证的证据。
func TestProductionLineClientsShareCredentialHealth(t *testing.T) {
	stub := &foodTalksAuthStub{}
	t.Setenv(foodTalksTokenEnv, redactionProbeToken)
	t.Setenv("FOODTALKS_BASE_URL", "https://api-we.foodtalks.cn") // 正式线只在连正式环境时给客户端
	t.Setenv(foodTalksTestTokenEnv, "test-token")
	t.Setenv(flashEnabledEnv, "1")
	t.Setenv(flashFoodTalksTargetEnv, "production")
	t.Setenv(foodTalksAutoOpsChatEnv, "")
	dir := t.TempDir()
	p := newPublishPipeline(publishPipelineDeps{store: newPublishJobStore(filepath.Join(dir, "jobs.json"))})
	fp := newFlashPipelineFromEnv(p, nil, filepath.Join(dir, "publish-jobs.json"))
	t.Cleanup(fp.Stop)
	cp := newContribPipelineFromEnv(p, contribLineProd, filepath.Join(dir, "publish-jobs.json"))
	t.Cleanup(cp.Stop)
	cpTest := newContribPipelineFromEnv(p, contribLineTest, filepath.Join(dir, "publish-jobs.json"))
	t.Cleanup(cpTest.Stop)

	at := func(api any, err error) *foodTalksClient {
		t.Helper()
		c, _ := api.(*foodTalksClient)
		if err != nil || c == nil {
			t.Fatalf("取不到客户端：%v", err)
		}
		c.HTTPClient.Transport = roundTripFunc(func(*http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: int(stub.status.Load()), Body: io.NopCloser(strings.NewReader(stub.body.Load().(string)))}, nil
		})
		return c
	}
	flashAPI, flashErr := fp.site(foodTalksSiteMain)
	contribAPI, contribErr := cp.site()
	testAPI, testErr := cpTest.site()
	for _, c := range []struct {
		name    string
		cli     *foodTalksClient
		counted bool
	}{
		{"快讯正式站", at(flashAPI, flashErr), true},
		{"投稿正式线", at(contribAPI, contribErr), true},
		{"投稿测试线", at(testAPI, testErr), false},
	} {
		stub.set(http.StatusUnauthorized, `{"code":401,"msg":"error"}`)
		_, _ = c.cli.SearchNewsByTitle(context.Background(), "标题")
		if got := p.foodTalksAuth.Invalid(); got != c.counted {
			t.Fatalf("%s 收到 401：凭证失效=%v，期望 %v", c.name, got, c.counted)
		}
		stub.set(http.StatusOK, `{"code":0,"msg":"success","data":{"records":[]}}`)
		_, _ = c.cli.SearchNewsByTitle(context.Background(), "标题")
		if c.counted && p.foodTalksAuth.Invalid() {
			t.Fatalf("%s 换好凭证后要清掉", c.name)
		}
	}
}
