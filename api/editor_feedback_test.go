package main

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

func TestEditorFeedbackAuthPersistenceAndFeedSync(t *testing.T) {
	opsEnv(t)
	t.Setenv("PUBLISH_SYNC_SERVICE_TOKEN", "feedback-sync-secret")
	t.Setenv("AUTH_SESSION_SECRET", "feedback-auth-secret")

	env := opsReprintEnv(t, "pass")
	auth, _ := newSiteEditorAuthFixture(t)

	prevOverride := editorFeedbackFileOverride
	editorFeedbackFileOverride = filepath.Join(t.TempDir(), "editor_feedback.jsonl")
	t.Cleanup(func() { editorFeedbackFileOverride = prevOverride })

	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, auth)

	// 1. 未登录提交 → 401
	recUnauth := doSiteEditorReq(t, mux, http.MethodPost, "/api/editor/feedback", "", map[string]any{
		"kind": "layout",
		"note": "颜色不对",
	})
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("未登录提交应返回 401，实际 %d", recUnauth.Code)
	}

	// 2. 自动转载选稿反馈：同步到 Feed（ops_feedback）+ 落盘 JSONL + 强制以登录态身份为准
	feed := newFakeSiteFeedback(t)
	t.Setenv("FOODTALKS_FEED_BASE_URL", feed.srv.URL)
	t.Setenv("PUBLISH_SYNC_SERVICE_TOKEN", feedbackTestSecret)
	job, _, err := env.store.createSeeded("reprint-fb-1", "https://mp.weixin.qq.com/s/reprint-fb-1", func(j *publishJob) {
		j.Flow = publishFlowAutoReprint
		j.Stage = publishStagePublished
		j.AutoIntake = true
		j.Title = "益生菌新品报道"
		j.ReviewEnteredAt = "2026-12-21T08:00:00Z"
		j.PublishedAt = "2026-12-21T09:00:00Z"
	})
	if err != nil {
		t.Fatal(err)
	}

	recSel := doSiteEditorReq(t, mux, http.MethodPost, "/api/editor/feedback", "feishu:fbif:ou_ordinary", map[string]any{
		"kind":    "selection",
		"opinion": "edit",
		"note":    "内容有价值但首图上方有杂色条",
		"context": map[string]any{
			"page_url":           "https://layout.example/ft/ft-default?publish_job=1",
			"channel":            "ft",
			"account_id":         "ft-default",
			"publish_job_id":     job.ID,
			"source_url":         job.SourceURL,
			"raw_paste_snapshot": strings.Repeat("甲", 30000), // 验证超 64KB UTF-8 安全截断
		},
	})
	if recSel.Code != http.StatusCreated {
		t.Fatalf("选稿反馈应返回 201，实际 %d: %s", recSel.Code, recSel.Body.String())
	}
	var selResp map[string]any
	_ = json.Unmarshal(recSel.Body.Bytes(), &selResp)
	if selResp["feed_sync_status"] != "synced" {
		t.Fatalf("选稿反馈应同步到 Feed，实际 %+v", selResp)
	}
	if len(feed.hits) != 1 || feed.hits[0].body["action"] != siteFeedbackActionOpinion || feed.hits[0].body["opinion"] != "edit" || feed.hits[0].body["actor"] != "ou_ordinary_004" {
		t.Fatalf("Feed 收到的选稿反馈不符合预期：%+v", feed.hits)
	}

	// 3. 手动贴链接反馈选稿漏选（job_id=0 → ops_missed）
	missedBody := map[string]any{
		"kind": "missed",
		"note": "这篇一线品牌财报解读很扎实，自动选稿漏了",
		"context": map[string]any{
			"channel":            "ft",
			"import_kind":        "link",
			"source_url":         "https://mp.weixin.qq.com/s/missed-good-article-2026",
			"raw_paste_snapshot": "https://mp.weixin.qq.com/s/missed-good-article-2026",
		},
	}
	recMissed := doSiteEditorReq(t, mux, http.MethodPost, "/api/editor/feedback", "feishu:fbif:ou_ordinary", missedBody)
	if recMissed.Code != http.StatusCreated {
		t.Fatalf("漏选反馈应返回 201，实际 %d: %s", recMissed.Code, recMissed.Body.String())
	}
	if len(feed.hits) != 2 || feed.hits[1].body["action"] != siteFeedbackActionMissed || feed.hits[1].body["url"] != "https://mp.weixin.qq.com/s/missed-good-article-2026" || feed.hits[1].body["job_id"] != float64(0) {
		t.Fatalf("Feed 收到的漏选反馈不符合预期：%+v", feed.hits)
	}

	// 4. Feed 不可达时本地 JSONL 仍成功落盘并返回 201
	feed.reply = func(_ int, _ feedbackHit, w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}
	delays := siteFeedbackRetryDelays
	siteFeedbackRetryDelays = nil
	t.Cleanup(func() { siteFeedbackRetryDelays = delays })

	recFailFeed := doSiteEditorReq(t, mux, http.MethodPost, "/api/editor/feedback", "feishu:fbif:ou_ordinary", missedBody)
	if recFailFeed.Code != http.StatusCreated {
		t.Fatalf("Feed 故障时本地落盘仍应成功返回 201，实际 %d", recFailFeed.Code)
	}
	var failResp map[string]any
	_ = json.Unmarshal(recFailFeed.Body.Bytes(), &failResp)
	if failResp["feed_sync_status"] != "failed" {
		t.Fatalf("Feed 故障应记录 feed_sync_status=failed，实际 %+v", failResp)
	}

	// 5. 管理员查询接口：普通用户 403，管理员拿到倒序记录且快照截断 <= 64KB
	recAdminDenied := doSiteEditorReq(t, mux, http.MethodGet, "/api/admin/editor-feedback", "feishu:fbif:ou_ordinary", nil)
	if recAdminDenied.Code != http.StatusForbidden {
		t.Fatalf("普通用户查询管理员反馈接口应返回 403，实际 %d", recAdminDenied.Code)
	}

	recAdminOK := doSiteEditorReq(t, mux, http.MethodGet, "/api/admin/editor-feedback?kind=selection&limit=10", "feishu:fbif:ou_admin", nil)
	if recAdminOK.Code != http.StatusOK {
		t.Fatalf("管理员查询应返回 200，实际 %d: %s", recAdminOK.Code, recAdminOK.Body.String())
	}
	var listResp struct {
		Total int                    `json:"total"`
		Items []editorFeedbackRecord `json:"items"`
	}
	if err := json.Unmarshal(recAdminOK.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if listResp.Total != 1 || len(listResp.Items) != 1 {
		t.Fatalf("期望 1 条 selection 记录，实际 total=%d len=%d", listResp.Total, len(listResp.Items))
	}
	gotItem := listResp.Items[0]
	if gotItem.ActorName != "普通同事丁" || gotItem.ActorOpenID != "ou_ordinary_004" {
		t.Fatalf("操作人身份应由登录态决定：%+v", gotItem)
	}
	if len(gotItem.Context.RawPasteSnapshot) > editorFeedbackSnapshotBytes {
		t.Fatalf("原始粘贴快照超过 64KB 上限：%d", len(gotItem.Context.RawPasteSnapshot))
	}
}
