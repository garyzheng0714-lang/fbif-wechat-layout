package mcpauth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func newRevocationState(t *testing.T) *Server {
	t.Helper()
	now := func() time.Time { return time.Date(2026, 2, 2, 8, 0, 0, 0, time.UTC) }
	st, err := openStore(filepath.Join(t.TempDir(), "state.json"), now)
	if err != nil {
		t.Fatal(err)
	}
	return &Server{
		opt:   Options{Now: now, Logf: func(string, ...any) {}},
		store: st,
		codes: map[string]*code{},
	}
}

func TestRevocationCommitFailureCanRetry(t *testing.T) {
	s := newRevocationState(t)
	now := s.opt.Now()
	g := &grant{ID: "fixture", CreatedAt: now}
	if err := s.store.create(g, hashToken("left"), hashToken("right"), now); err != nil {
		t.Fatal(err)
	}
	revoke := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader("token=right"))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		w := httptest.NewRecorder()
		s.handleRevoke(w, r)
		return w
	}
	// 已有普通文件不能充当父目录，强制本次提交失败，随后恢复原路径。
	path := s.store.path
	s.store.path = filepath.Join(path, "blocked")
	w := revoke()
	s.store.path = path
	if w.Code != http.StatusInternalServerError || w.Header().Get("Cache-Control") != "no-store" ||
		!strings.Contains(w.Body.String(), "server_error") || strings.Contains(w.Body.String(), path) {
		t.Errorf("撤销失败必须只返回通用服务错误，状态码 %d", w.Code)
	}
	if _, ok := s.store.grantByAnyToken(hashToken("left"), now); !ok {
		t.Fatal("提交失败后应恢复原索引")
	}
	retryResult := revoke()
	repeatResult := revoke()
	if retryResult.Code != http.StatusOK {
		t.Errorf("存储恢复后重试撤销应成功，状态码 %d", retryResult.Code)
	}
	if repeatResult.Code != http.StatusOK {
		t.Errorf("再次撤销应保持幂等，状态码 %d", repeatResult.Code)
	}
	reopened, err := openStore(path, s.opt.Now)
	if err != nil {
		t.Fatal(err)
	}
	if len(reopened.data.Grants) != 0 || len(s.store.access) != 0 || len(s.store.refresh) != 0 {
		t.Fatal("重试完成后不应保留原记录或索引")
	}
}

func TestRepeatedCodeWaitsForFirstDecision(t *testing.T) {
	for _, deny := range []bool{false, true} {
		t.Run(map[bool]string{false: "issued", true: "declined"}[deny], func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				s := newRevocationState(t)
				entered, release := make(chan struct{}), make(chan struct{})
				s.opt.Allowed = func(context.Context, string) error {
					close(entered)
					<-release
					if deny {
						return errors.New("synthetic refusal")
					}
					return nil
				}
				s.codes[hashToken("sample")] = &code{
					clientID: "test", challenge: pkceS256(verifier), redirectURI: "/test",
					personID: "synthetic", expires: s.opt.Now().Add(time.Minute),
				}
				exchange := func(out chan<- int) {
					r := httptest.NewRequest(http.MethodPost, "/", nil)
					r.PostForm = url.Values{"code": {"sample"}, "code_verifier": {verifier}, "redirect_uri": {"/test"}}
					w := httptest.NewRecorder()
					s.exchangeCode(w, r, "test")
					out <- w.Code
				}
				first, second := make(chan int, 1), make(chan int, 1)
				go exchange(first)
				<-entered
				go exchange(second)
				synctest.Wait()
				if len(second) != 0 {
					t.Error("首次处理尚未结束，重复操作已经返回")
				}
				close(release)
				want := http.StatusOK
				if deny {
					want = http.StatusBadRequest
				}
				a, b := <-first, <-second
				if a != want || b != http.StatusBadRequest || len(s.store.data.Grants) != 0 || len(s.store.access) != 0 || len(s.store.refresh) != 0 {
					t.Fatalf("首次 %d，重复 %d，剩余记录 %d", a, b, len(s.store.data.Grants))
				}
			})
		})
	}
}
