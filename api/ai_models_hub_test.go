package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestHubReviewAndNewsUseSeparateTasks(t *testing.T) {
	var calls atomic.Int32
	base, key := os.Getenv("FBIF_LOCAL_MODEL_TEST_URL"), os.Getenv("FBIF_LOCAL_MODEL_TEST_TOKEN")
	local := base == ""
	if local {
		target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			index := int(calls.Add(1)) - 1
			var body struct {
				Model  string
				Stream bool
			}
			want := []string{"review", "flash", "copy", "reprint-vision", "reprint", "reprint"}
			if index >= len(want) || r.Header.Get("X-FBIF-Task") != want[index] || r.Header.Get("Idempotency-Key") == "" ||
				json.NewDecoder(r.Body).Decode(&body) != nil || !body.Stream || body.Model != "default" {
				t.Error("request was sent to the wrong task")
				w.WriteHeader(400)
				return
			}
			text := "ok"
			switch index {
			case 0, 4:
				text = `{"level":"pass","headline":"未发现问题","items":[]}`
			case 3:
				text = `{"source_name":"","summary":"样文"}`
			case 5:
				text = `{"items":[]}`
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":%q}]}]}}\n\n", text)
		}))
		defer target.Close()
		base, key = target.URL+"/api/model/v1", "synthetic"
	}
	t.Setenv("HUB_MODEL_URL", base)
	t.Setenv("HUB_MODEL_KEY", key)
	if _, err := aiAssessRiskText(t.Context(), "测试", "公开样文", "test"); err != nil {
		t.Fatal(err)
	}
	if got, err := mimoFlashAI(t.Context(), "test", "test"); err != nil || got != "ok" {
		t.Fatalf("news %q %v", got, err)
	}
	if _, err := aiResponsesCall(t.Context(), aiTierPro, "test", []map[string]any{{"type": "input_text", "text": "test"}}); err != nil || (local && calls.Load() != 3) {
		t.Fatalf("copy request count=%d error=%v", calls.Load(), err)
	}
	job := publishJob{Flow: publishFlowAutoReprint, Title: "测试", ContentHTML: "<p>西柚进口量持续下降。</p>",
		SourceCoverURL: "https://example.invalid/a.jpg", RiskItems: testProofreadRiskItems()}
	if enriched, err := aiEnrichArticle(t.Context(), job); err != nil || !enriched.SourceChecked {
		t.Fatalf("reprint enrichment %v", err)
	}
	if _, err := aiAssessPublishRisk(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	if _, err := (&publishPipeline{}).verifyProofread(t.Context(), job); err != nil || (local && calls.Load() != 6) {
		t.Fatalf("reprint count=%d error=%v", calls.Load(), err)
	}
	for _, flow := range []string{"", publishFlowManualEditor} {
		for _, tier := range []aiTier{aiTierPro, aiTierVision, aiTierRisk} {
			want := tier
			if flow == publishFlowManualEditor && tier == aiTierVision {
				want = aiTierEditorVision
			}
			if got := publishFlowFor(flow).modelTier(tier); got != want || aiModel(got) != aiModel(tier) {
				t.Fatalf("flow %q tier %s routed to %s instead of %s", flow, tier, got, want)
			}
		}
	}
	t.Setenv("HUB_MODEL_URL", "")
	t.Setenv("HUB_MODEL_KEY", "")
	if aiModel(aiTierNews) != aiModel(aiTierPro) || aiModel(aiTierRisk) != aiModel(aiTierPro) ||
		aiModel(aiTierReprint) != aiModel(aiTierPro) || aiModel(aiTierReprintVision) != aiModel(aiTierVision) ||
		aiModel(aiTierEditorVision) != aiModel(aiTierVision) {
		t.Fatal("standalone Pro model changed")
	}
}

func TestHubModelClient(t *testing.T) {
	// 默认只连 httptest；中台跨项目测试给本机入口和一次性测试库的项目凭据。
	base, key := os.Getenv("FBIF_LOCAL_MODEL_TEST_URL"), os.Getenv("FBIF_LOCAL_MODEL_TEST_TOKEN")
	local := base == ""
	var calls atomic.Int32
	if local {
		target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer synthetic" {
				t.Error("wrong credential")
			}
			if r.Method == http.MethodGet && r.URL.Path == "/api/model/v1/models" {
				fmt.Fprint(w, `{"data":[{"id":"default"}]}`)
				return
			}
			i := int(calls.Add(1))
			if i >= 4 {
				http.Error(w, "uncertain", http.StatusBadGateway)
				return
			}
			var in struct {
				Model  string
				Stream bool
			}
			if json.NewDecoder(r.Body).Decode(&in) != nil || in.Model != "default" || r.Header.Get("Idempotency-Key") == "" ||
				r.Header.Get("X-FBIF-Task") != []string{"copy", "vision", "fast"}[i-1] {
				t.Error("bad model request")
			}
			if in.Stream {
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprintln(w, `data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":10,"output_tokens":5}}}`)
				return
			}
			fmt.Fprint(w, `{"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":10,"completion_tokens":5}}`)
		}))
		defer target.Close()
		base, key = target.URL+"/api/model/v1", "synthetic"
	}
	t.Setenv("HUB_MODEL_URL", base)
	t.Setenv("HUB_MODEL_KEY", key)
	t.Setenv("HUB_BUNDLE_URL", "https://offsite.invalid/api/config/bundle/layout")
	t.Setenv(mimoAPIKeyEnv, "legacy")
	if publishEnrichMode() != "hub" {
		t.Fatal("hub not ready")
	}
	usage := &aiUsage{}
	ctx := withAIUsage(context.Background(), usage)
	content := []map[string]any{{"type": "input_text", "text": "test"}}
	for _, tier := range []aiTier{aiTierPro, aiTierVision} {
		if tier == aiTierVision {
			content = append(content, map[string]any{"type": "input_image", "image_url": "data:image/jpeg;base64,AAAA"})
		}
		got, err := aiResponsesCall(ctx, tier, "system", content)
		if err != nil || got != "ok" {
			t.Fatalf("stream %s: %v", tier, err)
		}
	}
	got, err := aiRewriteCall(ctx, aiModel(aiTierFlash), "system", "test")
	if err != nil || got != "ok" {
		t.Fatalf("rewrite %v", err)
	}
	if u := usage.Snapshot(); u.Calls != 3 || u.InputTokens != 30 || u.OutputTokens != 15 {
		t.Fatalf("usage %#v", u)
	}
	if local {
		if _, err := aiRewriteCall(ctx, aiModel(aiTierFlash), "system", "test"); err == nil || calls.Load() != 4 {
			t.Fatal("ambiguous outcome replayed")
		}
	}
	for _, invalid := range []string{"", "https://offsite.invalid", "http://127.0.0.1:3199@offsite.invalid/api/model/v1", base + "?redirect=1"} {
		t.Setenv("HUB_MODEL_URL", invalid)
		if aiConfigured() {
			t.Fatal("redirected or partial credential")
		}
	}
}

// 转载预填与风险检查并行。中台在短任务时限后才发首个响应时，仍应拿到出处和公司主体。
func TestHubReprintEnrichmentWaitsForFirstResponse(t *testing.T) {
	const shortIdle = 25 * time.Millisecond
	shortAIIdleTimeout(t, shortIdle)
	var calls atomic.Int32
	hub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Header.Get("X-FBIF-Task") {
		case "reprint-vision":
			calls.Add(1)
		case "vision":
			// 普通稿和手工直发共用看图用途，只有交互预填保留短时限。
		default:
			t.Error("预填走错了用途")
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(4 * shortIdle):
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":%q}]}]}}\n\n",
			`{"source_name":"蓝鲸新闻","company_subjects":["娃哈哈"],"tags":["娃哈哈"]}`)
	}))
	defer hub.Close()
	t.Setenv("HUB_MODEL_URL", hub.URL+"/api/model/v1")
	t.Setenv("HUB_MODEL_KEY", "synthetic")
	job := publishJob{Flow: publishFlowAutoReprint, Title: "娃哈哈巢湖工厂已正式关停",
		SourceCoverURL: "https://example.invalid/cover.jpg", ContentHTML: "<p>本文为蓝鲸新闻原创。</p><p>娃哈哈巢湖工厂已关停。</p>"}
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	got, err := aiEnrichArticle(ctx, job)
	if err != nil || !got.SourceChecked || got.SourceName != "蓝鲸新闻" || len(got.CompanySubjects) != 1 || got.CompanySubjects[0] != "娃哈哈" {
		t.Fatalf("中台仍在处理，转载预填应等到首个响应，实际来源 %q、公司 %v、错误 %v", got.SourceName, got.CompanySubjects, err)
	}
	if calls.Load() != 1 {
		t.Fatalf("转载预填不应重复提交，实际请求 %d 次", calls.Load())
	}
	early, stop := context.WithTimeout(t.Context(), shortIdle)
	defer stop()
	if _, err := aiEnrichArticle(early, job); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("必须遵守调用方更短的截止时间，实际 %v", err)
	}
	job.Flow = ""
	if got, err := aiEnrichArticle(ctx, job); err != nil || len(got.Tags) != 1 || got.Tags[0] != "娃哈哈" {
		t.Errorf("普通稿后台预填不应提前放弃标签，实际标签 %v、错误 %v", got.Tags, err)
	}
	job.Flow = publishFlowManualEditor
	if _, err := aiEnrichArticle(ctx, job); !errors.Is(err, errAIStalled) {
		t.Errorf("手工直发仍应使用短任务时限，实际 %v", err)
	}
	p := publishPipeline{enrich: aiEnrichArticle}
	fields := p.enrichManualArticle(ctx, job.Title, "", "", job.SourceCoverURL, "", "", job.ContentHTML, nil)
	notes, _ := fields["notes"].(string)
	if !strings.Contains(notes, errAIStalled.Error()) {
		t.Errorf("手工直发入口应按短时限结束，实际说明 %q", notes)
	}
}

// 首个有效块到来前，长稿校对不应被短任务的断流限制误杀。
func TestHubProofreadCanWaitPastShortCallIdleLimit(t *testing.T) {
	const shortIdle = 25 * time.Millisecond
	oldMax := aiCallMaxDuration
	shortAIIdleTimeout(t, shortIdle)
	callContext := func() context.Context {
		ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
		t.Cleanup(cancel)
		return ctx
	}
	var count atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count.Add(1)
		time.Sleep(80 * time.Millisecond)
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintf(w, "data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":%q}]}]}}\n\n", "{\"level\":\"pass\",\"headline\":\"无\",\"items\":[]}")
	}))
	defer target.Close()
	t.Setenv("HUB_MODEL_URL", target.URL+"/api/model/v1")
	t.Setenv("HUB_MODEL_KEY", "synthetic")
	if _, err := aiAssessRiskForTier(callContext(), aiTierReprint, "测试", "正文", "test"); err != nil {
		t.Error(err)
	}
	if _, err := aiVerifyProofreadText(callContext(), aiTierPro, "测试", "正文", []riskcheck.Item{{Evidence: "正文"}}, time.Now()); err != nil {
		t.Error(err)
	}
	short := currentAIClient(aiModel(aiTierFlash))
	if count.Load() != 2 || short.IdleTimeout != shortIdle || short.MaxDuration != oldMax {
		t.Fatalf("应只请求两次且不改其他调用的时限，实际请求 %d 次，断流 %v，总时限 %v", count.Load(), short.IdleTimeout, short.MaxDuration)
	}
}
