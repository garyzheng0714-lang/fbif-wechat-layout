package main

import (
	"strings"
	"sync"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// 两次查重都会先读列表。列表有旧稿、详情暂时读不到，不能漏掉它或重新建稿。
func waitingForPublishCheck(t *testing.T) (*publishTestEnv, publishJob, *[]capturedStageRetry) {
	t.Helper()
	env := newPublishTestEnv(t)
	enableAutoPublish(t, env)
	connectSiteCatalog(env.pipeline)
	scheduled := captureStageRetries(env)
	env.ft.searchRecords = []foodtalks.NewsListItem{{ID: 8042, Title: "旧标题", PublishStatus: 1}}
	first, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatal(err)
	}
	waiting, err := env.store.ByID(first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if c, u := env.ft.counts(); c != 1 || u != 0 || len(*scheduled) != 1 || (*scheduled)[0].delay != time.Minute || waiting.Stage != publishStagePublicizing || waiting.StageRetries != 1 || waiting.PublicizeIntentKey != "" || waiting.NotificationKind == publishNotificationPublicizeFailed {
		t.Fatalf("首次失败应等 1 分钟，无公开操作或失败通知。stage=%s retries=%d scheduled=%d writes=%d/%d err=%s", waiting.Stage, waiting.StageRetries, len(*scheduled), c, u, waiting.Error)
	}
	env.ft.newsByID = map[int64]foodtalks.NewsDetail{
		waiting.FoodTalksNewsID: {ID: waiting.FoodTalksNewsID, Title: waiting.Title, Content: waiting.ContentHTML, CoverImg: waiting.CoverURL, Author: waiting.Author, Summary: waiting.Summary},
		8042:                    {ID: 8042, Title: "旧标题", PublishStatus: 1, Content: "<p>另外一篇</p>"},
	}
	return env, waiting, scheduled
}

func TestPublishCheckRecoversOnTimerOrRestart(t *testing.T) {
	for _, how := range []string{"定时恢复", "重启恢复", "长时间故障"} {
		t.Run(how, func(t *testing.T) {
			env, waiting, scheduled := waitingForPublishCheck(t)
			env.ft.forbidPublish = false
			switch how {
			case "重启恢复":
				env.pipeline.recoverJobs()
			case "长时间故障":
				old := env.ft.newsByID[8042]
				delete(env.ft.newsByID, 8042)
				for i := 0; i < 6; i++ {
					(*scheduled)[i].run()
					status := currentPublishMonitoring(env.store, false, publishLineFailures{}, time.Now())
					_, alerted := status.AlertHints["publish_check_retrying:1"]
					if alerted != (i >= 1) || status.Failed != 0 {
						t.Fatalf("第 %d 次失败时应从第 3 次起提示自动恢复中，不应当作最终失败，实际 %v", i+2, status.AlertIssues)
					}
					if len(*scheduled) != i+2 || (*scheduled)[i+1].delay != publishStageRetryDelays[min(i+1, len(publishStageRetryDelays)-1)] {
						t.Fatalf("第 %d 次未按退避继续查重", i+1)
					}
				}
				env.ft.newsByID[8042] = old
				(*scheduled)[6].run()
			default:
				(*scheduled)[0].run()
			}
			(*scheduled)[0].run()
			if status := currentPublishMonitoring(env.store, false, publishLineFailures{}, time.Now()); status.checksRetrying != 0 {
				t.Fatal("恢复后告警应解除")
			}
			got, err := env.store.ByID(waiting.ID)
			if err != nil {
				t.Fatal(err)
			}
			if c, u := env.ft.counts(); c != 1 || u != 1 || got.Stage != publishStagePublished || got.FoodTalksNewsID != waiting.FoodTalksNewsID || got.ApprovedRiskVersion != waiting.ApprovedRiskVersion || got.StageRetries != 0 || got.Error != "" || env.fetchCalls != 1 {
				t.Fatalf("只公开原来的审核稿一次。stage=%s writes=%d/%d err=%s", got.Stage, c, u, got.Error)
			}
		})
	}
}

func TestPublishCheckManualApprovalSurvivesIncompleteTitleSearch(t *testing.T) {
	env := newPublishTestEnv(t)
	connectSiteCatalog(env.pipeline)
	scheduled := captureStageRetries(env)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatal(err)
	}
	env.ft.searchRecords = []foodtalks.NewsListItem{{Title: "查重结果缺失编号"}}
	approved, err := env.pipeline.reviewWithRiskVersion(t.Context(), job.ID, publishReviewApprove, "ou_editor", "")
	if err != nil || len(*scheduled) != 1 {
		t.Fatalf("人审后检索不完整应暂缓公开，err=%v scheduled=%d", err, len(*scheduled))
	}
	env.ft.searchRecords = nil
	(*scheduled)[0].run()
	if c, u := env.ft.counts(); c != 1 || u != 0 || len(*scheduled) != 2 {
		t.Fatalf("尚未读回原草稿，应继续等待，writes=%d/%d scheduled=%d", c, u, len(*scheduled))
	}
	env.ft.newsByID = map[int64]foodtalks.NewsDetail{
		approved.FoodTalksNewsID: {ID: approved.FoodTalksNewsID, Title: approved.Title, Content: approved.ContentHTML, CoverImg: approved.CoverURL, Author: approved.Author, Summary: approved.Summary},
	}
	env.ft.forbidPublish = false
	(*scheduled)[1].run()
	got, err := env.store.ByID(job.ID)
	if c, u := env.ft.counts(); err != nil || c != 1 || u != 1 || got.Stage != publishStagePublished || got.ReviewedBy != "ou_editor" || got.ReviewedAt != approved.ReviewedAt || got.ApprovedRiskVersion != approved.ApprovedRiskVersion {
		t.Fatalf("应沿用人工审核，stage=%s writes=%d/%d err=%v %s", got.Stage, c, u, err, got.Error)
	}
}

func TestPublishCheckConcurrentWakeup(t *testing.T) {
	env, waiting, scheduled := waitingForPublishCheck(t)
	env.ft.forbidPublish = false
	retry := (*scheduled)[0].run
	var wg sync.WaitGroup
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			retry()
		}()
	}
	wg.Wait()
	got, err := env.store.ByID(waiting.ID)
	if c, u := env.ft.counts(); err != nil || c != 1 || u != 1 || got.Stage != publishStagePublished {
		t.Fatalf("同时唤醒只能公开一次，stage=%s writes=%d/%d err=%v", got.Stage, c, u, err)
	}
}

func TestPublishCheckRecoveryRespectsChanges(t *testing.T) {
	for _, what := range []string{"已由后台发布", "手改正文", "下架", "同正文", "另有同题", "过期", "关自动发布", "审批失效", "已有公开请求", "取消后旧计时器"} {
		t.Run(what, func(t *testing.T) {
			env, waiting, scheduled := waitingForPublishCheck(t)
			draft := env.ft.newsByID[waiting.FoodTalksNewsID]
			switch what {
			case "已由后台发布":
				draft.PublishStatus = 1
				env.ft.searchRecords = append(env.ft.searchRecords, foodtalks.NewsListItem{ID: draft.ID, Title: draft.Title, PublishStatus: 1})
			case "手改正文":
				draft.Content += "编辑的新内容"
			case "下架":
				draft.IsBanned = 1
			case "同正文":
				a := env.ft.newsByID[8042]
				a.Content = draft.Content
				env.ft.newsByID[8042] = a
			case "另有同题":
				env.ft.searchRecords[0].Title = draft.Title
			case "过期":
				env.pipeline.now = func() time.Time { return time.Now().Add(25 * time.Hour) }
			case "关自动发布":
				env.pipeline.deliverySettings = nil
			default:
				_, err := env.store.Update(waiting.ID, func(j *publishJob) {
					switch what {
					case "审批失效":
						j.RiskNotes += "已修改"
					case "已有公开请求":
						j.Stage = publishStagePublicizingUpdating
						j.PublicizeIntentKey = "claimed"
					case "取消后旧计时器":
						j.Stage = publishStageAbandoned
					}
				})
				if err != nil {
					t.Fatal(err)
				}
			}
			env.ft.newsByID[draft.ID] = draft
			(*scheduled)[0].run()
			latest, err := env.store.ByID(waiting.ID)
			if err != nil {
				t.Fatal(err)
			}
			if c, u := env.ft.counts(); c != 1 || u != 0 || len(*scheduled) != 1 {
				t.Fatalf("不应再写或再排，stage=%s writes=%d/%d", latest.Stage, c, u)
			}
			if what == "已由后台发布" && (latest.Stage != publishStagePublished || latest.PublicationAction != publishPublicationActionManualCMS) {
				t.Fatalf("应只对账，得到 %s %s", latest.Stage, latest.Error)
			}
			if what == "同正文" && (latest.Stage != publishStageAwaitingReview || latest.Error != "" || latest.CrossDuplicate == nil || !strings.Contains(latest.CrossDuplicate.Link, "/news/8042")) {
				t.Fatalf("相同正文应退回人审，得到 %s %s", latest.Stage, latest.Error)
			}
			if what == "已有公开请求" && latest.Stage != publishStagePublicizingUpdating {
				t.Fatal("覆盖了外调中的任务")
			}
			if what == "取消后旧计时器" && latest.Stage != publishStageAbandoned {
				t.Fatal("复活了已关的任务")
			}
		})
	}
}
