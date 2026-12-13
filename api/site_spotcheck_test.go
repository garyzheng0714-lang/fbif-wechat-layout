package main

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestSpotcheckMissingDisabledAndBeijingBoundaries(t *testing.T) {
	opsEnv(t)
	p := newReprintTestEnv(t).pipeline
	if w := newSpotcheckWorker(p); w != nil {
		t.Fatal("变量缺失还启动抽查")
	}
	for _, s := range []string{"9:30,17:00", "09:30", "09:30,09:30", "09:30,24:00", "09:30,17:00,"} {
		t.Setenv("FOODTALKS_SPOTCHECK_TIMES", s)
		if w := newSpotcheckWorker(p); w != nil {
			t.Fatal(s)
		}
	}
	times := spotcheckTimes("17:00,09:30")
	for _, tc := range []struct {
		hour, minute int
		prev, next   string
	}{
		{0, 0, "12-12 17:00", "12-13 09:30"}, {9, 29, "12-12 17:00", "12-13 09:30"},
		{9, 30, "12-13 09:30", "12-13 17:00"}, {16, 59, "12-13 09:30", "12-13 17:00"},
		{17, 0, "12-13 17:00", "12-14 09:30"}, {23, 59, "12-13 17:00", "12-14 09:30"},
	} {
		a, b := spotcheckBounds(time.Date(2026, 12, 13, tc.hour, tc.minute, 0, 0, beijing).UTC(), times)
		if a.Format("01-02 15:04") != tc.prev || b.Format("01-02 15:04") != tc.next {
			t.Fatal(tc, a, b)
		}
	}
}
func TestSpotcheckStableSamplesAndAllLinks(t *testing.T) {
	b := spotcheckBatch{Slot: time.Now()}
	for i := 1; i <= 17; i++ {
		line := opsFlash
		if i > 6 {
			line = opsReprint
		}
		b.Items = append(b.Items, spotcheckItem{line, int64(i), fmt.Sprintf("文章第%d条", i), fmt.Sprintf("https://example.com/%d", i)})
	}
	card := b.card()
	slices.Reverse(b.Items)
	if b.card() != card || strings.Count(card, "**通读**") != 4 || strings.Count(card, "https://example.com/") != 17 || !strings.Contains(card, "快讯 6 条，通读 2 条") || !strings.Contains(card, "新闻 11 条，通读 2 条") {
		t.Fatal(card)
	}
	b.Items = []spotcheckItem{b.Items[0], b.Items[16]}
	if strings.Count(b.card(), "**通读**") != 2 {
		t.Fatal("各一条也要通读")
	}
}

func TestSpotcheckDurableRetryOneAlertAndNoEmptyOrRepeatedSend(t *testing.T) {
	opsEnv(t)
	t.Setenv("FOODTALKS_SPOTCHECK_TIMES", "09:30,17:00")
	p := newReprintTestEnv(t).pipeline
	f := newFlashTestEnv(t)
	p.flash = f.p
	at := time.Date(2026, 12, 13, 9, 30, 0, 0, beijing)
	doc := flashJobDocument{Jobs: []flashJob{
		{ID: 1, opsRecord: opsPublished(at.Add(-time.Second)), Stage: flashStageOffline, Draft: &flashDraft{Title: "已下线也要列"}, FlashURL: "https://example.com/flash/1"},
		{ID: 2, Stage: flashStagePublished, Draft: &flashDraft{Title: "人工稿不要列"}},
	}}
	if err := f.p.store.writeLocked(doc); err != nil {
		t.Fatal(err)
	}
	news := publishJobDocument{Jobs: []publishJob{
		{ID: 1, Flow: publishFlowAutoReprint, opsRecord: opsPublished(at), Title: "早间转载", ArticleURL: "https://example.com/news/1", Stage: publishStagePublished},
		{ID: 2, Flow: publishFlowAutoReprint, opsRecord: opsPublished(at.Add(time.Second)), Title: "下期转载", ArticleURL: "https://example.com/news/2", Stage: publishStagePublished},
		{ID: 3, Title: "公众号不要列", Stage: publishStagePublished},
	}}
	if err := p.store.writeLocked(news); err != nil {
		t.Fatal(err)
	}
	var attempts, wakes int
	var firstKey, firstCard string
	restart := func() *spotcheckWorker {
		w := newSpotcheckWorker(p)
		p.spotchecks = w
		w.notify = func() { wakes++ }
		w.send = func(_ context.Context, key, content string) (string, error) {
			attempts++
			if attempts == 1 {
				firstKey, firstCard = key, content
			}
			if attempts <= 5 {
				if key != firstKey || content != firstCard || !strings.Contains(content, "已下线也要列") || !strings.Contains(content, "早间转载") || strings.Contains(content, "不要列") || strings.Contains(content, "下期转载") {
					t.Fatal("重试换了清单", key, content)
				}
			} else if attempts == 6 {
				if key == firstKey || !strings.Contains(content, "下期转载") || strings.Contains(content, "早间转载") || strings.Contains(content, "已下线也要列") {
					t.Fatal("跨期重复或漏发", content)
				}
			} else {
				t.Fatal("发了空单或重发")
			}
			if attempts <= 4 {
				return "", errors.New("飞书暂时不可达")
			}
			return fmt.Sprint("om_", attempts), nil
		}
		return w
	}
	w := restart()
	next := w.run(at.Add(-time.Second))
	if attempts != 0 || !next.Equal(at) {
		t.Fatal("空清单也发了")
	}
	for i, minutes := range []int{1, 5, 15, 30} {
		before := next
		next = w.run(before)
		if next.Sub(before) != time.Duration(minutes)*time.Minute || attempts != i+1 {
			t.Fatalf("退避 %d %s", attempts, next)
		}
		w = restart()
		if !w.run(next.Add(-time.Second)).Equal(next) || attempts != i+1 {
			t.Fatal("重启丢重试记录")
		}
		s := p.monitoringStatus(next)
		if !s.Ready || slices.Contains(s.AlertIssues, "spotcheck_failed") != (i >= 2) || i >= 2 && (s.AlertHints["spotcheck_failed"].Action == "" || wakes != 1) {
			t.Fatal("告警时间或重复告警", s.AlertIssues, wakes)
		}
	}
	evening := w.run(next)
	if attempts != 5 || wakes != 2 || len(p.monitoringStatus(next).AlertIssues) != 0 || evening.In(beijing).Hour() != 17 {
		t.Fatal(wakes, attempts, evening)
	}
	w = restart()
	w.run(evening.Add(-time.Minute))
	if attempts != 5 {
		t.Fatal("重启重发")
	}
	w.run(evening)
	if attempts != 6 {
		t.Fatal("漏发第二期")
	}
	restart().run(evening.Add(20 * time.Hour))
	if attempts != 6 {
		t.Fatal("没稿也发")
	}
}
