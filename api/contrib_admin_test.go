package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
)

func encodeAdminCaller(c contribAdminCaller) string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func TestFetchContribFeishuDirectoryAndMediaSubDepts(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			_, _ = w.Write([]byte(`{"code":0,"tenant_access_token":"t_tok","expire":7200}`))
		case "/open-apis/contact/v3/departments/0/children":
			_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[
				{"open_department_id":"od_media","parent_department_id":"0","name":"媒体部"},
				{"open_department_id":"od_edit","parent_department_id":"od_media","name":"编辑"},
				{"open_department_id":"od_coop","parent_department_id":"od_media","name":"媒体合作"},
				{"open_department_id":"od_hr","parent_department_id":"0","name":"人事部"}
			]}}`))
		case "/open-apis/contact/v3/users/find_by_department":
			switch r.URL.Query().Get("department_id") {
			case "od_media":
				_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[
					{"union_id":"on_media_root","name":"朱未","job_title":"主编","department_ids":["od_media"]}
				]}}`))
			case "od_edit":
				_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[
					{"union_id":"on_editor_1","name":"甘甜","job_title":"编辑","department_ids":["od_edit"]},
					{"union_id":"on_resigned","name":"已离职","department_ids":["od_edit"],"status":{"is_resigned":true}}
				]}}`))
			case "od_coop":
				_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[
					{"union_id":"on_duqing","name":"杜青","nickname":"Kiki","job_title":"媒体合作","department_ids":["od_coop"]}
				]}}`))
			case "od_hr":
				_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[
					{"union_id":"on_b1205f9f75e166970df1a4eed95894a6","name":"郑梽煌","nickname":"Gary","job_title":"总裁助理","department_ids":["od_hr"]},
					{"union_id":"on_b74c068f5b85658d620088dca634d5b0","name":"陈实","nickname":"Mote莫特","job_title":"CEO","department_ids":["od_hr"]},
					{"union_id":"on_viewer","name":"普通同事","job_title":"专员","department_ids":["od_hr"]}
				]}}`))
			default:
				_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[]}}`))
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := feishu.NewClient("cli_test", "sec_test", 5*time.Second)
	client.BaseURL = srv.URL
	list, err := fetchContribFeishuDirectory(context.Background(), client)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]contribAdminStaff{}
	for _, st := range list {
		byID[st.ID] = st
	}
	if _, ok := byID["FJY632B9P3E:on_resigned"]; ok {
		t.Fatal("已离职成员不应出现在通讯录目录里")
	}
	if !byID["FJY632B9P3E:on_media_root"].IsMediaDept || !byID["FJY632B9P3E:on_editor_1"].IsMediaDept || !byID["FJY632B9P3E:on_duqing"].IsMediaDept {
		t.Fatalf("媒体部及其子部门成员都应识别为 IsMediaDept：%+v", byID)
	}
	if byID["FJY632B9P3E:on_duqing"].Department != "媒体部 / 媒体合作" {
		t.Fatalf("子部门展示：%q", byID["FJY632B9P3E:on_duqing"].Department)
	}
	if !byID[contribSuperAdminID].IsSuperAdmin {
		t.Fatal("郑梽煌应标记为超级管理员")
	}
	if byID["FJY632B9P3E:on_viewer"].IsMediaDept {
		t.Fatal("非媒体部同事不应标记为媒体部")
	}
}

func TestContribAdminPermissionsFeedbackAndCardSync(t *testing.T) {
	env := newContribTestEnvOn(t, contribLineTest)
	const tok = "contrib-admin-test-token-0123456789"
	t.Setenv(contribLineTest.tokenEnv, tok)

	dir := []contribAdminStaff{
		{ID: contribSuperAdminID, Name: "郑梽煌", Alias: "Gary", Department: "人事部", JobTitle: "总裁助理", IsSuperAdmin: true},
		{ID: "FJY632B9P3E:on_duqing", Name: "杜青", Alias: "Kiki", Department: "媒体部 / 媒体合作", JobTitle: "内容主编", IsMediaDept: true},
		{ID: contribDefaultExtraAdminIDs[0], Name: "陈实", Alias: "Mote莫特", Department: "战略部", JobTitle: "CEO"},
		{ID: contribDefaultExtraAdminIDs[1], Name: "贝拉", Alias: "Isabella", Department: "策划部", JobTitle: "策划总监"},
		{ID: "FJY632B9P3E:on_viewer", Name: "张小明", Department: "产品研发部", JobTitle: "产品经理"},
	}
	env.p.admin = &contribAdminService{
		accessPath: filepath.Join(t.TempDir(), "contrib-admin-access.json"),
		fetchDirectory: func(context.Context) ([]contribAdminStaff, error) {
			return dir, nil
		},
		now: env.p.now,
	}

	var callbacks []contribState
	cbSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var st contribState
		if err := json.NewDecoder(r.Body).Decode(&st); err == nil {
			callbacks = append(callbacks, st)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer cbSrv.Close()
	env.p.store.callbackURL = cbSrv.URL + "/internal/contrib/status"

	job, _, err := env.p.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)

	h := contribHandler(env.p)
	call := func(method, path string, caller *contribAdminCaller, body any) (int, map[string]any) {
		var buf bytes.Buffer
		if body != nil {
			_ = json.NewEncoder(&buf).Encode(body)
		}
		req := httptest.NewRequest(method, path, &buf)
		req.Header.Set(contribTokenHeader, tok)
		if caller != nil {
			req.Header.Set(contribAdminUserHeader, encodeAdminCaller(*caller))
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	// 1. 外部 FoodTalks 会员或空头一律 403
	ftCaller := &contribAdminCaller{ID: "foodtalks:ft_1", Name: "外部客户", CompanyCode: "foodtalks"}
	if code, _ := call("GET", "/api/contrib/v1/admin/me", ftCaller, nil); code != 403 {
		t.Fatalf("FoodTalks 会员应被拒绝，实得 %d", code)
	}
	if code, _ := call("GET", "/api/contrib/v1/admin/submissions", nil, nil); code != 403 {
		t.Fatalf("缺内部身份头应被拒绝，实得 %d", code)
	}

	// 2. 仅查看角色：能看列表和发内部讨论，不能发客户反馈、审批、改权限，也不拿到通讯录
	viewer := &contribAdminCaller{ID: "FJY632B9P3E:on_viewer", Name: "张小明", CompanyCode: contribAdminCompanyCode}
	code, me := call("GET", "/api/contrib/v1/admin/me", viewer, nil)
	if code != 200 || me["access"].(map[string]any)["canReview"].(bool) {
		t.Fatalf("仅查看角色权限不对：%d %+v", code, me)
	}
	if _, hasDir := me["directory"]; hasDir {
		t.Fatal("仅查看角色不应返回完整通讯录和特批名单")
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/comments", viewer, map[string]any{"visibility": "internal", "body": "内部同步一下"}); code != 201 {
		t.Fatalf("仅查看同事应允许发内部讨论：%d", code)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/comments", viewer, map[string]any{"visibility": "customer", "body": "不能发给客户"}); code != 403 {
		t.Fatalf("仅查看同事不能发客户反馈：%d", code)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/decide", viewer, map[string]any{"action": "approve", "version": job.Version, "cardBatch": job.CardBatch}); code != 403 {
		t.Fatalf("仅查看同事不能审批：%d", code)
	}

	// 3. 莫特默认特批可审批，不能改权限；郑梽煌超管可改权限并持久化
	mote := &contribAdminCaller{ID: contribDefaultExtraAdminIDs[0], Name: "陈实", CompanyCode: contribAdminCompanyCode}
	if code, me := call("GET", "/api/contrib/v1/admin/me", mote, nil); code != 200 || !me["access"].(map[string]any)["canReview"].(bool) {
		t.Fatalf("莫特默认应有特批审批权：%d %+v", code, me)
	}
	if code, _ := call("PUT", "/api/contrib/v1/admin/access", mote, map[string]any{"extraAdminIds": []string{}}); code != 403 {
		t.Fatalf("非超管不能改特批名单：%d", code)
	}
	zzh := &contribAdminCaller{ID: contribSuperAdminID, Name: "郑梽煌", CompanyCode: contribAdminCompanyCode}
	if code, out := call("PUT", "/api/contrib/v1/admin/access", zzh, map[string]any{"extraAdminIds": []string{contribDefaultExtraAdminIDs[0], "FJY632B9P3E:on_viewer"}}); code != 200 {
		t.Fatalf("超管改权限应成功：%d %+v", code, out)
	}
	if code, me := call("GET", "/api/contrib/v1/admin/me", viewer, nil); code != 200 || !me["access"].(map[string]any)["canReview"].(bool) {
		t.Fatalf("超管授予特批后应立即生效：%d %+v", code, me)
	}

	// 4. 媒体部成员发给客户实时反馈：保持 pending 并将 feedbacks 经状态回调推给投稿站
	duqing := &contribAdminCaller{ID: "FJY632B9P3E:on_duqing", Name: "杜青", CompanyCode: contribAdminCompanyCode}
	if code, out := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/comments", duqing, map[string]any{"visibility": "customer", "body": "请补充首发渠道数据来源"}); code != 201 {
		t.Fatalf("媒体部发客户反馈应成功：%d %+v", code, out)
	}
	updatedJob, _ := env.p.store.byDraft(job.DraftID)
	st := newContribState(updatedJob)
	if st.Status != "pending" || len(st.Feedbacks) != 1 || st.Feedbacks[0].Body != "请补充首发渠道数据来源" {
		t.Fatalf("发客户反馈后状态应保持 pending 且带上 feedbacks：%+v", st)
	}

	// 5. 退回修改时 reason 留空自动汇总当前版本客户反馈，并记录真实姓名供飞书卡片展示
	if code, out := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/decide", duqing, map[string]any{
		"action": "return", "version": updatedJob.Version, "cardBatch": updatedJob.CardBatch, "reason": "",
	}); code != 200 {
		t.Fatalf("已有客户反馈时退回修改应成功：%d %+v", code, out)
	}
	returnedJob, _ := env.p.store.byDraft(job.DraftID)
	if returnedJob.Stage != contribStageReturned || returnedJob.Reason != "请补充首发渠道数据来源" || returnedJob.ReviewedByName != "杜青" {
		t.Fatalf("退回结果不对：%+v", returnedJob)
	}
	statusText := contribCardStatus(returnedJob, env.line.label())
	if !strings.Contains(statusText, "杜青拒绝了") || strings.Contains(statusText, "<at ") {
		t.Fatalf("网页审稿卡片应显示真实姓名而非跨应用 at：%q", statusText)
	}

	// 6. 列表与最终稿接口、客户重交第 2 版后审批通过 + 失败重跑
	code, listResp := call("GET", "/api/contrib/v1/admin/submissions", duqing, nil)
	if code != 200 || len(listResp["items"].([]any)) != 1 {
		t.Fatalf("列表接口返回异常：%d %+v", code, listResp)
	}
	code, finalResp := call("GET", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/final", duqing, nil)
	if code != 200 || finalResp["html"] == "" {
		t.Fatalf("最终稿接口返回异常：%d %+v", code, finalResp)
	}

	job2, _, err := env.p.submit(env.sub(t, 2, "修改后正文"))
	if err != nil {
		t.Fatal(err)
	}
	job2 = waitContribStage(t, env.p, job2.ID, contribStageAwaitingReview)
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job2.DraftID+"/decide", duqing, map[string]any{
		"action": "return", "version": job2.Version, "cardBatch": job2.CardBatch, "reason": "",
	}); code != 400 {
		t.Fatalf("无反馈且空原因退回应 400：%d", code)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job2.DraftID+"/decide", duqing, map[string]any{
		"action": "approve", "version": job2.Version, "cardBatch": job2.CardBatch,
	}); code != 200 {
		t.Fatalf("媒体部审批通过应 200：%d", code)
	}
	pub := waitContribStage(t, env.p, job2.ID, contribStagePublished)
	if pub.ReviewedByName != "杜青" || pub.ArticleURL == "" {
		t.Fatalf("发布结果不对：%+v", pub)
	}

	// 7. 失败任务重跑（新建第二篇稿模拟排版阶段失败 → 点重跑回到 awaiting_review）+ 权限持久化重读
	subRetry := env.sub(t, 1, "待重跑稿件")
	subRetry.DraftID = "d_admin_retry"
	jobRetry, _, err := env.p.submit(subRetry)
	if err != nil {
		t.Fatal(err)
	}
	jobRetry = waitContribStage(t, env.p, jobRetry.ID, contribStageAwaitingReview)
	if _, err := env.p.store.Update(jobRetry.ID, func(j *contribJob) {
		j.Stage = contribStageFailed
		j.FailedStage = contribStageReceived
		j.Error = "模拟排版超时"
	}); err != nil {
		t.Fatal(err)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+jobRetry.DraftID+"/retry", viewer, nil); code != 200 {
		t.Fatalf("已特批的同事重跑失败任务应 200：%d", code)
	}
	waitContribStage(t, env.p, jobRetry.ID, contribStageAwaitingReview)

	reloaded := &contribAdminService{accessPath: env.p.admin.accessPath, now: env.p.now}
	if ids := reloaded.extraAdminIDs(); len(ids) != 2 {
		t.Fatalf("持久化特批名单重读不对：%v", ids)
	}
}

func TestFetchContribFeishuDirectoryRunsConcurrently(t *testing.T) {
	const deptCount = 18
	var items []string
	for i := 0; i < deptCount; i++ {
		items = append(items, fmt.Sprintf(`{"open_department_id":"od_%02d","parent_department_id":"0","name":"部门%02d"}`, i, i))
	}
	deptsJSON := `{"code":0,"data":{"has_more":false,"items":[` + strings.Join(items, ",") + `]}}`

	var active, maxConcurrent atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			_, _ = w.Write([]byte(`{"code":0,"tenant_access_token":"t_tok","expire":7200}`))
		case "/open-apis/contact/v3/departments/0/children":
			_, _ = w.Write([]byte(deptsJSON))
		case "/open-apis/contact/v3/users/find_by_department":
			cur := active.Add(1)
			for {
				prev := maxConcurrent.Load()
				if cur <= prev || maxConcurrent.CompareAndSwap(prev, cur) {
					break
				}
			}
			time.Sleep(40 * time.Millisecond)
			active.Add(-1)
			did := r.URL.Query().Get("department_id")
			if did == "0" {
				_, _ = w.Write([]byte(`{"code":0,"data":{"has_more":false,"items":[]}}`))
				return
			}
			_, _ = w.Write([]byte(fmt.Sprintf(`{"code":0,"data":{"has_more":false,"items":[{"union_id":"on_%s","name":"员工%s","department_ids":["%s"]}]}}`, did, did, did)))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	client := feishu.NewClient("cli_test", "sec_test", 5*time.Second)
	client.BaseURL = srv.URL
	start := time.Now()
	list, err := fetchContribFeishuDirectory(context.Background(), client)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != deptCount {
		t.Fatalf("应拉齐 %d 人，实得 %d", deptCount, len(list))
	}
	if maxConcurrent.Load() < 2 || elapsed >= 450*time.Millisecond {
		t.Fatalf("部门拉取应并发执行：maxConcurrent=%d elapsed=%v", maxConcurrent.Load(), elapsed)
	}
}

func TestContribAdminDirectoryStaleWhileRevalidateAndDiskCache(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 23, 17, 0, 0, 0, time.UTC)
	var calls atomic.Int32
	gate := make(chan struct{})
	v1 := []contribAdminStaff{{ID: contribSuperAdminID, Name: "郑梽煌", Department: "人事部", IsSuperAdmin: true}}
	v2 := []contribAdminStaff{
		{ID: contribSuperAdminID, Name: "郑梽煌", Department: "人事部", IsSuperAdmin: true},
		{ID: "FJY632B9P3E:on_new", Name: "新同事", Department: "媒体部", IsMediaDept: true},
	}

	svc := &contribAdminService{
		accessPath:   filepath.Join(dir, "contrib-admin-access.json"),
		dirCachePath: filepath.Join(dir, "contrib-admin-dir-cache.json"),
		now:          func() time.Time { return now },
		fetchDirectory: func(context.Context) ([]contribAdminStaff, error) {
			n := calls.Add(1)
			if n == 1 {
				return v1, nil
			}
			<-gate
			return v2, nil
		},
	}

	// 1. 首次冷启动拉取并写入磁盘缓存
	got, err := svc.directorySnapshot(context.Background())
	if err != nil || len(got) != 1 {
		t.Fatalf("首次加载失败：%v %+v", err, got)
	}

	// 2. 超过 TTL 后再请求：必须毫秒级返回旧缓存不阻塞，且并发两次只触发一次后台刷新
	now = now.Add(contribAdminDirTTL + time.Minute)
	start := time.Now()
	got1, err1 := svc.directorySnapshot(context.Background())
	got2, err2 := svc.directorySnapshot(context.Background())
	if err1 != nil || err2 != nil || len(got1) != 1 || len(got2) != 1 {
		t.Fatalf("过期后应先返回旧快照：err1=%v err2=%v len=%d/%d", err1, err2, len(got1), len(got2))
	}
	if time.Since(start) > 100*time.Millisecond {
		t.Fatalf("过期刷新不应阻塞请求，实际耗时 %v", time.Since(start))
	}

	// 放行后台刷新，等异步刷新落盘完成
	close(gate)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		cur, _ := svc.directorySnapshot(context.Background())
		if len(cur) == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if calls.Load() != 2 {
		t.Fatalf("并发过期访问应只触发 1 次后台刷新（共 2 次），实得 %d", calls.Load())
	}
	cur, _ := svc.directorySnapshot(context.Background())
	if len(cur) != 2 {
		t.Fatalf("后台刷新后应更新到 2 人，实得 %d", len(cur))
	}

	// 3. 模拟进程重启：新建服务读磁盘快照，即使飞书接口慢也要零阻塞秒回
	blockForever := make(chan struct{})
	restarted := newContribAdminService(dir, func(context.Context) ([]contribAdminStaff, error) {
		<-blockForever
		return v2, nil
	}, func() time.Time { return now.Add(time.Hour) })
	t.Cleanup(func() {
		close(blockForever)
		restarted.waitRefresh()
	})
	t0 := time.Now()
	gotAfterRestart, err := restarted.directorySnapshot(context.Background())
	if err != nil || len(gotAfterRestart) != 2 {
		t.Fatalf("重启后应直接命中磁盘缓存：err=%v got=%+v", err, gotAfterRestart)
	}
	if time.Since(t0) > 100*time.Millisecond {
		t.Fatalf("重启后读磁盘缓存不应阻塞，耗时 %v", time.Since(t0))
	}
}
