package main

import (
	"testing"
	"time"
)

func TestExternalAutoRetryChecksAgePerJob(t *testing.T) {
	for _, tc := range []struct {
		name string
		days int
		fail *robotRejectedError
	}{
		{"failed", 7, &robotRejectedError{Status: 422, Code: "cover_too_small", Message: "封面太小"}},
		{"login", 30, &robotRejectedError{Status: 503, Code: robotLoginRequired, Message: "没登录"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			account := testArticleAccount(testBaijiaAccountID, "baijiahao", true)
			setTestExternalAccounts(t, account)
			t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "test-reviewer")
			env := newPublishTestEnv(t)
			clock := useRetryClock(t, env, "2026-11-12 10:00")
			robot := useFakeRobot(env)
			robot.saveErr = tc.fail
			for _, key := range []string{"site:retry-age-a", "site:retry-age-b"} {
				job := createPublishedDistributionJobWithKey(t, env, key, "FBIF食品饮料创新")
				if _, err := env.pipeline.queueExternalDistribution(job.ID, publishExternalAutoActor, "", externalQueueAuto, nil); err != nil {
					t.Fatal(err)
				}
				lane := mustLane(t, mustJob(t, env, job.ID), account.ID)
				if lane.State != publishExternalDistributionFailed || lane.LoginRequired != (tc.fail.Code == robotLoginRequired) {
					t.Fatalf("未建立预期失败状态：%+v", lane)
				}
			}
			if len(robot.saves) != 2 || len(robot.publishes) != 0 {
				t.Fatalf("初次存稿 %d 次，发布 %d 次", len(robot.saves), len(robot.publishes))
			}

			// 两篇同时到达期限。无论遍历顺序如何，首篇存稿耗时一秒，轮到另一篇时已超期。
			start := clock.now.AddDate(0, 0, tc.days)
			clock.now = start
			account.Login, account.LoginCheckedAt = externalAccountLoggedIn, start.Add(-time.Minute).UTC()
			setTestExternalAccounts(t, account)
			robot.saveErr = nil
			env.pipeline.now = func() time.Time {
				if len(robot.saves) > 2 {
					clock.now = start.Add(time.Second)
				}
				return clock.now
			}
			env.pipeline.retryExternalLanes()
			if len(robot.saves) != 3 || len(robot.publishes) != 1 {
				t.Fatalf("恰满 %d 天只应重推首篇，实际重试存稿 %d 次，发布 %d 次", tc.days, len(robot.saves)-2, len(robot.publishes))
			}
		})
	}
}
