package main

import (
	"errors"
	"slices"
	"testing"
)

func TestLiveHomeBannerRecordsOnlyNewIDs(t *testing.T) {
	previous := int64(7)
	tracker := &liveHomeBannerTracker{seen: map[int64]bool{previous: true}}
	check := func(id int64, err error) {
		t.Helper()
		got, gotErr := tracker.recordCreate(id, err)
		if got != id || gotErr != err {
			t.Fatalf("创建结果被改写，得到 %d, %v", got, gotErr)
		}
	}
	check(previous, nil)
	check(0, nil)
	check(9, errors.New("创建未确认"))
	if len(tracker.created) != 0 {
		t.Fatalf("已有或未确认的编号不能清理，得到 %v", tracker.created)
	}
	check(8, nil)
	check(8, nil)
	if !slices.Equal(tracker.created, []int64{8}) {
		t.Fatalf("应只清理本轮创建的编号一次，得到 %v", tracker.created)
	}
}
