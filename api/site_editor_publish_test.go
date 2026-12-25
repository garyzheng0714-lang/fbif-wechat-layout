package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func newSiteEditorAuthFixture(t *testing.T) (*authService, *authUserStore) {
	t.Helper()
	store := newAuthUserStore(filepath.Join(t.TempDir(), "auth-users.json"))
	now := time.Now().UTC()
	users := []authUser{
		{
			ID: "feishu:fbif:ou_admin", Name: "管理员甲", AvatarURL: "https://img.example.com/admin.png",
			AuthMode: authModeFeishu, Role: authRoleAdmin, Status: authUserActive,
			FeishuOpenID: "ou_admin_001", FeishuUnionID: "on_admin_001", CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "feishu:fbif:ou_reviewer", Name: "审稿编辑乙", AvatarURL: "https://img.example.com/reviewer.png",
			AuthMode: authModeFeishu, Role: authRoleUser, Status: authUserActive,
			FeishuOpenID: "ou_reviewer_002", FeishuUnionID: "on_reviewer_002", CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "feishu:fbif:ou_pub_editor", Name: "发稿编辑丙", AvatarURL: "https://img.example.com/editor.png",
			AuthMode: authModeFeishu, Role: authRoleUser, Status: authUserActive,
			FeishuOpenID: "ou_editor_003", FeishuUnionID: "on_editor_003", CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "feishu:fbif:ou_ordinary", Name: "普通同事丁", AvatarURL: "https://img.example.com/ordinary.png",
			AuthMode: authModeFeishu, Role: authRoleUser, Status: authUserActive,
			FeishuOpenID: "ou_ordinary_004", FeishuUnionID: "on_ordinary_004", CreatedAt: now, UpdatedAt: now,
		},
		{
			ID: "pwd:parttime_005", Name: "兼职编辑戊",
			AuthMode: authModePassword, Role: authRoleAdmin, Status: authUserActive,
			CreatedAt: now, UpdatedAt: now,
		},
	}
	for _, u := range users {
		if err := store.Upsert(u); err != nil {
			t.Fatalf("seed user %s: %v", u.ID, err)
		}
	}
	auth, err := newAuthService(authConfig{}, store, nil)
	if err != nil {
		t.Fatalf("newAuthService: %v", err)
	}
	return auth, store
}

func doSiteEditorReq(t *testing.T, mux http.Handler, method, path, userID string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if userID != "" {
		req = req.WithContext(withLayoutUser(req.Context(), userID))
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func TestFoodTalksPublishCapabilityFailClosed(t *testing.T) {
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer_002")
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")

	auth, store := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	cases := []struct {
		userID string
		want   bool
		status int
	}{
		{"", false, http.StatusUnauthorized},
		{"feishu:fbif:ou_admin", true, http.StatusOK},
		// 仅在审核机器人应用白名单（FEISHU_REVIEWER_OPEN_IDS）内不得跨应用授予编辑器发稿权限。
		{"feishu:fbif:ou_reviewer", false, http.StatusForbidden},
		{"feishu:fbif:ou_pub_editor", true, http.StatusOK},
		{"feishu:fbif:ou_ordinary", false, http.StatusForbidden},
		// 兼职/账号密码登录即便是 admin 也绝不允许发官网。
		{"pwd:parttime_005", false, http.StatusForbidden},
	}
	for _, tc := range cases {
		if tc.userID != "" {
			u, ok, err := store.Get(tc.userID)
			if err != nil || !ok {
				t.Fatalf("missing user %s", tc.userID)
			}
			pub := auth.publicAuthUser(u)
			if pub.Capabilities.FoodTalksPublish != tc.want {
				t.Errorf("user %s Capabilities.FoodTalksPublish = %v, want %v", tc.userID, pub.Capabilities.FoodTalksPublish, tc.want)
			}
		}
		rec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/publish/meta", tc.userID, nil)
		if rec.Code != tc.status {
			t.Errorf("user %s GET /api/foodtalks/publish/meta status = %d, want %d (body=%s)", tc.userID, rec.Code, tc.status, rec.Body.String())
		}
	}
}

func TestSiteEditorPrecheckHonorsRemovedTags(t *testing.T) {
	env := opsReprintEnv(t, riskcheck.LevelPass)
	job := opsSubmitReprint(t, env)
	_, err := env.store.Update(job.ID, func(j *publishJob) { j.Tags = []string{"饮品"} })
	if err != nil {
		t.Fatal(err)
	}
	env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path != "/basic/tag/page" {
			return false
		}
		_, _ = io.WriteString(w, `{"code":0,"data":{"records":[{"id":12,"name":"饮品","tagTypeId":6}]}}`)
		return true
	}
	for _, tc := range []struct{ tags, want []string }{
		{nil, []string{"饮品"}},
		{[]string{}, []string{}},
	} {
		pre, status, err := env.pipeline.precheckReprintEditor(t.Context(), job.ID, siteEditorDraftPayload{Tags: tc.tags}, authUser{Name: "测试编辑"})
		if err != nil || status != http.StatusOK || !slices.Equal(pre.ResolvedTags, tc.want) {
			t.Fatalf("提交标签 %#v，期望 %#v，实际 %#v（%d %v）", tc.tags, tc.want, pre.ResolvedTags, status, err)
		}
	}
}

func TestSiteEditorReprintEditLockPublishAndWebhook(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_reviewer_002")
	t.Setenv(publishSyncServiceTokenEnv, "sync-secret-reprint-test")

	var statusHooks []struct {
		id   string
		body []byte
	}
	feedSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		statusHooks = append(statusHooks, struct {
			id   string
			body []byte
		}{id: r.Header.Get("webhook-id"), body: body})
		w.WriteHeader(http.StatusNoContent)
	}))
	defer feedSrv.Close()
	t.Setenv("FOODTALKS_FEED_BASE_URL", feedSrv.URL)

	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	env.ft.forbidPublish = false
	connectSiteCatalog(env.pipeline)
	newPublishStatusCallbacks(env.store)
	env.pipeline.assessRisk = func(ctx context.Context, job publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Level: riskcheck.LevelPass, Headline: "复核通过"}, nil
	}
	env.pipeline.proofreadVerify = func(ctx context.Context, job publishJob, body string, cands []riskcheck.Item) (string, error) {
		return `{"findings":[]}`, nil
	}

	const coverOSS = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/cover1.png"
	const coverOSS2 = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/cover2.png"
	const bodyImg = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/body1.png"
	initHTML := `<p>原正文含有 107CFU/g 错字段落。</p><figure class="image"><img src="` + bodyImg + `"></figure><p>多余推广段落。</p>`
	job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint_edit_1", "https://mp.weixin.qq.com/s/reprint_edit_1", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "原标题"
		j.Summary = "原摘要"
		j.CoverURL = coverOSS
		j.SourceName = "食业家"
		j.Tags = []string{"饮品"}
		j.ContentHTML = initHTML
		j.ContentVersion = 1
		j.ContentFrozenVersion = 1
		j.ContentHash = publishRenderOutputHash(initHTML)
		j.RiskLevel = riskcheck.LevelWarning
		j.RiskHeadline = "有 1 处错字建议核对"
		j.ProofreadReminder = publishProofreadReminder{
			Findings: []publishProofreadFinding{{Wrong: "107CFU/g", Correct: "10⁷CFU/g", Evidence: "原正文含有 107CFU/g 错字段落。"}},
		}
		j.ReprintNews = &foodtalks.News{
			Title:             "原标题",
			Summary:           "原摘要",
			CoverImg:          coverOSS,
			SourceName:        "食业家",
			SourceType:        1,
			PrimaryCategoryID: 53,
			CategoryIDs:       []int64{53},
			NewsTags:          []foodtalks.NewsTag{{TagID: 1, TagName: "饮品"}},
			Content:           initHTML,
			PublishTime:       "2026-12-21 10:00:00",
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.registerStatusCallback(job.ID, feedSrv.URL+"/api/internal/layout-status"); err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	// 1. 载入待审自动转载
	rec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10), "feishu:fbif:ou_reviewer", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET reprint status=%d body=%s", rec.Code, rec.Body.String())
	}
	var loaded reprintEditorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &loaded); err != nil {
		t.Fatal(err)
	}
	if !loaded.CanEdit || !loaded.CanPublish || len(loaded.ArticleCheck.Fixes) != 1 || loaded.ReviewVersion == "" {
		t.Fatalf("unexpected loaded reprint: %+v", loaded)
	}

	// 2. 错误 review_version 保存 → 409 并发锁拒绝
	staleRec := doSiteEditorReq(t, mux, http.MethodPut, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10), "feishu:fbif:ou_reviewer", siteEditorDraftPayload{
		ReviewVersion: "wrong-version",
		Title:         "新标题",
		Summary:       "原摘要",
		CoverURL:      coverOSS2,
		SourceName:    "食业家",
		SourceType:    1,
		CategoryKey:   "53",
		ContentHTML:   "<p>改后正文</p>",
	})
	if staleRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 on stale review_version, got %d (%s)", staleRec.Code, staleRec.Body.String())
	}

	// 3. 正确 review_version 保存（修改标题、封面、删块、改正错字）
	editedHTML := `<p>原正文含有 10<sup>7</sup>CFU/g 错字段落。</p>`
	saveRec := doSiteEditorReq(t, mux, http.MethodPut, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10), "feishu:fbif:ou_reviewer", siteEditorDraftPayload{
		ReviewVersion:    loaded.ReviewVersion,
		Title:            "修改后标题",
		Summary:          "原摘要",
		CoverURL:         coverOSS2,
		Tags:             []string{"饮品"},
		SourceName:       "食业家",
		SourceType:       1,
		CategoryKey:      "53",
		ContentHTML:      editedHTML,
		ProofreadApplied: 1,
		BlocksRemoved:    2,
	})
	if saveRec.Code != http.StatusOK {
		t.Fatalf("PUT reprint status=%d body=%s", saveRec.Code, saveRec.Body.String())
	}
	var saved reprintEditorResponse
	if err := json.Unmarshal(saveRec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.ReviewVersion == loaded.ReviewVersion {
		t.Fatal("expected review_version to rotate after edit (invalidating stale Feishu cards)")
	}
	if saved.EditedBy != "ou_reviewer_002" {
		t.Fatalf("edited_by=%q, want ou_reviewer_002", saved.EditedBy)
	}
	for _, wantField := range []string{"title", "cover", "body_text", "body_media"} {
		if !slices.Contains(saved.EditFields, wantField) {
			t.Errorf("edit_fields=%v missing %q", saved.EditFields, wantField)
		}
	}
	if saved.EditSummary == nil || saved.EditSummary.ProofreadApplied != 1 || saved.EditSummary.BlocksRemoved != 2 {
		t.Fatalf("unexpected edit_summary: %+v", saved.EditSummary)
	}

	// 4. 未勾选 confirmed 拒绝发布
	noConfirm := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/publish", "feishu:fbif:ou_reviewer", siteEditorDraftPayload{
		ReviewVersion: saved.ReviewVersion,
		Confirmed:     false,
	})
	if noConfirm.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without confirmed=true, got %d", noConfirm.Code)
	}

	// 5. 确认发布 → 建隐藏稿 + 翻公开 + 后台记审核人真名 + 推 publish.job.status 带改稿统计
	pubRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/publish", "feishu:fbif:ou_reviewer", siteEditorDraftPayload{
		ReviewVersion: saved.ReviewVersion,
		Confirmed:     true,
	})
	if pubRec.Code != http.StatusOK {
		t.Fatalf("POST reprint publish status=%d body=%s", pubRec.Code, pubRec.Body.String())
	}
	var published reprintEditorResponse
	if err := json.Unmarshal(pubRec.Body.Bytes(), &published); err != nil {
		t.Fatal(err)
	}
	if published.Stage != publishStagePublished || published.FoodTalksNewsID <= 0 || published.ArticleURL == "" || !published.CanUnpublish {
		t.Fatalf("unexpected published response: %+v", published)
	}
	if audit, err := env.store.ByID(job.ID); err != nil || audit.ReviewedByName != "审稿编辑乙" || audit.ReviewedBy != "ou_reviewer_002" {
		t.Fatal("转载未记录实名审核人")
	}
	assertReviewerPrivate(t, env.ft, "审稿编辑乙")
	audit := mustJob(t, env, job.ID)
	wantTime := foodtalks.PublishTime(audit.ReviewedAt, time.Time{})
	if got := env.ft.lastPut.PublishTime; got != wantTime || !validPersistedPublishApproval(audit) || publishReviewCardVersion(audit) != saved.ReviewVersion {
		t.Fatalf("转载不能沿用建单时间或改变已审内容：写入 %q，确认发布 %q", got, wantTime)
	}
	for _, stage := range []string{publishStageUnpublishing, publishStageRepublishing} {
		audit.Stage = stage
		status := foodtalks.PublishStatusPublished
		if stage == publishStageUnpublishing {
			status = foodtalks.PublishStatusOffline
		}
		again, err := env.pipeline.buildSiteNews(t.Context(), audit, status)
		if err != nil || again.PublishTime != wantTime {
			t.Fatalf("状态改变不应重排发布日期：%s %q %v", stage, again.PublishTime, err)
		}
	}
	// 旧已发稿没有新记录，改变上下线状态不能给它换发布日期。
	audit.ReprintSitePublishTime = ""
	legacy, err := env.pipeline.buildSiteNews(t.Context(), audit, foodtalks.PublishStatusPublished)
	if err != nil || legacy.PublishTime != "2026-12-21 10:00:00" {
		t.Fatalf("旧稿发布时间变动：%q %v", legacy.PublishTime, err)
	}
	if !strings.Contains(env.ft.lastPut.Content, "<sup>7</sup>") {
		t.Fatalf("published news lost <sup> tag: %s", env.ft.lastPut.Content)
	}

	// 排空状态回执并验证 data.job 带 edited_by / edit_fields / edit_summary
	env.store.Callbacks.Drain(context.Background())
	if len(statusHooks) == 0 {
		t.Fatal("expected publish.job.status webhook")
	}
	lastHook := statusHooks[len(statusHooks)-1].body
	var hookPayload struct {
		Type string `json:"type"`
		Data struct {
			Job struct {
				Stage       string              `json:"stage"`
				EditedBy    string              `json:"edited_by"`
				EditFields  []string            `json:"edit_fields"`
				EditSummary *publishEditSummary `json:"edit_summary"`
			} `json:"job"`
		} `json:"data"`
	}
	if err := json.Unmarshal(lastHook, &hookPayload); err != nil {
		t.Fatal(err)
	}
	if hookPayload.Type != "publish.job.status" || hookPayload.Data.Job.Stage != "published" ||
		hookPayload.Data.Job.EditedBy != "ou_reviewer_002" || !slices.Contains(hookPayload.Data.Job.EditFields, "title") ||
		hookPayload.Data.Job.EditSummary == nil || hookPayload.Data.Job.EditSummary.ProofreadApplied != 1 {
		t.Fatalf("unexpected status hook payload: %s", string(lastHook))
	}

	// 6. 8 小时内下线
	unpubRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/unpublish", "feishu:fbif:ou_reviewer", map[string]any{
		"lifecycle_version": published.LifecycleVersion,
		"reason":            "fact_error",
	})
	if unpubRec.Code != http.StatusOK {
		t.Fatalf("unpublish status=%d body=%s", unpubRec.Code, unpubRec.Body.String())
	}
	var off reprintEditorResponse
	_ = json.Unmarshal(unpubRec.Body.Bytes(), &off)
	if off.Stage != publishStageOffline {
		t.Fatalf("expected offline after unpublish, got %s", off.Stage)
	}
}

func TestSiteEditorReprintRejectRequiresSpecificNote(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_reviewer_002")
	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)

	job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint_rej_1", "https://mp.weixin.qq.com/s/reprint_rej_1", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "待拒稿件"
		j.RiskLevel = riskcheck.LevelPass
		j.ContentHTML = "<p>正文</p>"
		j.ContentVersion = 1
		j.ContentFrozenVersion = 1
		j.ReprintNews = &foodtalks.News{Title: "待拒稿件", Content: "<p>正文</p>", SourceName: "食业家", SourceType: 1}
	})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	// 敷衍理由被 400 拦下
	badRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/reject", "feishu:fbif:ou_reviewer", map[string]any{
		"review_version": publishReviewCardVersion(job),
		"reason":         "unsuitable",
		"reject_note":    "不合适",
	})
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for generic reject_note, got %d", badRec.Code)
	}

	// 空版本必须拒绝（防绕过并发版本锁）；普通文章 ID 不可经自动转载不发入口驳回
	emptyVerRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/reject", "feishu:fbif:ou_reviewer", map[string]any{
		"review_version": "",
		"reason":         "duplicate",
		"reject_note":    "昨日快讯已完整报道同一新品发布",
	})
	if emptyVerRec.Code != http.StatusConflict {
		t.Fatalf("expected 409 for empty review_version, got %d body=%s", emptyVerRec.Code, emptyVerRec.Body.String())
	}
	normalJob, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/normal-not-reprint", "https://mp.weixin.qq.com/s/normal-not-reprint", func(j *publishJob) {
		j.Stage = publishStageAwaitingReview
		j.Title = "普通待审文章"
		j.FoodTalksNewsID = 7399
	})
	if err != nil {
		t.Fatal(err)
	}
	normalRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(normalJob.ID, 10)+"/reject", "feishu:fbif:ou_reviewer", map[string]any{
		"review_version": publishReviewCardVersion(normalJob),
		"reason":         "other",
		"reject_note":    "尝试跨流程驳回普通文章",
	})
	if normalRec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 when rejecting non-reprint job via reprint endpoint, got %d body=%s", normalRec.Code, normalRec.Body.String())
	}
	if gotNormal, _ := env.store.ByID(normalJob.ID); gotNormal.Stage != publishStageAwaitingReview {
		t.Fatalf("普通待审文章绝不可被转载不发口改动，实际 %s", gotNormal.Stage)
	}

	// 具体理由通过 → rejected，原子写入编辑真名并同步原位更新飞书群卡
	var updatedCards []map[string]any
	env.pipeline.updateCard = func(_ context.Context, _ string, card map[string]any) error {
		updatedCards = append(updatedCards, card)
		return nil
	}
	if _, err := env.store.Update(job.ID, func(j *publishJob) {
		j.ReviewCardMsgID = "om_reprint_reject_card"
	}); err != nil {
		t.Fatal(err)
	}
	job, _ = env.store.ByID(job.ID)
	okRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/reject", "feishu:fbif:ou_reviewer", map[string]any{
		"review_version": publishReviewCardVersion(job),
		"reason":         "duplicate",
		"reject_note":    "昨日快讯已完整报道同一新品发布",
	})
	if okRec.Code != http.StatusOK {
		t.Fatalf("reject status=%d body=%s", okRec.Code, okRec.Body.String())
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageRejected || got.RejectReason != "duplicate" || got.RejectNote != "昨日快讯已完整报道同一新品发布" || got.ReviewedByName != "审稿编辑乙" {
		t.Fatalf("unexpected rejected job: %+v", got)
	}
	if len(updatedCards) == 0 {
		t.Fatal("expected Feishu reprint card to be updated in place on reject")
	}
	cardText := opsCardBodyText(updatedCards[len(updatedCards)-1])
	if !strings.Contains(cardText, "审稿编辑乙选了不发") || !strings.Contains(cardText, "昨日快讯已完整报道同一新品发布") {
		t.Fatalf("updated reject card missing actor real name or note: %s", cardText)
	}
}

func TestSiteEditorManualPublishLinksAndUpdatesAwaitingReprintCard(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")

	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	env.ft.forbidPublish = false
	connectSiteCatalog(env.pipeline)
	env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/news/admin/news/") && r.URL.Path != "/news/admin/news/page" {
			env.ft.mu.Lock()
			put := env.ft.lastPut
			status := foodtalks.PublishStatusDraft
			if len(env.ft.updateStatuses) > 0 {
				status = env.ft.updateStatuses[len(env.ft.updateStatuses)-1]
			}
			env.ft.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0, "msg": "success",
				"data": foodtalks.NewsDetail{ID: 7310, Title: put.Title, Content: put.Content, PublishStatus: status},
			})
			return true
		}
		return false
	}
	env.pipeline.assessRisk = func(ctx context.Context, job publishJob) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Level: riskcheck.LevelPass, Headline: "风险通过"}, nil
	}

	type cardUpdate struct {
		msgID string
		card  map[string]any
	}
	var cardUpdates []cardUpdate
	env.pipeline.updateCard = func(_ context.Context, msgID string, card map[string]any) error {
		cardUpdates = append(cardUpdates, cardUpdate{msgID: msgID, card: card})
		return nil
	}

	const cover = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/link-cover.png"
	// 1. URL 命中关联待审转载单；2. 标题命中关联待审转载单；3. 历史测试站单绝不联动。
	byURL, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/link_reprint_1", "https://mp.weixin.qq.com/s/link_reprint_1", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "原标题（手动发布时改了标题）"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_by_url"
		j.ReprintNews = &foodtalks.News{Title: j.Title, Content: "<p>原正文</p>", SourceName: "食品板", SourceType: 1}
	})
	if err != nil {
		t.Fatal(err)
	}
	byTitle, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/link_reprint_2", "https://mp.weixin.qq.com/s/link_reprint_2", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "伊利、大窑等近二十款礼盒上新"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_by_title"
		j.ReprintNews = &foodtalks.News{Title: j.Title, Content: "<p>原正文</p>", SourceName: "食品板", SourceType: 1}
	})
	if err != nil {
		t.Fatal(err)
	}
	retired, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/link_reprint_retired", "https://mp.weixin.qq.com/s/link_reprint_retired", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteTest
		j.Stage = publishStageAwaitingReview
		j.Title = "伊利、大窑等近二十款礼盒上新"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_retired"
	})
	if err != nil {
		t.Fatal(err)
	}
	expiredReprint, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/link_reprint_expired", "https://mp.weixin.qq.com/s/link_reprint_expired", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "伊利、大窑等近二十款礼盒上新"
		j.SourceName = "食品板"
		j.ReviewCardMsgID = "om_reprint_expired"
		old := time.Now().UTC().Add(-32 * time.Hour).Format(time.RFC3339)
		j.CreatedAt = old
		j.ReviewEnteredAt = old
	})
	if err != nil {
		t.Fatal(err)
	}
	noCardReprint, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/link_reprint_nocard", "https://mp.weixin.qq.com/s/link_reprint_nocard", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "伊利、大窑等近二十款礼盒上新"
		j.SourceName = "食品板"
	})
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	// 另开排版工具粘贴原文链接（带跟踪参数）并微调标题直发 FoodTalks
	pubRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/publish", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "伊利、大窑等近二十款礼盒上新",
		Summary:     "礼盒新品盘点",
		CoverURL:    cover,
		SourceName:  "食品板",
		SourceType:  1,
		SourceURL:   "https://mp.weixin.qq.com/s/link_reprint_1?from=timeline",
		CategoryKey: "53",
		ContentHTML: "<p>礼盒盘点正文。</p>",
		Confirmed:   true,
	})
	if pubRec.Code != http.StatusOK {
		t.Fatalf("manual publish status=%d body=%s", pubRec.Code, pubRec.Body.String())
	}
	var pubResp struct {
		JobID            int64  `json:"job_id"`
		FoodTalksNewsID  int64  `json:"foodtalks_news_id"`
		ArticleURL       string `json:"article_url"`
		LifecycleVersion string `json:"lifecycle_version"`
	}
	_ = json.Unmarshal(pubRec.Body.Bytes(), &pubResp)

	for _, id := range []int64{byURL.ID, byTitle.ID} {
		got, err := env.store.ByID(id)
		if err != nil {
			t.Fatal(err)
		}
		if got.Stage != publishStagePublished || got.FoodTalksNewsID != pubResp.FoodTalksNewsID ||
			got.ArticleURL != pubResp.ArticleURL || got.ReviewedByName != "发稿编辑丙" ||
			publishUnpublishAvailable(got, time.Now().UTC()) {
			t.Fatalf("job #%d not synced cleanly: %+v", id, got)
		}
	}
	retiredAfter, _ := env.store.ByID(retired.ID)
	if retiredAfter.Stage != publishStageAwaitingReview {
		t.Fatalf("历史测试站转载单不应被改动，实际 %s", retiredAfter.Stage)
	}
	for _, skipID := range []int64{expiredReprint.ID, noCardReprint.ID} {
		gotSkip, _ := env.store.ByID(skipID)
		if gotSkip.Stage != publishStageAwaitingReview {
			t.Fatalf("过期或无卡转载单 #%d 不应被手动直发联动改动，实际 %s", skipID, gotSkip.Stage)
		}
	}

	updatedMsgs := map[string]map[string]any{}
	for _, u := range cardUpdates {
		updatedMsgs[u.msgID] = u.card
	}
	for _, msgID := range []string{"om_reprint_by_url", "om_reprint_by_title"} {
		card, ok := updatedMsgs[msgID]
		if !ok {
			t.Fatalf("expected card %s to be updated on manual publish", msgID)
		}
		raw := cardJSON(t, card)
		if !strings.Contains(raw, "转载已发布") || !strings.Contains(raw, "打开官网文章") || !strings.Contains(raw, "发稿编辑丙") {
			t.Fatalf("card %s missing published fields: %s", msgID, raw)
		}
	}
	if _, ok := updatedMsgs["om_reprint_retired"]; ok {
		t.Fatal("retired test-site card must NOT be updated")
	}

	// 手动直发单在 8 小时内下线后，关联的自动转载卡同步更新为已下线
	cardUpdates = nil
	unpubRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/"+strconv.FormatInt(pubResp.JobID, 10)+"/unpublish", "feishu:fbif:ou_pub_editor", map[string]any{
		"lifecycle_version": pubResp.LifecycleVersion,
	})
	if unpubRec.Code != http.StatusOK {
		t.Fatalf("manual unpublish status=%d body=%s", unpubRec.Code, unpubRec.Body.String())
	}
	for _, id := range []int64{byURL.ID, byTitle.ID} {
		got, _ := env.store.ByID(id)
		if got.Stage != publishStageOffline {
			t.Fatalf("job #%d expected offline after manual unpublish, got %s", id, got.Stage)
		}
	}
	offlineMsgs := map[string]map[string]any{}
	for _, u := range cardUpdates {
		offlineMsgs[u.msgID] = u.card
	}
	for _, msgID := range []string{"om_reprint_by_url", "om_reprint_by_title"} {
		card, ok := offlineMsgs[msgID]
		if !ok {
			t.Fatalf("expected card %s to be updated on manual unpublish", msgID)
		}
		raw := cardJSON(t, card)
		if !strings.Contains(raw, "转载已下线") || !strings.Contains(raw, "发稿编辑丙") {
			t.Fatalf("card %s missing offline fields: %s", msgID, raw)
		}
	}
}

func TestSiteEditorManualDirectPublishGatesAndSignedWebhook(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")
	t.Setenv(publishSyncServiceTokenEnv, "manual-webhook-secret")

	type capturedWebhook struct {
		path string
		id   string
		ts   string
		sig  string
		body []byte
	}
	var hooks []capturedWebhook
	feedSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		hooks = append(hooks, capturedWebhook{
			path: r.URL.Path,
			id:   r.Header.Get("webhook-id"),
			ts:   r.Header.Get("webhook-timestamp"),
			sig:  r.Header.Get("webhook-signature"),
			body: b,
		})
		w.WriteHeader(http.StatusNoContent)
	}))
	defer feedSrv.Close()
	t.Setenv("FOODTALKS_FEED_BASE_URL", feedSrv.URL)

	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	env.ft.forbidPublish = false
	connectSiteCatalog(env.pipeline)
	env.pipeline.manualPublishCallbacks = newManualPublishCallbacks(env.store)
	// 模拟 PUT 后 GetNews 读回已发布态（PublishStatus=1）。
	env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/news/admin/news/") && r.URL.Path != "/news/admin/news/page" {
			env.ft.mu.Lock()
			put := env.ft.lastPut
			status := foodtalks.PublishStatusDraft
			if len(env.ft.updateStatuses) > 0 {
				status = env.ft.updateStatuses[len(env.ft.updateStatuses)-1]
			}
			env.ft.mu.Unlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": 0, "msg": "success",
				"data": foodtalks.NewsDetail{ID: 7240, Title: put.Title, Content: put.Content, PublishStatus: status},
			})
			return true
		}
		return false
	}
	env.pipeline.assessRisk = func(ctx context.Context, job publishJob) (riskcheck.Assessment, error) {
		if strings.Contains(job.ContentHTML, "违禁词触发阻断") {
			return riskcheck.Assessment{Level: riskcheck.LevelBlock, Headline: "含违禁词"}, nil
		}
		return riskcheck.Assessment{Level: riskcheck.LevelPass, Headline: "风险通过"}, nil
	}

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	const cover = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/manual-cover.png"

	// 1. Precheck 绝不调用官网写接口
	preRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/precheck", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "人工直发新品报道",
		Summary:     "一句话摘要",
		CoverURL:    cover,
		Tags:        []string{"乳品"},
		SourceName:  "食业家",
		SourceType:  1,
		SourceURL:   "https://mp.weixin.qq.com/s/manual_test_1",
		CategoryKey: "53",
		ContentHTML: "<p>正式正文内容，含 10<sup>7</sup>CFU/g 活菌。</p>",
	})
	if preRec.Code != http.StatusOK {
		t.Fatalf("precheck status=%d body=%s", preRec.Code, preRec.Body.String())
	}
	var pre siteEditorPrecheckResponse
	_ = json.Unmarshal(preRec.Body.Bytes(), &pre)
	if !pre.CanPublish || len(pre.Blockers) != 0 {
		t.Fatalf("expected precheck pass, got %+v", pre)
	}
	if creates, updates := env.ft.counts(); creates != 0 || updates != 0 {
		t.Fatal("precheck must NEVER write to FoodTalks CMS")
	}

	// 2. 阻断级风险 → 422 拒绝，绝不写官网
	blockRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/publish", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "阻断稿",
		CoverURL:    cover,
		SourceName:  "食业家",
		SourceType:  1,
		CategoryKey: "53",
		ContentHTML: "<p>这里出现违禁词触发阻断。</p>",
		Confirmed:   true,
	})
	if blockRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on block risk, got %d (%s)", blockRec.Code, blockRec.Body.String())
	}
	if creates, _ := env.ft.counts(); creates != 0 {
		t.Fatal("block risk must NEVER create CMS draft")
	}

	// 排好后又花了三分钟检查。直发时间取后台通过校对并确认写入的时刻。
	var reviewed atomic.Bool
	confirmedAt := time.Now().UTC().Truncate(time.Second)
	env.pipeline.now = func() time.Time {
		if reviewed.Load() {
			return confirmedAt
		}
		return confirmedAt.Add(-3 * time.Minute)
	}
	assess := env.pipeline.assessRisk
	env.pipeline.assessRisk = func(ctx context.Context, job publishJob) (riskcheck.Assessment, error) {
		risk, err := assess(ctx, job)
		reviewed.Store(true)
		return risk, err
	}

	// 3. 确认直发：外链图与站内模板图(/assets/...) 自动转存 OSS → CreateNews(0) → UpdateNews(1) → GetNews 读回确认 → publish.manual.published 签名回执
	extImg := "https://mmbiz.qpic.cn/sz_mmbiz_png/ext_test/0"
	localAsset := "/assets/fbif/bobo-card.webp"
	pubRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/publish", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "人工直发新品报道",
		Summary:     "一句话摘要",
		CoverURL:    cover,
		Tags:        []string{"乳品"},
		SourceName:  "食业家",
		SourceType:  1,
		SourceURL:   "https://mp.weixin.qq.com/s/manual_test_1",
		CategoryKey: "53",
		ContentHTML: `<p>正式正文内容，含 10<sup>7</sup>CFU/g 活菌。</p><figure class="image"><img src="` + extImg + `"></figure><p><img src="` + localAsset + `"></p>`,
		Confirmed:   true,
	})
	if pubRec.Code != http.StatusOK {
		t.Fatalf("manual publish status=%d body=%s", pubRec.Code, pubRec.Body.String())
	}
	var pubResp struct {
		JobID            int64  `json:"job_id"`
		Stage            string `json:"stage"`
		FoodTalksNewsID  int64  `json:"foodtalks_news_id"`
		ArticleURL       string `json:"article_url"`
		CanUnpublish     bool   `json:"can_unpublish"`
		LifecycleVersion string `json:"lifecycle_version"`
	}
	_ = json.Unmarshal(pubRec.Body.Bytes(), &pubResp)
	if pubResp.Stage != publishStagePublished || pubResp.FoodTalksNewsID <= 0 || !pubResp.CanUnpublish {
		t.Fatalf("unexpected manual publish response: %+v", pubResp)
	}
	if len(env.ft.createStatuses) != 1 || env.ft.createStatuses[0] != foodtalks.PublishStatusDraft {
		t.Fatalf("expected first write to be hidden draft (PublishStatus=0), got %v", env.ft.createStatuses)
	}
	if len(env.ft.updateStatuses) != 1 || env.ft.updateStatuses[0] != foodtalks.PublishStatusPublished {
		t.Fatalf("expected second write to publish (PublishStatus=1), got %v", env.ft.updateStatuses)
	}
	if audit, err := env.store.ByID(pubResp.JobID); err != nil || audit.ReviewedByName != "发稿编辑丙" || audit.ReviewedBy != "ou_editor_003" {
		t.Fatal("直发未记录实名审核人")
	}
	assertReviewerPrivate(t, env.ft, "发稿编辑丙")
	if got, want := env.ft.lastPut.PublishTime, foodtalks.PublishTime("", confirmedAt); got != want {
		t.Fatalf("直发时间不应取校对前：写入 %q，确认发布 %q", got, want)
	}
	if strings.Contains(env.ft.lastPut.Content, `src="`+extImg+`"`) || strings.Contains(env.ft.lastPut.Content, `src="`+localAsset+`"`) {
		t.Fatalf("external or local asset image was not mirrored to OSS: %s", env.ft.lastPut.Content)
	}

	// 排空人工直发回执，校验路径、Standard Webhooks 签名、webhook-id、严格 JSON 字段（无正文 HTML）
	env.pipeline.manualPublishCallbacks.Drain(context.Background())
	if len(hooks) != 1 {
		t.Fatalf("expected 1 manual publish webhook, got %d", len(hooks))
	}
	h := hooks[0]
	wantID := "manual-publish-production-" + strconv.FormatInt(pubResp.FoodTalksNewsID, 10)
	if h.path != "/api/internal/manual-publish" || h.id != wantID {
		t.Fatalf("unexpected webhook path=%q id=%q (want %q)", h.path, h.id, wantID)
	}
	mac := hmac.New(sha256.New, []byte("manual-webhook-secret"))
	mac.Write([]byte(h.id + "." + h.ts + "."))
	mac.Write(h.body)
	wantSig := "v1," + base64.StdEncoding.EncodeToString(mac.Sum(nil))
	if h.sig != wantSig {
		t.Fatalf("signature mismatch: got %q want %q", h.sig, wantSig)
	}
	if strings.Contains(string(h.body), "活菌") || strings.Contains(string(h.body), "<p>") {
		t.Fatalf("manual publish webhook must NOT contain body HTML: %s", string(h.body))
	}
	// 严格 DisallowUnknownFields 解码校验（模拟 FoodTalks-资讯订阅）
	var strict struct {
		Type      string `json:"type"`
		Timestamp string `json:"timestamp"`
		Data      struct {
			FoodTalksSite   string    `json:"foodtalks_site"`
			FoodTalksNewsID int64     `json:"foodtalks_news_id"`
			ArticleURL      string    `json:"article_url"`
			SourceURL       string    `json:"source_url"`
			SourceName      string    `json:"source_name"`
			SourceType      int       `json:"source_type"`
			Title           string    `json:"title"`
			PublishedAt     time.Time `json:"published_at"`
			PublishedBy     string    `json:"published_by"`
			LayoutJobID     int64     `json:"layout_job_id"`
		} `json:"data"`
	}
	dec := json.NewDecoder(bytes.NewReader(h.body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&strict); err != nil {
		t.Fatalf("strict decode failed: %v (body=%s)", err, string(h.body))
	}
	if strict.Type != "publish.manual.published" || strict.Data.FoodTalksSite != "production" ||
		strict.Data.FoodTalksNewsID != pubResp.FoodTalksNewsID || strict.Data.SourceName != "食业家" ||
		strict.Data.SourceType != 1 || strict.Data.PublishedBy != "ou_editor_003" || strict.Data.LayoutJobID != pubResp.JobID {
		t.Fatalf("unexpected strict webhook data: %+v", strict)
	}

	// 4. 手动直发 8 小时内下线
	unpubRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/"+strconv.FormatInt(pubResp.JobID, 10)+"/unpublish", "feishu:fbif:ou_pub_editor", map[string]any{
		"lifecycle_version": pubResp.LifecycleVersion,
	})
	if unpubRec.Code != http.StatusOK {
		t.Fatalf("manual unpublish status=%d body=%s", unpubRec.Code, unpubRec.Body.String())
	}
	got, _ := env.store.ByID(pubResp.JobID)
	if got.Stage != publishStageOffline {
		t.Fatalf("expected offline, got %s", got.Stage)
	}
}

func TestSiteEditorRejectsUnsafeHTML(t *testing.T) {
	safeHTML := `<p style="text-align: justify;">每克含 10<sup>7</sup> CFU/g 活菌，详情见 <a href="https://www.foodtalks.cn/news/1" target="_blank">官网</a>。</p><figure class="image"><img src="https://static.foodtalks.cn/a.png" width="600" class="mc-img"><figcaption><p>图注</p></figcaption></figure><table><tbody><tr><td><strong>列</strong></td></tr></tbody></table>`
	if err := validateEditorContentHTML(safeHTML); err != nil {
		t.Fatalf("safe CMS HTML was rejected: %v", err)
	}

	unsafeCases := []struct {
		name string
		html string
	}{
		{"script", `<p>ok</p><script>alert(1)</script>`},
		{"iframe", `<iframe src="https://evil.example/x"></iframe>`},
		{"svg", `<svg onload="alert(1)"></svg>`},
		{"onerror", `<img src="https://static.foodtalks.cn/a.png" onerror="alert(1)">`},
		{"javascript_href", `<a href="java&#x09;script:alert(1)">点我</a>`},
		{"svg_data_img", `<img src="data:image/svg+xml;base64,PHN2Zz4=">`},
		{"css_url", `<p style="background:url(https://evil.example/track.png)">正文</p>`},
		{"css_expression", `<p style="width:expression(alert(1))">正文</p>`},
		{"form", `<form action="https://evil.example"><input name="x"></form>`},
	}
	for _, tc := range unsafeCases {
		t.Run(tc.name, func(t *testing.T) {
			if err := validateEditorContentHTML(tc.html); err == nil {
				t.Fatalf("expected unsafe HTML %q to be rejected", tc.html)
			}
		})
	}
}

func TestSiteEditorReprintReturnsBlocksAndProvenanceForAccountSwitch(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_reviewer_002")
	env := newPublishTestEnv(t)
	auth, _ := newSiteEditorAuthFixture(t)
	wechatImg := "https://mmbiz.qpic.cn/mmbiz_png/reprint-demo/640?wx_fmt=png"
	extImg := "https://cdn.other.example.com/photo.jpg"
	ossExtImg := "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/photo.jpg"
	ossWechatImg := "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/reprint-demo.png"

	blocksJSON, _ := json.Marshal([]Block{
		{K: "txt", Runs: []Run{{Type: "txt", Text: "山姆新品麻薯正文。"}}},
		{K: "img", Src: wechatImg, DataW: "1080"},
		{K: "img", Src: extImg, DataW: "800"},
	})
	imgMapJSON, _ := json.Marshal(map[string]string{
		wechatImg: ossWechatImg,
		extImg:    ossExtImg,
	})
	job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint-switch-blocks", "https://mp.weixin.qq.com/s/reprint-switch-blocks", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "山姆爆款麻薯改版"
		j.SourceName = "消费者报道"
		j.Author = "廖玉婷"
		j.Summary = "新品减重提价"
		j.SourceDigest = "微信原摘要"
		j.OriginalSourceURL = "https://mp.weixin.qq.com/s/orig-source"
		j.OriginalSourceTitle = "原稿真标题"
		j.OriginalSourceTitleURL = "https://mp.weixin.qq.com/s/orig-source"
		j.BlocksJSON = string(blocksJSON)
		j.ImageMap = string(imgMapJSON)
		j.ContentHTML = `<p>山姆新品麻薯正文。</p>`
	})
	if err != nil {
		t.Fatal(err)
	}

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	rec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10), "feishu:fbif:ou_reviewer", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET reprint status=%d body=%s", rec.Code, rec.Body.String())
	}
	var got reprintEditorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Blocks) != 3 {
		t.Fatalf("expected 3 blocks, got %d (%+v)", len(got.Blocks), got.Blocks)
	}
	if got.Blocks[1].Src != wechatImg {
		t.Fatalf("expected WeChat image URL preserved for mp switching, got %q", got.Blocks[1].Src)
	}
	if got.Blocks[2].Src != ossExtImg {
		t.Fatalf("expected non-WeChat image URL mapped to OSS, got %q", got.Blocks[2].Src)
	}
	if got.Provenance == nil || got.Provenance.Original || got.Provenance.Source != "消费者报道" {
		t.Fatalf("unexpected provenance: %+v", got.Provenance)
	}
	if got.OriginalSourceURL != "https://mp.weixin.qq.com/s/orig-source" || got.OriginalTitle != "原稿真标题" || got.SourceDigest != "微信原摘要" {
		t.Fatalf("unexpected source metadata: url=%q title=%q digest=%q", got.OriginalSourceURL, got.OriginalTitle, got.SourceDigest)
	}
}

func TestSiteEditorSearchTagsReadOnlyAndFiltered(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")

	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	allTags := []foodtalks.Tag{
		{ID: 101, Name: "新茶饮"},
		{ID: 102, Name: "茶饮"},
		{ID: 103, Name: " 茶 饮 "},        // 规范化重名去重
		{ID: 104, Name: "食品新闻"},         // 栏目名黑名单过滤
		{ID: 105, Name: "FBIF2026参展企业"}, // 活动名黑名单过滤
		{ID: 106, Name: "茶饮包装"},
		{ID: 107, Name: "袋泡茶饮品"},
		{ID: 108, Name: "包装设计"},
	}
	ftStub := &newsTagStub{
		byKeyword: map[string][]foodtalks.Tag{
			"":   allTags,
			"茶饮": allTags,
		},
	}
	env.pipeline.foodTalks = func() (foodTalksAPI, error) { return ftStub, nil }

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	// 无权限用户 fail-closed 拦截
	unauthRec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/publish/tags?q=茶", "", nil)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth status=%d, want 401", unauthRec.Code)
	}
	forbidRec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/publish/tags?q=茶", "feishu:fbif:ou_ordinary", nil)
	if forbidRec.Code != http.StatusForbidden {
		t.Fatalf("ordinary user status=%d, want 403", forbidRec.Code)
	}

	// 有发稿权限用户按关键词查询：精确匹配排最前、前缀次之、包含其后，去重且过滤栏目/活动词
	rec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/publish/tags?q=%E8%8C%B6%E9%A5%AE", "feishu:fbif:ou_pub_editor", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("search tags status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Tags []siteEditorTagOption `json:"tags"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	gotNames := make([]string, 0, len(resp.Tags))
	for _, item := range resp.Tags {
		gotNames = append(gotNames, item.Name)
	}
	wantNames := []string{"茶饮", "茶饮包装", "新茶饮", "袋泡茶饮品"}
	if !slices.Equal(gotNames, wantNames) {
		t.Fatalf("search tags got %v, want %v", gotNames, wantNames)
	}

	// 空关键词返回去重且已过滤黑名单的可用标签（非 null）
	emptyRec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/publish/tags", "feishu:fbif:ou_pub_editor", nil)
	if emptyRec.Code != http.StatusOK {
		t.Fatalf("empty query status=%d body=%s", emptyRec.Code, emptyRec.Body.String())
	}
	var emptyResp struct {
		Tags []siteEditorTagOption `json:"tags"`
	}
	if err := json.Unmarshal(emptyRec.Body.Bytes(), &emptyResp); err != nil {
		t.Fatal(err)
	}
	if len(emptyResp.Tags) != 5 {
		t.Fatalf("empty query got %d tags (%+v), want 5", len(emptyResp.Tags), emptyResp.Tags)
	}
	for _, item := range emptyResp.Tags {
		if item.Name == "食品新闻" || item.Name == "FBIF2026参展企业" {
			t.Fatalf("blocked tag leaked: %+v", item)
		}
	}

	// 未命中关键词返回空数组 []，绝不新建标签
	missRec := doSiteEditorReq(t, mux, http.MethodGet, "/api/foodtalks/publish/tags?q=%E4%B8%8D%E5%AD%98%E5%9C%A8%E7%9A%84%E6%A0%87%E7%AD%BE", "feishu:fbif:ou_pub_editor", nil)
	if missRec.Code != http.StatusOK {
		t.Fatalf("miss query status=%d body=%s", missRec.Code, missRec.Body.String())
	}
	if !strings.Contains(missRec.Body.String(), `"tags":[]`) {
		t.Fatalf("expected empty tags array, got %s", missRec.Body.String())
	}
	if len(ftStub.created) != 0 {
		t.Fatalf("search tags must never create tags, got %v", ftStub.created)
	}
}

func TestSiteEditorPrecheckLockedTagsOnlyForManualMote(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")

	auth, _ := newSiteEditorAuthFixture(t)
	env := newPublishTestEnv(t)
	env.simulateProduction(t)
	ftStub := &newsTagStub{
		byKeyword: map[string][]foodtalks.Tag{
			"Mote莫特": {{ID: 31, Name: "Mote莫特"}},
			"茶饮":     {{ID: 19, Name: "茶饮"}},
			"包装设计":   {{ID: 20, Name: "包装设计"}},
			"咖啡":     {{ID: 22, Name: "咖啡"}},
		},
	}
	env.pipeline.foodTalks = func() (foodTalksAPI, error) { return ftStub, nil }
	env.pipeline.checkReprint = func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
		return reprintPermission{Action: "allow", Reason: "已授权"}, nil
	}

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	// 1. 手动发布且原作者为 Mote莫特：服务端返回 locked_tags=["Mote莫特"]，且占 3 个名额
	recMote := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/precheck", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "Mote 手动原创测试",
		CoverURL:    "https://cdn.example.com/c.jpg",
		Author:      "Mote莫特",
		SourceType:  0,
		CategoryKey: "52,58",
		Tags:        []string{"茶饮", "咖啡", "包装设计"},
		ContentHTML: "<p>正文内容</p>",
	})
	if recMote.Code != http.StatusOK {
		t.Fatalf("manual mote precheck status=%d body=%s", recMote.Code, recMote.Body.String())
	}
	var moteResp siteEditorPrecheckResponse
	if err := json.Unmarshal(recMote.Body.Bytes(), &moteResp); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(moteResp.LockedTags, []string{"Mote莫特"}) {
		t.Fatalf("mote locked_tags = %v, want [Mote莫特]", moteResp.LockedTags)
	}
	if !slices.Equal(moteResp.ResolvedTags, []string{"Mote莫特", "茶饮", "咖啡"}) {
		t.Fatalf("mote resolved_tags = %v, want [Mote莫特 茶饮 咖啡]", moteResp.ResolvedTags)
	}

	// 1b. 手动发布 Mote 稿且未选任何标签（tags=[]）：仍返回 locked_tags=["Mote莫特"] 与 resolved_tags=["Mote莫特"]
	recMoteEmpty := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/precheck", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "Mote 手动原创空标签测试",
		CoverURL:    "https://cdn.example.com/c.jpg",
		Author:      "Mote莫特",
		SourceType:  0,
		CategoryKey: "52,58",
		Tags:        []string{},
		ContentHTML: "<p>正文内容</p>",
	})
	if recMoteEmpty.Code != http.StatusOK {
		t.Fatalf("manual mote empty tags precheck status=%d body=%s", recMoteEmpty.Code, recMoteEmpty.Body.String())
	}
	var moteEmptyResp siteEditorPrecheckResponse
	if err := json.Unmarshal(recMoteEmpty.Body.Bytes(), &moteEmptyResp); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(moteEmptyResp.LockedTags, []string{"Mote莫特"}) {
		t.Fatalf("mote empty locked_tags = %v, want [Mote莫特]", moteEmptyResp.LockedTags)
	}
	if !slices.Equal(moteEmptyResp.ResolvedTags, []string{"Mote莫特"}) {
		t.Fatalf("mote empty resolved_tags = %v, want [Mote莫特]", moteEmptyResp.ResolvedTags)
	}

	// 2. 手动发布普通作者（非 Mote）：无 locked_tags，可全部删除
	recNormal := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/precheck", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "普通手动原创测试",
		CoverURL:    "https://cdn.example.com/c.jpg",
		Author:      "林清",
		SourceType:  0,
		CategoryKey: "52,58",
		Tags:        []string{"茶饮", "咖啡"},
		ContentHTML: "<p>正文内容</p>",
	})
	if recNormal.Code != http.StatusOK {
		t.Fatalf("manual normal precheck status=%d body=%s", recNormal.Code, recNormal.Body.String())
	}
	var normalResp siteEditorPrecheckResponse
	if err := json.Unmarshal(recNormal.Body.Bytes(), &normalResp); err != nil {
		t.Fatal(err)
	}
	if len(normalResp.LockedTags) != 0 {
		t.Fatalf("normal manual locked_tags = %v, want empty", normalResp.LockedTags)
	}
	if !slices.Equal(normalResp.ResolvedTags, []string{"茶饮", "咖啡"}) {
		t.Fatalf("normal resolved_tags = %v, want [茶饮 咖啡]", normalResp.ResolvedTags)
	}

	// 3. 自动转载单（即使 author 是 Mote莫特）：无 locked_tags 例外
	job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/reprint-mote-no-lock", "https://mp.weixin.qq.com/s/reprint-mote-no-lock", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.FoodTalksSite = foodTalksSiteMain
		j.Stage = publishStageAwaitingReview
		j.Title = "自动转载无锁定标签"
		j.Author = "Mote莫特"
		j.SourceName = "测试公众号"
		j.CoverURL = "https://cdn.example.com/c.jpg"
		j.Tags = []string{"茶饮"}
		j.ContentHTML = "<p>正文内容</p>"
		j.RiskLevel = riskcheck.LevelPass
	})
	if err != nil {
		t.Fatal(err)
	}
	recReprint := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/reprints/"+strconv.FormatInt(job.ID, 10)+"/precheck", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       job.Title,
		Author:      "Mote莫特",
		SourceName:  job.SourceName,
		SourceType:  1,
		CoverURL:    job.CoverURL,
		CategoryKey: "53",
		Tags:        []string{"茶饮"},
		ContentHTML: job.ContentHTML,
	})
	if recReprint.Code != http.StatusOK {
		t.Fatalf("reprint precheck status=%d body=%s", recReprint.Code, recReprint.Body.String())
	}
	var reprintResp siteEditorPrecheckResponse
	if err := json.Unmarshal(recReprint.Body.Bytes(), &reprintResp); err != nil {
		t.Fatal(err)
	}
	if len(reprintResp.LockedTags) != 0 {
		t.Fatalf("reprint locked_tags = %v, want empty", reprintResp.LockedTags)
	}
	if !slices.Equal(reprintResp.ResolvedTags, []string{"茶饮"}) {
		t.Fatalf("reprint resolved_tags = %v, want [茶饮]", reprintResp.ResolvedTags)
	}

	// 4. 手动 Mote 稿若标签库里不存在 Mote莫特，也不应锁住不存在的标签
	ftStubNoMote := &newsTagStub{byKeyword: map[string][]foodtalks.Tag{"茶饮": {{ID: 19, Name: "茶饮"}}}}
	env.pipeline.foodTalks = func() (foodTalksAPI, error) { return ftStubNoMote, nil }
	recMissing := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/precheck", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
		Title:       "Mote 标签库缺失测试",
		CoverURL:    "https://cdn.example.com/c.jpg",
		Author:      "Mote莫特",
		SourceType:  0,
		CategoryKey: "52,58",
		Tags:        []string{"茶饮"},
		ContentHTML: "<p>正文内容</p>",
	})
	if recMissing.Code != http.StatusOK {
		t.Fatalf("manual missing mote tag status=%d body=%s", recMissing.Code, recMissing.Body.String())
	}
	var missingResp siteEditorPrecheckResponse
	if err := json.Unmarshal(recMissing.Body.Bytes(), &missingResp); err != nil {
		t.Fatal(err)
	}
	if len(missingResp.LockedTags) != 0 {
		t.Fatalf("missing mote tag locked_tags = %v, want empty", missingResp.LockedTags)
	}
}
