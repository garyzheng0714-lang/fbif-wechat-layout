package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestEditorProgressAndReuse(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")
	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	connectSiteCatalog(env.pipeline)
	const title = "燕麦饮品"
	const body = `<p>参考<a href="https://example.com/a">原文</a>，&ldquo;配方&rdquo;。</p>`
	checker := newArticleCheckFake(t, &articleCheckFake{risk: riskcheck.Assessment{Level: riskcheck.LevelPass}})
	env.pipeline.articleChecker = checker
	if v, err := checker.check(t.Context(), "editor", title, riskcheck.BodyText(body), articleCheckVerifying, false); err != nil || v.Status != articleCheckDone {
		t.Fatal(v, err)
	}
	calls := 0
	env.pipeline.assessRisk = func(context.Context, publishJob) (riskcheck.Assessment, error) {
		calls++
		return riskcheck.Assessment{Level: riskcheck.LevelBlock}, nil
	}
	mux := http.NewServeMux()
	registerSiteEditorPublishRoutes(mux, env.pipeline, auth)
	req := siteEditorDraftPayload{Title: title, ContentHTML: body, CoverURL: "https://example.com/a.png", CategoryKey: "53", SourceType: 1, SourceName: "示例"}
	raw, _ := json.Marshal(req)
	r := httptest.NewRequest("POST", "/api/foodtalks/manual/precheck", bytes.NewReader(raw))
	r.Header.Set("Accept", "application/x-ndjson")
	r = r.WithContext(withLayoutUser(r.Context(), "feishu:fbif:ou_pub_editor"))
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if calls != 0 || !w.Flushed || !strings.Contains(w.Body.String(), `"can_publish":true`) {
		t.Fatalf("未复用同一份校对或没有即时进度 calls=%d %s", calls, w.Body)
	}
	if c, u := env.ft.counts(); c+u != 0 {
		t.Fatal("预检写站")
	}
	for _, change := range []string{"https://example.com/b", "https://example.com/c"} {
		j := publishJob{Title: title, ContentHTML: strings.ReplaceAll(body, "https://example.com/a", change)}
		for range 2 {
			if a, ok := env.pipeline.assessEditorRisk(t.Context(), j); !ok || a.Level != riskcheck.LevelBlock {
				t.Fatal("改链接后应重新拦截", a)
			}
		}
	}
	if calls != 2 {
		t.Fatalf("每版应只复核一次，实际 %d", calls)
	}
}

func TestEditorProgressBeforePrecheckCompletes(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")
	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	hold := make(chan struct{})
	env.pipeline.checkReprint = func(ctx context.Context, _ reprintPolicyRequest) (reprintPermission, error) {
		select {
		case <-hold:
		case <-ctx.Done():
		}
		return reprintPermission{Action: "block", Reason: "禁止转载"}, nil
	}
	mux := http.NewServeMux()
	registerSiteEditorPublishRoutes(mux, env.pipeline, auth)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mux.ServeHTTP(w, r.WithContext(withLayoutUser(r.Context(), "feishu:fbif:ou_pub_editor")))
	}))
	defer s.Close()
	defer close(hold)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	r, _ := http.NewRequestWithContext(ctx, "POST", s.URL+"/api/foodtalks/manual/precheck", strings.NewReader(`{"title":"测试","source_name":"示例","source_type":1}`))
	r.Header.Set("Accept", "application/x-ndjson")
	r.Header.Set("Origin", s.URL)
	res, err := s.Client().Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var event struct{ Step string }
	if err := json.NewDecoder(res.Body).Decode(&event); err != nil || event.Step == "" {
		t.Fatal("未在核对完成前返回进度", err, res.Status)
	}
}

func TestEditorFreshDuplicatesInParallel(t *testing.T) {
	site, client := newOpsTestSite(t, 1)
	c := &siteCatalog{}
	ctx, _ := startEditorResponse(httptest.NewRecorder(), httptest.NewRequest("POST", "/", nil), c)
	q := siteCandidate{title: "页面检查后才发的燕麦饮品稿"}
	match := func() (siteMatch, error) { return c.matchOps(ctx, client, q, 9, site.now, true) }
	if m, err := match(); err != nil || m.found() {
		t.Fatal(m, err)
	}
	baseline := site.takeCount()
	if baseline.newsDetails+baseline.flashDetails != opsDetailLimit {
		t.Fatal("没有读全候选详情", baseline)
	}
	if m, err := match(); err != nil || m.found() {
		t.Fatal(m, err)
	}
	if got := site.takeCount(); got != baseline {
		t.Fatal("并行后改变了核对范围", got, baseline)
	}
	site.insertNews(q.title)
	if m, err := match(); err != nil || m.Kind != siteMatchSameTitle {
		t.Fatal("漏掉了人看确认框期间新增的稿件", m, err)
	}
	site.mu.Lock()
	site.shift = "total"
	site.mu.Unlock()
	if _, err := match(); err == nil {
		t.Fatal("并行读取时总数变化仍然放行")
	}
}

func TestEditorRiskFailureExpiryAndIsolation(t *testing.T) {
	now := time.Now()
	checker := &articleChecker{now: func() time.Time { return now }}
	calls := 0
	assess := func() (riskcheck.Assessment, error) {
		calls++
		if calls == 1 {
			return riskcheck.Assessment{}, context.DeadlineExceeded
		}
		return riskcheck.Assessment{Level: riskcheck.LevelBlock, Items: []riskcheck.Item{{Level: riskcheck.LevelBlock}}}, nil
	}
	if _, err := checker.sharedRisk(t.Context(), "draft", assess); err == nil {
		t.Fatal("未报告检查失败")
	}
	for _, want := range []int{2, 2, 3} {
		if want == 3 {
			now = now.Add(articleCheckKeep)
		}
		r, err := checker.sharedRisk(t.Context(), "draft", assess)
		if err != nil || calls != want || r.Items[0].Level != riskcheck.LevelBlock {
			t.Fatal(r, err, calls)
		}
		r.Items[0].Level = riskcheck.LevelPass
	}
}

func TestEditorKeepAliveDoesNotAdvanceOrOutliveResult(t *testing.T) {
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", "/", nil)
	req.Header.Set("Accept", "application/x-ndjson")
	ctx, out := startEditorResponse(w, req, nil)
	defer out.close()
	before := w.Body.String()
	out.keepOpen()
	if w.Body.String() != before+"\n" {
		t.Fatal("保活改变了步骤")
	}
	out.result(422, map[string]string{"error": "无法发布"})
	after := w.Body.String()
	editorStep(ctx, "draft")
	out.keepOpen()
	if w.Body.String() != after || !strings.Contains(after, `"status":422`) {
		t.Fatal("结果后仍然写进度", w.Body.String())
	}
}
