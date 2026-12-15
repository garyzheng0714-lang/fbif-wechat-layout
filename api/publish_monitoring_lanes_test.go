package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestPublishMonitoringExternalLanesGolden 监控里第三方平台这一块的样子：每种 lane 状态（分发服务的、云梭旧的）、
// 外发卡和待修改提醒两条持久通知、等号登录、还会自己重推、人工发的号、草稿读回对不上。
// 监控代码整理时 JSON 一个字节都不能变；真要改，看过确认后 GOLDEN_UPDATE=1 go test -run TestPublishMonitoringExternalLanesGolden 重写。
func TestPublishMonitoringExternalLanesGolden(t *testing.T) {
	t.Setenv(deploymentWritesPausedEnv, "0")
	now := time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)
	at := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }

	plain := testArticleAccount("recPlain", "toutiao", false)
	plain.Login, plain.LoginCheckedAt = externalAccountLoggedIn, now.Add(-48*time.Hour)
	auto := testArticleAccount("recAuto", "baijiahao", true)
	auto.Login, auto.LoginCheckedAt = "要登录", now.Add(-time.Hour)
	manual := testArticleAccount("recManual", "zhihu", false)
	manual.Status = externalAccountManual
	setTestExternalAccounts(t, plain, auto, manual)

	robot := func(account, state string) publishExternalLane {
		return publishExternalLane{
			AccountID: account, Name: "平台", Driver: externalDriverRobot, State: state, ContentPK: "pk", IntentKey: "ik-" + account,
			RequestedBy: "ou_editor", RequestedAt: at(48 * time.Hour), IntentAt: at(47 * time.Hour), CompletedAt: at(2 * time.Hour),
		}
	}
	job := func(lanes ...publishExternalLane) publishJob {
		j := publishJob{
			Stage: publishStagePublished, SourceName: "FBIF食品饮料创新", FoodTalksSite: foodTalksSiteMain,
			CreatedAt: at(72 * time.Hour), UpdatedAt: at(30 * time.Minute),
		}
		j.ExternalDistributionLanes = lanes
		return j
	}
	scenarios := map[string][]publishJob{}
	for _, state := range []string{
		publishExternalDistributionQueued, publishExternalDistributionPushing, publishExternalDistributionPolling,
		publishExternalDistributionPublishing, publishExternalDistributionReviewing, publishExternalDistributionSucceeded,
		publishExternalDistributionRejected, publishExternalDistributionUnpublished, publishExternalDistributionDraftSaved,
		publishExternalDistributionReconciliationRequired, publishExternalDistributionFailed,
		publishExternalDistributionPartialFailed, "weird",
	} {
		scenarios["robot-"+state] = []publishJob{job(robot("recPlain", state))}
		legacy := robot("recPlain", state)
		legacy.Driver, legacy.IntentKey = "", ""
		scenarios["legacy-"+state] = []publishJob{job(legacy)}
	}
	exhausted := robot("recPlain", publishExternalDistributionFailed)
	exhausted.AutoRetries = len(externalAutoRetryDelays)
	scenarios["failed-retries-used-up"] = []publishJob{job(exhausted)}
	expired := robot("recPlain", publishExternalDistributionFailed)
	expired.RequestedAt, expired.IntentAt, expired.CompletedAt = at(9*24*time.Hour), at(9*24*time.Hour), at(8*24*time.Hour)
	scenarios["failed-past-retry-window"] = []publishJob{job(expired)}
	heldDraft := robot("recPlain", publishExternalDistributionDraftSaved)
	heldDraft.AutoRetries = len(externalAutoRetryDelays)
	scenarios["draft-saved-retries-used-up"] = []publishJob{job(heldDraft)}
	login := robot("recAuto", publishExternalDistributionFailed)
	login.LoginRequired, login.RequestedBy = true, publishExternalAutoActor
	loginJobs := []publishJob{job(login), job(login)}
	loginJobs[0].ID, loginJobs[1].ID = 1, 2
	scenarios["login-waiting"] = loginJobs
	scenarios["manual-account-failed"] = []publishJob{job(robot("recManual", publishExternalDistributionFailed))}
	scenarios["unknown-account-failed"] = []publishJob{job(robot("recGone", publishExternalDistributionFailed))}
	stalePublishing := robot("recPlain", publishExternalDistributionPublishing)
	stalePublishing.CompletedAt = ""
	slowReviewing := robot("recAuto", publishExternalDistributionReviewing)
	slowReviewing.CompletedAt = at(30 * time.Hour)
	scenarios["publishing-stale-and-reviewing-slow"] = []publishJob{job(stalePublishing, slowReviewing)}
	mixed := job(robot("recPlain", publishExternalDistributionReconciliationRequired), robot("recAuto", publishExternalDistributionPushing))
	mixed.UpdatedAt = at(3 * time.Hour)
	scenarios["mixed-reconcile-and-pushing"] = []publishJob{mixed}
	mismatch := robot("recPlain", publishExternalDistributionSucceeded)
	mismatch.Fidelity = publishExternalFidelity{CheckedAt: at(time.Hour), Note: "草稿读回对不上：小标题少了 1 处"}
	unread := robot("recAuto", publishExternalDistributionSucceeded)
	unread.Fidelity = publishExternalFidelity{Attempts: externalFidelityMaxAttempts, LastTriedAt: at(time.Hour)}
	scenarios["fidelity"] = []publishJob{job(mismatch, unread)}
	for _, state := range []string{publishExternalCardPending, publishExternalCardSending, publishExternalCardDeadLetter, publishExternalCardExpired} {
		card := job(robot("recPlain", publishExternalDistributionSucceeded))
		card.ExternalDistributionCardState, card.ExternalDistributionCardError = state, "卡片没发出去"
		scenarios["card-"+state] = []publishJob{card}
		reminder := job(robot("recPlain", publishExternalDistributionSucceeded))
		reminder.ExternalDistributionReminder = publishExternalReminder{State: state, Error: "提醒没发出去"}
		scenarios["reminder-"+state] = []publishJob{reminder}
	}

	got := map[string]publishMonitoringStatus{}
	for name, jobs := range scenarios {
		for i := range jobs {
			if jobs[i].ID == 0 {
				jobs[i].ID = int64(i + 1)
			}
			jobs[i].SourceKey = "site:https://mp.weixin.qq.com/s/" + name + "-" + string(rune('a'+i))
		}
		path := filepath.Join(t.TempDir(), "jobs.json")
		raw, err := json.Marshal(publishJobDocument{NextID: int64(len(jobs) + 1), Jobs: jobs})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			t.Fatal(err)
		}
		got[name] = currentPublishMonitoring(newPublishJobStore(path), false, publishLineFailures{}, now)
	}
	body, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	body = append(body, '\n')
	golden := filepath.Join("testdata", "monitoring", "external-lanes.json")
	if os.Getenv("GOLDEN_UPDATE") != "" {
		if err := os.MkdirAll(filepath.Dir(golden), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(golden, body, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatalf("没有样本 %s：GOLDEN_UPDATE=1 go test -run TestPublishMonitoringExternalLanesGolden 生成后看过再提交", golden)
	}
	if !bytes.Equal(want, body) {
		t.Errorf("监控里第三方平台的样子变了（%s）；看过确认后用 GOLDEN_UPDATE=1 重写。第一处不同：\n%s", golden, firstDiffLine(string(want), string(body)))
	}
}
