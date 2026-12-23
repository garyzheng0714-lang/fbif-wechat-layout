package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const testContribOrgRev = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

func encodeAdminCaller(c contribAdminCaller) string {
	b, _ := json.Marshal(c)
	return base64.RawURLEncoding.EncodeToString(b)
}

func TestFetchHROrgDirectoryStrictValidation(t *testing.T) {
	nowStr := time.Now().UTC().Format(time.RFC3339)
	var body atomic.Value
	body.Store(`{
		"schema_version": 1,
		"revision": "` + testContribOrgRev + `",
		"synced_at": "` + nowStr + `",
		"items": [
			{"id":"FJY632B9P3E:on_b1205f9f75e166970df1a4eed95894a6","company_code":"FJY632B9P3E","name":"郑梽煌","alias":"Gary","department":"人事部","departments":["人事部"],"job_title":"总裁助理"},
			{"id":"FJY632B9P3E:on_duqing","company_code":"FJY632B9P3E","name":"杜青","alias":"Kiki","department":"媒体部 / 媒体合作","departments":["媒体部","媒体合作"],"job_title":"主编"},
			{"id":"FJY632B9P3E:on_media_root","company_code":"FJY632B9P3E","name":"朱未","department":"媒体部","departments":["媒体部"]},
			{"id":"FJY632B9P3E:on_viewer","company_code":"FJY632B9P3E","name":"普通同事","department":"产品研发部","departments":["产品研发部"]}
		]
	}`)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/org-directory" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body.Load().(string)))
	}))
	defer srv.Close()

	svc := newContribAdminServiceFromEnv(t.TempDir())
	svc.orgDirURL = srv.URL + "/internal/org-directory"
	list, err := svc.fetchFreshDirectory(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]contribAdminStaff{}
	for _, st := range list {
		byID[st.ID] = st
	}
	if !byID["FJY632B9P3E:on_duqing"].IsMediaDept || !byID["FJY632B9P3E:on_media_root"].IsMediaDept {
		t.Fatalf("媒体部及子部门成员应标记为 IsMediaDept：%+v", byID)
	}
	if byID["FJY632B9P3E:on_duqing"].Department != "媒体部 / 媒体合作" {
		t.Fatalf("部门路径不对：%q", byID["FJY632B9P3E:on_duqing"].Department)
	}
	if !byID[contribSuperAdminID].IsSuperAdmin {
		t.Fatal("郑梽煌应标记为超级管理员")
	}
	if byID["FJY632B9P3E:on_viewer"].IsMediaDept {
		t.Fatal("非媒体部同事不应标记为媒体部")
	}

	// 异常快照（空列表 / 过期 synced_at / 未来 synced_at / 重复 ID / 错误 schema_version）一律拒绝（回归：复核项 #10 & 二轮 #3）
	staleStr := time.Now().UTC().Add(-48 * time.Hour).Format(time.RFC3339)
	futureStr := time.Now().UTC().Add(10 * time.Minute).Format(time.RFC3339)
	badPayloads := []string{
		`{"schema_version":1,"revision":"` + testContribOrgRev + `","synced_at":"` + nowStr + `","items":[]}`,
		`{"schema_version":1,"revision":"` + testContribOrgRev + `","synced_at":"` + staleStr + `","items":[{"id":"FJY632B9P3E:on_1","company_code":"FJY632B9P3E","name":"甲"}]}`,
		`{"schema_version":1,"revision":"` + testContribOrgRev + `","synced_at":"` + futureStr + `","items":[{"id":"FJY632B9P3E:on_1","company_code":"FJY632B9P3E","name":"甲"}]}`,
		`{"schema_version":1,"revision":"` + testContribOrgRev + `","synced_at":"` + nowStr + `","items":[{"id":"FJY632B9P3E:on_1","company_code":"FJY632B9P3E"},{"id":"FJY632B9P3E:on_1","company_code":"FJY632B9P3E"}]}`,
		`{"schema_version":2,"revision":"` + testContribOrgRev + `","synced_at":"` + nowStr + `","items":[{"id":"FJY632B9P3E:on_1","company_code":"FJY632B9P3E"}]}`,
	}
	for i, bp := range badPayloads {
		body.Store(bp)
		if _, err := svc.fetchFreshDirectory(context.Background()); err == nil {
			t.Fatalf("异常快照 #%d 应被拒绝", i)
		}
	}
}

func TestContribAdminPermissionsFeedbackAndSafeAccessSave(t *testing.T) {
	env := newContribTestEnvOn(t, contribLineTest)
	const tok = "contrib-admin-test-token-0123456789"
	t.Setenv(contribLineTest.tokenEnv, tok)

	var dirCalls atomic.Int32
	var hrDown atomic.Bool
	dir := []contribAdminStaff{
		{ID: contribSuperAdminID, Name: "郑梽煌", Alias: "Gary", Department: "人事部", JobTitle: "总裁助理", IsSuperAdmin: true},
		{ID: "FJY632B9P3E:on_duqing", Name: "杜青", Alias: "Kiki", Department: "媒体部 / 媒体合作", JobTitle: "内容主编", IsMediaDept: true},
		{ID: contribDefaultExtraAdminIDs[0], Name: "陈实", Alias: "Mote莫特", Department: "战略部", JobTitle: "CEO"},
		{ID: contribDefaultExtraAdminIDs[1], Name: "贝拉", Alias: "Isabella", Department: "策划部", JobTitle: "策划总监"},
		{ID: "FJY632B9P3E:on_viewer", Name: "张小明", Department: "产品研发部", JobTitle: "产品经理"},
	}
	env.p.admin = newContribAdminService(t.TempDir(), func(context.Context) ([]contribAdminStaff, error) {
		dirCalls.Add(1)
		if hrDown.Load() {
			return nil, context.DeadlineExceeded
		}
		return dir, nil
	}, env.p.now)

	cbSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	defer cbSrv.Close()
	env.p.store.callbackURL = cbSrv.URL + "/internal/contrib/status"

	job, _, err := env.p.submit(env.sub(t, 1, "第一段正文"))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)

	h := contribHandler(env.p)
	call := func(method, path string, caller *contribAdminCaller, body any) (int, map[string]any) {
		var rdr *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rdr = bytes.NewReader(b)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		req.Header.Set(contribTokenHeader, tok)
		if caller != nil {
			req.Header.Set(contribAdminUserHeader, encodeAdminCaller(*caller))
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	// 1. 外部客户访问直接 403
	ftCaller := &contribAdminCaller{ID: "foodtalks:ft_1", Name: "外部客户", CompanyCode: "foodtalks"}
	if code, _ := call("GET", "/api/contrib/v1/admin/me", ftCaller, nil); code != 403 {
		t.Fatalf("外部客户应 403，实得 %d", code)
	}

	// 2. 其他部门同事：零名录请求、仅查看、能发内部讨论、不能发客户反馈或审批
	viewer := &contribAdminCaller{
		ID: "FJY632B9P3E:on_viewer", Name: "张小明", CompanyCode: contribAdminCompanyCode,
		Department: "产品研发部", Departments: []string{"产品研发部"},
	}
	code, resp := call("GET", "/api/contrib/v1/admin/me", viewer, nil)
	if code != 200 || resp["access"].(map[string]any)["canReview"].(bool) {
		t.Fatalf("普通内部同事应仅查看：%d %+v", code, resp)
	}
	if _, hasDir := resp["directory"]; hasDir {
		t.Fatal("无权限管理可见权的同事不应拿到通讯录")
	}
	if dirCalls.Load() != 0 {
		t.Fatalf("非管理员访问 /me 不应触发任何名录拉取，实调 %d 次", dirCalls.Load())
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/comments", viewer, map[string]any{
		"visibility": "internal", "body": "我帮忙核对了一下背景信息",
	}); code != 201 {
		t.Fatalf("普通内部同事应可发内部讨论：%d", code)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/comments", viewer, map[string]any{
		"visibility": "customer", "body": "请修改第三段",
	}); code != 403 {
		t.Fatalf("普通内部同事不能发客户反馈，应 403：%d", code)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/decide", viewer, map[string]any{
		"action": "approve", "version": job.Version, "cardBatch": job.CardBatch,
	}); code != 403 {
		t.Fatalf("普通内部同事不能审批，应 403：%d", code)
	}
	if dirCalls.Load() != 0 {
		t.Fatalf("列表/评论/审批操作必须纯内存判定、零名录拉取，实调 %d 次", dirCalls.Load())
	}

	// 3. 莫特、超级管理员调用 /me 同样零名录请求；仅调用 GET /access（权限管理页）才查询 HR 名录（回归：二轮 #4）
	mote := &contribAdminCaller{
		ID: contribDefaultExtraAdminIDs[0], Name: "陈实", CompanyCode: contribAdminCompanyCode,
		Department: "战略部", Departments: []string{"战略部"},
	}
	zzh := &contribAdminCaller{
		ID: contribSuperAdminID, Name: "郑梽煌", CompanyCode: contribAdminCompanyCode,
		Department: "人事部", Departments: []string{"人事部"},
	}
	if code, meResp := call("GET", "/api/contrib/v1/admin/me", mote, nil); code != 200 || !meResp["access"].(map[string]any)["canReview"].(bool) {
		t.Fatalf("莫特 /me 异常：%d %+v", code, meResp)
	}
	if code, meResp := call("GET", "/api/contrib/v1/admin/me", zzh, nil); code != 200 || !meResp["access"].(map[string]any)["canManageAccess"].(bool) {
		t.Fatalf("超管 /me 异常：%d %+v", code, meResp)
	} else if _, hasDir := meResp["directory"]; hasDir {
		t.Fatalf("/me 不应夹带通讯录目录：%+v", meResp)
	}
	if dirCalls.Load() != 0 {
		t.Fatalf("所有角色打开审稿首页（/me）必须零 HR 名录查询，实调 %d 次", dirCalls.Load())
	}
	if code, _ := call("GET", "/api/contrib/v1/admin/access", viewer, nil); code != 403 {
		t.Fatalf("普通内部同事访问权限管理目录应 403，实得 %d", code)
	}
	if code, accResp := call("GET", "/api/contrib/v1/admin/access", zzh, nil); code != 200 || len(accResp["directory"].([]any)) != len(dir) || accResp["directoryDegraded"].(bool) {
		t.Fatalf("超管读取权限管理目录失败：%d %+v", code, accResp)
	}
	if dirCalls.Load() != 1 {
		t.Fatalf("仅进入权限管理页应触发 1 次 HR 名录查询，实调 %d 次", dirCalls.Load())
	}
	if code, _ := call("PUT", "/api/contrib/v1/admin/access", mote, map[string]any{"extraAdminIds": []string{}}); code != 403 {
		t.Fatalf("非超级管理员不能改权限，应 403：%d", code)
	}

	// 4. 超级管理员保存权限的安全边界（回归：复核项 #4）
	// 4a. 缺少 extraAdminIds 或传 null 必须回 400，不得静默清空名单
	if code, _ := call("PUT", "/api/contrib/v1/admin/access", zzh, map[string]any{}); code != 400 {
		t.Fatalf("缺少 extraAdminIds 应回 400，实得 %d", code)
	}
	if code, _ := call("PUT", "/api/contrib/v1/admin/access", zzh, map[string]any{"extraAdminIds": nil}); code != 400 {
		t.Fatalf("extraAdminIds=null 应回 400，实得 %d", code)
	}
	// 4b. 传入不在职或未知人员编号必须回 400
	if code, _ := call("PUT", "/api/contrib/v1/admin/access", zzh, map[string]any{"extraAdminIds": []string{"FJY632B9P3E:on_ghost"}}); code != 400 {
		t.Fatalf("未知/已离职人员编号应回 400，实得 %d", code)
	}
	// 4c. 正常特批保存
	code, resp = call("PUT", "/api/contrib/v1/admin/access", zzh, map[string]any{
		"extraAdminIds": []string{contribDefaultExtraAdminIDs[0], viewer.ID},
	})
	if code != 200 {
		t.Fatalf("超管改权限失败：%d %+v", code, resp)
	}
	// 4d. HR 不可用时 PUT /access 必须回 503 且不破坏原有已保存名单
	hrDown.Store(true)
	if code, _ := call("PUT", "/api/contrib/v1/admin/access", zzh, map[string]any{"extraAdminIds": []string{}}); code != 503 {
		t.Fatalf("HR 不可用时保存特批应回 503，实得 %d", code)
	}
	if ids := env.p.admin.extraAdminIDs(); len(ids) != 2 {
		t.Fatalf("HR 不可用失败后不应改动原名单：%v", ids)
	}
	hrDown.Store(false)

	code, resp = call("GET", "/api/contrib/v1/admin/me", viewer, nil)
	if code != 200 || !resp["access"].(map[string]any)["canReview"].(bool) {
		t.Fatalf("特批后张小明应立即获得审批权：%d %+v", code, resp)
	}

	// 5. 媒体部子部门同事（直接从网关头 departments 识别，零名录请求）发客户反馈与退回
	duqing := &contribAdminCaller{
		ID: "FJY632B9P3E:on_duqing", Name: "杜青", CompanyCode: contribAdminCompanyCode,
		Department: "媒体部 / 媒体合作", Departments: []string{"媒体部", "媒体合作"},
	}
	beforeDirCalls := dirCalls.Load()
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/comments", duqing, map[string]any{
		"visibility": "customer", "body": "第二段数据缺少来源，请补充出处",
	}); code != 201 {
		t.Fatalf("媒体部发客户反馈失败：%d", code)
	}
	updatedJob, _ := env.p.store.byDraft(job.DraftID)
	st := newContribState(updatedJob)
	if st.Status != "pending" || len(st.Feedbacks) != 1 || !strings.Contains(st.Feedbacks[0].Body, "第二段数据缺少来源") {
		t.Fatalf("发客户反馈后状态应保持 pending 且带上 feedbacks：%+v", st)
	}
	if code, _ := call("POST", "/api/contrib/v1/admin/submissions/"+job.DraftID+"/decide", duqing, map[string]any{
		"action": "return", "version": job.Version, "cardBatch": job.CardBatch, "reason": "",
	}); code != 200 {
		t.Fatalf("已有客户反馈时退回应自动汇总原因并成功：%d", code)
	}
	if dirCalls.Load() != beforeDirCalls {
		t.Fatalf("媒体部审批与反馈必须零名录请求，实多调 %d 次", dirCalls.Load()-beforeDirCalls)
	}
	gotJob, _ := env.p.store.byDraft(job.DraftID)
	if gotJob.Stage != contribStageReturned || !strings.Contains(gotJob.Reason, "第二段数据缺少来源") {
		t.Fatalf("退回状态或汇总原因不对：stage=%s reason=%q", gotJob.Stage, gotJob.Reason)
	}

	// 6. 列表、最终稿、重交审批通过、失败重跑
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

	// 7. 持久化重读、损坏文件不复活默认特批且退避重读不逐请求扫盘（回归：复核项 #13）
	reloaded := newContribAdminService(filepath.Dir(env.p.admin.accessPath), nil, env.p.now)
	if ids := reloaded.extraAdminIDs(); len(ids) != 2 {
		t.Fatalf("持久化特批名单重读不对：%v", ids)
	}
	corruptDir := t.TempDir()
	corruptFile := filepath.Join(corruptDir, "contrib-admin-access.json")
	if err := os.WriteFile(corruptFile, []byte("{corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	clock := time.Now()
	corruptSvc := newContribAdminService(corruptDir, nil, func() time.Time { return clock })
	if ids := corruptSvc.extraAdminIDs(); len(ids) != 0 {
		t.Fatalf("特批文件损坏绝不能恢复默认授权名单，实得 %v", ids)
	}
	// 修复损坏文件后：退避期内不逐请求读盘，过退避期自动恢复
	if err := os.WriteFile(corruptFile, []byte(`{"schema_version":1,"extra_admin_ids":["`+contribDefaultExtraAdminIDs[0]+`"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if ids := corruptSvc.extraAdminIDs(); len(ids) != 0 {
		t.Fatalf("退避期内不应逐请求重读磁盘，实得 %v", ids)
	}
	clock = clock.Add(contribExtraLoadRetryEvery + time.Second)
	if ids := corruptSvc.extraAdminIDs(); len(ids) != 1 || ids[0] != contribDefaultExtraAdminIDs[0] {
		t.Fatalf("过退避期修复文件后应自动恢复，实得 %v", ids)
	}
}

func TestContribAdminDirectoryFallsBackOnTransientHRErrorForDisplayOnly(t *testing.T) {
	var fail atomic.Bool
	v1 := []contribAdminStaff{{ID: contribSuperAdminID, Name: "郑梽煌", Department: "人事部", IsSuperAdmin: true}}
	svc := newContribAdminService(t.TempDir(), func(context.Context) ([]contribAdminStaff, error) {
		if fail.Load() {
			return nil, context.DeadlineExceeded
		}
		return v1, nil
	}, nil)

	got, degraded, err := svc.directorySnapshot(context.Background())
	if err != nil || degraded || len(got) != 1 {
		t.Fatalf("首次加载失败：err=%v degraded=%v got=%+v", err, degraded, got)
	}
	fail.Store(true)
	// 展示允许内存兜底并带 degraded=true 标记
	got2, degraded2, err := svc.directorySnapshot(context.Background())
	if err != nil || !degraded2 || len(got2) != 1 {
		t.Fatalf("HR 短暂不可用时展示应保留上次内存快照并标 degraded=true：err=%v degraded=%v got=%+v", err, degraded2, got2)
	}
	// 但保存必须强校验失败，不得拿旧缓存糊弄过去
	if _, _, err := svc.setExtraAdminIDs(context.Background(), []string{}, contribSuperAdminID); err == nil {
		t.Fatal("HR 不可用时保存必须失败")
	}
}
