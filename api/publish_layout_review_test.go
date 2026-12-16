package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
)

func TestRepostLayoutReview(t *testing.T) {
	env := newEditReportTestEnv(t, publishDistributionOwner{OpenID: "recipient_private"})
	mux := newPublishTestMux(t, env.publishTestEnv)
	const path = "/api/publish/layout-review"
	if rec := doPublishReq(mux, http.MethodGet, path, "", false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("非管理员不该读到排版记录，返回 %d", rec.Code)
	}
	env.pipeline.runScheduledPublishEditReport(context.Background())
	job, _, err := env.store.createSeeded("site:example", "https://example.org/private", nil)
	if err != nil {
		t.Fatal(err)
	}
	const notice = "引号单独成行"
	if _, err := env.store.Update(job.ID, func(j *publishJob) {
		j.Title = "测试稿"
		j.FoodTalksSite = foodTalksSiteTest
		recordSiteRender(j, publishRenderResult{LayoutNotice: notice}, "hash")
	}); err != nil {
		t.Fatal(err)
	}
	rec := doPublishReq(mux, http.MethodGet, path, "", true)
	body := rec.Body.String()
	for _, want := range []string{notice, "测试稿", `"test":true`, "开头署名", `"articles":3`, `"week":"2026-10-05"`} {
		if rec.Code != http.StatusOK || !strings.Contains(body, want) {
			t.Fatalf("缺少 %s，得到 %d %s", want, rec.Code, body)
		}
	}
	if strings.Contains(body, "private") || strings.Contains(body, "examples") || len(env.sent) != 1 {
		t.Fatalf("不得泄露周报、原文或额外发送消息 %s", body)
	}
	if _, err := env.store.Update(job.ID, func(j *publishJob) { recordSiteRender(j, publishRenderResult{}, "newhash") }); err != nil {
		t.Fatal(err)
	}
	if got := doPublishReq(mux, http.MethodGet, path, "", true); !strings.Contains(got.Body.String(), `"recent":[]`) {
		t.Fatalf("重新排版已解决，仍有旧提醒 %s", got.Body.String())
	}
	job.LayoutNotice = notice
	applyPublishContentSeed(&job, publishContentSeed{})
	if job.LayoutNotice != "" {
		t.Fatal("换原文后应清空旧提醒")
	}
}

func TestRepostWordLists(t *testing.T) {
	lists := map[string]any{"repost_quote_pairs": []any{"“”", "「」"}, "repost_actions": []any{"加(入)"}}
	if err := validateRuleBehaviorLists(lists); err != nil {
		t.Fatal(err)
	}
	lists["repost_quote_pairs"] = []any{"“"}
	if err := validateRuleBehaviorLists(lists); err == nil {
		t.Fatal("不能保存缺半边的引号")
	}
}
