package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
)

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
		got, err := aiResponsesCall(ctx, aiModel(tier), "system", content)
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
