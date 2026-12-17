package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func TestSpotcheckMissingDisabledAndBeijingBoundaries(t *testing.T) {
	opsEnv(t)
	p := newReprintTestEnv(t).pipeline
	missing, line := loadJobIntervals(envOf(nil))
	if w := newSpotcheckWorker(p, missing.spotcheck); w != nil || !strings.Contains(line, "FOODTALKS_SPOTCHECK_TIMES=（没下发，不启动）") {
		t.Fatal("变量缺失还启动抽查", line)
	}
	for _, s := range []string{"9:30,17:00", "09:30", "09:30,09:30", "09:30,24:00", "09:30,17:00,"} {
		got, line := loadJobIntervals(envOf(map[string]string{"FOODTALKS_SPOTCHECK_TIMES": s}))
		if w := newSpotcheckWorker(p, got.spotcheck); w != nil || !strings.Contains(line, "FOODTALKS_SPOTCHECK_TIMES=（看不懂，不启动）") {
			t.Fatal(s, line)
		}
	}
	got, line := loadJobIntervals(envOf(map[string]string{"FOODTALKS_SPOTCHECK_TIMES": "17:00,09:30"}))
	if !strings.Contains(line, "FOODTALKS_SPOTCHECK_TIMES=09:30,17:00") {
		t.Fatal(line)
	}
	times := got.spotcheck[:]
	for _, tc := range []struct {
		hour, minute int
		prev, next   string
	}{
		{0, 0, "12-12 17:00", "12-13 09:30"}, {9, 29, "12-12 17:00", "12-13 09:30"},
		{9, 30, "12-13 09:30", "12-13 17:00"}, {16, 59, "12-13 09:30", "12-13 17:00"},
		{17, 0, "12-13 17:00", "12-14 09:30"}, {23, 59, "12-13 17:00", "12-14 09:30"},
	} {
		a, b := spotcheckBounds(time.Date(2026, 12, 13, tc.hour, tc.minute, 0, 0, beijing.Zone).UTC(), times)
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
		b.Items = append(b.Items, spotcheckItem{Line: line, ID: int64(i), Title: fmt.Sprintf("文章第%d条", i), Link: fmt.Sprintf("https://example.com/%d", i)})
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
	times, _ := parseTwiceDaily("09:30,17:00")
	p := newReprintTestEnv(t).pipeline
	f := newFlashTestEnv(t)
	p.flash = f.p
	at := time.Date(2026, 12, 13, 9, 30, 0, 0, beijing.Zone)
	doc := flashJobDocument{Jobs: []flashJob{
		{ID: 1, FoodTalksSite: foodTalksMain.name, opsRecord: opsPublished(at.Add(-time.Second)), Stage: flashStageOffline, Draft: &flashDraft{Title: "已下线也要列"}, FlashURL: "https://example.com/flash/1"},
		{ID: 2, Stage: flashStagePublished, Draft: &flashDraft{Title: "人工稿不要列"}},
	}}
	if err := f.p.store.WriteLocked(doc); err != nil {
		t.Fatal(err)
	}
	news := publishJobDocument{Jobs: []publishJob{
		{ID: 1, Flow: publishFlowAutoReprint, opsRecord: opsPublished(at), Title: "早间转载", ArticleURL: "https://example.com/news/1", Stage: publishStagePublished},
		{ID: 2, Flow: publishFlowAutoReprint, opsRecord: opsPublished(at.Add(time.Second)), Title: "下期转载", ArticleURL: "https://example.com/news/2", Stage: publishStagePublished},
		{ID: 3, Title: "公众号不要列", Stage: publishStagePublished},
	}}
	if err := p.store.WriteLocked(news); err != nil {
		t.Fatal(err)
	}
	var attempts, wakes int
	var firstKey, firstCard string
	restart := func() *spotcheckWorker {
		w := newSpotcheckWorker(p, times)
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
	if attempts != 5 || wakes != 2 || len(p.monitoringStatus(next).AlertIssues) != 0 || evening.In(beijing.Zone).Hour() != 17 {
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

func TestSpotcheckProductionMissedFormAndTestSiteExclusion(t *testing.T) {
	opsEnv(t)
	p := newReprintTestEnv(t).pipeline
	f := newFlashTestEnv(t)
	p.flash = f.p
	slot := time.Date(2026, 12, 14, 9, 30, 0, 0, beijing.Zone)
	pubAt := slot.Add(-time.Minute)

	flashDoc := flashJobDocument{Jobs: []flashJob{
		{ID: 11, FoodTalksSite: foodTalksMain.name, Version: 2, Stage: flashStagePublished, opsRecord: opsPublished(pubAt), Draft: &flashDraft{Title: "正式站快讯"}, FlashURL: "https://www.foodtalks.cn/flash/11"},
		{ID: 12, FoodTalksSite: foodTalksMain.name, Version: 1, Stage: flashStageOffline, opsRecord: opsPublished(pubAt), Draft: &flashDraft{Title: "正式站已下线快讯"}, FlashURL: "https://www.foodtalks.cn/flash/12"},
		{ID: 13, FoodTalksSite: foodTalksSiteTest, Version: 1, Stage: flashStagePublished, opsRecord: opsPublished(pubAt), Draft: &flashDraft{Title: "测试站快讯"}, FlashURL: "https://test.foodtalks.cn/flash/13"},
	}}
	if err := f.p.store.WriteLocked(flashDoc); err != nil {
		t.Fatal(err)
	}
	reprintJob := publishJob{
		ID: 21, Flow: publishFlowAutoReprint, FoodTalksSite: foodTalksSiteMain, StagingTarget: foodTalksSiteMain,
		Stage: publishStagePublished, RiskLevel: riskcheck.LevelPass, ContentHash: "h21", ContentVersion: 1,
		opsRecord: opsPublished(pubAt), Title: "正式站转载", ArticleURL: "https://www.foodtalks.cn/news/21",
	}
	newsDoc := publishJobDocument{Jobs: []publishJob{
		reprintJob,
		{ID: 22, Flow: publishFlowAutoReprint, FoodTalksSite: foodTalksSiteTest, Stage: publishStagePublished, RiskLevel: riskcheck.LevelPass, opsRecord: opsPublished(pubAt), Title: "测试站转载", ArticleURL: "https://test.foodtalks.cn/news/22"},
		{ID: 23, Flow: publishFlowAutoReprint, FoodTalksSite: foodTalksSiteMain, StagingTarget: foodTalksSiteMain, Stage: publishStageOffline, RiskLevel: riskcheck.LevelPass, opsRecord: opsPublished(pubAt), Title: "正式站已下线转载", ArticleURL: "https://www.foodtalks.cn/news/23"},
	}}
	if err := p.store.WriteLocked(newsDoc); err != nil {
		t.Fatal(err)
	}

	items, err := p.spotcheckItems(slot, map[string]string{})
	if err != nil {
		t.Fatal(err)
	}
	versions := map[string]string{}
	for _, it := range items {
		versions[it.key()] = it.Version
	}
	wantReprintVer := reprintFeedbackVersion(reprintJob)
	if len(items) != 4 || versions["flash:11"] != "2" || versions["flash:12"] != "" || versions["flash:13"] != "" ||
		versions["reprint:21"] != wantReprintVer || versions["reprint:22"] != "" || versions["reprint:23"] != "" {
		t.Fatalf("抽查项版本归属不对：%#v", versions)
	}

	// 纯测试站清单：不带运营群回原卡反馈提示和补报漏选表单。
	prodOnly := spotcheckBatch{Slot: slot, Items: []spotcheckItem{
		{Line: opsFlash, ID: 13, Title: "测试站快讯", Link: "https://test.foodtalks.cn/flash/13"},
		{Line: opsReprint, ID: 22, Title: "测试站转载", Link: "https://test.foodtalks.cn/news/22"},
	}}
	prodCard := prodOnly.card()
	for _, forbidden := range []string{siteFeedbackActionMissed, `"tag":"form"`, "补报", "原卡提交反馈"} {
		if strings.Contains(prodCard, forbidden) {
			t.Fatalf("纯测试站清单不应含 %q：%s", forbidden, prodCard)
		}
	}

	// 旧记录缺少 version 字段时正常反序列化且保持为空，不出无效补报表单。
	var legacy spotcheckBatch
	if err := json.Unmarshal([]byte(`{"slot":"2026-12-14T01:30:00Z","items":[{"line":"flash","id":11,"title":"旧快讯","link":"https://test.foodtalks.cn/flash/11"}]}`), &legacy); err != nil {
		t.Fatal(err)
	}
	if len(legacy.Items) != 1 || legacy.Items[0].Version != "" || strings.Contains(legacy.card(), siteFeedbackActionMissed) {
		t.Fatalf("旧记录 version 应保持空且不挂补报表单：%+v %s", legacy, legacy.card())
	}

	// 全是已下线正式稿（没有合资格版本）也不出失效的补报入口。
	offlineOnly := spotcheckBatch{Slot: slot, Items: []spotcheckItem{
		{Line: opsFlash, ID: 12, Title: "正式站已下线快讯", Link: "https://www.foodtalks.cn/flash/12"},
		{Line: opsReprint, ID: 23, Title: "正式站已下线转载", Link: "https://www.foodtalks.cn/news/23"},
	}}
	if strings.Contains(offlineOnly.card(), siteFeedbackActionMissed) {
		t.Fatalf("无合资格正式稿不应出补报表单：%s", offlineOnly.card())
	}

	// 混合清单（含正式站合资格稿 + 测试站稿 + 下线稿）：带回原卡提示和唯一补报表单，且顺序反转卡片字节不变。
	mixed := spotcheckBatch{Slot: slot, Items: items}
	raw := mixed.card()
	slices.Reverse(mixed.Items)
	if mixed.card() != raw {
		t.Fatalf("反转条目顺序后抽查卡变化了")
	}
	var card map[string]any
	if err := json.Unmarshal([]byte(raw), &card); err != nil {
		t.Fatal(err)
	}
	assertCardFormsValidAndUnique(t, card)
	if n := feishucard.ElementCount(card); n > feishucard.ElementLimit {
		t.Fatalf("抽查卡元素超上限：%d", n)
	}
	if !strings.Contains(raw, "回对应原卡提交反馈") || strings.Count(raw, `"tag":"form"`) != 1 || strings.Count(raw, `"action":"`+siteFeedbackActionMissed+`"`) != 1 {
		t.Fatalf("正式站抽查卡缺少反馈提示或唯一补报表单：%s", raw)
	}
	// 仅绑定到清单中一篇合资格正式稿（flash:11），绝不绑到测试站或下线稿。
	if !strings.Contains(raw, `"line":"flash"`) || !strings.Contains(raw, `"job_id":11`) || !strings.Contains(raw, `"version":"2"`) ||
		!strings.Contains(raw, `"name":"url_flash_11"`) || !strings.Contains(raw, `"name":"opinion_flash_11"`) || !strings.Contains(raw, `"name":"note_flash_11"`) {
		t.Fatalf("补报绑定或控件命名不对：%s", raw)
	}
	for _, want := range []string{`"value":"flash"`, `"value":"reprint"`, `"value":"hot"`, `"max_length":300`, "**通读**", "https://www.foodtalks.cn/flash/11", "https://www.foodtalks.cn/news/21"} {
		if !strings.Contains(raw, want) {
			t.Fatalf("补报或原抽查内容缺少 %q：%s", want, raw)
		}
	}
	for _, code := range []string{"flash", "reprint", "hot"} {
		req := siteFeedbackRequest{Action: siteFeedbackActionMissed, Line: opsFlash, JobID: 11, Version: "2"}
		if why := fillSiteFeedbackForm(&req, map[string]any{
			"url_flash_11":     "https://example.com/missed",
			"opinion_flash_11": code,
			"note_flash_11":    "漏选补充",
		}); why != "" {
			t.Fatalf("补报选项 %q 未通过后端表单校验：%s", code, why)
		}
	}

	// 只有转载正式稿合资格时，补报绑定到该转载正式稿。
	reprintOnly := spotcheckBatch{Slot: slot, Items: []spotcheckItem{
		{Line: opsFlash, ID: 13, Title: "测试站快讯", Link: "https://test.foodtalks.cn/flash/13"},
		{Line: opsReprint, ID: 21, Title: "正式站转载", Link: "https://www.foodtalks.cn/news/21", Version: wantReprintVer},
	}}
	reprintCard := reprintOnly.card()
	if !strings.Contains(reprintCard, `"line":"reprint"`) || !strings.Contains(reprintCard, `"job_id":21`) || !strings.Contains(reprintCard, `"version":"`+wantReprintVer+`"`) ||
		!strings.Contains(reprintCard, `"name":"url_reprint_21"`) || !strings.Contains(reprintCard, `"name":"opinion_reprint_21"`) || !strings.Contains(reprintCard, `"name":"note_reprint_21"`) {
		t.Fatalf("转载正式稿补报绑定不对：%s", reprintCard)
	}
}

func TestSpotcheckIgnoresRetiredBatchOnRestart(t *testing.T) {
	opsEnv(t)
	p := newReprintTestEnv(t).pipeline
	times, _ := parseTwiceDaily("09:30,17:00")
	w := newSpotcheckWorker(p, times)
	at := time.Date(2026, 12, 17, 9, 30, 0, 0, beijing.Zone)
	old := oldReprint(1)
	old.FoodTalksSite, old.opsRecord = foodTalksSiteTest, opsPublished(at.Add(-time.Hour))
	if err := p.store.WriteLocked(publishJobDocument{Jobs: []publishJob{old}}); err != nil {
		t.Fatal(err)
	}
	state := spotcheckLedger{Sent: map[string]string{}, Pending: &spotcheckBatch{Slot: at, Items: []spotcheckItem{{Line: opsReprint, ID: 1, Title: "旧转载", Link: foodTalksTestFrontURL + "/news/9"}}}}
	if err := w.save(state); err != nil {
		t.Fatal(err)
	}
	w.send = func(context.Context, string, string) (string, error) { t.Fatal("重发了旧卡"); return "", nil }
	w.run(at)
	if got, err := w.read(); err != nil || got.Pending != nil || len(got.Sent) != 0 || !got.Through.Equal(at) {
		t.Fatal(got, err)
	}
}
