package foodtalks

// 凭证失效必须直接进监控（2026-09-24 事故：token 失效 17 小时内监控全绿，
// 之后只能从「对账积压」间接看出，4 天没人认出是凭证问题）。
// 信号只跟「最近一次有鉴权结论的 FoodTalks 响应」走：401/JSON 403 置位，
// 任何 2xx（含业务 code!=0）清除；网络错、5xx 不是鉴权证据，不改状态。

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

// authStub 假 FoodTalks：每个请求都回 set 定的状态码和回包。
type authStub struct {
	status atomic.Int32
	body   atomic.Value
}

func (s *authStub) set(status int, body string) {
	s.status.Store(int32(status))
	s.body.Store(body)
}

func TestFoodTalksCredentialSignalFollowsLatestAuthResult(t *testing.T) {
	stub := &authStub{}
	stub.set(http.StatusOK, `{"code":0,"msg":"success","data":{"records":[]}}`)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(stub.status.Load()))
		_, _ = w.Write([]byte(stub.body.Load().(string)))
	}))
	t.Cleanup(srv.Close)
	health := &AuthHealth{}
	cli, err := New(srv.URL, redactionProbeToken, "", health)
	if err != nil {
		t.Fatal(err)
	}
	search := func() { _, _ = cli.SearchNewsByTitle(context.Background(), "标题") }

	if health.Invalid() {
		t.Fatal("启动后尚未调用 FoodTalks，不得判凭证失效")
	}
	steps := []struct {
		name    string
		status  int
		body    string
		invalid bool
	}{
		{"5xx 不是鉴权证据", http.StatusBadGateway, `bad gateway`, false},
		{"401 置位", http.StatusUnauthorized, `{"code":401,"msg":"error","data":"` + redactionProbeToken + `"}`, true},
		{"失效后 5xx 不清除", http.StatusInternalServerError, `oops`, true},
		{"业务错 code!=0 说明凭证有效", http.StatusOK, `{"code":1,"msg":"参数错误"}`, false},
		{"JSON 403 同样置位", http.StatusForbidden, `{"code":403,"msg":"forbidden"}`, true},
		{"换好 token 后 200 清除", http.StatusOK, `{"code":0,"msg":"success","data":{"records":[]}}`, false},
	}
	for _, step := range steps {
		stub.set(step.status, step.body)
		search()
		if got := health.Invalid(); got != step.invalid {
			t.Fatalf("%s：invalid=%v，期望 %v", step.name, got, step.invalid)
		}
	}
}

func TestFoodTalksAuthHealthNilSafe(t *testing.T) {
	var health *AuthHealth
	health.Record(false)
	if health.Invalid() {
		t.Fatal("未装配凭证状态时不得报失效")
	}
}
