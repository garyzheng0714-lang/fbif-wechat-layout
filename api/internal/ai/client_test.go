package ai

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestClientResponsesStreamAndUsage(t *testing.T) {
	t.Parallel()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/responses" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte("data: {\"type\":\"response.completed\",\"response\":{\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"ok\"}]}],\"usage\":{\"input_tokens\":10,\"output_tokens\":5}}}\n\n"))
	}))
	defer srv.Close()

	c := &Client{
		Credential: func(context.Context) (string, string, error) { return "k", srv.URL, nil },
		HTTPClient: srv.Client(),
	}
	var usage Usage
	got, err := c.Responses(WithUsage(context.Background(), &usage), "mimo-pro", "sys", []map[string]any{{"type": "input_text", "text": "hi"}})
	if err != nil || got != "ok" {
		t.Fatalf("got=%q err=%v", got, err)
	}
	snap := usage.Snapshot()
	if snap.Calls != 1 || snap.InputTokens != 10 || snap.OutputTokens != 5 {
		t.Fatalf("usage=%+v", snap)
	}
}

func TestClientRetryAndRewrite(t *testing.T) {
	t.Parallel()
	attempts := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts == 1 {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"message":"rate limit"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"short"}}]}`))
	}))
	defer srv.Close()

	c := &Client{
		Credential:  func(context.Context) (string, string, error) { return "k", srv.URL, nil },
		HTTPClient:  srv.Client(),
		RetryDelays: []time.Duration{time.Millisecond},
	}
	got, err := c.Rewrite(context.Background(), "mimo-flash", "sys", "long text")
	if err != nil || got != "short" || attempts != 2 {
		t.Fatalf("got=%q attempts=%d err=%v", got, attempts, err)
	}
}

func TestReadStreamErrorsAreFailures(t *testing.T) {
	t.Parallel()
	for name, body := range map[string]string{
		"报错":  "data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"message\":\"服务过载\"}}}\n\n",
		"没收尾": "data: {\"type\":\"response.output_text.delta\",\"delta\":\"{\\\"level\\\":\"}\n\n",
	} {
		if _, err := readStream(strings.NewReader(body)); err == nil {
			t.Errorf("%s：要算没成", name)
		}
	}
}
