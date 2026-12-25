package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

const tableTestChat = "oc_flash_test"

func tableTestReprint(id int64) publishJob {
	j := oldReprint(id)
	j.ReviewDeliveryChatIDs = []string{tableTestChat}
	return j
}

func tableTestFlash(id int64) flashJob {
	j := oldFlash(id)
	j.Draft.Source = flashDraftSource{Name: "示例来源", URL: "https://example.com/story"}
	return j
}

func TestReviewTableScope(t *testing.T) {
	reprint, flash := tableTestReprint(1), tableTestFlash(1)
	a, b := reprint.reviewTableRow(tableTestChat), flash.reviewTableRow(tableTestChat)
	if a.key != "转载-1" || b.key != "快讯-1" || a.result != "待审核" || b.result != "待审核" || a.reason != "" || b.reason != "" ||
		a.title != reprint.Title || b.original != flash.Draft.Source.URL || b.source != flash.Draft.Source.Name {
		t.Fatalf("两条线的同号稿件错位 %+v %+v", a, b)
	}
	for _, chat := range []string{"", "oc_elsewhere"} {
		if reprint.reviewTableRow(chat).key != "" || flash.reviewTableRow(chat).key != "" {
			t.Fatal("收录了其他群的稿件")
		}
	}
	for _, change := range []func(*publishJob){
		func(j *publishJob) { j.Flow = "" },
		func(j *publishJob) { j.FoodTalksSite = foodTalksSiteTest },
		func(j *publishJob) { j.StagingTarget = foodTalksTest.name },
		func(j *publishJob) { j.ReviewCardMsgID = "" },
		func(j *publishJob) { j.ReviewCardMsgIDs = map[string]string{"oc_elsewhere": "om_old"} },
		func(j *publishJob) { j.ReviewEnteredAt = "" },
	} {
		j := reprint
		change(&j)
		if j.reviewTableRow(tableTestChat).key != "" {
			t.Fatal("收录了非运营群正式转载审核稿")
		}
	}
	for _, change := range []func(*flashJob){
		func(j *flashJob) { j.FoodTalksSite = "" },
		func(j *flashJob) { j.FoodTalksSite = foodTalksTest.name },
		func(j *flashJob) { j.Draft = nil },
		func(j *flashJob) { j.CardMessageID = "" },
		func(j *flashJob) { j.ReviewEnteredAt = "" },
	} {
		j := flash
		change(&j)
		if j.reviewTableRow(tableTestChat).key != "" {
			t.Fatal("收录了非运营群正式快讯审核稿")
		}
	}
}

func TestReviewTableDecisions(t *testing.T) {
	j := tableTestReprint(1)
	j.Stage, j.ReviewAction, j.ReviewedBy, j.ReviewedAt = publishStagePublicizing, publishReviewApprove, "editor", staleOld
	j.History = []opsAction{
		{publishReviewApprove, "editor", staleOld, "补充了独家数据"},
		{publishReviewReject, "editor", staleOld, "不该串进来"},
		{publishReviewApprove, "editor", j.ReviewEnteredAt, "上一次审核"},
	}
	j.ArticleURL, j.PublishedAt = "https://example.com/news/1", "2026-12-31T16:30:00Z"
	assert := func(got reviewTableRow, result, reason string) {
		t.Helper()
		if got.result != result || got.reason != reason || result != "已发布" && (got.published != "" || got.link != "") {
			t.Fatalf("希望 %s %q，得到 %+v", result, reason, got)
		}
	}
	assert(j.reviewTableRow(tableTestChat), "发布中", "补充了独家数据")
	j.Stage = publishStageFailed
	assert(j.reviewTableRow(tableTestChat), "发布失败", "补充了独家数据")
	j.Stage = publishStagePublished
	row := j.reviewTableRow(tableTestChat)
	assert(row, "已发布", "补充了独家数据")
	fields, err := row.fields()
	if err != nil || fields["发布稿"] != (tableLink{"2027-01-01 00:30", j.ArticleURL}) ||
		fields["标题"] != (tableLink{j.Title, j.SourceURL}) || fields["送审时间"] != staleNow.Add(-30*time.Hour).UnixMilli() {
		t.Fatalf("原文、送审时间或跨年发布链接不对 %v %v", fields, err)
	}
	j.History = nil
	assert(j.reviewTableRow(tableTestChat), "已发布", approvedWithoutNote)
	j.PublicationAction = publishPublicationActionManualCMS
	assert(j.reviewTableRow(tableTestChat), "已发布", manualWithoutNote)
	j.ArticleURL = ""
	assert(j.reviewTableRow(tableTestChat), "待核实", "")
	j.Stage, j.UnpublishReason = publishStageOffline, "fact_error"
	assert(j.reviewTableRow(tableTestChat), "已下线", "事实错误")
	j = tableTestReprint(1)
	j.rejectReview("editor", staleOld, "duplicate", "上周已报道")
	assert(j.reviewTableRow(tableTestChat), "决定不发", "内容重复，上周已报道")
	j = tableTestReprint(1)
	j.rejectReview(publishStaleCleanupActor, staleOld, timedOutReviewReason(), "")
	assert(j.reviewTableRow(tableTestChat), "超时关闭", timedOutReviewReason())
	f := tableTestFlash(1)
	f.rejectReview(publishStaleCleanupActor, staleOld, staleReviewReason)
	assert(f.reviewTableRow(tableTestChat), "系统关闭", staleReviewReason)
	f = tableTestFlash(1)
	f.rejectReview("editor", staleOld, "unsuitable")
	assert(f.reviewTableRow(tableTestChat), "决定不发", "不适合发")
	f = tableTestFlash(1)
	f.rejectReview("editor", staleOld, "")
	assert(f.reviewTableRow(tableTestChat), "决定不发", notRecorded)
	f = tableTestFlash(1)
	f.Stage, f.FlashURL, f.PublishedAt = flashStagePublished, "https://example.com/flash/1", staleOld
	assert(f.reviewTableRow(tableTestChat), "已发布", approvedWithoutNote)
}

func TestReviewTableDisabledAndPaused(t *testing.T) {
	for _, tc := range []struct{ raw, target, paused string }{
		{"", "production", ""}, {tableTestIDs, "test", ""}, {tableTestIDs, "production", "1"},
	} {
		t.Setenv(foodTalksReviewTableEnv, tc.raw)
		t.Setenv(foodTalksExpectedTargetEnv, tc.target)
		t.Setenv(deploymentWritesPausedEnv, tc.paused)
		p := &publishPipeline{store: newPublishJobStore(t.TempDir() + "/jobs.json")}
		p.startReviewTable()
		if p.reviewTable.stop != nil {
			p.reviewTable.stop()
			t.Fatalf("不应启动写表 %+v", tc)
		}
	}
}

func TestReviewTableRetryAndAlerts(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "")
	synctest.Test(t, func(t *testing.T) {
		p := &publishPipeline{store: newPublishJobStore(t.TempDir() + "/jobs.json")}
		w := &p.reviewTable
		var attempts, wakes atomic.Int32
		w.notify = func() { wakes.Add(1) }
		w.initQueue()
		w.client = tableTestClient(t, func(req *http.Request) (*http.Response, error) {
			if attempts.Add(1) <= 3 {
				return nil, errors.New("连接失败")
			}
			return tableResponse(fmt.Sprintf(`{"data":{"total":1,"has_more":false,"items":[{"record_id":"rec1","fields":{"审核编号":"转载-1","标题":{"text":"测试转载","link":"https://example.com/article"},"类型":"转载","送审时间":%d,"结果":"待审核"}}]}}`, staleNow.Add(-30*time.Hour).UnixMilli())), nil
		})
		w.note(tableTestReprint(1).reviewTableRow(tableTestChat))
		ctx, cancel := context.WithCancel(t.Context())
		defer cancel()
		go w.run(ctx, nil)
		synctest.Wait()
		for i, delay := range []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute} {
			if attempts.Load() != int32(i+1) || w.failures.Load() != int64(i+1) {
				t.Fatalf("重试次数不对 %d %d", attempts.Load(), w.failures.Load())
			}
			alerts := p.monitoringStatus(staleNow).AlertIssues
			if slices.Contains(alerts, "review_table_sync_failed") != (i == 2) {
				t.Fatalf("告警时机不对 %v", alerts)
			}
			time.Sleep(delay)
			synctest.Wait()
		}
		time.Sleep(24 * time.Hour)
		synctest.Wait()
		if attempts.Load() != 4 || wakes.Load() != 2 || len(w.pending) != 0 || w.failures.Load() != 0 || slices.Contains(p.monitoringStatus(staleNow).AlertIssues, "review_table_sync_failed") {
			t.Fatalf("恢复后不应残留告警或轮询 %d %d %v", attempts.Load(), wakes.Load(), w.pending)
		}
	})
}
