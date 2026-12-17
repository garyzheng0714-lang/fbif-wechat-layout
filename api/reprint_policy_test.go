package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestReprintReleaseRechecksEvenAfterHumanApproval(t *testing.T) {
	for _, tc := range []struct{ name, action, want string }{
		{"授权撤回", "block", publishStageRejected},
		{"名单暂不可用", "down", publishStageAwaitingReview},
		{"灰名单新增", "review", publishStageAwaitingReview},
		{"同标题待发稿", "pending", publishStageSupersededDuplicate},
		{"多年以前已发布", "history", publishStageSupersededDuplicate},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opsEnv(t)
			env := opsReprintEnv(t, riskcheck.LevelPass)
			var checks []bool
			env.pipeline.checkReprint = func(ctx context.Context, r reprintPolicyRequest) (reprintPermission, error) {
				checks = append(checks, r.Fresh)
				if r.Origin == "" || r.Account == "" || r.URL == "" {
					t.Error("缺少来稿或出处")
				}
				action := "allow"
				if r.Fresh {
					switch tc.action {
					case "down":
						return reprintPermission{}, errors.New("unavailable")
					case "block", "review":
						action = tc.action
					}
				}
				return reprintPermission{Action: action, Reason: "核对名单", Aliases: map[string]string{"示例公司": "示例公司"}}, nil
			}
			j := opsSubmitReprint(t, env)
			if j.Stage != publishStageAwaitingReview {
				t.Fatalf("未进审核 %s", j.Stage)
			}
			if tc.action == "pending" {
				if _, _, err := env.store.createSeeded("local-other", "https://example.com/pending", func(x *publishJob) { x.Title = j.Title + "！"; x.Stage = publishStageAwaitingReview }); err != nil {
					t.Fatal(err)
				}
			}
			if tc.action == "history" {
				env.ft.searchRecords = []foodtalks.NewsListItem{{ID: 77777, Title: j.Title + "！", PublishStatus: 1, PublishTime: "2011-06-05 00:00:00"}}
			}
			if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), j.ID, publishReviewApprove, "ou_reviewer", publishReviewCardVersion(j)); err != nil {
				t.Fatal(err)
			}
			after, _ := env.store.ByID(j.ID)
			if after.Stage != tc.want || after.ApprovedRiskVersion != "" || len(env.ft.updateStatuses) != 0 || len(checks) != 2 || checks[0] || !checks[1] {
				t.Fatalf("错误状态 %s %s, 检查 %v, 写入 %v", after.Stage, after.Error, checks, env.ft.updateStatuses)
			}
		})
	}
}

func TestReprintReleaseSystemDoesNotBypassNewBan(t *testing.T) {
	opsEnv(t)
	t.Setenv("REPRINT_AUTO_PUBLISH_PRODUCTION", "1")
	t.Setenv("REPRINT_AUTO_EDITOR_PRODUCTION", "测试编辑")
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.pipeline.checkReprint = func(_ context.Context, r reprintPolicyRequest) (reprintPermission, error) {
		action := "allow"
		if r.Fresh {
			action = "block"
		}
		return reprintPermission{Action: action, Reason: "名单变更", Aliases: map[string]string{"示例": "示例"}}, nil
	}
	j := opsSubmitReprint(t, env)
	if j.Stage != publishStageRejected || j.AutoPublished || len(env.ft.updateStatuses) > 0 {
		t.Fatal(j.Stage, j.MachineReviewReason)
	}
}

func TestReprintPolicyConsultsActualProvenance(t *testing.T) {
	opsEnv(t)
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.pipeline.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
		return parseEnrichmentJSON(`{"source_name":"受限财经"}`, nil)
	}
	env.pipeline.checkReprint = func(_ context.Context, r reprintPolicyRequest) (reprintPermission, error) {
		if r.Origin != "受限财经" || r.Account == r.Origin {
			t.Error(r)
		}
		return reprintPermission{Action: "block", Reason: "禁转", Aliases: map[string]string{"示例": "示例"}}, nil
	}
	j := opsSubmitReprint(t, env)
	if j.Stage != publishStageRejected || len(env.ft.createStatuses) > 0 {
		t.Fatal(j.Stage)
	}
}

func TestReprintPermissionHTTP(t *testing.T) {
	const token = "example-only"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		if r.Method != "POST" || r.URL.Path != "/api/internal/reprint-check" || r.Header.Get(publishSyncServiceHeader) != token || json.NewDecoder(r.Body).Decode(&req) != nil || len(req) != 4 || req["origin"] != "实际出处" || req["fresh"] != true {
			t.Error("请求不符合约定")
		}
		_, _ = w.Write([]byte(`{"action":"review","reason":"待复核","aliases":{"Acme":"示例"},"event_id":"a"}`))
	}))
	defer srv.Close()
	t.Setenv("FOODTALKS_FEED_BASE_URL", srv.URL)
	t.Setenv(publishSyncServiceTokenEnv, token)
	got, err := fetchReprintPermission(context.Background(), reprintPolicyRequest{"源", "实际出处", "https://example.org/article", true})
	if err != nil || got.Event != "a" || got.Action != "review" || got.Aliases["Acme"] != "示例" {
		t.Fatal(err, got)
	}
}

func TestReprintAngleAndFollowup(t *testing.T) {
	m := newReprintMatcher(map[string]string{"Acme": "示例食品", "示例食品": "示例食品"})
	q := siteCandidate{strict: m, title: "新动态", lead: "12月1日，Acme正式推出了青苹果汁。"}
	b := siteCandidate{title: "新产品", lead: "12月1号示例食品发布新品青苹果汁。"}
	if q.match(b) != siteMatchSameEvent {
		t.Error("改题同一事件")
	}
	b.lead = strings.Replace(b.lead, "青苹果", "葡萄", 1)
	if q.match(b) != "" {
		t.Error("对象不同")
	}
	q.event = "one"
	b.event = "one"
	q.title = "深度复盘：渠道如何变化"
	if q.match(b) != siteMatchSupplement {
		t.Error("不同角度交人工复核")
	}
	var matches reprintMatches
	matches.add(q.match(b), "1")
	matches.add(q.match(b), "2")
	if matches.best.Kind != siteMatchSameEvent {
		t.Error("补充稿最多一篇")
	}
	q.title = "示例食品官方回应"
	q.followup = true
	if q.match(b) != "" {
		t.Error("官方后续回应")
	}
	q.body = "相同正文"
	b.body = q.body
	if q.match(b) != siteMatchSameBody {
		t.Error("后续进展不能复用旧文")
	}
}

func TestReprintReadsRecentPublishedPagesOnly(t *testing.T) {
	calls := map[string]int{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		params := r.URL.Query()
		status := params.Get("publishStatus")
		if r.Method != "GET" || params.Get("title") != "" || status != "1" {
			t.Error(r.URL)
		}
		id := int64(5)
		if params.Get("current") == "2" {
			id++
		}
		row := foodtalks.Flash{ID: id, PublishTime: "2009-01-01 00:00:00", Title: "历史文章", Content: "正文"}
		if status == "1" {
			row.PublishStatus = 1
			row.ID += 10
		}
		calls[r.URL.Path+status]++
		_ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": map[string]any{"records": []foodtalks.Flash{row}, "total": 2}})
	}))
	defer srv.Close()
	client, err := wrapFoodTalksClient(foodtalks.New(srv.URL, "fake", "", nil))
	if err != nil {
		t.Fatal(err)
	}
	list, err := client.reprintRows(t.Context(), "", time.Date(2009, 1, 2, 0, 0, 0, 0, time.UTC))
	if err != nil || len(list.rows) != 4 || len(calls) != 2 {
		t.Fatal(err, len(list.rows), calls)
	}
	for _, path := range []string{foodtalks.NewsPath + "/page", foodtalks.FlashPagePath} {
		if calls[path+"0"] != 0 || calls[path+"1"] != 2 {
			t.Fatal(calls)
		}
	}
}

func TestReprintSuspectRequiresHumanDecision(t *testing.T) {
	ev := reviewEvidence{duplicate: siteMatch{siteMatchSuspect, "待发资讯 #33"}}
	if grade := ev.grade(pipelineNow(newPublishTestEnv(t).pipeline)); grade.MachineReview != reviewHold {
		t.Fatal(grade)
	}
	if strings.Contains(ev.duplicate.cardText(), "](") {
		t.Error("不得把待发稿编号做成公开链接")
	}
}

func TestReprintAfterOfflineChecksNewRestrictions(t *testing.T) {
	opsEnv(t)
	env := opsReprintEnv(t, riskcheck.LevelPass)
	env.ft.forbidPublish = false
	j := opsSubmitReprint(t, env)
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), j.ID, publishReviewApprove, "ou_reviewer", publishReviewCardVersion(j)); err != nil {
		t.Fatal(err)
	}
	j, _ = env.store.ByID(j.ID)
	if j.Stage != publishStagePublished {
		t.Fatal(j.Stage)
	}
	if _, err := env.pipeline.requestUnpublish(j.ID, "ou_reviewer", publishLifecycleCardVersion(j), "other"); err != nil {
		t.Fatal(err)
	}
	j, _ = env.store.ByID(j.ID)
	if j.Stage != publishStageOffline {
		t.Fatal(j.Stage)
	}
	before := len(env.ft.updateStatuses)
	called := false
	env.pipeline.checkReprint = func(_ context.Context, r reprintPolicyRequest) (reprintPermission, error) {
		called = r.Fresh
		return reprintPermission{Action: "block", Reason: "撤回", Aliases: map[string]string{"示例": "示例"}}, nil
	}
	if err := env.pipeline.stageRepublish(context.Background(), j); err == nil || !called || len(env.ft.updateStatuses) != before {
		t.Fatal("旧审批不能绕过最新限制", err, called)
	}
}

type reprintRevisionReader struct {
	calls int
}

func (r *reprintRevisionReader) reprintRows(context.Context, string, time.Time) (siteListing, error) {
	return siteListing{}, nil
}
func (r *reprintRevisionReader) readSiteRow(_ context.Context, ref siteRef, _ int) (siteCandidate, bool, error) {
	r.calls++
	return siteCandidate{siteRef: ref, title: "甲", body: "正文"}, true, nil
}
func TestReprintHistoryCacheNeverReusesUnconfirmedRevision(t *testing.T) {
	c := &siteCatalog{}
	reader := &reprintRevisionReader{}
	item := siteCandidate{siteRef: siteRef{ID: 1234}, title: "甲", revision: "v1"}
	load := func(site string, want int) {
		_, ok, err := c.reprintDetail(context.Background(), reader, item, 1, site)
		if err != nil || !ok || reader.calls != want {
			t.Fatalf("读取次数 %d，需要 %d", reader.calls, want)
		}
	}
	load("test", 1)
	load("test", 1)
	load("production", 2)
	item.revision = "v2"
	load("test", 3)
	item.pending = true
	load("test", 4)
	load("test", 5)
	item.pending = false
	item.revision = ""
	load("test", 6)
	load("test", 7)
}
