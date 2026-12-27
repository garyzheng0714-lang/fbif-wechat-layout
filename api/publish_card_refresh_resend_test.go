package main

import (
	"context"
	"errors"
	"maps"
	"strings"
	"testing"
)

// 拒绝必须保留两种 ID。普通刷新仍走原位更新，不改动通知队列。
func TestReviewCardRefreshKeepsOriginalOnRefusal(t *testing.T) {
	for _, tc := range []struct {
		name    string
		change  func(*publishJob)
		inPlace bool
		wantErr string
	}{
		{"publicizing", func(j *publishJob) { j.Stage = publishStagePublicizing }, false, "没有对应的审核卡"},
		{"publicizing-groups", func(j *publishJob) { j.Stage = publishStagePublicizing; j.ReviewCardMsgID = "" }, false, "没有对应的审核卡"},
		{"publicizing-single", func(j *publishJob) { j.Stage = publishStagePublicizing; j.ReviewCardMsgIDs = nil }, false, "没有对应的审核卡"},
		{"fetching", func(j *publishJob) { j.Stage = publishStageFetching }, false, "没有对应的审核卡"},
		{"automatic", func(j *publishJob) { j.AutoPublished = true }, false, "自动稿"},
		{"stale-cleanup", func(j *publishJob) { j.ReviewedBy = publishStaleCleanupActor }, false, ""},
		{"ordinary-update", func(j *publishJob) {}, true, ""},
		{"automatic-update", func(j *publishJob) { j.AutoPublished = true }, true, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := newPublishTestEnv(t)
			job, _, err := env.store.createSeeded("site:offline:card-refresh:"+tc.name, "https://card-refresh.invalid/example", nil)
			if err != nil {
				t.Fatal(err)
			}
			job, err = env.store.Update(job.ID, func(j *publishJob) {
				j.Stage = publishStagePublished
				j.Title = "离线测试"
				j.ReviewCoverImgKey = "cover"
				j.ReviewCardMsgID = "single"
				j.ReviewCardMsgIDs = map[string]string{"a": "group-a", "b": "group-b"}
				j.NotificationSeq = 9
				j.NotificationState = publishNotificationStatePending
				tc.change(j)
			})
			if err != nil {
				t.Fatal(err)
			}
			p := env.pipeline
			p.deliverySettings = nil
			var recalls, updates, sends int
			p.recallCard = func(context.Context, string) error {
				recalls++
				return errors.New("simulated recall failure")
			}
			p.updateCard = func(_ context.Context, id string, _ map[string]any) error {
				if id != job.ReviewCardMsgID {
					t.Errorf("updated %q", id)
				}
				updates++
				return nil
			}
			p.notifyCardWithID = func(context.Context, map[string]any) (string, error) { sends++; return "unexpected", nil }
			p.notifyCard = func(context.Context, map[string]any) error { sends++; return nil }
			p.notify = func(context.Context, string) error { sends++; return nil }
			wantIDs := maps.Clone(job.ReviewCardMsgIDs)
			got, callErr := p.refreshReviewCard(context.Background(), job.ID, !tc.inPlace)
			saved, err := env.store.ByID(job.ID)
			if err != nil {
				t.Fatal(err)
			}
			wantUpdates := 0
			if tc.inPlace {
				wantUpdates = 1
			}
			if tc.inPlace != (callErr == nil) || (tc.wantErr != "" && (callErr == nil || !strings.Contains(callErr.Error(), tc.wantErr))) {
				t.Errorf("refresh error = %v", callErr)
			}
			if recalls != 0 || sends != 0 || updates != wantUpdates {
				t.Errorf("recalls=%d sends=%d updates=%d", recalls, sends, updates)
			}
			for where, actual := range map[string]publishJob{"returned": got, "stored": saved} {
				if actual.ID != job.ID || actual.Stage != job.Stage || actual.ReviewCardMsgID != job.ReviewCardMsgID ||
					!maps.Equal(actual.ReviewCardMsgIDs, wantIDs) || actual.NotificationSeq != job.NotificationSeq || actual.NotificationState != job.NotificationState {
					t.Errorf("%s stage=%v legacy=%q groups=%v seq=%d state=%v", where, actual.Stage, actual.ReviewCardMsgID, actual.ReviewCardMsgIDs, actual.NotificationSeq, actual.NotificationState)
				}
			}
		})
	}
}

func TestReviewCardResendCannotRecallAnotherJobsCard(t *testing.T) {
	t.Run("两任务共用第二群", func(t *testing.T) { checkSharedReviewCardResend(t, false) })
	t.Run("较早的独立卡排在共用卡前面", func(t *testing.T) { checkSharedReviewCardResend(t, true) })
}

func checkSharedReviewCardResend(t *testing.T, earlier bool) {
	t.Helper()
	t.Setenv(publishNotificationAppsEnv, `[{"id":"fixture","name":"合成应用","app_id":"cli_fixture","app_secret":"test-only"}]`)
	env := newPublishTestEnv(t)
	p := env.pipeline
	p.deliverySettings = newPublishDeliverySettingsStore("")
	add := func(name, second string) publishJob {
		t.Helper()
		job, _, err := env.store.createSeeded("site:offline:"+name, "https://card-refresh.invalid/"+name, nil)
		if err != nil {
			t.Fatal(err)
		}
		job, err = env.store.Update(job.ID, func(j *publishJob) {
			j.CreatedAt = "2026-10-12T01:00:00Z"
			j.Stage = publishStagePublished
			j.ReviewDeliveryAppID = "fixture"
			j.ReviewDeliveryChatIDs = []string{"a", "b"}
			j.ReviewCardMsgIDs = map[string]string{"a": name, "b": second}
		})
		if err != nil {
			t.Fatal(err)
		}
		return job
	}
	check := func(job publishJob) error {
		p.reviewCardUpdateMu.Lock()
		defer p.reviewCardUpdateMu.Unlock()
		return p.checkReviewCardResend(job)
	}
	if earlier {
		add("older", "independent")
	}
	anchor := add("first", "shared")
	if err := check(anchor); err != nil {
		t.Fatalf("没有共用卡时应允许普通重发：%v", err)
	}
	peer := add("second", "shared")
	if err := check(anchor); err == nil {
		t.Fatal("同一批任务仍在使用第二群的卡，不能先撤后更新")
	}
	if _, err := p.refreshReviewCard(context.Background(), anchor.ID, true); err == nil {
		t.Fatal("重发应在撤卡前被拒绝")
	}
	for _, job := range []publishJob{anchor, peer} {
		stored, err := env.store.ByID(job.ID)
		if err != nil || !maps.Equal(stored.ReviewCardMsgIDs, job.ReviewCardMsgIDs) {
			t.Fatalf("拒绝重发后任务 %d 的卡片记录应保持原样，err=%v", job.ID, err)
		}
	}
}
