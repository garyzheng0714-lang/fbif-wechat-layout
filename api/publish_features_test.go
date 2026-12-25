package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// 发布后台的接口哪条由哪道门守着：不带凭证、带服务令牌、带 CI 操作令牌各敲一次，看是被门挡下（记门回的错）还是进了接口（ok）。
// 这张表是整理前的样子，接口挪到哪个文件、由谁登记都不许变。
const (
	gateAdmin         = "authentication_required|authentication_required|ok"
	gateSubmitOrAdmin = "authentication_required|ok|ok"
	gateServiceToken  = "publish sync service token required|ok|publish sync service token required"
	gateSuperAdmin    = "authentication_required|authentication_required|authentication_required"
	gateEditAccess    = "登录服务未配置|登录服务未配置|登录服务未配置"
	gateOpen          = "ok|ok|ok"
	// HTTP 审核默认关着：关着时谁敲都是 404；开了按发布后台认。
	gateReviewThenAdmin = "not_found|not_found|not_found / " + gateAdmin
)

var publishRouteGates = map[string]string{
	"POST /api/publish/monitor-alert":                             gateServiceToken,
	"GET /api/publish/monitoring":                                 gateSubmitOrAdmin,
	"GET /api/publish/readiness":                                  gateAdmin,
	"GET /api/publish/delivery-settings":                          gateAdmin,
	"PUT /api/publish/delivery-settings":                          gateAdmin,
	"POST /api/publish/site-sync":                                 gateSubmitOrAdmin,
	"POST /api/publish/official-sync":                             gateSubmitOrAdmin,
	"POST /api/publish/sync-status":                               gateSubmitOrAdmin,
	"GET /api/publish/jobs":                                       gateAdmin,
	"GET /api/publish/failed-jobs":                                gateAdmin,
	"GET /api/publish/jobs/{id}":                                  gateAdmin,
	"POST /api/publish/jobs/{id}/review":                          gateReviewThenAdmin,
	"POST /api/publish/jobs/{id}/unpublish":                       gateAdmin,
	"POST /api/publish/jobs/{id}/republish":                       gateAdmin,
	"POST /api/publish/jobs/{id}/retry":                           gateAdmin,
	"POST /api/publish/jobs/{id}/rerender-latest":                 gateAdmin,
	"POST /api/publish/jobs/{id}/restage-current":                 gateAdmin,
	"POST /api/publish/jobs/{id}/abandon":                         gateAdmin,
	"POST /api/publish/jobs/{id}/card-refresh":                    gateAdmin,
	"POST /api/publish/jobs/{id}/sync-wechat-meta":                gateAdmin,
	"POST /api/publish/jobs/{id}/home-banner":                     gateAdmin,
	"POST /api/publish/jobs/{id}/source-resync":                   gateAdmin,
	"POST /api/publish/jobs/{id}/external/update":                 gateAdmin,
	"POST /api/publish/news/{id}/repair-links":                    gateAdmin,
	"POST /api/publish/jobs/{id}/ack-cms-published":               gateAdmin,
	"POST /api/publish/jobs/{id}/repair-wechat-trailer":           gateAdmin,
	"POST /api/publish/repair-wechat-trailer":                     gateAdmin,
	"POST /api/publish/jobs/{id}/retry-external-distribution":     gateAdmin,
	"POST /api/publish/jobs/{id}/external-distribution/sync":      gateAdmin,
	"POST /api/publish/jobs/{id}/external-distribution/unpublish": gateAdmin,
	"POST /api/publish/external-distribution/auto-backfill":       gateAdmin,
	"POST /api/publish/jobs/{id}/external-distribution/manual":    gateAdmin,
	"POST /api/publish/jobs/{id}/risk-recheck":                    gateAdmin,
	"POST /api/publish/jobs/{id}/notification-replay":             gateAdmin,
	"POST /api/publish/jobs/{id}/reconcile":                       gateAdmin,
	"GET /api/publish/delivery-settings/distribution-owners":      gateAdmin,
	"PUT /api/publish/delivery-settings/distribution-owners":      gateAdmin,
	"PUT /api/publish/delivery-settings/proofread-owners":         gateAdmin,
	"PUT /api/publish/delivery-settings/edit-report-owners":       gateAdmin,
	"POST /api/publish/jobs/{id}/proofread-reminder":              gateAdmin,
	"POST /api/publish/edit-report":                               gateAdmin,
	"GET /api/publish/platform-icons/{file}":                      gateOpen,
	"GET /api/publish/jobs/{id}/external-distribution/draft":      gateEditAccess,
	"PUT /api/publish/jobs/{id}/external-distribution/draft":      gateEditAccess,
	"POST /api/publish/jobs/{id}/external-distribution/cover":     gateEditAccess,
	"GET /api/publish/ops/close-stale-reviews":                    gateSuperAdmin,
	"POST /api/publish/ops/close-stale-reviews":                   gateSuperAdmin,
}

func TestPublishRouteTableAndGates(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(publishSyncServiceTokenEnv, "sync-token-for-route-table")
	t.Setenv(publishAdminServiceTokenEnv, "admin-token-for-route-table")
	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, nil)

	for pattern, want := range publishRouteGates {
		method, path, _ := strings.Cut(pattern, " ")
		path = strings.NewReplacer("{id}", "987654", "{file}", "toutiao.png").Replace(path)
		if _, got := mux.Handler(httptest.NewRequest(method, path, nil)); got != pattern {
			t.Errorf("%s 没有登记（命中 %q）", pattern, got)
			continue
		}
		t.Setenv(publishHTTPReviewEnv, "")
		got := probePublishRouteGate(mux, method, path)
		t.Setenv(publishHTTPReviewEnv, "1")
		if enabled := probePublishRouteGate(mux, method, path); enabled != got {
			got += " / " + enabled
		}
		if got != want {
			t.Errorf("%s 的门变了：\n got  %s\n want %s", pattern, got, want)
		}
	}
}

func probePublishRouteGate(mux *http.ServeMux, method, path string) string {
	creds := []map[string]string{
		{},
		{publishSyncServiceHeader: "sync-token-for-route-table"},
		{publishAdminServiceHeader: "admin-token-for-route-table"},
	}
	out := make([]string, 0, len(creds))
	for _, headers := range creds {
		out = append(out, publishRouteProbe(mux, method, path, headers))
	}
	return strings.Join(out, "|")
}

func publishRouteProbe(mux *http.ServeMux, method, path string, headers map[string]string) (result string) {
	defer func() {
		if recover() != nil {
			result = "ok" // 进了接口、空请求把它弄崩：门已经放行了
		}
	}()
	req := httptest.NewRequest(method, path, strings.NewReader("{}"))
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code == http.StatusNotFound && rec.Body.String() == "404 page not found\n" {
		return "not_found"
	}
	var body struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &body)
	switch body.Error {
	case "authentication_required", "super_admin_required", "rule_admin_required", "登录服务未配置",
		"publish sync service token required", publishSyncServiceTokenEnv + " is not configured":
		return body.Error
	}
	return "ok"
}

// 写给人看：门的标签认得出来（表里只用这几种）。
func TestPublishRouteGateLabelsDistinct(t *testing.T) {
	seen := map[string]string{}
	for _, gate := range []string{gateAdmin, gateSubmitOrAdmin, gateServiceToken, gateSuperAdmin, gateEditAccess, gateOpen, gateReviewThenAdmin} {
		if prev, ok := seen[gate]; ok {
			t.Fatalf("两种门一样：%s %s", prev, gate)
		}
		seen[gate] = fmt.Sprint(len(seen))
	}
}

// 启动恢复扫描一篇稿的先后：补标转载补跑 → 通知 outbox → 外发卡片 → 校对提醒 → 核心按阶段续跑，扫完再接着做首页轮播图、等凭证的。
// 记下每一次写盘改了哪些键、每一次排进主 worker（spawn）或外发 worker（external）的先后；这是整理前的样子。
func TestPublishRecoveryOrder(t *testing.T) {
	env := newPublishTestEnv(t)
	var events []string
	env.pipeline.spawn = func(func()) { events = append(events, "spawn") }
	env.pipeline.externalSpawn = func(func()) { events = append(events, "external") }
	env.pipeline.homeBanners = func() (foodTalksBannerAPI, error) { return nil, foodtalks.ErrNotConfigured }
	job, _, err := env.store.createSeeded("site:recover-order", testPublishSourceURL, func(j *publishJob) {
		j.Stage = publishStageCreated
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.AutoIntake = true
		j.NotificationKind = publishNotificationReviewPending
		j.NotificationState = publishNotificationStateSending
	})
	if err != nil {
		t.Fatal(err)
	}
	// 外发卡和校对跟帖只在普通文章恢复，转载不产生这两种外调。
	_, _, err = env.store.createSeeded("site:recover-plain", testPublishSourceURL+"2", func(j *publishJob) {
		j.Stage = publishStageCreated
		j.ExternalDistributionCardState = publishExternalCardSending
		j.ProofreadReminder.State = cardThreadSending
	})
	if err != nil {
		t.Fatal(err)
	}
	changed := env.store.Line.Changed
	env.store.Line.Changed = func(jobs []publishJob, j *publishJob, was publishJob, now time.Time) {
		changed(jobs, j, was, now)
		events = append(events, "write:"+publishJobChangedKeys(was, *j))
	}
	env.pipeline.recoverJobs()
	want := []string{
		"write:ops_retried",
		"write:notification_error,notification_state", "spawn",
		"spawn", "write:external_distribution_card_state", "spawn",
		"write:proofread_reminder", "external",
		"spawn",
		"external", "external",
	}
	if strings.Join(events, " ") != strings.Join(want, " ") {
		t.Fatalf("任务 #%d 恢复的先后变了：\n got  %v\n want %v", job.ID, events, want)
	}
}

// publishJobChangedKeys 一次写盘改了哪些顶层键（更新时间不算）。
func publishJobChangedKeys(was, now publishJob) string {
	var a, b map[string]json.RawMessage
	wasJSON, _ := json.Marshal(was)
	nowJSON, _ := json.Marshal(now)
	_ = json.Unmarshal(wasJSON, &a)
	_ = json.Unmarshal(nowJSON, &b)
	var keys []string
	for k, v := range b {
		if k != "updated_at" && string(a[k]) != string(v) {
			keys = append(keys, k)
		}
	}
	for k := range a {
		if _, ok := b[k]; !ok {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

// TestPublishFeatureOrder 登记表的顺序就是启动、恢复、发布后跟进的先后：
// 先取看门狗基线，再恢复快讯、投稿、文章，然后起状态推送、FoodTalks 手工稿认领、转载超时关卡、自动外发、手改周报、抽查清单；
// 每篇恢复先补推状态、标转载补跑，再接通知、外发、校对；扫完先接首页轮播图、再问凭证。挪行先改这里并说明为什么。
func TestPublishFeatureOrder(t *testing.T) {
	want := []string{
		"monitor-wake: start routes",
		"review-table: start monitorLine signals watch",
		"flash: start monitorLine signals",
		"contrib: start monitorLine signals",
		"article: start",
		"repost-sources: install recoverBegin",
		"status-callbacks: install start recoverJob monitorJob signals",
		"flow: recoverJob",
		"cms-sync: start routes",
		"notifications: recoverJob routes monitorJob signals",
		"reprint-expiry: start routes monitorLine signals watch",
		"external-distribution: install start recoverJob published routes monitorJob signals",
		"proofread: recoverJob routes monitorJob",
		"source-resync: routes monitorJob",
		"edit-report: install start routes monitorHTTP",
		"spotcheck: start monitorLine signals watch",
		"home-banner: install recoverEnd published routes monitorJob signals",
		"credential-wait: recoverEnd watch",
		"wechat-meta: routes",
		"repair-links: routes",
		"trailer-repair: recoverJob routes monitorJob",
	}
	var got []string
	for _, f := range publishFeatures() {
		hooks := []string{}
		for _, h := range []struct {
			name string
			set  bool
		}{
			{"install", f.install != nil}, {"start", f.start != nil}, {"recoverBegin", f.recoverBegin != nil}, {"recoverJob", f.recoverJob != nil},
			{"recoverEnd", f.recoverEnd != nil}, {"published", f.published != nil}, {"routes", f.routes != nil},
			{"monitorLine", f.monitorLine != nil}, {"monitorJob", f.monitorJob != nil}, {"signals", f.signals != nil},
			{"monitorHTTP", f.monitorHTTP != nil}, {"watch", f.watch != nil},
		} {
			if h.set {
				hooks = append(hooks, h.name)
			}
		}
		got = append(got, f.name+": "+strings.Join(hooks, " "))
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("功能登记表变了：\n%s", strings.Join(got, "\n"))
	}
}
