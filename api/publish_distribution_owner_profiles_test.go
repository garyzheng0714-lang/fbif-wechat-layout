package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// TestDistributionOwnerCandidatesCarryProfiles 后台选人要显示真实头像、部门、职务；读不到资料只少这几样，照样列出人。
func TestDistributionOwnerCandidatesCarryProfiles(t *testing.T) {
	t.Setenv(publishNotificationAppsEnv, `[{"id":"review-app","name":"审核应用","app_id":"cli_review","app_secret":"secret"}]`)
	env := newPublishTestEnv(t)
	env.pipeline.deliverySettings = newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	if err := env.pipeline.deliverySettings.write(publishDeliverySettings{AppProfileID: "review-app", ChatIDs: []string{"oc_review"}}); err != nil {
		t.Fatal(err)
	}
	env.pipeline.distributionOwnerLister = func(context.Context, string, string) ([]publishDistributionOwner, error) {
		return []publishDistributionOwner{{OpenID: "ou_a", Name: "甲"}, {OpenID: "ou_b", Name: "乙"}}, nil
	}
	env.pipeline.distributionOwnerProfiler = func(_ context.Context, app string, ids []string) (map[string]publishOwnerProfile, error) {
		if app != "review-app" || strings.Join(ids, ",") != "ou_b,ou_a" {
			return nil, fmt.Errorf("unexpected %s %v", app, ids)
		}
		return map[string]publishOwnerProfile{"ou_a": {Avatar: "https://example.com/a.png", Department: "内容部", JobTitle: "编辑"}}, nil
	}
	mux := newPublishTestMux(t, env)
	path := "/api/publish/delivery-settings/distribution-owners"
	rec := doPublishReq(mux, http.MethodGet, path, "", true)
	want := `"candidates":[{"open_id":"ou_b","name":"乙"},{"open_id":"ou_a","name":"甲","avatar":"https://example.com/a.png","department":"内容部","job_title":"编辑"}]`
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), want) {
		t.Fatalf("候选人应带头像、部门、职务：%d %s", rec.Code, rec.Body.String())
	}
	env.pipeline.distributionOwnerProfiler = func(context.Context, string, []string) (map[string]publishOwnerProfile, error) {
		return nil, errors.New("没开通讯录权限")
	}
	rec = doPublishReq(mux, http.MethodGet, path, "", true)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"candidates":[{"open_id":"ou_b","name":"乙"},{"open_id":"ou_a","name":"甲"}]`) ||
		strings.Contains(rec.Body.String(), "candidates_error") {
		t.Fatalf("读不到资料只少头像，照样能选、不算出错：%d %s", rec.Code, rec.Body.String())
	}
	// 存下来的负责人只留 open_id 和名字，头像不进设置。
	if rec := doPublishReq(mux, http.MethodPut, path, `{"open_ids":["ou_a"]}`, true); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"owners":[{"open_id":"ou_a","name":"甲"}]`) {
		t.Fatalf("应保存负责人：%d %s", rec.Code, rec.Body.String())
	}
}

// TestFeishuUserProfiles 一批最多 50 人读通讯录，部门名同一个部门只读一次，读不到部门只少部门。
func TestFeishuUserProfiles(t *testing.T) {
	var batchCalls, deptCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/open-apis/auth/v3/tenant_access_token/internal":
			fmt.Fprint(w, `{"code":0,"msg":"ok","tenant_access_token":"tok","expire":7200}`)
		case r.URL.Path == "/open-apis/contact/v3/users/batch":
			batchCalls.Add(1)
			q := r.URL.Query()
			if r.Header.Get("Authorization") != "Bearer tok" || q.Get("user_id_type") != "open_id" || q.Get("department_id_type") != "open_department_id" {
				http.Error(w, "bad request", http.StatusBadRequest)
				return
			}
			var items []string
			for _, id := range q["user_ids"] {
				dept := "od_content"
				if id == "ou_ops" {
					dept = "od_gone"
				}
				items = append(items, fmt.Sprintf(`{"open_id":%q,"job_title":"编辑","avatar":{"avatar_72":"https://example.com/%s.png"},"department_ids":[%q]}`, id, id, dept))
			}
			fmt.Fprintf(w, `{"code":0,"msg":"ok","data":{"items":[%s]}}`, strings.Join(items, ","))
		case r.URL.Path == "/open-apis/contact/v3/departments/od_content":
			deptCalls.Add(1)
			fmt.Fprint(w, `{"code":0,"msg":"ok","data":{"department":{"name":"内容部"}}}`)
		case r.URL.Path == "/open-apis/contact/v3/departments/od_gone":
			deptCalls.Add(1)
			fmt.Fprint(w, `{"code":40004,"msg":"no dept authority"}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	notifier := newFeishuNotifierForOpenID(feishuNotificationApp{ID: "review-app", AppID: "cli", AppSecret: "secret"}, "ou_x")
	notifier.baseURL = srv.URL
	ids := []string{"ou_ops"}
	for i := 0; i < 59; i++ {
		ids = append(ids, fmt.Sprintf("ou_%02d", i))
	}
	profiles, err := notifier.userProfiles(context.Background(), ids)
	if err != nil {
		t.Fatal(err)
	}
	if batchCalls.Load() != 2 || deptCalls.Load() != 2 {
		t.Fatalf("60 人应分两批读、两个部门各读一次：批 %d 部门 %d", batchCalls.Load(), deptCalls.Load())
	}
	if got := profiles["ou_07"]; got != (publishOwnerProfile{Avatar: "https://example.com/ou_07.png", Department: "内容部", JobTitle: "编辑"}) {
		t.Fatalf("应读出头像、部门、职务：%+v", got)
	}
	if got := profiles["ou_ops"]; got.Avatar == "" || got.Department != "" {
		t.Fatalf("部门读不到只少部门：%+v", got)
	}
}
