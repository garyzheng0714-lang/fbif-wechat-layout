package main

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// The record is shaped exactly like the authenticated feed response. A writer
// choosing the later newspaper or a verifier overlooking a pending approval
// must still receive the signed-agreement evidence and the actual source URL.
func TestFlashPreservesFeedEvidenceThroughWritingAndVerification(t *testing.T) {
	var src flashSourceDoc
	data := `{"article":{"id":"a","title":"收购消息","url":"https://press.example/retold","source_name":"转载媒体","text":"公司签约，仍待审批。"},"event":{"id":"e","fact":{"origin":"公司","link_source":"公司","source_url":"https://issuer.example/filing","source_title":"交易公告","date":"2026-12-01","stage_label":"待审批","quote":"交易须经监管批准。","attribution":"公司披露交易公告。","impact_quote":"收购覆盖两个市场。"}}}`
	if err := json.Unmarshal([]byte(data), &src); err != nil {
		t.Fatal(err)
	}
	w := flashWriter{now: time.Now, ai: func(_ context.Context, _ string, prompt string) (string, error) {
		if !strings.Contains(prompt, "待审批") || !strings.Contains(prompt, "issuer.example/filing") {
			t.Fatalf("verifier missed proof: %s", prompt)
		}
		return `{"unsupported":[{"quote":"已完成交割","why":"原文只说签约待批"}]}`, nil
	}}
	if in := w.input(src, nil, nil); in.Fact == nil || in.Fact.Stage != "待审批" {
		t.Fatalf("writer missed proof: %+v", in)
	}
	draft := flashDraftFromOutput(flashWriteOutput{Title: "已完成交割", Source: flashDraftSource{URL: "https://invented.example/"}}, src, nil)
	if draft.Source.Name != "公司" || draft.Source.URL != "https://issuer.example/filing" || draft.Source.PublishedAt != "2026-12-01" {
		t.Fatalf("wrong citation: %+v", draft.Source)
	}
	warnings, err := w.verify(context.Background(), flashSpec{}, draft, src, nil)
	if err != nil || len(warnings) != 1 {
		t.Fatalf("unsupported closing was lost: %v %v", warnings, err)
	}
}
