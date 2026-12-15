package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"
	"time"
)

// publishedWithPlatformsJob 流水线发出去的自家原创，头条号、百家号都经分发服务发出去了（fake 当场发布）；FoodTalks 现稿就是
// 这篇排出来的样子，重新抓取能对得上。再加几条不该更新的 lane：没发出去的、人工登记的、云梭旧的。
func publishedWithPlatformsJob(t *testing.T) (*publishTestEnv, *fakeDistributionRobot, publishJob) {
	t.Helper()
	setTestDistributionAccounts(t)
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer_1")
	env := newPublishTestEnv(t)
	env.ft.forbidPublish = false
	robot := useFakeRobot(env)
	env.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
		return publishFetchedArticle{Title: "中国食品品牌如何用产品创新打开新市场", SourceName: "FBIF食品饮料创新", DeclaredOriginal: true,
			CanonicalURL: articleURL, BlocksJSON: testPublishBlocksJSON}, nil
	}
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "ou_reviewer_1", ""); err != nil {
		t.Fatal(err)
	}
	published := mustJob(t, env, job.ID)
	seedSourceResyncLiveNews(t, env, published, "")
	if _, err := env.pipeline.requestExternalDistribution(published.ID, "ou_reviewer_1", publishExternalDistributionCardVersion(published)); err != nil {
		t.Fatal(err)
	}
	got := mustJob(t, env, job.ID)
	for _, id := range []string{testToutiaoAccountID, testBaijiaAccountID} {
		if lane := mustLane(t, got, id); lane.State != publishExternalDistributionSucceeded || lane.IntentKey == "" {
			t.Fatalf("准备：%s 应已发布：%+v", id, lane)
		}
	}
	failed := testLane("recFailed0000001", "没发出去的", publishExternalDistributionFailed)
	failed.Driver, failed.IntentKey = externalDriverRobot, "job-x.failed"
	manual := testLane("recManual0000001", "人工发的", publishExternalLaneManual)
	legacy := yunsuoLegacyLane("recYunsuo0000001", "云梭旧", publishExternalDistributionSucceeded)
	return env, robot, setTestLanes(t, env, job.ID, append(got.ExternalDistributionLanes, failed, manual, legacy)...)
}

// addTencentLane 再加一条已经经分发服务发到腾讯号的 lane（腾讯号 2026-11-21 起人工发，之前发出去的还在）。
func addTencentLane(t *testing.T, env *publishTestEnv, robot *fakeDistributionRobot, job publishJob) publishJob {
	t.Helper()
	setTestExternalAccounts(t, testArticleAccount(testToutiaoAccountID, "toutiao", false), testArticleAccount(testBaijiaAccountID, "baijiahao", false),
		testArticleAccount(testTencentAccountID, "tencent", false))
	lane := mustLane(t, job, testBaijiaAccountID)
	var payload robotDraftPayload
	if err := json.Unmarshal([]byte(lane.PayloadJSON), &payload); err != nil {
		t.Fatal(err)
	}
	payload.Platform = "tencent"
	raw, _ := json.Marshal(payload)
	lane.AccountID, lane.Name, lane.PayloadJSON = testTencentAccountID, "腾讯号 · FBIF", string(raw)
	lane.IntentKey = strings.Replace(lane.IntentKey, testBaijiaAccountID, testTencentAccountID, 1)
	robot.remember(lane.IntentKey, robot.records[mustLane(t, job, testBaijiaAccountID).IntentKey])
	return setTestLanes(t, env, job.ID, append(job.ExternalDistributionLanes, lane)...)
}

// wantUpdatePayload 现在存草稿会送的标题和正文（buildRobotDraftPayload），在原文上更新必须送同一份。
func wantUpdatePayload(t *testing.T, env *publishTestEnv, job publishJob, accountID string) robotDraftPayload {
	t.Helper()
	snapshot, err := env.pipeline.publishedNewsSnapshotForDistribution(context.Background(), job)
	if err != nil {
		t.Fatal(err)
	}
	_, profile, ok := robotLanePayload(mustLane(t, job, accountID))
	if !ok {
		t.Fatalf("%s 的 lane 读不出平台", accountID)
	}
	draft, _ := externalDraftFor(snapshot, accountID)
	payload, err := buildRobotDraftPayload(snapshot, profile, draft, nil)
	if err != nil {
		t.Fatal(err)
	}
	return payload
}

// TestUpdateLatestUpdatesPublishedPlatformsAfterFoodTalks 2026-11-30 用户：「这个有办法做到卡片里吗， 我点按钮了之后，所有分发平台
// 更新最新的」。卡片「更新到最新」先覆盖 FoodTalks，改好了只把经分发服务发出去的平台排上，调之前先落盘 updating，送的标题和正文
// 就是现在存草稿会送的那份；做成了记已更新、卡片每个平台一行。之后跟进不再调。
func TestUpdateLatestUpdatesPublishedPlatformsAfterFoodTalks(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	env.pipeline.fetch = func(context.Context, string) (publishFetchedArticle, error) {
		return publishFetchedArticle{Title: job.Title, SourceName: job.SourceName, DeclaredOriginal: true, CanonicalURL: job.SourceURL,
			BlocksJSON: `[{"k":"p","text":"公众号刚刚改了错字的正文"}]`}, nil
	}
	env.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		return successfulPublishRenderResult(`<section><p>公众号刚刚改了错字的正文</p></section>`, testPublishResolvedRule()), nil
	}
	robot.updateFor = func(call robotUpdateCall) (robotUpdateReply, error) {
		for _, lane := range mustJob(t, env, job.ID).ExternalDistributionLanes {
			if lane.IntentKey == call.Key && (lane.Update.State != externalUpdateUpdating || lane.Update.IntentAt == "") {
				t.Errorf("调分发服务之前先落盘 updating：%+v", lane.Update)
			}
		}
		return robotUpdateReply{Record: testRobotUpdateRecord(robot.records[call.Key], "upd-"+call.Platform, robotActionDone, "by_us")}, nil
	}
	_, beforePUT := env.ft.counts()

	if _, err := env.pipeline.requestSourceResync(job.ID, "ou_resync_editor", publishUpdateLatestCardVersion(job)); err != nil {
		t.Fatal(err)
	}
	got := mustJob(t, env, job.ID)
	if _, afterPUT := env.ft.counts(); got.SourceResyncState != publishSourceResyncSucceeded || afterPUT != beforePUT+1 {
		t.Fatalf("FoodTalks 照旧覆盖同一篇：state=%s err=%s", got.SourceResyncState, got.SourceResyncError)
	}
	if len(robot.updates) != 2 {
		t.Fatalf("只更新经分发服务发出去的两个平台：%+v", robot.updates)
	}
	for i, id := range []string{testToutiaoAccountID, testBaijiaAccountID} {
		call, lane := robot.updates[i], mustLane(t, got, id)
		want := wantUpdatePayload(t, env, got, id)
		if call.Key != lane.IntentKey || call.Platform != want.Platform || call.Req.Actor != "ou_resync_editor" || call.Req.DryRun ||
			call.Req.Title != want.Title || !reflect.DeepEqual(call.Req.Blocks, want.Blocks) {
			t.Fatalf("%s 按原来的键、送现在存草稿会送的标题和正文：%+v want title=%q", id, call, want.Title)
		}
		if lane.Update.State != externalUpdateUpdated || lane.Update.ActionID != "upd-"+want.Platform || lane.Update.CompletedAt == "" ||
			lane.Update.RequestedBy != "ou_resync_editor" || lane.State != publishExternalDistributionSucceeded {
			t.Fatalf("%s 记已更新、lane 本身不变：%+v", id, lane)
		}
	}
	for _, id := range []string{"recFailed0000001", "recManual0000001", "recYunsuo0000001"} {
		if lane := mustLane(t, got, id); lane.Update != (publishExternalUpdate{}) {
			t.Fatalf("没发出去的、人工发的、云梭旧的不碰：%+v", lane)
		}
	}
	content := fmt.Sprint(reviewCardUpdateLatestStatus(got)["content"])
	if !strings.Contains(content, "FoodTalks 已更新") || !strings.Contains(content, "<font color='green'>头条号 已更新</font>") ||
		!strings.Contains(content, "<font color='green'>百家号 已更新</font>") || strings.Contains(content, "人工发的") {
		t.Fatalf("卡片 FoodTalks 一行、更新了的平台各一行: %s", content)
	}

	env.pipeline.followRobotLanes()
	env.pipeline.recoverExternalDistribution(mustJob(t, env, job.ID))
	if len(robot.updates) != 2 {
		t.Fatalf("定了就不再调：%+v", robot.updates)
	}
}

// TestUpdateLatestFoodTalksAlreadyLatestStillUpdatesPlatforms FoodTalks 本来就是最新的（不 PUT）也算改好了：平台照样排上；
// 平台上本来就是这一版的记已是最新。
func TestUpdateLatestFoodTalksAlreadyLatestStillUpdatesPlatforms(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	robot.updateFor = func(call robotUpdateCall) (robotUpdateReply, error) {
		return robotUpdateReply{Record: testRobotUpdateRecord(robot.records[call.Key], "upd-"+call.Platform, robotActionDone, "already")}, nil
	}
	_, beforePUT := env.ft.counts()
	if _, err := env.pipeline.requestSourceResync(job.ID, "ou_resync_editor", publishUpdateLatestCardVersion(job)); err != nil {
		t.Fatal(err)
	}
	got := mustJob(t, env, job.ID)
	if _, afterPUT := env.ft.counts(); got.SourceResyncState != publishSourceResyncSucceeded || afterPUT != beforePUT {
		t.Fatalf("FoodTalks 本来就是最新的，不 PUT：state=%s err=%s put=%d→%d", got.SourceResyncState, got.SourceResyncError, beforePUT, afterPUT)
	}
	if len(robot.updates) != 2 {
		t.Fatalf("平台照样排上：%+v", robot.updates)
	}
	for _, id := range []string{testToutiaoAccountID, testBaijiaAccountID} {
		if lane := mustLane(t, got, id); lane.Update.State != externalUpdateAlready {
			t.Fatalf("平台上本来就是这一版记已是最新：%+v", lane.Update)
		}
	}
	if content := fmt.Sprint(reviewCardUpdateLatestStatus(got)["content"]); !strings.Contains(content, "<font color='green'>百家号 已是最新</font>") {
		t.Fatalf("卡片写已是最新: %s", content)
	}
}

// TestUpdateLatestFoodTalksFailureLeavesPlatforms FoodTalks 没改成（后台有人改过正文）就不碰平台。
func TestUpdateLatestFoodTalksFailureLeavesPlatforms(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	seedSourceResyncLiveNews(t, env, job, `<p>运营在 CMS 手工修改的正文</p>`)
	if _, err := env.pipeline.requestSourceResync(job.ID, "ou_resync_editor", publishUpdateLatestCardVersion(job)); err != nil {
		t.Fatal(err)
	}
	got := mustJob(t, env, job.ID)
	if got.SourceResyncState != publishSourceResyncFailed || len(robot.updates) != 0 {
		t.Fatalf("FoodTalks 没改成，平台一个不调：state=%s updates=%+v", got.SourceResyncState, robot.updates)
	}
	for _, lane := range got.ExternalDistributionLanes {
		if lane.Update != (publishExternalUpdate{}) {
			t.Fatalf("平台不排上：%+v", lane)
		}
	}
	if content := fmt.Sprint(reviewCardUpdateLatestStatus(got)["content"]); !strings.HasPrefix(content, "<font color='red'>FoodTalks 没更新上：") || strings.Contains(content, "头条号") {
		t.Fatalf("卡片只写 FoodTalks 没更新上: %s", content)
	}
}

// TestExternalUpdateNotSupportedAndRejected 腾讯号回 501 not_supported、平台不让改回 422：记没更新上、写原因，不再调；
// 其他平台照样更新。
func TestExternalUpdateNotSupportedAndRejected(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	job = addTencentLane(t, env, robot, job)
	robot.updateFor = func(call robotUpdateCall) (robotUpdateReply, error) {
		switch call.Platform {
		case "tencent":
			return robotUpdateReply{}, &robotRejectedError{Status: 501, Code: "not_supported", Message: "腾讯号还没接上「更新」"}
		case "baijiahao":
			return robotUpdateReply{}, &robotRejectedError{Status: 422, Code: "platform_rejected", Message: "这篇的修改次数用完了"}
		}
		return robotUpdateReply{Record: testRobotUpdateRecord(robot.records[call.Key], "upd-1", robotActionDone, "by_us")}, nil
	}
	if _, err := env.pipeline.requestExternalUpdates(job.ID, "admin"); err != nil {
		t.Fatal(err)
	}
	got := mustJob(t, env, job.ID)
	if lane := mustLane(t, got, testTencentAccountID); lane.Update.State != externalUpdateFailed || lane.Update.Error != "这个平台要人到后台改" {
		t.Fatalf("腾讯号不支持：%+v", lane.Update)
	}
	if lane := mustLane(t, got, testBaijiaAccountID); lane.Update.State != externalUpdateFailed || lane.Update.Error != "这篇的修改次数用完了" {
		t.Fatalf("平台不让改写平台原话：%+v", lane.Update)
	}
	if lane := mustLane(t, got, testToutiaoAccountID); lane.Update.State != externalUpdateUpdated {
		t.Fatalf("其他平台照样更新：%+v", lane.Update)
	}
	content := fmt.Sprint(reviewCardUpdateLatestStatus(got)["content"])
	if !strings.Contains(content, "<font color='red'>腾讯号 没更新上：这个平台要人到后台改</font>") ||
		!strings.Contains(content, "<font color='red'>百家号 没更新上：这篇的修改次数用完了</font>") {
		t.Fatalf("卡片写平台名和原因: %s", content)
	}
	calls := len(robot.updates)
	env.pipeline.followRobotLanes()
	env.pipeline.recoverExternalDistribution(got)
	if len(robot.updates) != calls {
		t.Fatalf("没更新上的不自动再调：%+v", robot.updates)
	}
}

// TestExternalUpdateDoingIsFollowedNeverResent 分发服务还在改（202 doing）：留在更新中，跟进每轮只 GET、不再调；做完了改成已更新。
// 调了没拿到回答的（断网、超时）也只 GET：只认不是上一次请求的那条更新动作，一小时还没有就记没改。
func TestExternalUpdateDoingIsFollowedNeverResent(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	clock := newCSTClock("2026-11-30 10:00")
	env.pipeline.now = func() time.Time { return clock.now }
	robot.updateFor = func(call robotUpdateCall) (robotUpdateReply, error) {
		return robotUpdateReply{Record: testRobotUpdateRecord(robot.records[call.Key], "upd-doing-"+call.Platform, robotActionDoing, "")}, nil
	}
	if _, err := env.pipeline.requestExternalUpdates(job.ID, "admin"); err != nil {
		t.Fatal(err)
	}
	got := mustJob(t, env, job.ID)
	lane := mustLane(t, got, testBaijiaAccountID)
	if lane.Update.State != externalUpdateUpdating || lane.Update.ActionID != "upd-doing-baijiahao" {
		t.Fatalf("还在改留在更新中、记下动作编号：%+v", lane.Update)
	}
	if outcome := env.pipeline.handleUpdateLatestCardAction(got, "ou_reviewer_1", publishUpdateLatestCardVersion(got)); outcome.toastContent != "文章正在更新，请稍候" {
		t.Fatalf("平台还在更新时点卡片不受理：%+v", outcome)
	}
	if _, err := env.pipeline.requestExternalUpdates(job.ID, "admin"); err == nil || !strings.Contains(err.Error(), "还在更新") {
		t.Fatalf("平台还在更新时管理员也不能再排：%v", err)
	}

	gets := len(robot.gets)
	env.pipeline.followRobotLanes()
	env.pipeline.recoverExternalDistribution(mustJob(t, env, job.ID))
	if len(robot.updates) != 2 || len(robot.gets) != gets+2 || mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID).Update.State != externalUpdateUpdating {
		t.Fatalf("跟进只 GET、不再调：updates=%d gets=%v", len(robot.updates), robot.gets[gets:])
	}
	robot.remember(lane.IntentKey, testRobotUpdateRecord(robot.records[lane.IntentKey], "upd-doing-baijiahao", robotActionDone, "by_us"))
	env.pipeline.followRobotLanes()
	if lane := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID); lane.Update.State != externalUpdateUpdated {
		t.Fatalf("做完了改成已更新：%+v", lane.Update)
	}

	// 第二次：调了没拿到回答。记录里只有上一次的更新动作，不当成这次的；一小时还没有就记没改。
	robot.updateFor = func(robotUpdateCall) (robotUpdateReply, error) {
		return robotUpdateReply{}, &robotUncertainError{Cause: "超时"}
	}
	toutiaoKey := mustLane(t, got, testToutiaoAccountID).IntentKey
	robot.remember(toutiaoKey, testRobotUpdateRecord(robot.records[toutiaoKey], "upd-doing-toutiao", robotActionDone, "by_us"))
	env.pipeline.followRobotLanes()
	if _, err := env.pipeline.requestExternalUpdates(job.ID, "admin"); err != nil {
		t.Fatal(err)
	}
	lane = mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID)
	if lane.Update.State != externalUpdateUpdating || lane.Update.ActionID != "" || lane.Update.PreviousActionID != "upd-doing-baijiahao" {
		t.Fatalf("没拿到回答留在更新中，记着上一次的动作：%+v", lane.Update)
	}
	env.pipeline.followRobotLanes()
	if lane := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID); lane.Update.State != externalUpdateUpdating {
		t.Fatalf("上一次的更新动作不算这次的：%+v", lane.Update)
	}
	clock.now = clock.now.Add(externalUpdateLostAfter)
	env.pipeline.followRobotLanes()
	if lane := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID); lane.Update.State != externalUpdateFailed || !strings.Contains(lane.Update.Error, "没有这次更新的记录") {
		t.Fatalf("一小时分发服务那边还没有这次的更新，记没改：%+v", lane.Update)
	}
	if len(robot.updates) != 4 {
		t.Fatalf("每次请求每个平台只调一次：%d", len(robot.updates))
	}
}

// TestRobotUpdateResultOf 分发服务的回答怎么落到这次更新上。
func TestRobotUpdateResultOf(t *testing.T) {
	base := testRobotPublishRecord(testRobotArticleID, robotStatePublished, "https://baijiahao.baidu.com/s?id=1")
	withUpdate := func(id, status, outcome string) robotDraftRecord {
		return testRobotUpdateRecord(base, id, status, outcome)
	}
	failedRecord := withUpdate("upd-2", robotActionFailed, "")
	failedRecord.Actions[len(failedRecord.Actions)-1].Error = "分发服务在点下去之前重启了，没点，可以再按"
	lane := publishExternalLane{Update: publishExternalUpdate{State: externalUpdateUpdating, PreviousActionID: "upd-1"}}
	known := publishExternalLane{Update: publishExternalUpdate{State: externalUpdateUpdating, ActionID: "upd-2"}}
	for _, tc := range []struct {
		name   string
		lane   publishExternalLane
		record robotDraftRecord
		err    error
		want   externalUpdateResult
	}{
		{"做成了", lane, withUpdate("upd-2", robotActionDone, "by_us"), nil, externalUpdateResult{State: externalUpdateUpdated, ActionID: "upd-2"}},
		{"平台上本来就是", lane, withUpdate("upd-2", robotActionDone, "already"), nil, externalUpdateResult{State: externalUpdateAlready, ActionID: "upd-2"}},
		{"还在点", lane, withUpdate("upd-2", robotActionPending, ""), nil, externalUpdateResult{State: externalUpdateUpdating, ActionID: "upd-2"}},
		{"没做成", lane, failedRecord, nil, externalUpdateResult{State: externalUpdateFailed, Reason: "分发服务在点下去之前重启了，没点，可以再按", ActionID: "upd-2"}},
		{"只有上一次的", lane, withUpdate("upd-1", robotActionDone, "by_us"), nil, externalUpdateResult{State: externalUpdateUpdating}},
		{"只有发布动作", lane, base, nil, externalUpdateResult{State: externalUpdateUpdating}},
		{"按编号认", known, testRobotUpdateRecord(withUpdate("upd-2", robotActionDone, "by_us"), "upd-3", robotActionDoing, ""), nil,
			externalUpdateResult{State: externalUpdateUpdated, ActionID: "upd-2"}},
		{"不支持", lane, robotDraftRecord{}, &robotRejectedError{Status: 501, Code: "not_supported", Message: "腾讯号还没接上「更新」"},
			externalUpdateResult{State: externalUpdateFailed, Reason: "这个平台要人到后台改"}},
		{"没登录", lane, robotDraftRecord{}, &robotRejectedError{Status: 503, Code: robotLoginRequired, Message: "要登录"},
			externalUpdateResult{State: externalUpdateFailed, Reason: "分发服务器上这个号没登录"}},
		{"不是已发布", lane, robotDraftRecord{}, &robotRejectedError{Status: 409, Code: "wrong_state", Message: "这篇在百家号上现在是「草稿」，不能更新"},
			externalUpdateResult{State: externalUpdateFailed, Reason: "这篇在百家号上现在是「草稿」，不能更新"}},
		{"等人", lane, robotDraftRecord{}, &robotReconcileError{Code: "needs_reconcile", Message: "对不上"},
			externalUpdateResult{State: externalUpdateFailed, Reason: "对不上；请到后台核对"}},
		{"查无此键", lane, robotDraftRecord{}, errRobotDraftNotFound, externalUpdateResult{State: externalUpdateFailed, Reason: "分发工具里查不到这篇的记录"}},
		{"说不准", lane, robotDraftRecord{}, &robotUncertainError{Cause: "超时"}, externalUpdateResult{State: externalUpdateUpdating, Reason: "分发工具没有给出确定结果：超时"}},
		{"说不准带记录", lane, robotDraftRecord{}, &robotUncertainError{Cause: "平台出错", Record: ptrTo(withUpdate("upd-2", robotActionDoing, ""))},
			externalUpdateResult{State: externalUpdateUpdating, ActionID: "upd-2"}},
	} {
		if got := robotUpdateResultOf(tc.lane, tc.record, tc.err); got != tc.want {
			t.Errorf("%s：%+v want %+v", tc.name, got, tc.want)
		}
	}
}

func ptrTo[T any](v T) *T { return &v }

// TestExternalUpdateAdminEndpoint 管理员只做第二步：dry_run 只问分发服务比一比、什么也不记；真做和卡片同一段。
func TestExternalUpdateAdminEndpoint(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	mux := newPublishTestMux(t, env)
	target := fmt.Sprintf("/api/publish/jobs/%d/external/update", job.ID)

	if rec := doPublishReq(mux, http.MethodPost, target, `{"dry_run":true}`, false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("没有管理员令牌 401：%d %s", rec.Code, rec.Body.String())
	}
	if rec := doPublishReq(mux, http.MethodPost, target, `{"dry_run":"yes"}`, true); rec.Code != http.StatusBadRequest {
		t.Fatalf("请求体不对 400：%d %s", rec.Code, rec.Body.String())
	}
	before := mustJob(t, env, job.ID)
	dry := doPublishReq(mux, http.MethodPost, target, `{"dry_run":true}`, true)
	var preview struct {
		DryRun bool                    `json:"dry_run"`
		Lanes  []externalUpdatePreview `json:"lanes"`
	}
	if dry.Code != http.StatusOK || json.Unmarshal(dry.Body.Bytes(), &preview) != nil || !preview.DryRun || len(preview.Lanes) != 2 {
		t.Fatalf("dry_run 回每个能更新的平台：%d %s", dry.Code, dry.Body.String())
	}
	for _, lane := range preview.Lanes {
		if lane.Error != "" || fmt.Sprint(lane.Changes) != "[正文第 3 段改了]" || lane.Remaining == nil || *lane.Remaining != 2 || fmt.Sprint(lane.Found) != "[修改]" {
			t.Fatalf("dry_run 带回分发服务比出来的差别：%+v", lane)
		}
	}
	for _, call := range robot.updates {
		if !call.Req.DryRun || call.Req.Actor != "" {
			t.Fatalf("dry_run 只问不改、不带 actor：%+v", call)
		}
	}
	if after := mustJob(t, env, job.ID); !reflect.DeepEqual(after.ExternalDistributionLanes, before.ExternalDistributionLanes) ||
		!reflect.DeepEqual(after.ExternalDistributionDrafts, before.ExternalDistributionDrafts) || after.ExternalDistributionCardState != before.ExternalDistributionCardState {
		t.Fatalf("dry_run 什么也不记")
	}

	rec := doPublishReq(mux, http.MethodPost, target, "", true)
	var real struct {
		Lanes []struct {
			AccountID   string `json:"account_id"`
			UpdateState string `json:"update_state"`
		} `json:"lanes"`
	}
	if rec.Code != http.StatusAccepted || json.Unmarshal(rec.Body.Bytes(), &real) != nil || len(real.Lanes) != 2 {
		t.Fatalf("真做受理，回每个平台：%d %s", rec.Code, rec.Body.String())
	}
	got := mustJob(t, env, job.ID)
	if len(robot.updates) != 4 || robot.updates[2].Req.DryRun || robot.updates[2].Req.Actor != "admin" ||
		mustLane(t, got, testToutiaoAccountID).Update.State != externalUpdateUpdated || got.SourceResyncState != "" {
		t.Fatalf("真做记在每个平台上，FoodTalks 不动：updates=%+v state=%s", robot.updates, got.SourceResyncState)
	}

	other := createPublishedDistributionJobWithKey(t, env, "site:no-platforms", "FBIF食品饮料创新")
	if rec := doPublishReq(mux, http.MethodPost, fmt.Sprintf("/api/publish/jobs/%d/external/update", other.ID), "", true); rec.Code != http.StatusConflict ||
		!strings.Contains(rec.Body.String(), "没有经分发工具发出去") {
		t.Fatalf("没有发出去的平台 409：%d %s", rec.Code, rec.Body.String())
	}
}

// TestExternalUpdatesRecoverQueuedOnRestart 排上了还没调分发服务就退出的：重启接着调；调过的（updating）由跟进去查、不再调。
func TestExternalUpdatesRecoverQueuedOnRestart(t *testing.T) {
	env, robot, job := publishedWithPlatformsJob(t)
	queued, swapped, err := env.store.UpdateIf(job.ID, func(publishJob) bool { return true }, func(current *publishJob) {
		queueExternalUpdates(current, "ou_reviewer_1", "2026-11-30T02:00:00Z")
		for i := range current.ExternalDistributionLanes {
			if current.ExternalDistributionLanes[i].AccountID == testToutiaoAccountID {
				current.ExternalDistributionLanes[i].Update.State = externalUpdateUpdating
			}
		}
	})
	if err != nil || !swapped {
		t.Fatal(err)
	}
	env.pipeline.recoverExternalDistribution(queued)
	if len(robot.updates) != 1 || robot.updates[0].Platform != "baijiahao" || robot.updates[0].Req.Actor != "ou_reviewer_1" {
		t.Fatalf("只接着调排上了的：%+v", robot.updates)
	}
	if lane := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID); lane.Update.State != externalUpdateUpdated {
		t.Fatalf("接着调完记已更新：%+v", lane.Update)
	}
}
