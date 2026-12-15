package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestLateCanonicalDuplicateBecomesSupersededWinnerReference(t *testing.T) {
	store := newPublishJobStore(filepath.Join(t.TempDir(), "jobs.json"))
	winnerKey, _ := normalizeSiteSourceKey("https://mp.weixin.qq.com/s/winner")
	winner, created, err := store.createSeeded(winnerKey, "https://mp.weixin.qq.com/s/winner", nil)
	if err != nil || !created {
		t.Fatalf("create winner: job=%+v created=%v err=%v", winner, created, err)
	}
	canonicalURL := "https://mp.weixin.qq.com/s?__biz=MzWinner&mid=7&idx=1"
	canonicalKey, _ := normalizeSiteSourceKey(canonicalURL)
	if _, conflict, err := store.claimSourceAlias(winner.ID, canonicalKey); err != nil || conflict != 0 {
		t.Fatalf("claim winner alias: conflict=%d err=%v", conflict, err)
	}
	loserKey, _ := normalizeSiteSourceKey("https://mp.weixin.qq.com/s/loser")
	loser, created, err := store.createSeeded(loserKey, "https://mp.weixin.qq.com/s/loser", nil)
	if err != nil || !created {
		t.Fatalf("create loser: job=%+v created=%v err=%v", loser, created, err)
	}
	loser, err = store.Update(loser.ID, func(j *publishJob) { j.Stage = publishStageFetching; j.FailedStage = ""; j.Error = "" })
	if err != nil {
		t.Fatal(err)
	}
	pipeline := &publishPipeline{
		store: store,
		fetch: func(context.Context, string) (publishFetchedArticle, error) {
			return publishFetchedArticle{Title: "重复文章", SourceName: "FBIF", CanonicalURL: canonicalURL, BlocksJSON: testPublishBlocksJSON}, nil
		},
	}
	err = pipeline.stageFetch(context.Background(), loser)
	if !errors.Is(err, errPublishDuplicateSuperseded) {
		t.Fatalf("stageFetch error=%v", err)
	}
	got, err := store.ByID(loser.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Stage != publishStageSupersededDuplicate || got.SupersededByJobID != winner.ID {
		t.Fatalf("loser did not reference winner: %+v", got)
	}
	summary := newPublishSyncJobSummary(got)
	if summary.Retryable || len(summary.AvailableActions) != 1 || summary.AvailableActions[0] != "open_winner" {
		t.Fatalf("superseded action contract = %+v", summary)
	}
}

// TestPublishPipelineStopsAtAwaitingReview 自动推进的尽头是 awaiting_review：
// 草稿以 publishStatus=0 进站（外界不可见）、封面用正文第一图兜底且已 OSS 化、
// 正文外链图全部重写、发一条待审核通知。这是「先隐藏进站，人审后才见光」的产品承诺。
func TestPublishPipelineStopsAtAwaitingReview(t *testing.T) {
	env := newPublishTestEnv(t)
	job, created, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if !created {
		t.Fatalf("首次提交应建新单")
	}
	job, err = env.store.ByID(job.ID)
	if err != nil {
		t.Fatalf("byID: %v", err)
	}
	if job.Stage != publishStageAwaitingReview {
		t.Fatalf("stage = %q（error=%q），应停在 awaiting_review", job.Stage, job.Error)
	}
	createN, updateN := env.ft.counts()
	if createN != 1 || env.ft.createStatuses[0] != foodtalks.PublishStatusDraft {
		t.Fatalf("CreateNews 应恰一次且 publishStatus=0，实际 create=%d statuses=%v", createN, env.ft.createStatuses)
	}
	if updateN != 0 {
		t.Fatalf("无 approve 时 UpdateNews 不应被调用，实际 %d 次", updateN)
	}
	if job.FoodTalksNewsID != 7240 {
		t.Fatalf("foodtalks_news_id = %d", job.FoodTalksNewsID)
	}
	if job.CoverURL != ossURLFor("https://mmbiz.qpic.cn/a.jpg") {
		t.Fatalf("封面应为正文第一图的 OSS 转存地址，实际 %q", job.CoverURL)
	}
	if strings.Contains(job.ContentHTML, "mmbiz.qpic.cn") {
		t.Fatalf("正文仍残留 mmbiz 外链图（防盗链会让发布后丢图）：%s", job.ContentHTML)
	}
	if len(env.notified) != 1 || !strings.Contains(env.notified[0], "待审核") {
		t.Fatalf("应发一条待审核通知，实际 %v", env.notified)
	}
	if job.Title != "测试标题" || job.SourceName != "测试公众号" {
		t.Fatalf("title/source_name 落库不符: %q / %q", job.Title, job.SourceName)
	}
	if job.RulePresetID == "" || job.RuleRevision < 1 || !strings.HasPrefix(job.RuleConfigHash, "sha256:") || job.RuleSnapshotJSON != "" {
		t.Fatalf("必须记录渲染器实际使用的最新规则，且不能固化旧快照: %+v", job)
	}
	if job.RendererBuildSHA != "test-render-build" || job.RenderOutputHash != publishRenderOutputHash(testPublishRenderedHTML) {
		t.Fatalf("renderer build/output hash 未落库: build=%q output=%q", job.RendererBuildSHA, job.RenderOutputHash)
	}
}

func TestPublishRenderRetryUsesLatestRuleAtRetryTime(t *testing.T) {
	env := newPublishTestEnv(t)
	renderCalls := 0
	env.pipeline.render = func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
		renderCalls++
		return publishRenderResult{}, errors.New("temporary renderer outage")
	}

	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatal(err)
	}
	failed, _ := env.store.ByID(job.ID)
	if failed.Stage != publishStageFailed || failed.FailedStage != publishStageRendering || failed.RuleSnapshotJSON != "" {
		t.Fatalf("首次渲染失败不得固化旧规则快照: %+v", failed)
	}

	newRule := testPublishResolvedRule()
	newRule.Revision++
	newRule.ConfigHash = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	env.pipeline.render = func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
		renderCalls++
		return successfulPublishRenderResult(testPublishRenderedHTML, newRule), nil
	}
	if _, err := env.pipeline.retry(job.ID); err != nil {
		t.Fatal(err)
	}
	done, _ := env.store.ByID(job.ID)
	if done.Stage != publishStageAwaitingReview {
		t.Fatalf("retry 后应完成到待审核，实际 %+v", done)
	}
	if renderCalls != 2 || done.RuleRevision != newRule.Revision || done.RuleConfigHash != newRule.ConfigHash ||
		done.RuleSnapshotJSON != "" {
		t.Fatalf("retry 必须使用并记录重试时的最新规则：calls=%d job=%+v", renderCalls, done)
	}
}

func TestValidatePublishRenderResultRejectsMalformedRuleHash(t *testing.T) {
	result := successfulPublishRenderResult(testPublishRenderedHTML, testPublishResolvedRule())
	result.ResolvedRule.ConfigHash = "sha256:old"
	if err := validatePublishRenderResultForPack(result, sitePublishRulePackID); err == nil {
		t.Fatal("不完整的规则指纹必须被拒绝")
	}
}

// TestPublishNoPublicizeWithoutApprove 🚨 红线锁死：没有 review approve，无论自动推进、
// 重复推进（模拟进程重启后误触发）、还是同文重复提交，UpdateNews 永不被调——
// 翻公开是单向门，一旦误触未审核内容直接全网可见且回不去。
func TestPublishNoPublicizeWithoutApprove(t *testing.T) {
	env := newPublishTestEnv(t)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	// 数据已齐活（blocks/HTML/news_id 全有）之后再推进多轮，也必须原地停住。
	env.pipeline.runJob(job.ID)
	env.pipeline.runJob(job.ID)
	// 同文再提交也不得触发任何新动作。
	if _, created, err := env.pipeline.submit(testPublishSourceURL); err != nil || created {
		t.Fatalf("同文重复提交应幂等返回既有任务（err=%v created=%v）", err, created)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("stage = %q，应仍停在 awaiting_review", got.Stage)
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("红线违规：无 approve 时 UpdateNews 被调了 %d 次", updateN)
	}
	// forbidPublish 守卫全程开启：任何 publishStatus=1 请求已在桩内直接判失败。
}

// TestPublishApprovePublicizes approve 是翻公开的唯一入口：UpdateNews 收到 publishStatus=1
// 且 id 是 staging 回填的锚点，任务落 published 并回填前台链接、发已发布通知。
func TestPublishApprovePublicizes(t *testing.T) {
	env := newPublishTestEnv(t)
	t.Setenv(siteFrontURLEnv, "") // 用默认测试环境前台
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	env.ft.mu.Lock()
	env.ft.forbidPublish = false // 本场景 approve 合法，解除守卫
	env.ft.mu.Unlock()
	accepted, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "", "")
	if err != nil {
		t.Fatalf("approve: %v", err)
	}
	if accepted.Stage != publishStagePublicizing {
		t.Fatalf("review 返回应是已持久化的 publicizing 接受态，实际 %q", accepted.Stage)
	}
	got, _ := env.store.ByID(job.ID) // 测试 spawn 同步，后台 worker 此时已跑完。
	if got.Stage != publishStagePublished {
		t.Fatalf("worker 后 stage = %q，应为 published", got.Stage)
	}
	if got.ArticleURL != "https://test.foodtalks.cn/news/7240" {
		t.Fatalf("article_url = %q", got.ArticleURL)
	}
	if _, updateN := env.ft.counts(); updateN != 1 || env.ft.updateStatuses[0] != foodtalks.PublishStatusPublished || env.ft.updateIDs[0] != 7240 {
		t.Fatalf("UpdateNews 应恰一次 publishStatus=1 id=7240，实际 statuses=%v ids=%v", env.ft.updateStatuses, env.ft.updateIDs)
	}
	if len(env.notified) != 2 || !strings.Contains(env.notified[1], "已发布") {
		t.Fatalf("应追加一条已发布通知，实际 %v", env.notified)
	}
}

// TestPublishRejectIsTerminal reject 置终态：FoodTalks 侧留草稿不动（不发任何请求）、
// 之后不可再 approve；source_key 终身占用，同文重提必须返回原任务，不能新建第二篇网站文章。
func TestPublishRejectIsTerminal(t *testing.T) {
	env := newPublishTestEnv(t)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewReject, "", "")
	if err != nil {
		t.Fatalf("reject: %v", err)
	}
	if got.Stage != publishStageRejected {
		t.Fatalf("stage = %q，应为 rejected", got.Stage)
	}
	if _, err := env.pipeline.reviewWithRiskVersion(context.Background(), job.ID, publishReviewApprove, "", ""); err == nil {
		t.Fatalf("reject 终态后 approve 应被拒绝")
	}
	if _, updateN := env.ft.counts(); updateN != 0 {
		t.Fatalf("reject 全程不应触发 UpdateNews（文章留在草稿态即可），实际 %d 次", updateN)
	}
	// 终态也不释放幂等键：网站文章没有安全删除/去重 API，重提不能再 CreateNews。
	if existing, created, err := env.pipeline.submit(testPublishSourceURL); err != nil || created || existing.ID != job.ID {
		t.Fatalf("终态后重新提交应返回原任务（err=%v created=%v id=%d）", err, created, existing.ID)
	}
}

// TestPublishFailedRetryResumesIdempotently failed 续跑幂等（施工图 S6）：
// blocks 不重抓（公众号临时链接会过期，重抓必失败）、已转存图不重传（幂等锚点已落库）、
// CreateNews 恰一次（网站无删除接口，重复创建即垃圾数据）。
func TestPublishFailedRetryResumesIdempotently(t *testing.T) {
	env := newPublishTestEnv(t)
	// 首轮 mirroring：b.jpg 两批都转存失败 → 任务落 failed(mirroring)，a.jpg 锚点已落库。
	env.ossResults = []map[string]string{
		{"https://mmbiz.qpic.cn/a.jpg": ossURLFor("https://mmbiz.qpic.cn/a.jpg")},
		{},
	}
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageFailed || got.FailedStage != publishStageMirroring {
		t.Fatalf("应落 failed(mirroring)，实际 stage=%q failed_stage=%q", got.Stage, got.FailedStage)
	}
	if !strings.Contains(got.Error, "b.jpg") {
		t.Fatalf("失败原因应列出仍失败的图片 URL，实际 %q", got.Error)
	}
	if createN, _ := env.ft.counts(); createN != 0 {
		t.Fatalf("mirroring 未完成不应触发 CreateNews")
	}

	// retry：从 mirroring 续跑（spawn 是同步的，返回即推进完）。
	if _, err := env.pipeline.retry(job.ID); err != nil {
		t.Fatalf("retry: %v", err)
	}
	got, _ = env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("retry 后应推进到 awaiting_review，实际 %q（error=%q）", got.Stage, got.Error)
	}
	if env.fetchCalls != 1 {
		t.Fatalf("blocks 不应重抓：fetch 调用 %d 次", env.fetchCalls)
	}
	// 第三次转存请求只应包含缺失的 b.jpg，不得重传已有锚点的 a.jpg。
	last := env.ossCalls[len(env.ossCalls)-1]
	if len(last) != 1 || last[0] != "https://mmbiz.qpic.cn/b.jpg" {
		t.Fatalf("retry 只应补传缺失图，实际 %v", last)
	}
	if createN, updateN := env.ft.counts(); createN != 1 || updateN != 0 {
		t.Fatalf("CreateNews 应恰一次且无 UpdateNews，实际 create=%d update=%d", createN, updateN)
	}
}

// TestPublishNotifyFailureDoesNotFailJob 通知只是加速器不是闸门：飞书发送失败只 WARN，
// 任务照常停在 awaiting_review 等人审，不得因通知把整单打成 failed。
func TestPublishNotifyFailureDoesNotFailJob(t *testing.T) {
	env := newPublishTestEnv(t)
	env.notifyErr = fmt.Errorf("飞书接口不可达")
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	got, _ := env.store.ByID(job.ID)
	if got.Stage != publishStageAwaitingReview {
		t.Fatalf("通知失败不应影响任务，实际 stage=%q error=%q", got.Stage, got.Error)
	}
	if got.NotificationKind != publishNotificationReviewPending || got.NotificationState != publishNotificationStatePending || got.NotificationError == "" {
		t.Fatalf("通知失败必须持久留在 outbox 重试，实际 kind=%q state=%q error=%q", got.NotificationKind, got.NotificationState, got.NotificationError)
	}
}

// TestPublishRetryRejectsNonFailed retry 只服务 failed 任务：awaiting_review 等阶段
// 重试没有意义（会绕过状态机语义），必须显式拒绝。
func TestPublishRetryRejectsNonFailed(t *testing.T) {
	env := newPublishTestEnv(t)
	job, _, err := env.pipeline.submit(testPublishSourceURL)
	if err != nil {
		t.Fatalf("submit: %v", err)
	}
	if _, err := env.pipeline.retry(job.ID); err == nil {
		t.Fatalf("非 failed 任务 retry 应报错")
	}
}

// TestNormalizeSiteSourceKey 幂等键归一化语义（照抄资讯订阅仓）：同一篇文章的各种
// 链接形态必须归一到同一个 key（否则同文重复建单），非公众号/缺定位参数必须拒绝。
func TestNormalizeSiteSourceKey(t *testing.T) {
	// 长链：易变参数（chksm/scene）剔除、参数顺序归一、http→https、host 小写。
	long1, err := normalizeSiteSourceKey("http://MP.WEIXIN.QQ.COM/s?__biz=MzA1&mid=2&idx=1&sn=abc&chksm=xyz#rd")
	if err != nil {
		t.Fatalf("long1: %v", err)
	}
	long2, err := normalizeSiteSourceKey("https://mp.weixin.qq.com/s?sn=abc&idx=1&mid=2&__biz=MzA1&scene=21")
	if err != nil {
		t.Fatalf("long2: %v", err)
	}
	if long1 != long2 {
		t.Fatalf("同文不同形态应归一同 key：%q vs %q", long1, long2)
	}
	for _, variant := range []string{
		"https://mp.weixin.qq.com/s?__biz=MzA1&mid=2&idx=1",
		"https://mp.weixin.qq.com/s?__biz=MzA1&mid=2&idx=1&sn=different-signature",
	} {
		got, err := normalizeSiteSourceKey(variant)
		if err != nil || got != long1 {
			t.Fatalf("同 biz/mid/idx 不应因 sn 缺失/变化重复建单：input=%q got=%q err=%v", variant, got, err)
		}
	}
	if !strings.HasPrefix(long1, "site:https://mp.weixin.qq.com/s?") {
		t.Fatalf("key 形态异常: %q", long1)
	}
	// 短链：/s/<slug> 本身稳定，去全部 query。
	short1, err := normalizeSiteSourceKey("https://mp.weixin.qq.com/s/AbCdEf123?from=timeline")
	if err != nil {
		t.Fatalf("short1: %v", err)
	}
	if short1 != "site:https://mp.weixin.qq.com/s/AbCdEf123" {
		t.Fatalf("短链 key = %q", short1)
	}
	for _, variant := range []string{
		"https://mp.weixin.qq.com/s/AbCdEf123",
		"https://mp.weixin.qq.com/s/AbCdEf123/",
		"https://mp.weixin.qq.com/s/AbCdEf123?__biz=other&mid=9&idx=2&sn=volatile#rd",
	} {
		got, err := normalizeSiteSourceKey(variant)
		if err != nil || got != short1 {
			t.Fatalf("短链 query/fragment/尾斜杠应归一且保留 slug 大小写：input=%q got=%q err=%v", variant, got, err)
		}
	}
	// 拒绝集：非公众号域名 / 裸 /s 无定位参数 / 非 http(s)。
	for _, bad := range []string{
		"https://example.com/s?__biz=x&mid=1&idx=1&sn=a",
		"https://mp.weixin.qq.com/s?chksm=onlyvolatile",
		"https://mp.weixin.qq.com/s?__biz=x&mid=1&sn=missing-idx",
		"https://mp.weixin.qq.com/",
		"https://mp.weixin.qq.com/not-article?__biz=x&mid=1&idx=1&sn=a",
		"https://mp.weixin.qq.com/s/a/b",
		"https://evil@mp.weixin.qq.com/s/abc",
		"https://mp.weixin.qq.com:444/s/abc",
		"ftp://mp.weixin.qq.com/s/abc",
	} {
		if _, err := normalizeSiteSourceKey(bad); err == nil {
			t.Fatalf("应拒绝非法链接 %q", bad)
		}
	}
}

func TestPublishCanonicalAliasDedupesShortAndLongLinks(t *testing.T) {
	env := newPublishTestEnv(t)
	canonical := "https://mp.weixin.qq.com/s?__biz=MzA1&mid=2&idx=1&sn=canonical-signature"
	env.pipeline.fetch = func(ctx context.Context, articleURL string) (publishFetchedArticle, error) {
		env.fetchCalls++
		return publishFetchedArticle{Title: "同一篇文章", SourceName: "测试公众号", CanonicalURL: canonical, BlocksJSON: testPublishBlocksJSON}, nil
	}
	first, created, err := env.pipeline.submit("https://mp.weixin.qq.com/s/ShortAliasA")
	if err != nil || !created {
		t.Fatalf("短链首次提交失败：job=%+v created=%v err=%v", first, created, err)
	}
	second, created, err := env.pipeline.submit("https://mp.weixin.qq.com/s?idx=1&mid=2&__biz=MzA1&sn=another")
	if err != nil || created || second.ID != first.ID {
		t.Fatalf("长链应命中短链抓取后的 canonical alias：first=%d second=%d created=%v err=%v", first.ID, second.ID, created, err)
	}
	if createN, _ := env.ft.counts(); createN != 1 {
		t.Fatalf("短链↔长链同文只能 CreateNews 一次，实际 %d", createN)
	}

	third, created, err := env.pipeline.submit("https://mp.weixin.qq.com/s/AnotherShortAlias")
	if err != nil || created || third.ID != first.ID {
		t.Fatalf("第二个短链必须在建单前解析 canonical 并命中主任务：first=%d third=%d created=%v err=%v", first.ID, third.ID, created, err)
	}
	jobs, err := env.store.All()
	if err != nil || len(jobs) != 1 {
		t.Fatalf("不同短链同文不得留下临时失败任务：jobs=%d err=%v", len(jobs), err)
	}
	if createN, _ := env.ft.counts(); createN != 1 {
		t.Fatalf("不同短链同文也只能 CreateNews 一次，实际 %d", createN)
	}
}

func TestPublishCanonicalAliasConcurrentShortLinksCreateOneJob(t *testing.T) {
	env := newPublishTestEnv(t)
	canonical := "https://mp.weixin.qq.com/s?__biz=MzA1&mid=77&idx=1&sn=canonical"
	var fetchMu sync.Mutex
	fetchN := 0
	bothFetched := make(chan struct{})
	env.pipeline.fetch = func(ctx context.Context, articleURL string) (publishFetchedArticle, error) {
		fetchMu.Lock()
		fetchN++
		if fetchN == 2 {
			close(bothFetched)
		}
		fetchMu.Unlock()
		<-bothFetched
		return publishFetchedArticle{Title: "并发同文", SourceName: "测试公众号", CanonicalURL: canonical, BlocksJSON: testPublishBlocksJSON}, nil
	}

	type result struct {
		job     publishJob
		created bool
		err     error
	}
	results := make(chan result, 2)
	for _, sourceURL := range []string{
		"https://mp.weixin.qq.com/s/ShortConcurrentA",
		"https://mp.weixin.qq.com/s/ShortConcurrentB",
	} {
		go func(sourceURL string) {
			job, created, err := env.pipeline.submit(sourceURL)
			results <- result{job: job, created: created, err: err}
		}(sourceURL)
	}
	first := <-results
	second := <-results
	if first.err != nil || second.err != nil || first.job.ID != second.job.ID || first.created == second.created {
		t.Fatalf("并发短链应收敛为一个主任务：first=%+v second=%+v", first, second)
	}
	jobs, err := env.store.All()
	if err != nil || len(jobs) != 1 {
		t.Fatalf("并发短链不得产生临时/失败输家：jobs=%d err=%v", len(jobs), err)
	}
	if createN, _ := env.ft.counts(); createN != 1 {
		t.Fatalf("并发短链只能 CreateNews 一次，实际 %d", createN)
	}
}

func TestPublishSourceKeyMigrationKeepsLegacySNKeyDeduped(t *testing.T) {
	store := newPublishJobStore(filepath.Join(t.TempDir(), "publish-jobs.json"))
	legacyKey := "site:https://mp.weixin.qq.com/s?__biz=MzA1&idx=1&mid=2&sn=old-signature"
	legacy, created, err := store.createSeeded(legacyKey, "https://mp.weixin.qq.com/s?__biz=MzA1&mid=2&idx=1&sn=old-signature", nil)
	if err != nil || !created {
		t.Fatalf("准备旧 key 失败：job=%+v created=%v err=%v", legacy, created, err)
	}
	got, created, err := store.createSeeded("site:https://mp.weixin.qq.com/s?__biz=MzA1&idx=1&mid=2",
		"https://mp.weixin.qq.com/s?__biz=MzA1&mid=2&idx=1&sn=new-signature", nil)
	if err != nil || created || got.ID != legacy.ID {
		t.Fatalf("旧 sn key 必须与新 biz/mid/idx key 视为同文：got=%+v created=%v err=%v", got, created, err)
	}
}
