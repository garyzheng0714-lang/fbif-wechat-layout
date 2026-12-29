package main

import (
	"testing"
	"time"
)

func TestExternalAutoRetryMissedDaytimeTick(t *testing.T) {
	setTestExternalAccounts(t, testArticleAccount(testBaijiaAccountID, "baijiahao", true))
	t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "test-reviewer")
	env := newPublishTestEnv(t)
	clock := useRetryClock(t, env, "2026-11-12 20:40")
	robot := useFakeRobot(env)
	robot.saveErr = &robotRejectedError{Status: 422, Code: "cover_too_small", Message: "封面太小"}
	job := createPublishedDistributionJob(t, env, "FBIF食品饮料创新")
	markAutoPending(t, env, job.ID, publishExternalAutoKindPublish)
	env.pipeline.runExternalAutoDistribution()
	failed := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID)
	at, ok := externalLaneNextAutoRetry(failed, testArticleAccount(testBaijiaAccountID, "baijiahao", true), clock.now)
	if !ok || !at.Equal(clock.now.Add(10*time.Minute)) {
		t.Fatalf("预期当天 20:50 到期，实际 %v, ok=%t", at, ok)
	}
	robot.saveErr = nil
	for _, when := range []string{"2026-11-12 21:00", "2026-11-13 08:59"} {
		clock.set(when)
		env.pipeline.retryExternalLanes()
		lane := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID)
		if lane.State != publishExternalDistributionFailed || lane.AutoRetries != 0 || lane.CompletedAt != failed.CompletedAt || len(robot.saves) != 1 || len(robot.publishes) != 0 {
			t.Fatalf("%s 不应受理逾期重推，重试 %d，存稿 %d，发布 %d", when, lane.AutoRetries, len(robot.saves), len(robot.publishes))
		}
	}
	clock.set("2026-11-13 09:00")
	env.pipeline.retryExternalLanes()
	env.pipeline.retryExternalLanes()
	got := mustLane(t, mustJob(t, env, job.ID), testBaijiaAccountID)
	if got.State != publishExternalDistributionSucceeded || got.AutoRetries != 1 || got.RequestedAt != failed.RequestedAt ||
		len(robot.saves) != 2 || len(robot.publishes) != 1 {
		t.Fatalf("白天应补推一次，存稿 %d，发布 %d", len(robot.saves), len(robot.publishes))
	}
}
