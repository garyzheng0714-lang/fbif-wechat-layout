package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/foodtalks"
)

// 每周手改清单（红线 45）：编辑在 FoodTalks 后台改了我们发出去的稿，按类数篇数，3 篇以上才私信列出。

const (
	erNoteTmpl = `<p style="text-align: justify;"><em><span style="font-size: 14px; color: #888888;">%s</span></em></p>`
	erParaTmpl = `<p style="text-align: justify;">%s</p>`
	erImgTmpl  = `<figure class="image"><img style="display: block;" src="https://oss.example.com/wechat-layout/%s" width="600" class="mc-img"><figcaption><p style="text-align: center;"><span style="font-size: 12px; color: #888888;">%s</span></p></figcaption></figure>`
)

// editReportArticle 一篇典型的 FoodTalks 转载稿：开头署名、20 段正文夹两个小标题和一张图、文末转载声明与页脚。
func editReportArticle() string {
	parts := []string{fmt.Sprintf(erNoteTmpl, "作者：余梦莹"), `<p style="text-align: justify;"><br></p>`}
	for i := 1; i <= 20; i++ {
		switch i {
		case 4:
			parts = append(parts, "<h2>由“大而全”到“小而精”</h2>", "<h2>一次纯超市业态的试验</h2>")
		case 8:
			parts = append(parts, "<h2>“酸黄瓜之于Z世代，就像牛油果之于千禧一代。”</h2>")
		case 12:
			parts = append(parts, "<h2>1、先改善第一次吃的体验</h2>")
			parts = append(parts, fmt.Sprintf(erImgTmpl, "91222e0fda98.png", "图片来源：如皋城建论坛公众号"))
		}
		parts = append(parts, fmt.Sprintf(erParaTmpl, fmt.Sprintf("第%d段正文，奥乐齐如皋首店开业，首日销售额冲到146万，这是第%d段的独有内容。", i, i)))
	}
	parts = append(parts,
		fmt.Sprintf(erParaTmpl, "英文来源：Food Processing"),
		`<p style="text-align: justify;"><strong>提示：</strong></p>`,
		fmt.Sprintf(erParaTmpl, "*本文为新零售原创《首日卖146万！奥乐齐在苏中县城卖爆了》，不代表FoodTalks立场，转载请联系出处。"),
		fmt.Sprintf(erParaTmpl, "加入微信群"),
		fmt.Sprintf(erParaTmpl, "关注公众号"),
	)
	return strings.Join(parts, "\n")
}

func mustReplace(t *testing.T, s, old, new string) string {
	t.Helper()
	if !strings.Contains(s, old) {
		t.Fatalf("样稿里没有 %q", old)
	}
	return strings.Replace(s, old, new, 1)
}

type editReportTestEnv struct {
	*publishTestEnv
	sent  []string // 收到私信的 open_id
	posts []map[string]any
	fail  map[string]bool
	now   time.Time
}

// newEditReportTestEnv 上一周（10/5–10/11）发了 4 篇，其中 3 篇编辑改过开头署名；另有本周稿、测试站稿、已下线稿不算。
func newEditReportTestEnv(t *testing.T, receivers ...publishDistributionOwner) *editReportTestEnv {
	t.Helper()
	env := &editReportTestEnv{publishTestEnv: newPublishTestEnv(t), fail: map[string]bool{}}
	env.pipeline.editReports = newPublishEditReportStore(filepath.Join(t.TempDir(), "publish-edit-report.json"))
	t.Setenv(publishNotificationAppsEnv, `[{"id":"review-app","name":"审核应用","app_id":"cli_review","app_secret":"secret-review"}]`)
	env.pipeline.deliverySettings = newPublishDeliverySettingsStore(filepath.Join(t.TempDir(), "delivery.json"))
	setEditReportReceivers(t, env, receivers...)
	env.now = time.Date(2026, 10, 12, 10, 1, 0, 0, beijing.Zone)
	env.pipeline.now = func() time.Time { return env.now }
	env.pipeline.editReportSender = func(ctx context.Context, openID string, post map[string]any) (string, error) {
		if env.fail[openID] {
			return "", errors.New("飞书发消息失败 code=230013")
		}
		env.sent = append(env.sent, openID)
		env.posts = append(env.posts, post)
		return "om_" + openID, nil
	}
	ours := editReportArticle()
	edited := mustReplace(t, ours, "作者：余梦莹", "本文为投资界原创，作者：余梦莹，转载请联系出处。")
	seed := func(key string, publishedAt time.Time, target string, newsID int64, live string, status int) {
		job, _, err := env.store.createSeeded("site:edit-report:"+key, "https://mp.weixin.qq.com/s/"+key, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := env.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStagePublished
			j.Title = "稿件" + key
			j.ContentHTML = ours
			j.FoodTalksNewsID = newsID
			j.StagingTarget = target
			j.PublishedAt = publishedAt.UTC().Format(time.RFC3339)
		}); err != nil {
			t.Fatal(err)
		}
		seedLivePublishedNews(t, env.publishTestEnv, foodtalks.NewsDetail{ID: newsID, Title: "稿件" + key, Content: live, PublishStatus: status})
	}
	target := currentFoodTalksTarget()
	week := time.Date(2026, 10, 5, 9, 0, 0, 0, beijing.Zone)
	seed("a", week, target, 70001, edited, foodtalks.PublishStatusPublished)
	seed("b", week.AddDate(0, 0, 2), target, 70002, edited, foodtalks.PublishStatusPublished)
	seed("c", week.AddDate(0, 0, 6).Add(14*time.Hour), target, 70003, edited, foodtalks.PublishStatusPublished) // 周日 23:00
	seed("d", week.AddDate(0, 0, 3), target, 70004, ours, foodtalks.PublishStatusPublished)
	seed("this-week", week.AddDate(0, 0, 7), target, 70005, edited, foodtalks.PublishStatusPublished)
	seed("test-site", week.AddDate(0, 0, 1), "test-site-other", 70006, edited, foodtalks.PublishStatusPublished)
	seed("offline", week.AddDate(0, 0, 1), target, 70007, edited, foodtalks.PublishStatusDraft)
	return env
}

func setEditReportReceivers(t *testing.T, env *editReportTestEnv, receivers ...publishDistributionOwner) {
	t.Helper()
	settings := publishDeliverySettings{AppProfileID: "review-app", ChatIDs: []string{"oc_review"}}
	if len(receivers) > 0 {
		settings.EditReportOwners, settings.EditReportOwnersApp = receivers, "review-app"
	}
	if err := env.pipeline.deliverySettings.write(settings); err != nil {
		t.Fatal(err)
	}
}

func editReportRecord(t *testing.T, env *editReportTestEnv) publishEditReportRecord {
	t.Helper()
	rec, _, err := env.pipeline.editReports.get("2026-10-05")
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

// TestEditReportScheduledOncePerWeek 周一 10 点前不发；之后发一次上周的，再跑不重发；只算上周发到当前环境、仍在线的稿。
func TestEditReportScheduledOncePerWeek(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary", Name: "郑梽煌"})
	env.now = time.Date(2026, 10, 12, 9, 59, 0, 0, beijing.Zone)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if len(env.sent) != 0 {
		t.Fatalf("周一 10 点前不发：%v", env.sent)
	}
	env.now = time.Date(2026, 10, 12, 10, 1, 0, 0, beijing.Zone)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if len(env.sent) != 1 || env.sent[0] != "ou_gary" {
		t.Fatalf("应私信接收人一次：%v", env.sent)
	}
	body, _ := json.Marshal(env.posts[0])
	for _, want := range []string{"10月5日–10月11日", "4 篇里，编辑在后台手改了 3 篇", "1. 开头署名（3 篇）", "「作者：余梦莹」改成「本文为投资界原创"} {
		if !strings.Contains(string(body), want) {
			t.Fatalf("私信缺 %q：%s", want, body)
		}
	}
	rec := editReportRecord(t, env)
	if rec.State != publishEditReportStateSent || rec.Compared != 4 || rec.Edited != 3 || rec.Listed != 1 || rec.MessageIDs["ou_gary"] != "om_ou_gary" {
		t.Fatalf("记录应为已发送：%+v", rec)
	}
	env.now = env.now.Add(3 * time.Hour)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if len(env.sent) != 1 {
		t.Fatalf("同一周不重发：%v", env.sent)
	}
}

// TestEditReportRetriesThenDeadLetters 发送失败下一轮重试，只补发没收到的人；8 次都失败进死信，监控给 warning、不算 P0。
func TestEditReportRetriesThenDeadLetters(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_a"}, publishDistributionOwner{OpenID: "ou_b"})
	env.fail["ou_b"] = true
	env.pipeline.runScheduledPublishEditReport(context.Background())
	rec := editReportRecord(t, env)
	if rec.State != publishEditReportStateFailed || rec.Attempts != 1 || rec.MessageIDs["ou_a"] == "" || !strings.Contains(rec.Error, "230013") {
		t.Fatalf("部分失败应记 failed 并保留已发的：%+v", rec)
	}
	for i := 0; i < publishEditReportMaxAttempts+2; i++ {
		env.now = env.now.Add(30 * time.Minute) // 飞书明确拒收的不受一小时去重期限制，照常试满 8 次
		env.pipeline.runScheduledPublishEditReport(context.Background())
	}
	if len(env.sent) != 1 {
		t.Fatalf("已收到的人不重发：%v", env.sent)
	}
	rec = editReportRecord(t, env)
	if rec.State != publishEditReportStateDeadLetter || rec.Attempts != publishEditReportMaxAttempts {
		t.Fatalf("8 次后进死信：%+v", rec)
	}
	status := publishMonitoringStatus{Ready: true}
	env.pipeline.applyPublishEditReportMonitoring(&status)
	if len(status.Warnings) != 1 || status.Warnings[0] != "edit_report_dead_letter:2026-10-05" || !status.Ready || len(status.AlertIssues) != 0 {
		t.Fatalf("死信只给 warning：%+v", status)
	}
}

// TestEditReportNeedsMessageIDAndDurableRecord 飞书没回消息编号不算送达；记录写不进盘就不发。
func TestEditReportNeedsMessageIDAndDurableRecord(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	env.pipeline.editReportSender = func(context.Context, string, map[string]any) (string, error) { return "", nil }
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, env); rec.State != publishEditReportStateFailed || len(rec.MessageIDs) != 0 || !strings.Contains(rec.Error, "没有返回消息编号") {
		t.Fatalf("空回执应记失败、下一轮再发：%+v", rec)
	}

	blocked := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	blocked.pipeline.editReports = newPublishEditReportStore(filepath.Join(t.TempDir(), "not-a-dir", "x.json"))
	if err := os.WriteFile(filepath.Join(filepath.Dir(filepath.Dir(blocked.pipeline.editReports.Path)), "not-a-dir"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	blocked.pipeline.runScheduledPublishEditReport(context.Background())
	if len(blocked.sent) != 0 {
		t.Fatalf("记不下「这次要发」就不发，免得每轮重发：%v", blocked.sent)
	}
}

// TestEditReportWaitsForReceivers 没设接收人只记不发；当周设了人，下一轮补发。
func TestEditReportWaitsForReceivers(t *testing.T) {
	env := newEditReportTestEnv(t)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, env); rec.State != publishEditReportStateSkipped || rec.Attempts != 0 || len(env.sent) != 0 {
		t.Fatalf("没设接收人应记 skipped：%+v sent=%v", rec, env.sent)
	}
	setEditReportReceivers(t, env, publishDistributionOwner{OpenID: "ou_gary"})
	env.now = env.now.Add(time.Hour)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, env); rec.State != publishEditReportStateSent || len(env.sent) != 1 {
		t.Fatalf("设了人后当周补发：%+v sent=%v", rec, env.sent)
	}
}

// TestEditReportPausedDeploymentDoesNotSend 候选部署暂停态不发。
func TestEditReportPausedDeploymentDoesNotSend(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	t.Setenv(deploymentWritesPausedEnv, "1")
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if len(env.sent) != 0 {
		t.Fatalf("暂停态不发：%v", env.sent)
	}
}

// TestEditReportEndpoint 管理员接口：dry_run 只看不发不记；正式发一次，再发要 force=1；week 必须是周一。
func TestEditReportEndpoint(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	mux := newPublishTestMux(t, env.publishTestEnv)
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?dry_run=1", "", false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("要管理员：%d", rec.Code)
	}
	rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?dry_run=1", "", true)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"week_start":"2026-10-05"`) ||
		!strings.Contains(rec.Body.String(), `"edited":3`) || !strings.Contains(rec.Body.String(), `"recipients":1`) || len(env.sent) != 0 {
		t.Fatalf("dry_run 只返回清单：%d %s sent=%v", rec.Code, rec.Body.String(), env.sent)
	}
	if got := editReportRecord(t, env); got.State != "" {
		t.Fatalf("dry_run 不记：%+v", got)
	}
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?dry_run=1&week=2026-10-06", "", true); rec.Code != http.StatusBadRequest {
		t.Fatalf("week 不是周一应 400：%d", rec.Code)
	}
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2026-10-12", "", true); rec.Code != http.StatusConflict || len(env.sent) != 0 {
		t.Fatalf("没过完的一周只能预览：%d %s", rec.Code, rec.Body.String())
	}
	if got, _, _ := env.pipeline.editReports.get("2026-10-12"); got.State != "" {
		t.Fatalf("没过完的一周不留记录，周一定时照常发：%+v", got)
	}
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2026-10-05", "", true); rec.Code != http.StatusOK || len(env.sent) != 1 {
		t.Fatalf("正式发送：%d %s", rec.Code, rec.Body.String())
	}
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2026-10-05", "", true); rec.Code != http.StatusConflict || len(env.sent) != 1 {
		t.Fatalf("发过再发应 409：%d %s", rec.Code, rec.Body.String())
	}
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2026-10-05&force=1", "", true); rec.Code != http.StatusOK || len(env.sent) != 2 {
		t.Fatalf("force=1 重发：%d %s", rec.Code, rec.Body.String())
	}
}

// TestEditReportOwnersSavedSeparately 周报接收人与分发、校对负责人分开存；换应用清掉。
func TestEditReportOwnersSavedSeparately(t *testing.T) {
	t.Setenv(publishNotificationAppsEnv, `[{"id":"review-app","name":"审核应用","app_id":"cli_review","app_secret":"secret"}]`)
	env := newPublishTestEnv(t)
	setTestProofreadOwners(t, env, publishDistributionOwner{OpenID: "ou_a", Name: "甲"})
	env.pipeline.distributionOwnerLister = func(context.Context, string, string) ([]publishDistributionOwner, error) {
		return []publishDistributionOwner{{OpenID: "ou_a", Name: "甲"}, {OpenID: "ou_b", Name: "乙"}}, nil
	}
	mux := newPublishTestMux(t, env)
	path := "/api/publish/delivery-settings/edit-report-owners"
	if rec := doPublishReq(mux, http.MethodPut, path, `{"open_ids":["ou_b"]}`, false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("需要管理员：%d", rec.Code)
	}
	if rec := doPublishReq(mux, http.MethodPut, path, `{"open_ids":["ou_stranger"]}`, true); rec.Code != http.StatusBadRequest {
		t.Fatalf("不在群里的人不能选：%d", rec.Code)
	}
	rec := doPublishReq(mux, http.MethodPut, path, `{"open_ids":["ou_b"]}`, true)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"edit_report_owners":{"owners":[{"open_id":"ou_b","name":"乙"}],"stale":false}`) {
		t.Fatalf("应保存周报接收人：%d %s", rec.Code, rec.Body.String())
	}
	if owners, _ := env.pipeline.publishEditReportRecipients(); len(owners) != 1 || owners[0].OpenID != "ou_b" {
		t.Fatalf("周报发给这位：%+v", owners)
	}
	if owners := env.pipeline.publishProofreadOwners("review-app"); len(owners) != 1 || owners[0].OpenID != "ou_a" {
		t.Fatalf("校对负责人不受影响：%+v", owners)
	}
	rec = doPublishReq(mux, http.MethodGet, "/api/publish/delivery-settings/distribution-owners", "", true)
	if !strings.Contains(rec.Body.String(), `"edit_report":{"owners":[{"open_id":"ou_b","name":"乙"}],"stale":false}`) {
		t.Fatalf("成员目录接口应带上周报接收人：%s", rec.Body.String())
	}
	settings, _ := env.pipeline.deliverySettings.Read()
	kept, err := publishDeliverySelectionFromRequest(publishDeliverySelectionRequest{AppProfileID: "review-app", ChatIDs: []string{"oc_review"}},
		settings, []feishuNotificationApp{{ID: "review-app"}}, []feishuChat{{ChatID: "oc_review"}}, "admin")
	if err != nil || len(kept.EditReportOwners) != 1 {
		t.Fatalf("同应用改群应保留：%+v %v", kept, err)
	}
	moved, err := publishDeliverySelectionFromRequest(publishDeliverySelectionRequest{AppProfileID: "other-app", ChatIDs: []string{"oc_review"}},
		settings, []feishuNotificationApp{{ID: "other-app"}}, []feishuChat{{ChatID: "oc_review"}}, "admin")
	if err != nil || len(moved.EditReportOwners) != 0 {
		t.Fatalf("换应用应清掉：%+v %v", moved, err)
	}
}

// TestFeishuNotifierSendsPostToOpenID 周报用审核应用按 open_id 私信富文本。
func TestFeishuNotifierSendsPostToOpenID(t *testing.T) {
	var gotType, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/open-apis/auth/v3/tenant_access_token/internal":
			fmt.Fprint(w, `{"code":0,"msg":"ok","tenant_access_token":"tok","expire":7200}`)
		case "/open-apis/im/v1/messages":
			gotType = r.URL.Query().Get("receive_id_type")
			body, _ := io.ReadAll(r.Body)
			gotBody = string(body)
			fmt.Fprint(w, `{"code":0,"msg":"ok","data":{"message_id":"om_1"}}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	notifier := newFeishuNotifierForOpenID(feishuNotificationApp{ID: "review-app", AppID: "cli", AppSecret: "secret"}, "ou_gary")
	if notifier == nil || newFeishuNotifierForOpenID(feishuNotificationApp{AppID: "cli", AppSecret: "secret"}, "ou bad") != nil {
		t.Fatal("open_id 不合法时不构造")
	}
	notifier.BaseURL = srv.URL
	uuid := publishEditReportUUID("2026-10-05", 0, "ou_gary")
	id, err := notifier.sendMessageWithUUID(context.Background(), "post", `{"zh_cn":{"title":"t","content":[]}}`, uuid)
	if err != nil || id != "om_1" || gotType != "open_id" || !strings.Contains(gotBody, `"receive_id":"ou_gary"`) ||
		!strings.Contains(gotBody, `"msg_type":"post"`) || !strings.Contains(gotBody, `"uuid":"`+uuid+`"`) {
		t.Fatalf("应按 open_id 发 post 并带去重键：id=%q err=%v type=%q body=%s", id, err, gotType, gotBody)
	}
	if len(uuid) > 50 || uuid == publishEditReportUUID("2026-10-05", 1, "ou_gary") || uuid == publishEditReportUUID("2026-10-05", 0, "ou_other") {
		t.Fatalf("去重键≤50 字符，按周、重发轮次、接收人区分：%q", uuid)
	}
	if _, err := notifier.sendMessageWithID(context.Background(), "text", `{"text":"x"}`); err != nil || strings.Contains(gotBody, `"uuid"`) {
		t.Fatalf("其他通知不带去重键：%v %s", err, gotBody)
	}
}

func TestEditReportLastWeekBoundaries(t *testing.T) {
	for _, tc := range []struct {
		now  time.Time
		want string
	}{
		{time.Date(2026, 10, 12, 0, 0, 0, 0, beijing.Zone), "2026-10-05"},
		{time.Date(2026, 10, 15, 13, 0, 0, 0, beijing.Zone), "2026-10-05"},
		{time.Date(2026, 10, 18, 23, 59, 0, 0, beijing.Zone), "2026-10-05"},
		{time.Date(2026, 10, 11, 16, 30, 0, 0, time.UTC), "2026-10-05"}, // 北京时间周一 00:30
	} {
		start, end := publishEditReportLastWeek(tc.now)
		if got := start.Format("2006-01-02"); got != tc.want || end.Sub(start) != 7*24*time.Hour {
			t.Fatalf("%s 的上一整周应从 %s 起，实际 %s–%s", tc.now, tc.want, got, end)
		}
	}
}

// TestEditReportStoreKeepsTwoYears 记录只留最近 104 周；换了审核应用后旧 open_id 作废，不拿新应用去发。
func TestEditReportStoreKeepsTwoYears(t *testing.T) {
	store := newPublishEditReportStore(filepath.Join(t.TempDir(), "edit-report.json"))
	start := time.Date(2024, 1, 1, 0, 0, 0, 0, beijing.Zone)
	for i := 0; i < publishEditReportKeepRecords+3; i++ {
		week := start.AddDate(0, 0, 7*i).Format("2006-01-02")
		if err := store.put(publishEditReportRecord{Week: week, State: publishEditReportStateSent}); err != nil {
			t.Fatal(err)
		}
	}
	records, err := store.list()
	if err != nil {
		t.Fatal(err)
	}
	newest := start.AddDate(0, 0, 7*(publishEditReportKeepRecords+2)).Format("2006-01-02")
	if len(records) != publishEditReportKeepRecords || records[0].Week != newest {
		t.Fatalf("留最近 104 周、按周倒序：%d %+v", len(records), records[0])
	}
	if old, _, _ := store.get(start.Format("2006-01-02")); old.State != "" {
		t.Fatalf("超过 104 周的旧记录应清掉：%+v", old)
	}
	if kept, _, _ := store.get(start.AddDate(0, 0, 7*3).Format("2006-01-02")); kept.State != publishEditReportStateSent {
		t.Fatalf("第 104 周以内的应保留：%+v", kept)
	}
	if err := store.put(publishEditReportRecord{Week: "2023-01-02", State: publishEditReportStateSending}); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := store.get("2023-01-02"); got.State != publishEditReportStateSending {
		t.Fatalf("这次写的这条不能被裁掉，否则回执会丢：%+v", got)
	}

	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	t.Setenv(publishNotificationAppsEnv, `[{"id":"review-app","name":"审核应用","app_id":"cli_review","app_secret":"s"},{"id":"other-app","name":"新应用","app_id":"cli_other","app_secret":"s"}]`)
	settings, err := env.pipeline.deliverySettings.Read()
	if err != nil {
		t.Fatal(err)
	}
	settings.AppProfileID = "other-app"
	if err := env.pipeline.deliverySettings.write(settings); err != nil {
		t.Fatal(err)
	}
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, env); rec.State != publishEditReportStateSkipped || len(env.sent) != 0 {
		t.Fatalf("接收人是旧应用选的，换应用后要重选，不发：%+v sent=%v", rec, env.sent)
	}
}

// TestEditReportUnconfirmedSendStopsAfterDedupWindow 发出去没拿到结果：去重期内带同一个 uuid 重发，过了就记死信、不再盲发。
func TestEditReportUnconfirmedSendStopsAfterDedupWindow(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary", Name: "郑梽煌"})
	calls := 0
	env.pipeline.editReportSender = func(context.Context, string, map[string]any) (string, error) {
		calls++
		return "", &feishu.UncertainError{Err: errors.New("飞书接口不可达: timeout")}
	}
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, env); rec.State != publishEditReportStateFailed || rec.Unconfirmed["ou_gary"] == "" || calls != 1 {
		t.Fatalf("没拿到结果先记下时间，下一轮再试：%+v calls=%d", rec, calls)
	}
	env.now = env.now.Add(30 * time.Minute)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if calls != 2 {
		t.Fatalf("30 分钟后还在飞书去重期内，可以带同一个 uuid 重发：calls=%d", calls)
	}
	env.now = env.now.Add(30 * time.Minute)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	rec := editReportRecord(t, env)
	if calls != 2 || rec.State != publishEditReportStateDeadLetter || !strings.Contains(rec.Error, "郑梽煌") || !strings.Contains(rec.Error, "去重期") {
		t.Fatalf("过了去重期不再盲发，记死信等人确认：%+v calls=%d", rec, calls)
	}
	status := publishMonitoringStatus{Ready: true}
	env.pipeline.applyPublishEditReportMonitoring(&status)
	if len(status.Warnings) != 1 || !status.Ready {
		t.Fatalf("进监控 warning：%+v", status)
	}

	mux := newPublishTestMux(t, env.publishTestEnv)
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2026-10-05", "", true); rec.Code != http.StatusConflict || calls != 2 {
		t.Fatalf("不带 force 不重发：%d %s", rec.Code, rec.Body.String())
	}
	env.pipeline.editReportSender = func(_ context.Context, openID string, _ map[string]any) (string, error) {
		env.sent = append(env.sent, openID)
		return "om_" + openID, nil
	}
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2026-10-05&force=1", "", true); rec.Code != http.StatusOK || len(env.sent) != 1 {
		t.Fatalf("确认没收到后 force 重发：%d %s", rec.Code, rec.Body.String())
	}
	if got := editReportRecord(t, env); got.Generation != 1 || got.State != publishEditReportStateSent || len(got.Unconfirmed) != 0 {
		t.Fatalf("force 换新一轮去重键：%+v", got)
	}
}

// TestEditReportRecoversInterruptedSend 发到一半进程退出：没拿到回执的人过了去重期不再发；试满 8 次的直接收尾。
func TestEditReportRecoversInterruptedSend(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	started := env.now.UTC().Format(time.RFC3339)
	if err := env.pipeline.editReports.put(publishEditReportRecord{
		Week: "2026-10-05", State: publishEditReportStateSending, Attempts: 1, Unconfirmed: map[string]string{"ou_gary": started},
	}); err != nil {
		t.Fatal(err)
	}
	env.now = env.now.Add(75 * time.Minute)
	env.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, env); len(env.sent) != 0 || rec.State != publishEditReportStateDeadLetter {
		t.Fatalf("进程中断后超过去重期不能盲发：%+v sent=%v", rec, env.sent)
	}

	capped := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	if err := capped.pipeline.editReports.put(publishEditReportRecord{
		Week: "2026-10-05", State: publishEditReportStateSending, Attempts: publishEditReportMaxAttempts, Error: "上次失败",
	}); err != nil {
		t.Fatal(err)
	}
	capped.pipeline.runScheduledPublishEditReport(context.Background())
	if rec := editReportRecord(t, capped); len(capped.sent) != 0 || rec.State != publishEditReportStateDeadLetter || rec.Attempts != publishEditReportMaxAttempts {
		t.Fatalf("第 8 次中断后不能再试第 9 次：%+v sent=%v", rec, capped.sent)
	}
	done := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	for _, rec := range []publishEditReportRecord{
		{Week: "2026-10-05", State: publishEditReportStateSending, Attempts: publishEditReportMaxAttempts, MessageIDs: map[string]string{"ou_gary": "om_1"}},
		{Week: "2026-09-28", State: publishEditReportStateSending, Attempts: 1, MessageIDs: map[string]string{"ou_gary": "om_0"}},
	} {
		if err := done.pipeline.editReports.put(rec); err != nil {
			t.Fatal(err)
		}
	}
	done.pipeline.runScheduledPublishEditReport(context.Background())
	last, _, _ := done.pipeline.editReports.get("2026-09-28")
	if rec := editReportRecord(t, done); len(done.sent) != 0 || rec.State != publishEditReportStateSent || last.State != publishEditReportStateSent {
		t.Fatalf("回执齐全只差写「已发」就中断的，补记已发、不误报死信：%+v %+v sent=%v", rec, last, done.sent)
	}
	status := publishMonitoringStatus{Ready: true}
	done.pipeline.applyPublishEditReportMonitoring(&status)
	if len(status.Warnings) != 0 {
		t.Fatalf("不该有死信 warning：%+v", status)
	}
}

// TestEditReportRetiresLeftoverWeeks 换周后上一周还没发成的收尾成死信、报 7 天；更早两年的周不能发。
func TestEditReportRetiresLeftoverWeeks(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	if err := env.pipeline.editReports.put(publishEditReportRecord{Week: "2026-09-28", State: publishEditReportStateFailed, Attempts: 1, Error: "飞书发消息失败 code=230013"}); err != nil {
		t.Fatal(err)
	}
	env.pipeline.runScheduledPublishEditReport(context.Background())
	old, _, _ := env.pipeline.editReports.get("2026-09-28")
	if old.State != publishEditReportStateDeadLetter || !strings.Contains(old.Error, "换周时还没发出去") || old.Attempts != 1 {
		t.Fatalf("上一周遗留的失败应收尾：%+v", old)
	}
	if rec := editReportRecord(t, env); rec.State != publishEditReportStateSent || len(env.sent) != 1 {
		t.Fatalf("不挡新一周：%+v", rec)
	}
	status := publishMonitoringStatus{Ready: true}
	env.pipeline.applyPublishEditReportMonitoring(&status)
	if len(status.Warnings) != 1 || status.Warnings[0] != "edit_report_dead_letter:2026-09-28" {
		t.Fatalf("遗留的死信也要报：%+v", status)
	}
	env.now = env.now.Add(8 * 24 * time.Hour)
	status = publishMonitoringStatus{Ready: true}
	env.pipeline.applyPublishEditReportMonitoring(&status)
	if len(status.Warnings) != 0 {
		t.Fatalf("死信只报 7 天：%+v", status)
	}

	mux := newPublishTestMux(t, env.publishTestEnv)
	if rec := doPublishReq(mux, http.MethodPost, "/api/publish/edit-report?week=2024-09-30", "", true); rec.Code != http.StatusBadRequest {
		t.Fatalf("两年前的周不发：%d %s", rec.Code, rec.Body.String())
	}
}

// TestEditReportSkipsEditsCurrentRulesAlreadyMake 用现在的规则重排后已和编辑终稿一样的那类手改不再列：
// 10/12 那周的开头署名 3 篇是 10/14 改规则前发的，重排就是编辑改的样子，不该再报。
// 重排失败、没存原文块、重排整篇对不上时照列；重排只算不写，不动任务。
func TestEditReportSkipsEditsCurrentRulesAlreadyMake(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "ou_gary"})
	ours := editReportArticle()
	fixedByline := mustReplace(t, ours, "作者：余梦莹", "本文为投资界原创，作者：余梦莹，转载请联系出处。")
	// 图片在原文块里是公众号地址，重排后要按发布时的转存表换回 OSS 地址才对得上。
	fromWechat := strings.ReplaceAll(fixedByline, "https://oss.example.com/wechat-layout/91222e0fda98.png", "https://mmbiz.qpic.cn/mmbiz_png/abc/640")
	renders := map[string]string{
		"a": fromWechat,
		"b": fixedByline,
		"c": "<p>渲染出来整篇对不上</p>",
	}
	var rendered []string
	env.pipeline.render = func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
		key := strings.TrimPrefix(blocksJSON, `"`)
		key = strings.TrimSuffix(key, `"`)
		rendered = append(rendered, key)
		if html, ok := renders[key]; ok {
			return publishRenderResult{HTML: html}, nil
		}
		return publishRenderResult{}, errors.New("render-service 不可达")
	}
	jobs, err := env.store.All()
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range jobs {
		key := strings.TrimPrefix(job.SourceKey, "site:edit-report:")
		if _, err := env.store.Update(job.ID, func(j *publishJob) {
			j.BlocksJSON = `"` + key + `"`
			if key == "a" {
				j.ImageMap = `{"https://mmbiz.qpic.cn/mmbiz_png/abc/640":"https://oss.example.com/wechat-layout/91222e0fda98.png"}`
			}
		}); err != nil {
			t.Fatal(err)
		}
	}
	start, end := publishEditReportWeekFromParamMust(t, "2026-10-05")
	report, err := env.pipeline.buildPublishEditReport(context.Background(), start, end)
	if err != nil {
		t.Fatal(err)
	}
	// a、b 重排后开头署名已是编辑改的样子；c 重排整篇对不上，照列；d 没手改不重排。
	if len(rendered) != 3 {
		t.Fatalf("只重排有手改的 3 篇：%v", rendered)
	}
	if report.Edited != 3 || len(report.Listed) != 0 {
		t.Fatalf("3 篇都手改过，但只剩 1 篇规则还排不出来，不该列：%+v", report)
	}
	if len(report.Fixed) != 1 || report.Fixed[0].Key != editReportByline || report.Fixed[0].Articles != 2 {
		t.Fatalf("开头署名 2 篇算规则已改好：%+v", report.Fixed)
	}
	byKey := map[string]publishEditReportArticle{}
	for _, a := range report.Articles {
		byKey[strings.TrimPrefix(a.Title, "稿件")] = a
	}
	if a := byKey["a"]; len(a.Changes) != 0 || len(a.Fixed) != 1 {
		t.Fatalf("a 的署名手改现在自动就有：%+v", a)
	}
	if c := byKey["c"]; len(c.Changes) != 1 || c.Changes[0].Category != editReportByline || len(c.Fixed) != 0 {
		t.Fatalf("重排整篇对不上不算改好，照列：%+v", c)
	}
	body, _ := json.Marshal(buildPublishEditReportPost(report))
	if !strings.Contains(string(body), "另有开头署名（2 篇）的手改，用现在的规则重排已经和编辑改的一样") ||
		strings.Contains(string(body), "1. 开头署名") {
		t.Fatalf("私信只提一句规则已改好：%s", body)
	}

	// 重排失败或没存原文块：照列，写明没核对的原因。
	renders = map[string]string{}
	report, err = env.pipeline.buildPublishEditReport(context.Background(), start, end)
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Listed) != 1 || report.Listed[0].Articles != 3 || len(report.Fixed) != 0 {
		t.Fatalf("重排失败照列：%+v", report)
	}
	if !strings.Contains(report.Articles[0].Recheck, "重排失败") {
		t.Fatalf("要写明没核对的原因：%+v", report.Articles[0])
	}
	for _, job := range jobs {
		got, err := env.store.ByID(job.ID)
		if err != nil || got.ContentHTML != ours {
			t.Fatalf("重排只算不写：#%d %q", job.ID, got.ContentHTML)
		}
	}
}

func publishEditReportWeekFromParamMust(t *testing.T, week string) (time.Time, time.Time) {
	t.Helper()
	start, end, err := publishEditReportWeekFromParam(week)
	if err != nil {
		t.Fatal(err)
	}
	return start, end
}
