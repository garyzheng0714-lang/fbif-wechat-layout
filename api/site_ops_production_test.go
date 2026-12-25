package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func requireOpsFields(t *testing.T, where string, raw []byte, site, flow string) {
	t.Helper()
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatalf("%s %s: %v", where, raw, err)
	}
	for k, v := range map[string]string{"foodtalks_site": site, "flow": flow} {
		actual, present := fields[k]
		if v == "" && present || v != "" && string(actual) != fmt.Sprintf("%q", v) {
			t.Fatalf("%s %s 应为 %q，收到 %s", where, k, v, raw)
		}
	}
}

func responseJob(t *testing.T, raw []byte) json.RawMessage {
	t.Helper()
	var res struct {
		Job  json.RawMessage
		Jobs []json.RawMessage
	}
	if json.Unmarshal(raw, &res) != nil {
		t.Fatal(string(raw))
	}
	if len(res.Jobs) == 1 {
		return res.Jobs[0]
	}
	if res.Job == nil {
		t.Fatal(string(raw))
	}
	return res.Job
}

func lastOpsPush(t *testing.T, r *statusCallbackReceiver) json.RawMessage {
	t.Helper()
	hits := r.received()
	if len(hits) == 0 {
		t.Fatal("没有状态推送")
	}
	hit := hits[len(hits)-1]
	var push statusCallbackPush
	if !validTestWebhook([]byte(testPublishSyncServiceToken), hit.header, hit.body) || json.Unmarshal(hit.body, &push) != nil || push.Data.Job == nil {
		t.Fatalf("回执或签名错误 %s", hit.body)
	}
	return push.Data.Job
}

func TestOpsArticleReceipts(t *testing.T) {
	for _, tc := range []struct{ endpoint, site, flow string }{
		{"site-sync", "production", "auto_reprint"}, {"site-sync", "", ""}, {"official-sync", "", ""},
	} {
		t.Run(tc.endpoint+"-"+tc.flow, func(t *testing.T) {
			opsEnv(t)
			r := newStatusCallbackReceiver(t)
			env := opsReprintEnv(t, riskcheck.LevelPass)
			mux := newPublishTestMux(t, env)
			cb := newPublishStatusCallbacks(env.store)
			extra := fmt.Sprintf(`,"status_callback_url":%q`, r.url)
			if tc.flow != "" {
				extra += `,"flow":"auto_reprint"`
			}
			rec := doPublishServiceReq(mux, "POST", "/api/publish/"+tc.endpoint, fmt.Sprintf(testReprintBody, testPublishSourceURL, extra))
			if rec.Code != 201 {
				t.Fatalf("%d %s", rec.Code, rec.Body.String())
			}
			requireOpsFields(t, "交稿", responseJob(t, rec.Body.Bytes()), tc.site, tc.flow)
			cb.Drain(t.Context())
			pushed := lastOpsPush(t, r)
			requireOpsFields(t, "推送", pushed, tc.site, tc.flow)
			if tc.flow != "" && (!bytes.Contains(pushed, []byte(`"stage":"awaiting_review"`)) || bytes.Contains(pushed, []byte("foodtalks_news_id"))) {
				t.Fatalf("待审回执不对 %s", pushed)
			}
			query := doPublishServiceReq(mux, "POST", "/api/publish/sync-status", `{"job_ids":[1]}`)
			requireOpsFields(t, "按编号回查", responseJob(t, query.Body.Bytes()), tc.site, tc.flow)
		})
	}
}

func TestOpsSameSourceCannotSwitchFlow(t *testing.T) {
	for _, first := range []string{"", `,"flow":"auto_reprint"`} {
		t.Run("初次交稿"+first, func(t *testing.T) {
			opsEnv(t)
			env := opsReprintEnv(t, riskcheck.LevelPass)
			mux := newPublishTestMux(t, env)
			submit := func(extra string) *httptest.ResponseRecorder {
				return doPublishServiceReq(mux, "POST", "/api/publish/site-sync", fmt.Sprintf(testReprintBody, testPublishSourceURL, extra))
			}
			originalURL := newStatusCallbackReceiver(t).url
			if rec := submit(first + fmt.Sprintf(`,"status_callback_url":%q`, originalURL)); rec.Code != http.StatusCreated {
				t.Fatal(rec.Code, rec.Body.String())
			}
			before := mustJob(t, env, 1)
			second := ""
			if first == "" {
				second = `,"flow":"auto_reprint"`
			}
			rec := submit(second + fmt.Sprintf(`,"status_callback_url":%q`, newStatusCallbackReceiver(t).url))
			var conflict map[string]string
			if rec.Code != http.StatusConflict || json.Unmarshal(rec.Body.Bytes(), &conflict) != nil || len(conflict) != 2 ||
				conflict["code"] != "flow_conflict" || conflict["error"] != errPublishFlowConflict.Error() {
				t.Fatalf("跨流程冲突只应返回固定代号和原提示 %d %s", rec.Code, rec.Body.String())
			}
			rec = submit(first + `,"rule_pack_id":"ft-series"`)
			var pack map[string]string
			if rec.Code != http.StatusConflict || json.Unmarshal(rec.Body.Bytes(), &pack) != nil || len(pack) != 1 || !strings.Contains(pack["error"], "已绑定规则包") {
				t.Fatalf("规则包冲突只应返回原提示 %d %s", rec.Code, rec.Body.String())
			}
			jobs, err := env.store.All()
			if err != nil || len(jobs) != 1 || jobs[0].StatusCallback.URL != originalURL || !reflect.DeepEqual(before, jobs[0]) {
				t.Fatal("跨线重交后多建或改写了旧单", err)
			}
			if rec := submit(first); rec.Code != 200 {
				t.Fatal("同线重交不再幂等", rec.Code)
			}
		})
	}
}

func TestOpsFlashReceipts(t *testing.T) {
	opsEnv(t)
	t.Setenv("FLASH_FOODTALKS_TARGET", "test")
	t.Setenv("FLASH_AUTO_PUBLISH_TEST", "1")
	t.Setenv(publishSyncServiceTokenEnv, testPublishSyncServiceToken)
	receiver := newStatusCallbackReceiver(t)
	f := newFlashTestEnv(t)
	f.src["k1"] = flashTestSource("k1")
	mux := http.NewServeMux()
	registerFlashRoutes(mux, &publishPipeline{flash: f.p}, nil)
	rec := doPublishServiceReq(mux, "POST", "/api/publish/flash-sync", fmt.Sprintf(`{"article_id":"k1","status_callback_url":%q}`, receiver.url))
	if rec.Code != 201 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	requireOpsFields(t, "快讯交稿", responseJob(t, rec.Body.Bytes()), "production", "")
	waitFlashStage(t, f.p, 1, flashStageAwaitingReview)
	f.p.store.Callbacks.Drain(t.Context())
	requireOpsFields(t, "快讯推送", lastOpsPush(t, receiver), "production", "")
	query := doPublishServiceReq(mux, "GET", "/api/publish/flash-jobs/1", "")
	requireOpsFields(t, "快讯回查", responseJob(t, query.Body.Bytes()), "production", "")
}

// 旧单不会被再交一遍或排进补推队列。用原交稿应答函数和隔离的假收件端核对其序列化。
func TestOpsHistoricalReceipts(t *testing.T) {
	opsEnv(t)
	env := newReprintTestEnv(t)
	mux := newPublishTestMux(t, env)
	receiver := newStatusCallbackReceiver(t)
	j := oldReprint(1)
	j.FoodTalksSite, j.StagingTarget = foodTalksSiteTest, "test"
	j.StatusCallback.URL = receiver.url
	if !stampPublishStatusCallback(&j) {
		t.Fatal("没有摘要")
	}
	if err := env.store.WriteLocked(publishJobDocument{Jobs: []publishJob{j}, NextID: 2}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	writePublishIntakeResponse(rec, j, false, map[string]any{"existing": true})
	requireOpsFields(t, "旧转载交稿", responseJob(t, rec.Body.Bytes()), "test", "auto_reprint")
	query := doPublishServiceReq(mux, "POST", "/api/publish/sync-status", `{"job_ids":[1]}`)
	requireOpsFields(t, "旧转载回查", responseJob(t, query.Body.Bytes()), "test", "auto_reprint")
	cb := newPublishStatusCallbacks(env.store)
	cb.Enqueue(j.ID, j.StatusCallback)
	cb.Drain(t.Context())
	requireOpsFields(t, "旧转载推送", lastOpsPush(t, receiver), "test", "auto_reprint")
	f := oldFlash(1)
	f.FoodTalksSite = "test"
	f.StatusCallback.URL = receiver.url
	stampFlashStatusCallback(&f)
	requireOpsFields(t, "旧快讯推送", f.StatusCallback.Snapshot, "test", "")
	fp := newFlashTestEnv(t).p
	if err := fp.store.WriteLocked(flashJobDocument{Jobs: []flashJob{f}}); err != nil {
		t.Fatal(err)
	}
	fmux := http.NewServeMux()
	registerFlashRoutes(fmux, &publishPipeline{flash: fp}, nil)
	query = doPublishServiceReq(fmux, "GET", "/api/publish/flash-jobs/1", "")
	requireOpsFields(t, "旧快讯回查", responseJob(t, query.Body.Bytes()), "test", "")
}

type opsRequestLog struct {
	sync.Mutex
	writes []string
	lists  []string
	news   []foodtalks.News
	fail   string
}

func observeOps(t *testing.T, e *publishTestEnv, fail string) *opsRequestLog {
	t.Helper()
	trace := &opsRequestLog{fail: fail}
	e.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		trace.Lock()
		defer trace.Unlock()
		if r.Method == "GET" {
			if r.URL.Path == foodtalks.NewsPath+"/page" || r.URL.Path == foodtalks.FlashPagePath {
				if r.URL.Query().Get("publishStatus") != "1" {
					t.Errorf("不应读待发布 %s", r.URL)
				}
				trace.lists = append(trace.lists, r.URL.Path)
			}
			return false
		}
		trace.writes = append(trace.writes, r.Method+" "+r.URL.Path)
		if trace.fail == "tag" && r.URL.Path == "/basic/admin/tag/by-name" {
			trace.fail = ""
			fmt.Fprint(w, `{"code":422,"msg":"转载来源格式有误"}`)
			return true
		}
		if r.URL.Path != foodtalks.NewsPath {
			return false
		}
		job, err := e.store.ByID(1)
		if err != nil {
			t.Error(err)
			return false
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(raw))
		var body struct {
			ID json.RawMessage `json:"id"`
			foodtalks.News
		}
		if err = json.Unmarshal(raw, &body); err != nil {
			t.Error(err)
		}
		trace.news = append(trace.news, body.News)
		if r.Method == "POST" && (job.Stage != publishStageStagingCreating || job.StagingIntentKey != "foodtalks-create:job-1" || job.StagingIntentAt == "" || body.PublishStatus != 0 || job.FoodTalksNewsID != 0) {
			t.Errorf("缺少先落盘的隐藏稿意图 %s %s", job.Stage, job.StagingIntentKey)
		}
		if r.Method == "PUT" && (job.Stage != publishStagePublicizingUpdating || job.PublicizeIntentKey == "" || job.PublicizeIntentAt == "" || job.FoodTalksNewsID != 7240 || body.PublishStatus != 1 || string(body.ID) != "7240") {
			t.Errorf("未记编号或公开意图 %s %d", job.Stage, job.FoodTalksNewsID)
		}
		if trace.fail == r.Method {
			trace.fail = ""
			fmt.Fprint(w, `{"code":422,"msg":"封面尺寸不合规 <at id=ou_x></at>"}`)
			return true
		}
		if trace.fail == "unknown-"+r.Method {
			trace.fail = ""
			w.WriteHeader(http.StatusBadGateway)
			return true
		}
		return false
	}
	return trace
}

func (l *opsRequestLog) check(t *testing.T, writes, lists int) {
	t.Helper()
	l.Lock()
	defer l.Unlock()
	if len(l.writes) != writes || lists >= 0 && len(l.lists) != lists {
		t.Fatalf("写%d次，查%d次，实际 %v %v", writes, lists, l.writes, l.lists)
	}
}
func reprintClick(p *publishPipeline, j publishJob, actor, action string) reviewCardOutcome {
	raw, _ := json.Marshal(map[string]any{"action": action, "job_id": j.ID, "review_version": publishReviewCardVersion(j), "lifecycle_version": publishLifecycleCardVersion(j)})
	return p.routeCardAction(context.Background(), cardEvent{actor: actor, chat: "oc_flash_test", value: raw, form: map[string]any{reprintNoteField(j.ID): "原文数据已经过期"}})
}

func TestOpsReprintApprovalWritesOnlyAfterReview(t *testing.T) {
	opsEnv(t)
	t.Setenv("AUTH_SESSION_SECRET", "test-preview-signature")
	t.Setenv("REPRINT_AUTO_PUBLISH_TEST", "1")
	e := opsReprintEnv(t, riskcheck.LevelPass)
	e.ft.forbidPublish = false
	e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		return successfulPublishRenderResult(strings.Repeat("<h2>小标题</h2>"+siteTocLongPara, 6)+testPublishRenderedHTML, testPublishResolvedRule()), nil
	}
	log := observeOps(t, e, "")
	j := opsSubmitReprint(t, e)
	if j.ReprintNews == nil || j.ReprintNews.Content == j.ContentHTML || !strings.Contains(j.ReprintNews.Content, "mctoc_") || j.FoodTalksNewsID != 0 || j.Stage != publishStageAwaitingReview {
		t.Fatal(j.Stage)
	}
	log.check(t, 0, 2)
	mux := http.NewServeMux()
	registerPublishPreviewRoute(mux, e.store)
	rec := doPublishReq(mux, "GET", publishPreviewURL(j.ID), "", false)
	if rec.Code != 200 || rec.Header().Get("Location") != "" || !strings.Contains(rec.Body.String(), j.ReprintNews.Content) {
		t.Fatalf("预览和定稿不一致 %d", rec.Code)
	}
	before := cardJSON(t, buildReviewCardForCurrentState(j))
	if strings.Contains(before, "资讯编号") || !strings.Contains(before, reprintEditorURL(j.ID)) {
		t.Fatal("编辑器入口或编号有误")
	}
	for _, action := range []string{"reject_open", "reject_cancel", "recheck_reprint", "retry"} {
		out := reprintClick(e.pipeline, j, "ou_reviewer", action)
		switch action {
		case "reject_open", "reject_cancel":
			if !out.inPlace || out.card == nil || !strings.Contains(cardJSON(t, out.card), reprintEditorURL(j.ID)) || strings.Contains(cardJSON(t, out.card), "ops_reject_note_") || strings.Contains(cardJSON(t, out.card), "ops_approve_note_") {
				t.Fatalf("旧卡切回纯状态通知卡失败 %s %s", action, out.toastContent)
			}
		case "retry":
			if out.toastType != "error" {
				t.Fatal("待审不能重试")
			}
		default:
			if out.toastContent != "这个功能已取消" {
				t.Fatal(out)
			}
		}
		if after := mustJob(t, e, j.ID); after.Stage != j.Stage || after.UpdatedAt != j.UpdatedAt || after.ReviewedBy != "" {
			t.Fatal("切换显示不应落任务")
		}
	}
	log.check(t, 0, 2)
	out := reprintClick(e.pipeline, j, "ou_reviewer", "approve")
	done := mustJob(t, e, j.ID)
	if out.toastType != "success" || done.Stage != publishStagePublished || done.ReviewedByName != "张三" {
		t.Fatal(done.Stage, done.Error, out.toastContent)
	}
	log.check(t, 3, 4)
	wantTime := foodtalks.PublishTime(done.ReviewedAt, time.Time{})
	if j.ReprintNews.PublishTime != "" || len(log.news) != 2 || log.news[0].PublishTime != wantTime || log.news[1].PublishTime != wantTime || publishReviewCardVersion(done) != publishReviewCardVersion(j) {
		t.Fatal("待审稿不能预填抓取时间，隐藏稿和公开稿共用后台确认时间，冻结版本不变")
	}
	want := applyReprintSiteMedia(foodtalks.News{Content: j.ReprintNews.Content}, done.ReprintSiteMedia).Content
	if !slices.Equal(log.writes, []string{"POST /basic/admin/tag/by-name", "POST " + foodtalks.NewsPath, "PUT " + foodtalks.NewsPath}) || log.news[0].Content != want || log.news[1].Content != want || log.news[0].SourceID != 99001 || log.news[1].SourceID != 99001 {
		t.Fatalf("进站顺序、署名或正文变化 %v", log.writes)
	}
	if !strings.Contains(cardJSON(t, out.card), done.ArticleURL) {
		t.Fatal("已发布标题应打开原稿")
	}
}

func TestOpsReprintRefusalAndUncertain(t *testing.T) {
	for _, fail := range []string{"POST", "PUT", "unknown-POST", "unknown-PUT", "name", "tag"} {
		t.Run(fail, func(t *testing.T) {
			opsEnv(t)
			e := opsReprintEnv(t, riskcheck.LevelPass)
			e.ft.forbidPublish = false
			trace := observeOps(t, e, fail)
			j := opsSubmitReprint(t, e)
			lookup := e.pipeline.reviewMemberName
			if fail == "name" {
				e.pipeline.reviewMemberName = nil
			}
			out := reprintClick(e.pipeline, j, "ou_reviewer", "approve")
			failed := mustJob(t, e, j.ID)
			raw := cardJSON(t, out.card)
			if strings.HasPrefix(fail, "unknown") {
				if !publishStageClassOf(failed.Stage).needsReconcile() || !strings.Contains(raw, "核对") || strings.Contains(raw, `"action":"retry"`) {
					t.Fatal("结果不明必须转对账", failed.Stage, failed.Error)
				}
				if retry := reprintClick(e.pipeline, failed, "ou_reviewer", "retry"); retry.toastType != "error" {
					t.Fatal("对账中重试了")
				}
				e.pipeline.recoverJobs()
				trace.check(t, map[string]int{"unknown-POST": 2, "unknown-PUT": 3}[fail], 4)
				return
			}
			reason := "封面尺寸不合规"
			if fail == "tag" {
				reason = "转载来源格式有误"
				trace.check(t, 1, 4)
			}
			if fail == "name" {
				reason = "群内真名"
				trace.check(t, 0, 2)
				e.pipeline.reviewMemberName = lookup
			}
			if failed.Stage != publishStageFailed || !strings.Contains(raw, "没发成") || !strings.Contains(raw, reason) || strings.Contains(raw, `"action":"retry"`) {
				t.Fatal("未回显原因或纯状态卡仍含重试按钮", failed.Stage, failed.Error, out.toastContent)
			}
			if retry := reprintClick(e.pipeline, failed, "ou_unknown", "retry"); retry.toastType != "error" {
				t.Fatal("无权限重试")
			}
			if fail == "PUT" && (failed.FoodTalksNewsID != 7240 || newPublishSyncJobSummary(failed).FoodTalksNewsID != 0) {
				t.Fatal("隐藏稿编号只能留在本地")
			}
			retry := reprintClick(e.pipeline, failed, "ou_reviewer", "retry")
			done := mustJob(t, e, j.ID)
			if retry.toastType != "success" || done.Stage != publishStagePublished || done.FoodTalksNewsID != 7240 {
				t.Fatal(retry.toastContent, done.Stage, done.Error)
			}
			if c, u := e.ft.counts(); c != 1 || u != 1 {
				t.Fatalf("实际建稿、公开次数 %d %d", c, u)
			}
			if fail == "PUT" {
				trace.check(t, 4, 6)
			}
		})
	}
}

func TestOpsRejectAndCloseNeverWrite(t *testing.T) {
	for _, action := range []string{"reject", "timeout", "close"} {
		t.Run(action, func(t *testing.T) {
			opsEnv(t)
			e := opsReprintEnv(t, riskcheck.LevelPass)
			trace := observeOps(t, e, "")
			j := opsSubmitReprint(t, e)
			receiver := newStatusCallbackReceiver(t)
			cb := newPublishStatusCallbacks(e.store)
			if _, err := e.store.registerStatusCallback(j.ID, receiver.url); err != nil {
				t.Fatal(err)
			}
			if action == "reject" {
				if got := reprintClick(e.pipeline, j, "ou_reviewer", "reject"); got.toastType != "success" {
					t.Fatal(got.toastContent)
				}
			} else {
				if action == "timeout" {
					e.pipeline.now = func() time.Time { return time.Now().Add(31 * time.Hour) }
				}
				if why, err := e.pipeline.closeStaleReview(j.reviewCloseTask(), action == "timeout"); err != nil || why != "" {
					t.Fatal(err, why)
				}
			}
			cb.Drain(t.Context())
			raw := lastOpsPush(t, receiver)
			if !bytes.Contains(raw, []byte(`"stage":"rejected"`)) || bytes.Contains(raw, []byte("foodtalks_news_id")) {
				t.Fatal(string(raw))
			}
			trace.check(t, 0, 2)
		})
	}
}

func TestOpsWrongSiteStopsBothLines(t *testing.T) {
	opsEnv(t)
	env := newPublishTestEnv(t)
	log := observeOps(t, env, "")
	if _, err := env.pipeline.siteAPI(publishJob{Flow: publishFlowAutoReprint}); !errors.Is(err, errFoodTalksNotProduction) {
		t.Fatal(err)
	}
	if _, err := flashSiteClient(foodTalksClients{})(foodTalksSiteMain); err == nil {
		t.Fatal("非正式站客户端不应放行")
	}
	log.check(t, 0, 0)
}

func TestOpsReprintProofreadOnOriginalCard(t *testing.T) {
	opsEnv(t)
	env := opsReprintEnv(t, riskcheck.LevelWarning)
	calls := stubProofreadVerify(t, env, testProofreadDefinite)
	sent := captureProofreadReminders(t, env)
	env.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		return successfulPublishRenderResult("<p>"+testProofreadBody+"</p>"+testPublishRenderedHTML, testPublishResolvedRule()), nil
	}
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Level: riskcheck.LevelWarning, Items: testProofreadRiskItems()}, nil
	}
	var raw string
	env.pipeline.notifyCardWithID = func(_ context.Context, c map[string]any) (string, error) { raw = cardJSON(t, c); return "om_test", nil }
	j := opsSubmitReprint(t, env)
	if len(*calls) != 1 || len(j.ProofreadReminder.Findings) != 1 || len(*sent) != 0 || j.ProofreadReminder.State != "" {
		t.Fatal(j.Stage, j.ProofreadReminder, len(*calls), len(*sent))
	}
	for _, want := range []string{"校对提示", "原文：", "农业水产省", "→ **农林水产省**"} {
		if !strings.Contains(raw, want) {
			t.Fatal("首张卡缺少", want)
		}
	}
	if _, _, _, err := env.pipeline.runProofreadReminder(t.Context(), j); err != nil || len(*sent) != 0 {
		t.Fatal("不应另发话题", err)
	}
}

func TestOpsPendingVersionAndRecentTitle(t *testing.T) {
	opsEnv(t)
	env := opsReprintEnv(t, riskcheck.LevelPass)
	log := observeOps(t, env, "")
	j := opsSubmitReprint(t, env)
	if _, err := env.store.Update(j.ID, func(cur *publishJob) { cur.ReprintNews.Content += "<p>未审核的改动</p>" }); err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"approve", "reject_open", "reject_cancel", "reject"} {
		if out := reprintClick(env.pipeline, j, "ou_reviewer", action); out.toastType != "error" {
			t.Fatal("旧卡版本通过了", action)
		}
	}
	log.check(t, 0, 2)
	other := opsReprintEnv(t, riskcheck.LevelPass)
	other.ft.searchRecords = []foodtalks.NewsListItem{{ID: 123, Title: j.Title, PublishStatus: 1, PublishTime: time.Now().Add(-time.Hour).Format("2006-01-02 15:04:05")}}
	recent := observeOps(t, other, "")
	if dup := opsSubmitReprint(t, other); dup.Stage != publishStageSupersededDuplicate || dup.ReviewCardMsgID != "" {
		t.Fatalf("站上30天内同名稿没有自动关 %s", dup.Stage)
	}
	recent.check(t, 0, 2)
}

func TestOpsPublishedCacheFreshAndPending(t *testing.T) {
	opsEnv(t)
	e := opsReprintEnv(t, riskcheck.LevelPass)
	log := observeOps(t, e, "")
	p := e.pipeline
	flash := newFlashTestEnv(t)
	p.flash = flash.p
	connectSiteCatalog(p)
	j := opsSubmitReprint(t, e)
	site, err := p.siteAPI(j)
	if err != nil {
		t.Fatal(err)
	}
	reader := site.(reprintReader)
	now := time.Now()
	for i := range 3 {
		q := siteCandidate{siteRef: siteRef{Flash: i%2 == 0}, title: fmt.Sprintf("另一篇%d", i)}
		if m, err := p.catalog.matchOps(t.Context(), reader, q, 100, now, false); err != nil || m.found() {
			t.Fatal(m, err)
		}
	}
	q := siteCandidate{siteRef: siteRef{Flash: true}, title: j.Title}
	if m, err := flash.p.catalog.matchOps(t.Context(), reader, q, 1, now, false); err != nil || !strings.Contains(m.Link, "待发资讯任务") {
		t.Fatal(m, err)
	}
	log.check(t, 0, 2)
	if _, err := p.catalog.opsRows(t.Context(), reader, now.Add(opsPublishedTTL), false); err != nil {
		t.Fatal(err)
	}
	log.check(t, 0, 4)
	e.ft.searchRecords = []foodtalks.NewsListItem{{ID: 124, Title: j.Title, PublishStatus: 1}}
	reprintClick(p, j, "ou_reviewer", "approve")
	if after := mustJob(t, e, j.ID); after.Stage != publishStageSupersededDuplicate {
		t.Fatal("发布前没发现新稿", after.Stage, after.Error)
	}
	log.check(t, 0, 6)
}

func TestOpsMemberAuthorization(t *testing.T) {
	opsEnv(t)
	for _, line := range []string{opsFlash, opsReprint} {
		for _, tc := range []struct {
			name, enabled, actor, chat, to, ops string
			ok                                  bool
		}{
			{"原群成员", "1", "ou_member", "oc_ops", "oc_ops", "oc_ops", true},
			{"开关关", "0", "ou_member", "oc_ops", "oc_ops", "oc_ops", false},
			{"转发", "1", "ou_member", "oc_other", "oc_ops", "oc_ops", false},
			{"发在别群", "1", "ou_member", "oc_other", "oc_other", "oc_ops", false},
			{"转发到运营群", "1", "ou_member", "oc_ops", "oc_other", "oc_ops", false},
			{"未配运营群", "1", "ou_member", "oc_ops", "oc_ops", "", false},
			{"没有投递记录", "1", "ou_member", "oc_ops", "", "oc_ops", false},
			{"身份不合法", "1", "bad id", "oc_ops", "oc_ops", "oc_ops", false},
			{"名单审核人", "0", "ou_reviewer", "", "oc_ops", "", true},
		} {
			t.Run(line+tc.name, func(t *testing.T) {
				t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", tc.enabled)
				t.Setenv(foodTalksAutoOpsChatEnv, tc.ops)
				event := cardEvent{actor: tc.actor, chat: tc.chat}
				got := opsCardAllowed(event, cardTarget{line: line, sentTo: tc.to, site: foodTalksSiteMain})
				if line == opsReprint {
					p := &publishPipeline{}
					j := oldReprint(1)
					j.ReviewDeliveryChatIDs = []string{tc.to}
					got = p.articleCardAllowed(event, j.cardTarget())
				}
				if got != tc.ok {
					t.Fatal("权限", got)
				}
			})
		}
	}
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	ev := cardEvent{actor: "ou_member", chat: "oc_flash_test"}
	p := &publishPipeline{}
	if p.articleCardAllowed(ev, publishJob{}.cardTarget()) || opsCardAllowed(ev, cardTarget{site: foodTalksSiteMain, sentTo: ev.chat}) {
		t.Fatal("公众号、投稿正式站仍须在名单里")
	}
	if !opsCardAllowed(ev, cardTarget{site: foodTalksSiteTest, sentTo: ev.chat}) {
		t.Fatal("投稿测试线没有保留原权限")
	}
	env := opsReprintEnv(t, riskcheck.LevelPass)
	j := opsSubmitReprint(t, env)
	j, _ = env.store.Update(j.ID, func(cur *publishJob) { cur.ReviewDeliveryChatIDs = []string{ev.chat} })
	if got := reprintClick(env.pipeline, j, ev.actor, "reject_open"); !got.inPlace {
		t.Fatal(got.toastContent)
	}
	f := newFlashTestEnv(t)
	fj := opsSubmitFlash(t, f, flashStageAwaitingReview)
	fj, _ = f.p.store.Update(fj.ID, func(cur *flashJob) { cur.CardChatID = ev.chat })
	ev.value, _ = json.Marshal(flashCardActionValue{Action: flashRejectOpen, FlashID: fj.ID, Version: fj.Version})
	if got, ok := f.p.cardAction(ev, opsCardAllowed); !ok || got.card == nil || !strings.Contains(cardJSON(t, got.card), flashRejectCancel) {
		t.Fatal(got.toastContent)
	}
}

func TestOpsLegacyAllActionsReadOnly(t *testing.T) {
	e := feedbackEnv(t)
	t.Setenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS", "1")
	before := e.storeBytes(t)
	j, f := e.reprints["测试站"], e.flashes["测试站"]
	for _, action := range []string{"approve", "force_approve", "reject", "retry", "reject_open", "reject_cancel", feishuCardActionUpdateLatest, "unpublish", "republish"} {
		raw, _ := json.Marshal(map[string]any{"action": action, "job_id": j.ID, "review_version": publishReviewCardVersion(j)})
		got := e.p.routeCardAction(t.Context(), cardEvent{actor: "ou_member", chat: "oc_ops", value: raw})
		if got.toastContent != retiredOpsMessage {
			t.Errorf("%s %s", action, got.toastContent)
		}
	}
	for _, action := range []string{flashCardActionApprove, flashCardActionReject, flashRejectOpen, flashRejectCancel, flashCardRetry, flashCardActionEdit, flashCardActionSave, flashCardActionUnpublish} {
		raw, _ := json.Marshal(flashCardActionValue{Action: action, FlashID: f.ID, Version: f.Version})
		got := e.p.routeCardAction(t.Context(), cardEvent{actor: "ou_member", chat: "oc_ops", value: raw})
		if got.toastContent != retiredOpsMessage {
			t.Errorf("%s %s", action, got.toastContent)
		}
	}
	for _, line := range []string{"flash", "reprint"} {
		id, v := f.ID, "1"
		if line == "reprint" {
			id, v = j.ID, publishReviewCardVersion(j)
		}
		count := e.feed.count()
		resume, _ := json.Marshal(map[string]any{"action": opsResumeAction, "line": line, "job_id": id, "paused_at": "2026-12-17T00:00:00Z"})
		if got := e.p.routeCardAction(t.Context(), cardEvent{actor: "ou_member", chat: "oc_ops", value: resume}); got.toastContent != retiredOpsMessage {
			t.Fatal(got.toastContent)
		}
		for _, action := range []string{"ops_feedback", "ops_missed"} {
			out := e.click("ou_member", "oc_ops", "e_"+line+action, feedbackValue(action, line, id, v), nil)
			if out.toastContent != retiredOpsMessage || e.feed.count() != count {
				t.Fatal(out.toastContent)
			}
		}
		out := e.click("ou_member", "oc_ops", "e_"+line, feedbackValue("ops_basis", line, id, v), nil)
		if out.toastType != "info" || !strings.Contains(out.toastContent, "首次披露") || e.feed.count() != count+1 || e.feed.last().body["site"] != "test" {
			t.Fatal(out.toastContent)
		}
	}
	if !bytes.Equal(before, e.storeBytes(t)) {
		t.Fatal("动了旧任务")
	}
}

func TestOpsFormalReprintExcludesArticleTasks(t *testing.T) {
	opsEnv(t)
	e := newReprintTestEnv(t)
	now := time.Now()
	j := publishJob{Flow: publishFlowAutoReprint, FoodTalksSite: foodTalksSiteMain, SourceName: "FBIF食品饮料创新", SourceURL: "https://mp.weixin.qq.com/s?__biz=" + homeBannerWechatBiz + "&mid=1&idx=1", Title: "正式站转载标题", Stage: publishStagePublished, FoodTalksNewsID: 9, ContentHTML: "<p>x</p>", PublishedAt: now.UTC().Format(time.RFC3339), CreatedAt: now.UTC().Format(time.RFC3339)}
	if publishEditReportEligible(j, now.Add(-time.Hour), now.Add(time.Hour)) {
		t.Error("不应进手改周报")
	}
	// 2026-12-22 用户决定：正式站自动转载纳入后台手工发布对账，历史测试站仍只读排除。
	if !publishJobCanAckManualCMS(j) {
		t.Error("正式站自动转载应参与后台手工发布对账")
	}
	retired := j
	retired.FoodTalksSite = foodTalksSiteTest
	if publishJobCanAckManualCMS(retired) {
		t.Error("历史测试站自动转载不应参与后台手工发布对账")
	}
	if len(accountsForJob([]externalAccount{{ID: "rec1", Source: j.SourceName}}, j)) != 0 {
		t.Error("不应外发")
	}
	if _, ok := homeBannerHeadlineDay(j); ok {
		t.Error("不应做首页轮播图")
	}
	stub := &newsTagStub{byKeyword: map[string][]foodtalks.Tag{"茶叶系列": {{ID: 32, Name: "茶叶系列", TagTypeID: 6}}}}
	e.pipeline.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
	j.Author = "Mote莫特"
	j.BlocksJSON = `[{"k":"txt","text":"作者：Mote莫特"},{"k":"txt","text":"这是我茶叶系列的第29篇。"}]`
	if tags := e.pipeline.siteNewsTagsFor(t.Context(), j); len(tags) != 0 || len(stub.created) != 0 {
		t.Fatal("不应补系列标签", tags)
	}
}
