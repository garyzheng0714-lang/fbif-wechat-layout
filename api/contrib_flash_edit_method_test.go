package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestContribFlashEditHEADReadOnly(t *testing.T) {
	e := newFlashEditTest(t, false)
	before := e.call("GET", "edit", true, nil, http.StatusOK)
	checks := 0
	e.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		checks++
		return riskcheck.Assessment{Level: riskcheck.LevelPass}, nil
	}

	// 用同一份可保存的修改验证路由。HEAD 之后原批次仍应能正常 POST。
	change := e.request("示例食品调整新品零售价")
	e.call("HEAD", "edit", true, change, http.StatusOK)
	after := e.call("GET", "edit", true, nil, http.StatusOK)
	current, err := e.p.store.byID(e.job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if checks != 0 || !reflect.DeepEqual(before, after) || current.CardBatch != e.job.CardBatch ||
		current.FinalHash != e.job.FinalHash || current.HTML != e.job.HTML || len(current.FlashReviews) != len(e.job.FlashReviews) {
		t.Fatalf("HEAD 触发重检或改稿：重检 %d 次，批次 %d → %d", checks, e.job.CardBatch, current.CardBatch)
	}

	e.call("POST", "edit", true, change, http.StatusOK)
	saved := waitContribStage(t, e.p, e.job.ID, contribStageAwaitingReview)
	review := saved.flashReview()
	if checks != 1 || saved.CardBatch != e.job.CardBatch+1 || review == nil || len(review.History) != 1 {
		t.Fatalf("POST 应只保存一次：重检 %d 次，批次 %d → %d", checks, e.job.CardBatch, saved.CardBatch)
	}
}

func TestContribFlashEditHEADScope(t *testing.T) {
	e := newFlashEditTest(t, false)
	e.call("HEAD", "edit", false, nil, http.StatusForbidden)
	news := newFlashEditTest(t, true)
	news.call("HEAD", "edit", true, nil, http.StatusConflict)
}

func TestContribFlashEditMethodGuard(t *testing.T) {
	e := newFlashEditTest(t, false)
	h := &contribAdminRouter{cp: e.p}
	ac := contribAdminCtx{access: contribAdminAccess{CanReview: true}}
	// 直接传入空请求体，绕开 JSON 辅助函数和路由对未注册方法的拦截。
	for _, tc := range []struct {
		method string
		status int
	}{
		{http.MethodHead, http.StatusOK},
		{http.MethodPut, http.StatusMethodNotAllowed},
	} {
		t.Run(tc.method, func(t *testing.T) {
			r := httptest.NewRequest(tc.method, "/", nil)
			r.SetPathValue("draftId", e.job.DraftID)
			w := httptest.NewRecorder()
			h.handleFlashEdit(w, r, ac)
			if w.Code != tc.status {
				t.Fatalf("%s 空请求体期望 %d，实际 %d", tc.method, tc.status, w.Code)
			}
			if tc.status == http.StatusMethodNotAllowed && w.Header().Get("Allow") != "GET, HEAD, POST" {
				t.Fatalf("Allow = %q", w.Header().Get("Allow"))
			}
		})
	}
}
