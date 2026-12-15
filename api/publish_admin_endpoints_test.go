package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// publishAdminEndpointOutcomes 修复、重同步一类管理接口做不成时回什么：写入暂停时、dry run 时、id 不对、任务不在、
// 这篇做不了。键是「接口 路径参数 请求体 暂停?」，值是「状态码 错误」。这张表是整理前的样子：dry_run 在查询串还是请求体、
// 暂停时 dry run 让不让（repair-links 不让，其余让）、做不成回 400/409/500/502 都不许变。
var publishAdminEndpointOutcomes = map[string]string{
	"POST /api/publish/cms-resync  paused=false":                                        "400 请提供 CST 日期，例如 2026-08-13",
	"POST /api/publish/cms-resync  paused=true":                                         "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync { paused=false":                                       "400 invalid JSON",
	"POST /api/publish/cms-resync { paused=true":                                        "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync {\"day\":\"2026-12-01\"} paused=false":                "200 ",
	"POST /api/publish/cms-resync {\"day\":\"2026-12-01\"} paused=true":                 "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync {\"day\":\"2026-13-40\"} paused=false":                "400 日期 \"2026-13-40\" 无法解析，请用 YYYY-MM-DD",
	"POST /api/publish/cms-resync {\"day\":\"2026-13-40\"} paused=true":                 "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync {} paused=false":                                      "400 请提供 CST 日期，例如 2026-08-13",
	"POST /api/publish/cms-resync {} paused=true":                                       "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=2026-12-01  paused=false":                         "200 ",
	"POST /api/publish/cms-resync?day=2026-12-01  paused=true":                          "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=2026-12-01 { paused=false":                        "400 invalid JSON",
	"POST /api/publish/cms-resync?day=2026-12-01 { paused=true":                         "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=2026-12-01 {\"day\":\"2026-12-01\"} paused=false": "200 ",
	"POST /api/publish/cms-resync?day=2026-12-01 {\"day\":\"2026-12-01\"} paused=true":  "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=2026-12-01 {\"day\":\"2026-13-40\"} paused=false": "400 日期 \"2026-13-40\" 无法解析，请用 YYYY-MM-DD",
	"POST /api/publish/cms-resync?day=2026-12-01 {\"day\":\"2026-13-40\"} paused=true":  "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=2026-12-01 {} paused=false":                       "200 ",
	"POST /api/publish/cms-resync?day=2026-12-01 {} paused=true":                        "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=bad  paused=false":                                "400 日期 \"bad\" 无法解析，请用 YYYY-MM-DD",
	"POST /api/publish/cms-resync?day=bad  paused=true":                                 "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=bad { paused=false":                               "400 invalid JSON",
	"POST /api/publish/cms-resync?day=bad { paused=true":                                "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=bad {\"day\":\"2026-12-01\"} paused=false":        "200 ",
	"POST /api/publish/cms-resync?day=bad {\"day\":\"2026-12-01\"} paused=true":         "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=bad {\"day\":\"2026-13-40\"} paused=false":        "400 日期 \"2026-13-40\" 无法解析，请用 YYYY-MM-DD",
	"POST /api/publish/cms-resync?day=bad {\"day\":\"2026-13-40\"} paused=true":         "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/cms-resync?day=bad {} paused=false":                              "400 日期 \"bad\" 无法解析，请用 YYYY-MM-DD",
	"POST /api/publish/cms-resync?day=bad {} paused=true":                               "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/edit-report?dry_run=1&week=bad  paused=false":                    "400 week 要写成 YYYY-MM-DD",
	"POST /api/publish/edit-report?dry_run=1&week=bad  paused=true":                     "400 week 要写成 YYYY-MM-DD",
	"POST /api/publish/edit-report?week=bad  paused=false":                              "400 week 要写成 YYYY-MM-DD",
	"POST /api/publish/edit-report?week=bad  paused=true":                               "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/987654/ack-cms-published  paused=false":                     "400 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/ack-cms-published  paused=true":                      "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/987654/external/update  paused=false":                       "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/external/update  paused=true":                        "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/external/update { paused=false":                      "400 请求体必须是 JSON：{\"dry_run\":true}，或不带请求体",
	"POST /api/publish/jobs/987654/external/update { paused=true":                       "400 请求体必须是 JSON：{\"dry_run\":true}，或不带请求体",
	"POST /api/publish/jobs/987654/external/update {\"dry_run\":true} paused=false":     "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/external/update {\"dry_run\":true} paused=true":      "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/proofread-reminder  paused=false":                    "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/proofread-reminder  paused=true":                     "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/987654/proofread-reminder?dry_run=1  paused=false":          "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/proofread-reminder?dry_run=1  paused=true":           "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/repair-wechat-trailer  paused=false":                 "400 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/repair-wechat-trailer  paused=true":                  "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/987654/source-resync  paused=false":                         "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/source-resync  paused=true":                          "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/source-resync?dry_run=1  paused=false":               "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/source-resync?dry_run=1  paused=true":                "404 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/sync-wechat-meta  paused=false":                      "409 发布任务 #987654 不存在",
	"POST /api/publish/jobs/987654/sync-wechat-meta  paused=true":                       "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/x/ack-cms-published  paused=false":                          "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/ack-cms-published  paused=true":                           "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/x/external/update  paused=false":                            "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/external/update  paused=true":                             "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/external/update { paused=false":                           "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/external/update { paused=true":                            "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/external/update {\"dry_run\":true} paused=false":          "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/external/update {\"dry_run\":true} paused=true":           "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/proofread-reminder  paused=false":                         "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/proofread-reminder  paused=true":                          "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/x/proofread-reminder?dry_run=1  paused=false":               "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/proofread-reminder?dry_run=1  paused=true":                "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/repair-wechat-trailer  paused=false":                      "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/repair-wechat-trailer  paused=true":                       "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/x/source-resync  paused=false":                              "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/source-resync  paused=true":                               "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/source-resync?dry_run=1  paused=false":                    "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/source-resync?dry_run=1  paused=true":                     "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/sync-wechat-meta  paused=false":                           "400 任务 id 必须是正整数",
	"POST /api/publish/jobs/x/sync-wechat-meta  paused=true":                            "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/{job}/ack-cms-published  paused=false":                      "400 任务还没有对应的网站文章，不能记为后台已发布",
	"POST /api/publish/jobs/{job}/ack-cms-published  paused=true":                       "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/{job}/external/update  paused=false":                        "409 只有已在 FoodTalks 发布的文章才能更新第三方平台，当前阶段为 created",
	"POST /api/publish/jobs/{job}/external/update  paused=true":                         "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/{job}/external/update { paused=false":                       "400 请求体必须是 JSON：{\"dry_run\":true}，或不带请求体",
	"POST /api/publish/jobs/{job}/external/update { paused=true":                        "400 请求体必须是 JSON：{\"dry_run\":true}，或不带请求体",
	"POST /api/publish/jobs/{job}/external/update {\"dry_run\":true} paused=false":      "409 只有已在 FoodTalks 发布的文章才能更新第三方平台，当前阶段为 created",
	"POST /api/publish/jobs/{job}/external/update {\"dry_run\":true} paused=true":       "409 只有已在 FoodTalks 发布的文章才能更新第三方平台，当前阶段为 created",
	"POST /api/publish/jobs/{job}/repair-wechat-trailer  paused=false":                  "400 任务阶段 created 不是已发布，不能覆盖线上正文",
	"POST /api/publish/jobs/{job}/repair-wechat-trailer  paused=true":                   "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/{job}/source-resync  paused=false":                          "409 只有已在 FoodTalks 发布的文章才能重新同步，当前阶段为 created",
	"POST /api/publish/jobs/{job}/source-resync  paused=true":                           "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/jobs/{job}/source-resync?dry_run=1  paused=false":                "200 ",
	"POST /api/publish/jobs/{job}/source-resync?dry_run=1  paused=true":                 "200 ",
	"POST /api/publish/jobs/{job}/sync-wechat-meta  paused=false":                       "409 任务 #1 不是已发布稿（created），待审核稿请用 refetch_latest 重排",
	"POST /api/publish/jobs/{job}/sync-wechat-meta  paused=true":                        "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/news/0/repair-links  paused=false":                               "400 资讯 id 必须是正整数",
	"POST /api/publish/news/0/repair-links  paused=true":                                "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/news/0/repair-links?dry_run=1  paused=false":                     "400 资讯 id 必须是正整数",
	"POST /api/publish/news/0/repair-links?dry_run=1  paused=true":                      "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/news/987654/repair-links  paused=false":                          "409 读取网站现稿失败: FoodTalks 业务错误 code=1 msg=不存在该资讯",
	"POST /api/publish/news/987654/repair-links  paused=true":                           "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/news/987654/repair-links?dry_run=1  paused=false":                "409 读取网站现稿失败: FoodTalks 业务错误 code=1 msg=不存在该资讯",
	"POST /api/publish/news/987654/repair-links?dry_run=1  paused=true":                 "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/news/x/repair-links  paused=false":                               "400 资讯 id 必须是正整数",
	"POST /api/publish/news/x/repair-links  paused=true":                                "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/news/x/repair-links?dry_run=1  paused=false":                     "400 资讯 id 必须是正整数",
	"POST /api/publish/news/x/repair-links?dry_run=1  paused=true":                      "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
	"POST /api/publish/repair-wechat-trailer  paused=false":                             "200 ",
	"POST /api/publish/repair-wechat-trailer  paused=true":                              "503 发布流水线正在部署验收，写操作与后台 worker 暂停，请稍后重试",
}

func TestPublishAdminEndpointOutcomes(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(publishAdminServiceTokenEnv, "admin-token-for-outcomes")
	env.pipeline.editReports = newPublishEditReportStore(filepath.Join(t.TempDir(), "edit-reports.json"))
	job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/admin-outcomes", "https://mp.weixin.qq.com/s/admin-outcomes", nil)
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	registerPublishRoutes(mux, env.pipeline, nil)

	jobIDs := []string{fmt.Sprint(job.ID), "987654", "x"}
	type route struct {
		pattern string
		ids     []string
		queries []string
		bodies  []string
	}
	routes := []route{
		{"POST /api/publish/jobs/{id}/sync-wechat-meta", jobIDs, []string{""}, []string{""}},
		{"POST /api/publish/jobs/{id}/source-resync", jobIDs, []string{"", "?dry_run=1"}, []string{""}},
		{"POST /api/publish/jobs/{id}/external/update", jobIDs, []string{""}, []string{"", `{"dry_run":true}`, "{"}},
		{"POST /api/publish/news/{id}/repair-links", []string{"987654", "0", "x"}, []string{"", "?dry_run=1"}, []string{""}},
		{"POST /api/publish/jobs/{id}/ack-cms-published", jobIDs, []string{""}, []string{""}},
		{"POST /api/publish/jobs/{id}/repair-wechat-trailer", jobIDs, []string{""}, []string{""}},
		{"POST /api/publish/repair-wechat-trailer", []string{""}, []string{""}, []string{""}},
		{"POST /api/publish/cms-resync", []string{""}, []string{"", "?day=2026-12-01", "?day=bad"},
			[]string{"", "{}", `{"day":"2026-12-01"}`, `{"day":"2026-13-40"}`, "{"}},
		{"POST /api/publish/jobs/{id}/proofread-reminder", []string{"987654", "x"}, []string{"", "?dry_run=1"}, []string{""}},
		{"POST /api/publish/edit-report", []string{""}, []string{"?week=bad", "?dry_run=1&week=bad"}, []string{""}},
	}
	got := map[string]string{}
	for _, rt := range routes {
		method, path, _ := strings.Cut(rt.pattern, " ")
		for _, id := range rt.ids {
			for _, query := range rt.queries {
				for _, body := range rt.bodies {
					for _, paused := range []bool{false, true} {
						t.Setenv(deploymentWritesPausedEnv, map[bool]string{false: "0", true: "1"}[paused])
						target := strings.Replace(path, "{id}", id, 1) + query
						req := httptest.NewRequest(method, target, strings.NewReader(body))
						req.Header.Set(publishAdminServiceHeader, "admin-token-for-outcomes")
						rec := httptest.NewRecorder()
						mux.ServeHTTP(rec, req)
						var reply struct {
							Error string `json:"error"`
						}
						_ = json.Unmarshal(rec.Body.Bytes(), &reply)
						if id == fmt.Sprint(job.ID) {
							target = strings.Replace(target, id, "{job}", 1)
						}
						key := fmt.Sprintf("%s %s %s paused=%v", method, target, body, paused)
						got[key] = fmt.Sprintf("%d %s", rec.Code, reply.Error)
					}
				}
			}
		}
	}
	keys := make([]string, 0, len(got))
	for key := range got {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var drift []string
	for _, key := range keys {
		if want, ok := publishAdminEndpointOutcomes[key]; !ok || want != got[key] {
			drift = append(drift, fmt.Sprintf("\t%q: %q,", key, got[key]))
		}
	}
	if len(drift) > 0 || len(got) != len(publishAdminEndpointOutcomes) {
		t.Fatalf("管理接口做不成时回的变了（%d 条不同，表里 %d 条、实际 %d 条）：\n%s", len(drift), len(publishAdminEndpointOutcomes), len(got), strings.Join(drift, "\n"))
	}
}
