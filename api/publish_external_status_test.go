package main

import (
	"fmt"
	"testing"
)

// TestExternalPlatformStatusFlags 状态字只在 publish_external_status.go 定：卡片按 Failed 写「重新同步」，
// 侧边栏网页按 Busy 接着取，不再按状态字认（以前卡片认「失败」、网页抄了一份「排队中/同步中/发布中/平台审核中」）。
func TestExternalPlatformStatusFlags(t *testing.T) {
	setTestDistributionAccounts(t)
	toutiao := externalAccount{ID: testToutiaoAccountID, Platform: "toutiao", Name: "头条号"}
	auto := toutiao
	auto.Auto = true
	cases := []struct {
		lane   *publishExternalLane
		target externalAccount
		job    publishJob
		want   string
	}{
		{nil, toutiao, publishJob{}, "未同步 busy=false failed=false"},
		{nil, auto, publishJob{publishJobExternalOutbox: publishJobExternalOutbox{ExternalDistributionAutoPending: publishExternalAutoKindPublish}}, "排队中 busy=true failed=false"},
		{&publishExternalLane{State: publishExternalDistributionQueued, Driver: externalDriverRobot}, toutiao, publishJob{}, "同步中 busy=true failed=false"},
		{&publishExternalLane{State: publishExternalDistributionPublishing, Driver: externalDriverRobot}, toutiao, publishJob{}, "发布中 busy=true failed=false"},
		{&publishExternalLane{State: publishExternalDistributionReviewing, Driver: externalDriverRobot}, toutiao, publishJob{}, "平台审核中 busy=true failed=false"},
		{&publishExternalLane{State: publishExternalDistributionSucceeded, Driver: externalDriverRobot}, toutiao, publishJob{}, "已发布 busy=false failed=false"},
		{&publishExternalLane{State: publishExternalDistributionRejected, Driver: externalDriverRobot}, toutiao, publishJob{}, "未通过 busy=false failed=false"},
		{&publishExternalLane{State: publishExternalDistributionFailed, Driver: externalDriverRobot}, toutiao, publishJob{}, "失败 busy=false failed=true"},
		{&publishExternalLane{State: publishExternalDistributionFailed}, toutiao, publishJob{}, "失败 busy=false failed=true"},
		{&publishExternalLane{State: publishExternalDistributionReconciliationRequired}, toutiao, publishJob{}, "待核对 busy=false failed=false"},
	}
	for _, c := range cases {
		job := c.job
		if c.lane != nil {
			lane := *c.lane
			lane.AccountID = c.target.ID
			job.ExternalDistributionLanes = []publishExternalLane{lane}
		}
		state := externalPlatformStatus(job, c.target)
		if got := fmt.Sprintf("%s busy=%v failed=%v", state.Status, state.Busy, state.Failed); got != c.want {
			t.Errorf("lane=%+v：得到 %s，应为 %s", c.lane, got, c.want)
		}
	}
}
