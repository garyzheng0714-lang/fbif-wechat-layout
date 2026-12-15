package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// #340 头条号没发出去的两条图注之一（头条数法 58 字），说明以句号收尾、来源直接接在后面。
const testLongCaptionDesc = "奥地利New Originals Company，将豆腐和天贝制成精致Tapas，拓展了这两种食材在餐饮渠道应用场景的可能性。"

func testLongCaption() string { return testLongCaptionDesc + "图片来源：作者拍摄" }

// testCaptionHTML 网站上一张带说明和图片来源的图（FoodTalks 正文里图注写在 figcaption）。
func testCaptionHTML(desc string) string {
	return `<p>这是一篇用于验证外部分发流程的原创文章正文。</p><figure><img src="https://cdn.example.com/a.jpg" alt=""><figcaption><p>` +
		desc + `</p><p>图片来源：作者拍摄</p></figcaption></figure>`
}

// TestDistributionTextLengthMatchesService 和分发服务 limits.mjs 的 textLength 同样的例子、同样的数（两边测试各一份）。
func TestDistributionTextLengthMatchesService(t *testing.T) {
	for _, tc := range []struct {
		count, text string
		want        int
	}{
		{countBytesHalf, "图片来源：作者拍摄", 9},
		{countBytesHalf, "abc", 2},
		{countBytesHalf, " a b \n", 1},
		{countBytesHalf, "@toshiya #", 6},
		{countBytesHalf, "é", 1},
		{countBytesHalf, "😀", 2},
		{countBytesHalf, "a\u3000b\ufeff\u200b", 1},
		{titleCountASCIIHalf, "Whole Foods Market发布2027年8大食品趋势！苦味升级、豆类热潮…", 30},
		{titleCountChars, "abc字", 4},
	} {
		if got := distributionTextLength(tc.count, tc.text); got != tc.want {
			t.Errorf("%s 数「%s」应是 %d，得 %d", tc.count, tc.text, tc.want, got)
		}
	}
	if got := testPlatform(t, "toutiao").captionLength(testLongCaption()); got != 58 {
		t.Fatalf("#340 那条图注头条按 58 字数：%d", got)
	}
}

func TestDistributionPlatformsRejectUnknownCaptionCount(t *testing.T) {
	items, err := readTestDistributionPlatforms()
	if err != nil {
		t.Fatal(err)
	}
	for i := range items {
		if items[i].ID == "toutiao" {
			items[i].Caption.Count = "words"
		}
	}
	if err := validateDistributionPlatforms(items); err == nil || !strings.Contains(err.Error(), "图注上限 50、数法「words」排版工具不认得") {
		t.Fatalf("不认得的图注数法整份不要：%v", err)
	}
}

// TestShortenExternalCaption 来源原样留着，只缩说明；AI 缩超了告诉它再缩一次；还不成、或 AI 出错就在标点处截。
func TestShortenExternalCaption(t *testing.T) {
	toutiao := testPlatform(t, "toutiao")
	p := &publishPipeline{}
	var asked []string
	answer := func(replies ...string) {
		asked = nil
		p.externalCaptionAI = func(_ context.Context, desc string, max int, note string) (string, error) {
			asked = append(asked, note)
			if desc != testLongCaptionDesc || max != 40 {
				t.Fatalf("只把说明交给 AI、上限扣掉来源和「；」：%q %d", desc, max)
			}
			reply := replies[len(asked)-1]
			if reply == "" {
				return "", errors.New("MiMo 接口不可达")
			}
			return reply, nil
		}
	}

	answer("“奥地利New Originals Company把豆腐和天贝做成精致Tapas，拓展了餐饮渠道的吃法。”")
	short, by := p.shortenExternalCaption(context.Background(), 340, toutiao, testLongCaption())
	if short != "奥地利New Originals Company把豆腐和天贝做成精致Tapas，拓展了餐饮渠道的吃法。图片来源：作者拍摄" || by != "AI 缩写" ||
		!strings.Contains(asked[0], "英文字母和数字两个算一个字") {
		t.Fatalf("AI 缩好的去掉引号、接回来源：%q %s %v", short, by, asked)
	}

	answer(strings.Repeat("豆", 45), "奥地利公司把豆腐做成小吃Tapas")
	if short, by = p.shortenExternalCaption(context.Background(), 340, toutiao, testLongCaption()); short != "奥地利公司把豆腐做成小吃Tapas；图片来源：作者拍摄" ||
		by != "AI 缩写" || !strings.Contains(asked[1], "上一次缩成了 45 个字，超了") {
		t.Fatalf("缩超了告诉它再缩，没句号收尾的说明用「；」接来源：%q %s %v", short, by, asked)
	}

	answer(strings.Repeat("豆", 45), strings.Repeat("豆", 42))
	short, by = p.shortenExternalCaption(context.Background(), 340, toutiao, testLongCaption())
	if short != "奥地利New Originals Company，将豆腐和天贝制成精致Tapas；图片来源：作者拍摄" || by != "在标点处截" ||
		!toutiao.captionFits(short) {
		t.Fatalf("两次都超就在标点处截（%d 字）：%q %s", toutiao.captionLength(short), short, by)
	}

	answer("", "")
	if short, by = p.shortenExternalCaption(context.Background(), 340, toutiao, testLongCaption()); by != "在标点处截" || !toutiao.captionFits(short) ||
		!strings.HasSuffix(short, "图片来源：作者拍摄") {
		t.Fatalf("AI 出错也照样截好：%q %s", short, by)
	}

	if got := cutCaption(strings.Repeat("豆", 60), "图片来源：作者拍摄", toutiao.captionFits); got != strings.Repeat("豆", 40)+"…图片来源：作者拍摄" {
		t.Fatalf("没有标点能截就硬截加「…」：%q", got)
	}
}

// TestExternalCaptionsShortenedBeforePush 头条号图注上限 50 字（#340）：推之前把超了的缩好再推，缩好的记在头条号的
// 改稿记录里，再推同一份内容不再问 AI、还是同一段字；百家号不限，原样推。
func TestExternalCaptionsShortenedBeforePush(t *testing.T) {
	setTestDistributionAccounts(t)
	stubDistributionImageSize(t, map[string][2]int{})
	env := newPublishTestEnv(t)
	robot := useFakeRobot(env)
	calls := 0
	env.pipeline.externalCaptionAI = func(context.Context, string, int, string) (string, error) {
		calls++
		return "奥地利New Originals Company把豆腐和天贝做成精致Tapas，拓展了餐饮渠道的吃法。", nil
	}
	job := createPublishedDistributionJobWithKey(t, env, "site:long-caption", "FBIF食品饮料创新")
	seedLivePublishedNews(t, env, foodtalks.NewsDetail{
		ID: testDistributionNewsID, Title: job.Title, CoverImg: job.CoverURL, Content: testCaptionHTML(testLongCaptionDesc),
		Summary: job.Summary, SourceName: "FBIF食品饮料创新", PublishStatus: foodtalks.PublishStatusPublished,
	})
	if _, err := env.pipeline.requestExternalDistribution(job.ID, "ou_reviewer_1", publishExternalDistributionCardVersion(job)); err != nil {
		t.Fatal(err)
	}
	want := "奥地利New Originals Company把豆腐和天贝做成精致Tapas，拓展了餐饮渠道的吃法。图片来源：作者拍摄"
	captions := map[string]string{}
	for i, req := range robot.saves {
		for _, block := range req.Blocks {
			if block.K == "cap" {
				captions[robot.platforms[i]] = block.Text
			}
		}
	}
	if captions["toutiao"] != want || captions["baijiahao"] != testLongCaption() || calls != 1 {
		t.Fatalf("头条号推缩好的、百家号推原样，AI 问一次：%v calls=%d", captions, calls)
	}
	got := mustJob(t, env, job.ID)
	draft, _ := externalDraftFor(got, testToutiaoAccountID)
	if draft.Captions[testLongCaption()] != want || len(draft.Issues) != 0 || externalJobNeedsFix(got) {
		t.Fatalf("缩好的记在头条号的改稿记录里，不算待修改：%+v", draft)
	}
	snapshot, err := env.pipeline.publishedNewsSnapshotForDistribution(context.Background(), got)
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := env.pipeline.fitExternalDraft(snapshot, testPlatform(t, "toutiao"), draft); again.Captions[testLongCaption()] != want || calls != 1 {
		t.Fatalf("同一份内容再推照用记下的、不再问 AI：%v calls=%d", again, calls)
	}
}

// TestCardRetryRebuildsDraftWhoseCaptionsPlatformBlocks #340：草稿存好了、发布时平台因图注超长不出「确认发布」。
// 按原来的键再交还是那篇发不出去的草稿，「重新同步」（卡片上点，或管理员替人点）要按现在的内容重建：图注缩好、
// 换键另存一篇再发；发出去以后再点不重复同步。
func TestCardRetryRebuildsDraftWhoseCaptionsPlatformBlocks(t *testing.T) {
	retries := map[string]func(t *testing.T, env *publishTestEnv, job publishJob) string{
		"卡片": func(t *testing.T, env *publishTestEnv, job publishJob) string {
			out := env.pipeline.routeCardAction(context.Background(), cardEvent{actor: "ou_reviewer_1", value: mustDistributeValue(t, job, testToutiaoAccountID)})
			if out.toastType != "success" {
				t.Fatalf("重新同步应受理：%+v", out)
			}
			return "ou_reviewer_1"
		},
		"管理员接口": func(t *testing.T, env *publishTestEnv, job publishJob) string {
			mux := newPublishTestMux(t, env)
			target := fmt.Sprintf("/api/publish/jobs/%d/external-distribution/sync", job.ID)
			body := `{"account_id":"` + testToutiaoAccountID + `"}`
			if rec := doPublishReq(mux, http.MethodPost, target, body, false); rec.Code != http.StatusUnauthorized {
				t.Fatalf("没管理员令牌应 401：%d", rec.Code)
			}
			if rec := doPublishReq(mux, http.MethodPost, target, `{"account_id":"recNotThisOne01"}`, true); rec.Code != http.StatusConflict ||
				!strings.Contains(rec.Body.String(), "不是这篇能发的号") {
				t.Fatalf("不是这篇能发的号不受理：%d %s", rec.Code, rec.Body.String())
			}
			if rec := doPublishReq(mux, http.MethodPost, target, body, true); rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"queued":true`) {
				t.Fatalf("管理员替人点应受理：%d %s", rec.Code, rec.Body.String())
			}
			if rec := doPublishReq(mux, http.MethodPost, target, body, true); rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "不会重复同步") {
				t.Fatalf("发出去以后再点不重复同步：%d %s", rec.Code, rec.Body.String())
			}
			return publishExternalAdminSyncActor
		},
	}
	for name, retry := range retries {
		t.Run(name, func(t *testing.T) {
			setTestExternalAccounts(t, testArticleAccount(testToutiaoAccountID, "toutiao", false))
			t.Setenv("FEISHU_REVIEWER_OPEN_IDS", "ou_reviewer_1")
			stubDistributionImageSize(t, map[string][2]int{})
			items, err := readTestDistributionPlatforms()
			if err != nil {
				t.Fatal(err)
			}
			unlimited := append([]distributionPlatformInfo(nil), items...)
			for i := range unlimited {
				if unlimited[i].ID == "toutiao" {
					unlimited[i].Caption.Max = 0 // 那时还不知道头条号图注有上限
				}
			}
			setTestDistributionPlatforms(t, unlimited...)
			env := newPublishTestEnv(t)
			robot := useFakeRobot(env)
			failedPublish := testRobotSavedRecord(testRobotArticleID)
			failedPublish.Action = &robotDraftAction{ID: "act-1", Kind: robotActionPublish, Status: robotActionFailed, Error: "头条号页面上没找到「确认发布」（已点了「预览并发布」）"}
			robot.publishRecord = &failedPublish
			env.pipeline.externalCaptionAI = func(context.Context, string, int, string) (string, error) {
				return "奥地利New Originals Company把豆腐和天贝做成精致Tapas，拓展了餐饮渠道的吃法。", nil
			}
			job := createPublishedDistributionJobWithKey(t, env, "site:340", "FBIF食品饮料创新")
			seedLivePublishedNews(t, env, foodtalks.NewsDetail{
				ID: testDistributionNewsID, Title: job.Title, CoverImg: job.CoverURL, Content: testCaptionHTML(testLongCaptionDesc),
				Summary: job.Summary, SourceName: "FBIF食品饮料创新", PublishStatus: foodtalks.PublishStatusPublished,
			})
			if _, err := env.pipeline.requestExternalDistribution(job.ID, "ou_reviewer_1", publishExternalDistributionCardVersion(job)); err != nil {
				t.Fatal(err)
			}
			failed := mustJob(t, env, job.ID)
			old := mustLane(t, failed, testToutiaoAccountID)
			if old.State != publishExternalDistributionFailed || !externalLaneDraftSaved(old) {
				t.Fatalf("草稿存好了、发布没做成：%+v", old)
			}

			setTestDistributionPlatforms(t, items...) // 分发服务给了图注上限 50 字
			robot.publishRecord = nil
			actor := retry(t, env, failed)
			if len(robot.saves) != 2 || robot.saves[1].IdempotencyKey == old.IntentKey {
				t.Fatalf("换键另存一篇，不按原来的键再交：%+v", robot.saves)
			}
			for _, block := range robot.saves[1].Blocks {
				if block.K == "cap" && block.Text != "奥地利New Originals Company把豆腐和天贝做成精致Tapas，拓展了餐饮渠道的吃法。图片来源：作者拍摄" {
					t.Fatalf("另存的那篇图注缩好了：%q", block.Text)
				}
			}
			retried := mustLane(t, mustJob(t, env, job.ID), testToutiaoAccountID)
			if retried.State != publishExternalDistributionSucceeded || retried.IntentKey != robot.saves[1].IdempotencyKey || retried.RequestedBy != actor {
				t.Fatalf("另存的那篇发出去，记下是谁点的：%+v", retried)
			}
		})
	}
}

// 并进头图图注的「题图｜视觉中国」也是来源：缩写和截短时原样保留。
func TestExternalCaptionKeepsHeadImageCredit(t *testing.T) {
	desc, source := splitCaptionSource("美宜佳在上海浦东新开的小咖餐饮门店；题图｜视觉中国", testPlatform(t, "toutiao").captionFits)
	if desc != "美宜佳在上海浦东新开的小咖餐饮门店" || source != "题图｜视觉中国" {
		t.Fatalf("题图来源要拆出来原样保留，got desc=%q source=%q", desc, source)
	}
}

// Codex 复审 d4b814f：几条来源都留着；光来源就放得下时整条来源留着，不从说明开头硬截。
func TestExternalCaptionKeepsEverySource(t *testing.T) {
	toutiao := testPlatform(t, "toutiao")
	desc, source := splitCaptionSource("长说明，讲两代包装的变化；图片来源：品牌档案馆；题图｜摄影甲", toutiao.captionFits)
	if desc != "长说明，讲两代包装的变化" || source != "图片来源：品牌档案馆；题图｜摄影甲" {
		t.Fatalf("图片来源和题图来源都算来源，got desc=%q source=%q", desc, source)
	}
	// 「题图：」开头的其实是一大段说明，从它起算放不下：改从最后一处来源起，真正的出处留着。
	longDesc := "题图：" + strings.Repeat("新旧两代包装并排摆在货架上，", 4)
	desc, source = splitCaptionSource(longDesc+"；图片来源：品牌档案馆", toutiao.captionFits)
	if desc != strings.TrimRight(longDesc, "；") || source != "图片来源：品牌档案馆" {
		t.Fatalf("说明太长时从最后一处来源拆，got desc=%q source=%q", desc, source)
	}
	src := "图片来源：" + strings.Repeat("摄", toutiao.CaptionMax-len([]rune("图片来源：")))
	if !toutiao.captionFits(src) {
		t.Fatalf("样例来源应正好放得下：%d 字", toutiao.captionLength(src))
	}
	if got := cutCaption("说明很长，放不下了。", src, toutiao.captionFits); got != src {
		t.Fatalf("光来源放得下就整条留来源：%q", got)
	}
}
