package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

// fakeMimoStream 假 MiMo Responses 接口：流式回，先每 tick 吐一段思考，吐满 think 再给回答；stall 为真时吐一段就不出声了。
func fakeMimoStream(t *testing.T, think, tick time.Duration, answer string, stall bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Stream bool `json:"stream"`
		}
		raw, _ := io.ReadAll(r.Body)
		if err := json.Unmarshal(raw, &req); err != nil || !req.Stream {
			http.Error(w, `{"error":{"message":"要流式"}}`, http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flush := func(event string, v any) {
			b, _ := json.Marshal(v)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
			w.(http.Flusher).Flush()
		}
		flush("response.created", map[string]any{"type": "response.created"})
		if stall {
			flush("response.reasoning_text.delta", map[string]any{"type": "response.reasoning_text.delta", "delta": "先看标题"})
			<-r.Context().Done()
			return
		}
		for end := time.Now().Add(think); time.Now().Before(end); time.Sleep(tick) {
			flush("response.reasoning_text.delta", map[string]any{"type": "response.reasoning_text.delta", "delta": "再看一行表"})
		}
		flush("response.output_text.delta", map[string]any{"type": "response.output_text.delta", "delta": answer})
		flush("response.completed", map[string]any{"type": "response.completed", "response": map[string]any{
			"output": []any{
				map[string]any{"type": "reasoning", "content": []any{}},
				map[string]any{"type": "message", "content": []any{map[string]any{"type": "output_text", "text": answer}}},
			},
			"usage": map[string]any{"input_tokens": 9000, "output_tokens": 4000},
		}})
	}))
	t.Cleanup(srv.Close)
	t.Setenv("HUB_BUNDLE_URL", "")
	t.Setenv(mimoAPIKeyEnv, "test-mimo-key")
	t.Setenv(mimoBaseURLEnv, srv.URL)
	return srv
}

func shortAITimeouts(t *testing.T, idle, max time.Duration) {
	t.Helper()
	oldIdle, oldMax := aiIdleTimeout, aiCallMaxDuration
	aiIdleTimeout, aiCallMaxDuration = idle, max
	t.Cleanup(func() { aiIdleTimeout, aiCallMaxDuration = oldIdle, oldMax })
}

// TestAIRiskCheckSlowButAliveCompletes 长文模型想得久，只要一直在吐思考就等它答完（2026-12-03 投稿 #10 想了 5 分钟以上，
// 撞上固定 300 秒的总时长三次都没查成）。这里「没动静」的时限缩到 200 毫秒，模型想 1 秒，照样查完。
func TestAIRiskCheckSlowButAliveCompletes(t *testing.T) {
	shortAITimeouts(t, 200*time.Millisecond, 10*time.Second)
	fakeMimoStream(t, time.Second, 50*time.Millisecond, `{"level":"pass","headline":"未发现问题","items":[]}`, false)
	usage := &aiUsage{}
	got, err := aiAssessRiskText(withAIUsage(context.Background(), usage), "长文", strings.Repeat("一行表。", 3000), "test")
	if err != nil || got.Level != riskcheck.LevelPass {
		t.Fatalf("想得久但一直有动静，要等它查完：%+v %v", got, err)
	}
	if u := usage.snapshot(); u.Calls != 1 || u.InputTokens != 9000 || u.OutputTokens != 4000 {
		t.Fatalf("流式也要记 token：%+v", u)
	}
}

// TestAIStalledCallFailsFastThenCardStillGoesOut 模型不出声了：过了「没动静」的时限就算没查成，不干等；
// 投稿照样出卡、写明检查没做完（和文章、快讯同一道 riskcheck.OrFallback）。
func TestAIStalledCallFailsFastThenCardStillGoesOut(t *testing.T) {
	shortAITimeouts(t, 200*time.Millisecond, 10*time.Second)
	fakeMimoStream(t, 0, 0, "", true)
	start := time.Now()
	_, err := aiAssessRiskText(context.Background(), "长文", "正文", "test")
	if !errors.Is(err, errAIStalled) || time.Since(start) > 3*time.Second {
		t.Fatalf("没动静要很快算卡住：%v（%s）", err, time.Since(start))
	}

	env := newContribTestEnv(t)
	env.p.risk = aiAssessRiskText
	job, _, _ := env.p.submit(env.sub(t, 1, ""))
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if env.cards.sentCount() != 1 || job.Risk == nil || !riskcheck.HasSystemFailure(job.Risk.Items) {
		t.Fatalf("模型卡住也要出卡、写明检查没做完：%d 张 %+v", env.cards.sentCount(), job.Risk)
	}
}

// TestAIStreamErrorsAreFailures 流里报错、没收尾就断，都算没查成，不当成查过没问题。
func TestAIStreamErrorsAreFailures(t *testing.T) {
	for name, body := range map[string]string{
		"报错":  "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"服务过载\"}}}\n\n",
		"没收尾": "data: {\"type\":\"response.output_text.delta\",\"delta\":\"{\\\"level\\\":\"}\n\n",
	} {
		_, err := aiReadStream(strings.NewReader(body))
		if err == nil {
			t.Errorf("%s：要算没成", name)
		}
	}
}
