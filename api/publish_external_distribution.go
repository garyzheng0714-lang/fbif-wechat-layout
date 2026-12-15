package main

// publish_external_distribution.go — 已审核原创文章分发到第三方平台：百家号、头条号都经自己的分发服务
// 存草稿再发布（publish_external_robot.go）。云梭 2026-10-24 下线，它留下的旧 lane 只显示。
//
// 这是 publishJob 上的正交子状态机，不改变 FoodTalks 的 Stage：自有站允许原创和
// 转载，外部平台只允许原创。先把精确 payload 与 intent 落盘再外调；分发服务有幂等键，
// 结果不确定时按同一个键查。

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"maps"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	publishExternalDistributionQueued                 = "queued"
	publishExternalDistributionPushing                = "pushing"
	publishExternalDistributionPolling                = "polling"     // 只有云梭旧 lane 有，读盘即转待核对
	publishExternalDistributionPublishing             = "publishing"  // 草稿存好了，分发服务在点发布
	publishExternalDistributionReviewing              = "reviewing"   // 点完了，平台在审核（含定时待发），分发服务接着查
	publishExternalDistributionSucceeded              = "succeeded"   // 已发布，lane.URL 是文章链接
	publishExternalDistributionRejected               = "rejected"    // 平台审核没通过：终态，不再自动发
	publishExternalDistributionUnpublished            = "unpublished" // 发出去后又从平台下线了（publish_external_unpublish.go）：终态，不再自动发、不给重新同步
	publishExternalDistributionPartialFailed          = "partial_failed"
	publishExternalDistributionFailed                 = "failed"
	publishExternalDistributionReconciliationRequired = "reconciliation_required"

	publishExternalCardPending    = "pending"
	publishExternalCardSending    = "sending"
	publishExternalCardDeadLetter = "dead_letter"
	// publishExternalCardExpired 审核卡已过飞书 14 天可更新期限（补发九月旧稿时常见）：
	// 状态照常记在各平台 lane 上，只是不再同步到那张卡；不重试、不进死信告警。
	publishExternalCardExpired = "expired"

	publishExternalCardMaxAttempts = 10
)

// publishExternalOriginalLine 「本文为<谁>原创」那一行（publishArticleProvenance 只认<谁>是自家的）。
var publishExternalOriginalLine = regexp.MustCompile(`(?i)^本文为(.{1,80}?)原创(?:[《，,。.!！]|$)`)

// publishExternalDistributionProcessing 系统正在送稿、点发布的 lane（平台审核中不算：那是在等平台）。
func publishExternalDistributionProcessing(state string) bool {
	switch strings.TrimSpace(state) {
	case publishExternalDistributionQueued, publishExternalDistributionPushing, publishExternalDistributionPolling,
		publishExternalDistributionPublishing:
		return true
	default:
		return false
	}
}

const publishExternalAdminRetryActor = "system:admin_retry"

// 管理员重发只允许已发布任务里待核对的平台：人在平台草稿箱里核对、删掉多出来的稿之后，
// 用当前正文再存一次。飞书卡片不得走这条路。
func publishExternalDistributionCanReplaceReconcile(job publishJob) bool {
	if job.Stage != publishStagePublished {
		return false
	}
	for _, lane := range job.ExternalDistributionLanes {
		if lane.State == publishExternalDistributionReconciliationRequired {
			return true
		}
	}
	return false
}

func publishExternalDistributionBlockText(block Block) string {
	if len(block.Runs) == 0 {
		return strings.Join(strings.Fields(block.Text), " ")
	}
	var value strings.Builder
	for _, run := range block.Runs {
		if run.Type != "img" && run.Type != "br" {
			value.WriteString(run.Text)
		}
	}
	return strings.Join(strings.Fields(value.String()), " ")
}

func cleanPublishExternalSource(value string) string {
	value = strings.TrimSpace(value)
	if cut := strings.IndexAny(value, "，,。；;|｜\n\r"); cut >= 0 {
		value = value[:cut]
	}
	return strings.Trim(strings.TrimSpace(value), "《》【】()（）:：")
}

func publishExternalSourceIsOwn(value string, own map[string]bool) bool {
	normalize := func(raw string) string {
		return strings.ToLower(strings.Map(func(r rune) rune {
			switch r {
			case ' ', '\t', '\r', '\n', '（', '）', '(', ')', '：', ':', '，', ',', '。', '《', '》':
				return -1
			default:
				return r
			}
		}, raw))
	}
	want := normalize(value)
	if len([]rune(want)) < 4 {
		return false
	}
	for candidate := range own {
		got := normalize(candidate)
		if want == got || strings.Contains(want, got) || strings.Contains(got, want) {
			return true
		}
	}
	return false
}

// publishExternalDistributionCardVersion 把按钮绑定到网站终态、冻结正文、最终文章来源
// 判定和当前服务端目标目录。调用方不能在 callback value 中任意塞 account_id。
func publishExternalDistributionCardVersion(job publishJob) string {
	original, source, _ := publishArticleProvenance(job)
	provenance := "repost" // 卡片版本里沿用原来的两个值，判定没变的卡不因这次改名失效
	if original {
		provenance = "original_confirmed"
	}
	material, _ := json.Marshal(struct {
		Title    string   `json:"title"`
		Summary  string   `json:"summary"`
		Tags     []string `json:"tags"`
		CoverURL string   `json:"cover_url"`
		ImageMap string   `json:"image_map"`
	}{job.Title, job.Summary, job.Tags, job.CoverURL, job.ImageMap})
	materialDigest := sha256.Sum256(material)
	targetIDs := []string{}
	if cfg, err := loadExternalTargets(); err == nil {
		for _, target := range cfg.forJob(job) {
			targetIDs = append(targetIDs, strings.TrimSpace(target.ID))
		}
	}
	payload, _ := json.Marshal(struct {
		ID            int64    `json:"id"`
		Stage         string   `json:"stage"`
		ContentHash   string   `json:"content_hash"`
		Content       int64    `json:"content_version"`
		FrozenContent int64    `json:"frozen_content_version"`
		ApprovedRisk  string   `json:"approved_risk_version"`
		Provenance    string   `json:"provenance"`
		Source        string   `json:"source"`
		MaterialHash  string   `json:"material_hash"`
		State         string   `json:"state"`
		Lanes         []string `json:"lanes,omitempty"`
		Drafts        []string `json:"drafts,omitempty"`
		Targets       []string `json:"targets"`
	}{
		ID: job.ID, Stage: job.Stage, ContentHash: job.ContentHash,
		Content: job.ContentVersion, FrozenContent: job.ContentFrozenVersion,
		ApprovedRisk: job.ApprovedRiskVersion, Provenance: provenance, Source: source,
		MaterialHash: fmt.Sprintf("sha256:%x", materialDigest[:]),
		State:        externalDistributionSummaryState(job), Lanes: externalDistributionLaneSignature(job),
		Drafts:  externalDistributionDraftSignature(job),
		Targets: targetIDs,
	})
	digest := sha256.Sum256(payload)
	return fmt.Sprintf("distribution-v1:%d:%x", job.ID, digest[:8])
}

func externalDistributionVersionMatches(expected string, job publishJob) bool {
	expected = strings.TrimSpace(expected)
	want := publishExternalDistributionCardVersion(job)
	return expected != "" && cardTokenMatches(expected, want)
}

// externalDistributionNoTargets 这篇一个能发的号都没有：先说本来就不能外发的原因（如转载），再说表里没配。
func externalDistributionNoTargets(job publishJob) error {
	if err := externalDistributionEligibility(job); err != nil {
		return externalDistributionIneligible(err)
	}
	return externalDistributionIneligible(fmt.Errorf("多维表格「平台账号」里没有发「%s」文章的在用号",
		firstNonEmpty(strings.TrimSpace(job.SourceName), "这个公众号")))
}

func externalDistributionEligibility(job publishJob) error {
	if job.Stage != publishStagePublished {
		return fmt.Errorf("只有已在 FoodTalks 发布的文章才能同步外部平台，当前阶段为 %s", job.Stage)
	}
	if publishSourceResyncBlocksOtherActions(job) {
		return errors.New("文章正在重新同步到 FoodTalks，或更新结果待核对，暂时不能外发")
	}
	if !externalDistributionApprovalOK(job) {
		return errors.New("文章缺少与当前内容版本匹配的审核通过记录，不能同步外部平台")
	}
	if job.FoodTalksNewsID <= 0 {
		return errors.New("任务还没有对应的网站文章，不能同步外部平台")
	}
	if original, _, evidence := publishArticleProvenance(job); !original {
		return fmt.Errorf("转载文章只发 FoodTalks，不同步到第三方平台（%s）", evidence)
	}
	if why := externalDistributionExcluded(job); why != "" {
		return errors.New(why)
	}
	if strings.TrimSpace(job.BlocksJSON) == "" {
		return errors.New("文章缺少中立正文，不能生成外部分发内容")
	}
	return nil
}

// weeklyReportTitle 创新周报的标题：编辑一直写成「本周两条新品 | 创新周报」（2026-11-10 看过的 16 期都是）。
var weeklyReportTitle = regexp.MustCompile(`[|｜]\s*创新周报\s*$`)

// externalDistributionExcluded 原创里也只发 FoodTalks、不往第三方平台发的稿，返回给人看的原因；能发返回空。
// 创新周报（2026-11-10 用户：「创新周报不需要同步分发」）：卡片不给同步按钮，自动外发、管理员同步、改稿页都不推；
// 之前已经发出去的照旧显示结果。
func externalDistributionExcluded(job publishJob) string {
	if weeklyReportTitle.MatchString(strings.TrimSpace(job.Title)) {
		return "创新周报只发 FoodTalks，不同步到第三方平台"
	}
	return ""
}

// externalDistributionApprovalOK 外发仍要人审过；人工在后台公开的稿，
// 公开动作本身就是终审，不再要求流水线里另有一条 approve 记录。
func externalDistributionApprovalOK(job publishJob) bool {
	if validPersistedPublishApproval(job) {
		return true
	}
	return job.Stage == publishStagePublished &&
		job.PublicationAction == publishPublicationActionManualCMS
}

// publishedNewsSnapshotForDistribution 外发正文只取网站当前已发布稿。
// 任务里的 BlocksJSON / ContentHTML 可能是进站时的旧稿或排错过的历史版本，
// 人工在 CMS 改过之后那些库存不得再发出去。
func (p *publishPipeline) publishedNewsSnapshotForDistribution(ctx context.Context, job publishJob) (publishJob, error) {
	if job.FoodTalksNewsID <= 0 {
		return job, externalDistributionIneligible(errors.New("任务还没有对应的网站文章，不能同步外部平台"))
	}
	if !p.hasSiteAPI(job) {
		return job, errors.New("无法读取网站已发布文章，不能同步外部平台")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		return job, fmt.Errorf("读取网站已发布文章失败，未分发: %w", err)
	}
	news, err := ft.GetNews(ctx, job.FoodTalksNewsID)
	if err != nil {
		return job, fmt.Errorf("读取网站已发布文章失败，未分发: %w", err)
	}
	if news.ID != job.FoodTalksNewsID {
		return job, externalDistributionIneligible(fmt.Errorf("网站返回的文章不是本任务对应的已发布稿（期望 #%d，实际 #%d）", job.FoodTalksNewsID, news.ID))
	}
	if news.PublishStatus != foodTalksPublishStatusPublished {
		return job, externalDistributionIneligible(errors.New("网站上这篇还不是已发布状态，不能同步外部平台"))
	}
	if news.SourceType == 1 {
		return job, externalDistributionIneligible(errors.New("转载文章只发 FoodTalks，不同步到第三方平台"))
	}
	overlaid, err := overlayPublishJobWithPublishedNews(job, news)
	if err != nil {
		return job, externalDistributionIneligible(err)
	}
	return overlaid, nil
}

func overlayPublishJobWithPublishedNews(job publishJob, news foodTalksNewsDetail) (publishJob, error) {
	if strings.TrimSpace(news.Content) == "" {
		return job, errors.New("网站已发布文章没有正文，不能同步外部平台")
	}
	_, blocks, _ := extractArticleBlocks(news.Content)
	if len(blocks) == 0 {
		return job, errors.New("无法从网站已发布正文生成外发内容")
	}
	blocksJSON, err := json.Marshal(blocks)
	if err != nil {
		return job, fmt.Errorf("保存网站已发布正文失败: %w", err)
	}
	out := job
	if title := strings.TrimSpace(news.Title); title != "" {
		out.Title = title
	}
	if summary := strings.TrimSpace(news.Summary); summary != "" {
		out.Summary = summary
	}
	if cover := strings.TrimSpace(news.CoverImg); cover != "" {
		out.CoverURL = cover
	}
	if author := strings.TrimSpace(news.Author); author != "" {
		out.Author = author
	}
	if source := strings.TrimSpace(news.SourceName); source != "" {
		out.SourceName = source
	}
	out.BlocksJSON = string(blocksJSON)
	out.ImageMap = publicIdentityImageMap(out.BlocksJSON, out.CoverURL)
	out.ContentHTML = news.Content
	return out, nil
}

// externalDistributionQueueMode 区分三种发起方：审核卡人工按钮、管理员对账后重发、
// 原创公开后的系统自动外发。三者共用同一套 payload 冻结与 intent 状态机。
type externalDistributionQueueMode int

const (
	externalQueueCard externalDistributionQueueMode = iota
	externalQueueReplaceReconcile
	externalQueueAuto
	// externalQueueAutoRetry 系统按退避自己重推没成的平台（publish_external_retry.go）。
	externalQueueAutoRetry
)

// externalDistributionIneligibleError 表示这篇文章按规则就不该外发（未公开、转载、
// 缺审核、网站稿不可用等），重试也不会变；与读网站失败这类暂时错误区分开，
// 自动外发据此决定是放弃还是下一轮再试。Error() 保持原文案。
type externalDistributionIneligibleError struct{ err error }

func (e *externalDistributionIneligibleError) Error() string { return e.err.Error() }
func (e *externalDistributionIneligibleError) Unwrap() error { return e.err }

func externalDistributionIneligible(err error) error {
	if err == nil {
		return nil
	}
	return &externalDistributionIneligibleError{err: err}
}

// errExternalLanesNotQueued 这次选中的平台都没生成出 payload（已各自记为受理前失败，
// 修正后可从卡片重推）；不是整篇不能外发，自动外发不据此清待办。
var errExternalLanesNotQueued = errors.New("各平台都未能生成外发内容")

// errExternalLanesNeedFix 这次选中的平台都卡在推送前检查（标题、摘要超限或封面太小），
// 已记成待修改，等人在卡片或侧边栏里改；自动外发不据此清待办。
var errExternalLanesNeedFix = errors.New("要先改好标题、摘要或封面才能同步")

func isExternalDistributionIneligible(err error) bool {
	var target *externalDistributionIneligibleError
	return errors.As(err, &target)
}

// requestExternalDistribution 只受理一次人工动作：先按平台各自构造并持久化精确 payload
// 快照，再把实际 HTTP 交给 worker。卡片回调因此能在 3 秒内返回，不等分发服务。
func (p *publishPipeline) requestExternalDistribution(jobID int64, actor, expectedVersion string) (publishJob, error) {
	return p.queueExternalDistribution(jobID, actor, expectedVersion, externalQueueCard, nil)
}

const publishExternalAdminSyncActor = "system:admin_sync"

// syncExternalAccountAsAdmin 管理员替人点卡片上这个号的「同步至X」「重新同步至X」（2026-11-03）：运维和助手点不了
// 飞书卡片。和卡片按钮同一段受理（卡片模式、只推这一个号），已在平台上、正在同步的不重复同步。不带卡片，所以不核卡片版本：
// 卡片版本含别的号的进度，别的号正在发时它一直在变（2026-11-03 #338 头条号在存草稿，接着补百家号被当成旧卡片拦下）。
func (p *publishPipeline) syncExternalAccountAsAdmin(jobID int64, accountID string) (publishJob, error) {
	job, err := p.store.byID(jobID)
	if err != nil {
		return job, err
	}
	cfg, err := loadExternalTargets()
	if err != nil {
		return job, err
	}
	target, ok := cfg.jobTarget(job, strings.TrimSpace(accountID))
	if !ok {
		return job, fmt.Errorf("这篇不能同步到 %s：不是这篇能发的号", strings.TrimSpace(accountID))
	}
	if lane, ok := externalLaneFor(job, target.ID); ok && !externalLaneCanSafeRetry(lane) {
		return job, fmt.Errorf("%s%s，不会重复同步", target.label(), externalPlatformStatus(job, target).Status)
	}
	return p.queueExternalDistribution(jobID, publishExternalAdminSyncActor, "", externalQueueCard,
		map[string]bool{target.ID: true})
}

// replaceExternalDistributionAfterReconcile 管理员在平台草稿箱核对、删掉多出来的稿之后再存一次：
// 交过分发服务的按原来的冻结内容和幂等键再交（robotResendFrozenLane），云梭旧 lane 用当前代码重建。
// 不接受飞书卡片 callback。
func (p *publishPipeline) replaceExternalDistributionAfterReconcile(jobID int64, actor string) (publishJob, error) {
	return p.queueExternalDistribution(jobID, actor, "", externalQueueReplaceReconcile, nil)
}

// queueAutoExternalDistribution 系统按配置把原创稿推给还没推过的 auto 账号；only 限定本次
// 可推的账号（各平台当天还有配额的），nil 表示不限。推过没成的不走这里，由 retryExternalLanes 按退避重推。
func (p *publishPipeline) queueAutoExternalDistribution(jobID int64, actor string, only map[string]bool) (publishJob, error) {
	return p.queueExternalDistribution(jobID, actor, "", externalQueueAuto, only)
}

// externalDistributionTargetsFor 选本次要推的账号，每个账号一条 lane（只在「来源公众号」是这篇的号里选，按表里的顺序）：
//   - 卡片：还没推过的账号 + 失败、可安全重推的账号（重推只推原账号，不扩到别的平台）；
//   - 自动：还没推过的 auto 账号（only 限定当天还有配额的）；
//   - 管理员对账重发：对账中的账号。
func externalDistributionTargetsFor(job publishJob, cfg externalTargets, mode externalDistributionQueueMode, only map[string]bool) []externalAccount {
	var chosen []externalAccount
	for _, target := range cfg.forJob(job) {
		if mode == externalQueueAuto && !target.Auto {
			continue
		}
		if only != nil && !only[strings.TrimSpace(target.ID)] {
			continue
		}
		if externalDistributionLaneEligible(job, target, cfg, mode) {
			chosen = append(chosen, target)
		}
	}
	return chosen
}

// externalDistributionLaneEligible 这个账号此刻能不能按 mode 开推（入队前与锁内各判一次）。
func externalDistributionLaneEligible(job publishJob, target externalAccount, cfg externalTargets, mode externalDistributionQueueMode) bool {
	lane, exists := externalLaneFor(job, target.ID)
	if !exists {
		_, coversAll := externalDistributionCoveredAccounts(job)
		return (mode == externalQueueCard || mode == externalQueueAuto) && !coversAll
	}
	switch mode {
	case externalQueueCard:
		return externalLaneCanSafeRetry(lane)
	case externalQueueAutoRetry:
		return externalLaneAutoRetryState(lane)
	case externalQueueReplaceReconcile:
		return lane.State == publishExternalDistributionReconciliationRequired
	default:
		return false
	}
}

func (p *publishPipeline) queueExternalDistribution(jobID int64, actor, expectedVersion string, mode externalDistributionQueueMode, only map[string]bool) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.byID(jobID)
		return job, errPublishWorkersPaused
	}
	job, err := p.store.byID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	cfg, err := loadExternalTargets()
	if err != nil {
		return job, err
	}
	switch mode {
	case externalQueueReplaceReconcile:
		if !publishExternalDistributionCanReplaceReconcile(job) {
			return job, fmt.Errorf("只有对账中的已发布任务才能由管理员重发外部分发，当前为 %s/%s", job.Stage, externalDistributionSummaryState(job))
		}
	case externalQueueAutoRetry:
		if len(externalDistributionTargetsFor(job, cfg, mode, only)) == 0 {
			return job, externalDistributionIneligible(errors.New("没有要重推的平台"))
		}
	case externalQueueAuto:
		if len(cfg.autoTargets()) == 0 {
			return job, externalDistributionIneligible(errors.New("没有配置自动外发账号"))
		}
		if len(externalDistributionTargetsFor(job, cfg, mode, only)) == 0 {
			return job, externalDistributionIneligible(errors.New("这篇文章已经提交过外部分发，系统不会重复发布"))
		}
	default:
		if len(cfg.forJob(job)) == 0 {
			return job, externalDistributionNoTargets(job)
		}
		if len(externalDistributionTargetsFor(job, cfg, mode, nil)) == 0 {
			return job, errors.New("这篇文章已经提交过外部分发，系统不会重复发布")
		}
	}
	if strings.TrimSpace(actor) == "" {
		return job, errors.New("外部分发必须由审核人从飞书卡片确认原创后发起")
	}
	// 从卡片点的要核对卡片版本（防点旧卡）；管理员替人点的没有卡片（syncExternalAccountAsAdmin），不核。
	cardVersioned := mode == externalQueueCard && actor != publishExternalAdminSyncActor
	if cardVersioned && !externalDistributionVersionMatches(expectedVersion, job) {
		return job, errors.New("分发卡片已过期，请使用最新卡片")
	}
	if job.Stage != publishStagePublished {
		return job, externalDistributionIneligible(fmt.Errorf("只有已在 FoodTalks 发布的文章才能同步外部平台，当前阶段为 %s", job.Stage))
	}
	if !externalDistributionApprovalOK(job) {
		return job, externalDistributionIneligible(errors.New("文章缺少与当前内容版本匹配的审核通过记录，不能同步外部平台"))
	}
	snapshot, err := p.publishedNewsSnapshotForDistribution(context.Background(), job)
	if err != nil {
		return job, err
	}
	if err := externalDistributionEligibility(snapshot); err != nil {
		return job, externalDistributionIneligible(err)
	}
	chosen := externalDistributionTargetsFor(job, cfg, mode, only)
	if len(chosen) == 0 {
		return job, externalDistributionIneligible(errors.New("这篇文章已经提交过外部分发，系统不会重复发布"))
	}
	requestedAt := pipelineNow(p).Format(time.RFC3339)
	_, attributionSource, attributionEvidence := publishArticleProvenance(job)
	attribution := "original_human_confirmed: " + attributionEvidence
	if mode == externalQueueAuto {
		attribution = "original_auto_confirmed: " + attributionEvidence
	}
	// 每个平台先按自己的规则做推送前检查（标题、摘要字数与封面尺寸）：有问题的平台不推、
	// 不占名额，记成待修改等人改；其余平台各自生成 payload，生成不了的只记这个平台受理前
	// 失败，其他平台照推。
	lanes := make([]publishExternalLane, 0, len(chosen))
	var queuedAccounts, failures, fixNames []string
	type preflightResult struct {
		target     externalAccount
		issues     []publishExternalIssue
		candidates []publishExternalCoverCandidate
		autoCover  string // 自动放大后换上的封面（publish_external_cover.go）
		// 超长图注缩成的（publish_external_captions.go）；captionsChanged 是和记下的不一样，要存回去。
		captions        map[string]string
		captionsChanged bool
		// 超限动图压小的（publish_external_images.go）；imagesChanged 同上。
		images        map[string]string
		imagesChanged bool
	}
	var checked []preflightResult
	draftEditedAt := map[string]string{}
	material := externalDraftMaterial(job)
	for _, target := range chosen {
		old, hadOld := externalLaneFor(job, target.ID)
		// 交过分发服务的按原来的冻结内容和幂等键再交：管理员重发待核对的，卡片重试、系统自己重推草稿已存好、发布没成的。
		// 冻结的图注超了平台现在的上限（发布时平台会拦）就不再按原来的交，往下按现在的内容重建、换键另存一篇；
		// 存好却读回没对上的那篇不能发，也往下另存一篇。
		retryFrozen := (mode == externalQueueCard || (mode == externalQueueAutoRetry && old.State == publishExternalDistributionFailed)) &&
			externalLaneDraftSaved(old) && !robotFrozenCaptionsOver(old, platformForAccount(target))
		if hadOld && old.Driver == externalDriverRobot && strings.TrimSpace(old.IntentKey) != "" &&
			(mode == externalQueueReplaceReconcile || retryFrozen) {
			lane, resendErr := robotResendFrozenLane(job.ID, old, actor, requestedAt)
			if resendErr != nil {
				failures = append(failures, target.label()+"："+resendErr.Error())
				continue
			}
			continueExternalLane(&lane, old, mode, false)
			queuedAccounts = append(queuedAccounts, target.ID)
			lanes = append(lanes, lane)
			continue
		}
		draft, _ := externalDraftFor(job, target.ID)
		draftEditedAt[target.ID] = draft.EditedAt
		issues, candidates := externalPreflight(snapshot, target, draft)
		autoCover := ""
		if issue, ok := externalIssueFields(issues)[publishExternalIssueCover]; ok {
			// 原封面只差一点：放大一份换上再查一遍，不用人管。
			if cover, fixed := p.autoUpscaleExternalCover(job.ID, draft, issue); fixed {
				draft.Candidates = addExternalCoverCandidates(draft.Candidates, []publishExternalCoverCandidate{cover})
				draft.CoverURL = cover.URL
				issues, candidates = externalPreflight(snapshot, target, draft)
				candidates = addExternalCoverCandidates(candidates, []publishExternalCoverCandidate{cover})
				autoCover = cover.URL
			}
		}
		result := preflightResult{target: target, issues: issues, candidates: candidates, autoCover: autoCover}
		if len(issues) == 0 {
			fitted := p.fitExternalDraft(snapshot, platformForAccount(target), draft)
			result.captions, result.captionsChanged = fitted.Captions, !maps.Equal(fitted.Captions, draft.Captions)
			result.images, result.imagesChanged = fitted.Images, !maps.Equal(fitted.Images, draft.Images)
			draft = fitted
		}
		checked = append(checked, result)
		if len(issues) > 0 {
			fixNames = append(fixNames, target.label()+"："+externalIssueSummaryText(issues))
			continue
		}
		lane := publishExternalLane{
			AccountID: target.ID, Name: target.label(), State: publishExternalDistributionQueued,
			RequestedBy: strings.TrimSpace(actor), RequestedAt: requestedAt,
			ContentHash: job.ContentHash, ContentVersion: job.ContentFrozenVersion,
			Attribution: attribution, Source: attributionSource,
		}
		if lane.ContentVersion == 0 {
			lane.ContentVersion = job.ContentVersion
		}
		if hadOld {
			continueExternalLane(&lane, old, mode, true)
		}
		lane.Driver = externalDriverRobot
		payloadJSON, platformTitle, buildErr := buildExternalLanePayload(snapshot, target, draft)
		if buildErr != nil {
			lane.State = publishExternalDistributionFailed
			lane.Error = truncateRunes(strings.Join(strings.Fields(buildErr.Error()), " "), 500)
			lane.Remark = lane.Error
			lane.CompletedAt = requestedAt
			failures = append(failures, target.label()+"："+lane.Error)
		} else {
			digest := sha256.Sum256(payloadJSON)
			lane.Title = platformTitle
			lane.PayloadJSON = string(payloadJSON)
			lane.PayloadHash = fmt.Sprintf("sha256:%x", digest[:])
			queuedAccounts = append(queuedAccounts, target.ID)
		}
		lanes = append(lanes, lane)
	}
	updated, swapped, err := p.store.updateIf(jobID, func(current publishJob) bool {
		if current.Stage != publishStagePublished || !externalDistributionApprovalOK(current) ||
			current.FoodTalksNewsID != job.FoodTalksNewsID || current.FoodTalksNewsID <= 0 {
			return false
		}
		if cardVersioned && !externalDistributionVersionMatches(expectedVersion, current) {
			return false
		}
		for _, lane := range lanes {
			target, ok := cfg.target(lane.AccountID)
			if !ok || !externalDistributionLaneEligible(current, target, cfg, mode) {
				return false
			}
		}
		// 检查期间有人改了这个平台的标题/摘要/封面：按旧值生成的结果作废，下一轮按新值重来。
		for accountID, editedAt := range draftEditedAt {
			if draft, _ := externalDraftFor(current, accountID); draft.EditedAt != editedAt {
				return false
			}
		}
		return true
	}, func(current *publishJob) {
		for _, lane := range lanes {
			if i := externalLaneIndex(*current, lane.AccountID); i >= 0 {
				current.ExternalDistributionLanes[i] = lane
			} else {
				current.ExternalDistributionLanes = append(current.ExternalDistributionLanes, lane)
			}
		}
		for _, result := range checked {
			if _, exists := externalDraftFor(*current, result.target.ID); exists || len(result.issues) > 0 || result.autoCover != "" || result.captionsChanged || result.imagesChanged {
				recordExternalPreflight(current, result.target, result.issues, result.candidates, material, requestedAt)
			}
			if result.captionsChanged {
				draft, _ := externalDraftFor(*current, result.target.ID)
				draft.Captions = result.captions
				setExternalDraft(current, draft)
			}
			if result.imagesChanged {
				draft, _ := externalDraftFor(*current, result.target.ID)
				draft.Images = result.images
				setExternalDraft(current, draft)
			}
			if result.autoCover != "" {
				draft, _ := externalDraftFor(*current, result.target.ID)
				draft.CoverURL = result.autoCover
				setExternalDraft(current, draft)
			}
		}
		noteExternalReminderProgress(current)
		// auto 账号都有 lane 了，自动外发待办就清掉；还有平台等配额的留着。
		if len(externalDistributionMissingAutoTargets(*current, cfg)) == 0 {
			current.ExternalDistributionAutoPending = ""
			current.ExternalDistributionAutoError = ""
		}
		enqueueExternalDistributionCardUpdate(current)
	})
	if err != nil {
		return job, err
	}
	if !swapped {
		if mode == externalQueueAuto {
			return updated, externalDistributionIneligible(errors.New("文章状态已变化或已提交过外部分发，自动外发跳过"))
		}
		return updated, errors.New("文章状态、内容版本或分发目标已变化，请使用最新卡片")
	}
	// 先让同一张卡进入“正在同步”状态，再启动外调；两个 outbox 的发送入口会
	// 串行并重读最新任务，即使 worker 更快完成也不会让旧卡覆盖终态。
	p.scheduleExternalDistributionCardUpdate(updated.ID)
	p.scheduleExternalReminder(updated.ID)
	if len(fixNames) > 0 {
		p.spawnExternalWork(func() { p.prepareExternalDraftAssets(jobID) })
	}
	for _, accountID := range queuedAccounts {
		accountID := accountID
		p.spawnExternalWork(func() { p.runExternalLane(jobID, accountID) })
	}
	if len(queuedAccounts) == 0 {
		if len(fixNames) > 0 && len(failures) == 0 {
			return updated, fmt.Errorf("%w（%s）", errExternalLanesNeedFix, strings.Join(fixNames, "；"))
		}
		return updated, fmt.Errorf("%w：%s", errExternalLanesNotQueued, strings.Join(append(failures, fixNames...), "；"))
	}
	return updated, nil
}

// fitExternalDraft 交给分发服务之前按平台上限把这个号的改稿配好：超长图注缩好（publish_external_captions.go）、超限动图
// 压小（publish_external_images.go），以前缩过、压过的照用。存草稿和在原文上更新（publish_external_update.go）都先过它。
func (p *publishPipeline) fitExternalDraft(snapshot publishJob, profile distributionPlatform, draft publishExternalDraft) publishExternalDraft {
	draft.Captions = p.externalCaptionsFor(snapshot, profile, draft)
	draft.Images = p.externalImagesFor(snapshot, profile, draft)
	return draft
}

func (p *publishPipeline) runExternalLane(jobID int64, accountID string) {
	if publishWorkersPaused() {
		return
	}
	job, err := p.store.byID(jobID)
	if err != nil {
		log.Printf("publish: load external distribution job %d failed: %v", jobID, err)
		return
	}
	lane, ok := externalLaneFor(job, accountID)
	if !ok {
		return
	}
	if lane.State == publishExternalDistributionQueued && lane.Driver == externalDriverRobot {
		p.pushRobotLane(job, lane)
	}
}

// updateExternalLane 锁内改一条 lane；cond 判这条 lane 此刻是否仍是预期状态。
func (p *publishPipeline) updateExternalLane(jobID int64, accountID string, cond func(publishExternalLane) bool, mutate func(*publishJob, *publishExternalLane)) (publishJob, bool, error) {
	return p.store.updateIf(jobID, func(current publishJob) bool {
		lane, ok := externalLaneFor(current, accountID)
		return ok && cond(lane)
	}, func(current *publishJob) {
		i := externalLaneIndex(*current, accountID)
		mutate(current, &current.ExternalDistributionLanes[i])
	})
}

// claimExternalLanePush 外调前落 intent：queued → pushing。抢不到（已被别的 worker 推、内容已换）就不外调。
func (p *publishPipeline) claimExternalLanePush(jobID int64, lane publishExternalLane, intentKey string) bool {
	intentAt := pipelineNow(p).Format(time.RFC3339)
	_, swapped, err := p.updateExternalLane(jobID, lane.AccountID, func(current publishExternalLane) bool {
		return current.State == publishExternalDistributionQueued && current.IntentKey == "" &&
			current.PayloadHash == lane.PayloadHash
	}, func(_ *publishJob, current *publishExternalLane) {
		current.State = publishExternalDistributionPushing
		current.IntentKey = intentKey
		current.IntentAt = intentAt
	})
	if err != nil {
		log.Printf("publish: persist external push intent for job %d/%s failed: %v", jobID, lane.AccountID, err)
	}
	return err == nil && swapped
}

func (p *publishPipeline) failExternalLaneBeforePush(jobID int64, accountID, reason string) {
	_, swapped, err := p.updateExternalLane(jobID, accountID, func(current publishExternalLane) bool {
		return current.State == publishExternalDistributionQueued && current.IntentKey == ""
	}, func(job *publishJob, current *publishExternalLane) {
		current.State = publishExternalDistributionFailed
		current.Error = truncateRunes(strings.Join(strings.Fields(reason), " "), 500)
		current.Remark = current.Error
		current.CompletedAt = pipelineNow(p).Format(time.RFC3339)
		enqueueExternalDistributionCardUpdate(job)
	})
	if err != nil {
		log.Printf("publish: record pre-push failure for job %d/%s failed: %v", jobID, accountID, err)
		return
	}
	if swapped {
		p.scheduleExternalDistributionCardUpdate(jobID)
	}
}

func (p *publishPipeline) finishExternalLanePushFailure(jobID int64, accountID, intentKey, state, reason string) {
	_, swapped, err := p.updateExternalLane(jobID, accountID, func(current publishExternalLane) bool {
		return current.State == publishExternalDistributionPushing && current.IntentKey == intentKey
	}, func(job *publishJob, current *publishExternalLane) {
		current.State = state
		current.Error = truncateRunes(strings.Join(strings.Fields(reason), " "), 500)
		current.Remark = current.Error
		current.CompletedAt = pipelineNow(p).Format(time.RFC3339)
		enqueueExternalDistributionCardUpdate(job)
	})
	if err != nil {
		log.Printf("publish: record external push result for job %d/%s failed: %v", jobID, accountID, err)
		return
	}
	if swapped {
		p.scheduleExternalDistributionCardUpdate(jobID)
	}
}

// migrateExpiredExternalCard 打开任务库时把「卡片已过期」进的死信改记为 expired（幂等，改了回 true）：
// 改这个之前，过期卡会重试 10 次后进死信告警。
func migrateExpiredExternalCard(j *publishJob) bool {
	if j != nil && j.ExternalDistributionCardState == publishExternalCardDeadLetter &&
		strings.Contains(j.ExternalDistributionCardError, fmt.Sprintf("code=%d", feishuCodeMessageExpired)) {
		j.ExternalDistributionCardState = publishExternalCardExpired
		j.ExternalDistributionCardError = ""
		return true
	}
	return false
}

func enqueueExternalDistributionCardUpdate(job *publishJob) {
	job.ExternalDistributionCardSeq++
	job.ExternalDistributionCardState = publishExternalCardPending
	job.ExternalDistributionCardAttempts = 0
	job.ExternalDistributionCardError = ""
}

func (p *publishPipeline) scheduleExternalDistributionCardUpdate(jobID int64) {
	p.spawn(func() { p.dispatchExternalDistributionCardUpdate(jobID) })
}

func (p *publishPipeline) dispatchExternalDistributionCardUpdate(jobID int64) {
	claimed, swapped, err := p.store.updateIf(jobID, func(current publishJob) bool {
		return current.ExternalDistributionCardState == publishExternalCardPending
	}, func(current *publishJob) {
		current.ExternalDistributionCardState = publishExternalCardSending
		current.ExternalDistributionCardAttempts++
		current.ExternalDistributionCardError = ""
	})
	if err != nil || !swapped {
		return
	}
	err = p.sendTerminalCardNotification(context.Background(), claimed, fmt.Sprintf(
		"【外部分发】任务 #%d 状态已更新\n标题：%s", claimed.ID, claimed.Title))
	if err == nil {
		_, _, ackErr := p.store.updateIf(jobID, func(current publishJob) bool {
			return current.ExternalDistributionCardSeq == claimed.ExternalDistributionCardSeq &&
				current.ExternalDistributionCardState == publishExternalCardSending
		}, func(current *publishJob) {
			current.ExternalDistributionCardState = ""
			current.ExternalDistributionCardError = ""
			current.ExternalDistributionCardUpdatedAt = pipelineNow(p).Format(time.RFC3339)
		})
		if ackErr != nil {
			log.Printf("publish: ack external distribution card for job %d failed: %v", jobID, ackErr)
		}
		return
	}
	if errors.Is(err, errFeishuMessageExpired) {
		if _, _, persistErr := p.store.updateIf(jobID, func(current publishJob) bool {
			return current.ExternalDistributionCardSeq == claimed.ExternalDistributionCardSeq &&
				current.ExternalDistributionCardState == publishExternalCardSending
		}, func(current *publishJob) {
			current.ExternalDistributionCardState = publishExternalCardExpired
			current.ExternalDistributionCardError = ""
		}); persistErr != nil {
			log.Printf("publish: record expired external distribution card for job %d failed: %v", jobID, persistErr)
		}
		return
	}
	failed, restored, persistErr := p.store.updateIf(jobID, func(current publishJob) bool {
		return current.ExternalDistributionCardSeq == claimed.ExternalDistributionCardSeq &&
			current.ExternalDistributionCardState == publishExternalCardSending
	}, func(current *publishJob) {
		if current.ExternalDistributionCardAttempts >= publishExternalCardMaxAttempts {
			current.ExternalDistributionCardState = publishExternalCardDeadLetter
		} else {
			current.ExternalDistributionCardState = publishExternalCardPending
		}
		current.ExternalDistributionCardError = truncateRunes(strings.Join(strings.Fields(err.Error()), " "), 500)
	})
	if persistErr != nil {
		return
	}
	if restored && failed.ExternalDistributionCardState == publishExternalCardPending && p.retryNotification != nil {
		delay := publishNotificationRetryDelay(failed.ExternalDistributionCardAttempts)
		p.retryNotification(delay, func() { p.scheduleExternalDistributionCardUpdate(jobID) })
	}
}

func (p *publishPipeline) recoverExternalDistribution(job publishJob) {
	p.recoverSourceResync(job)
	p.recoverExternalReminder(job)
	if job.ExternalDistributionCardState == publishExternalCardSending {
		reset, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
			return current.ExternalDistributionCardState == publishExternalCardSending
		}, func(current *publishJob) {
			current.ExternalDistributionCardState = publishExternalCardPending
		})
		if err == nil && swapped {
			p.scheduleExternalDistributionCardUpdate(reset.ID)
		}
	} else if job.ExternalDistributionCardState == publishExternalCardPending {
		p.scheduleExternalDistributionCardUpdate(job.ID)
	}

	// 在原文上更新：排上了还没调分发服务的接着调；调过还没定的由 followRobotLanes 启动时第一轮就查。
	for _, lane := range job.ExternalDistributionLanes {
		if lane.Driver == externalDriverRobot && lane.Update.State == externalUpdateQueued {
			p.spawnExternalWork(func() { p.runExternalUpdates(job.ID) })
			break
		}
	}
	for _, lane := range job.ExternalDistributionLanes {
		lane := lane
		if lane.Driver != externalDriverRobot {
			continue
		}
		switch lane.State {
		case publishExternalDistributionQueued:
			p.spawnExternalWork(func() { p.runExternalLane(job.ID, lane.AccountID) })
		case publishExternalDistributionPushing:
			p.recoverRobotLane(job, lane)
		case publishExternalDistributionPublishing, publishExternalDistributionReviewing:
			// 发布中退出的：分发服务那边没有这次发布就调一次，有就接着跟；审核中的接着跟。
			p.spawnExternalWork(func() { p.followRobotLaneNow(job.ID, lane.AccountID) })
		}
	}
}

// externalDistributionCardStateOutcome 卡片按钮点下去时：还有能推的平台就受理，
// 否则按各平台现状给提示，不重复推。
func externalDistributionCardStateOutcome(job publishJob) (reviewCardOutcome, bool) {
	if !externalDistributionStarted(job) {
		return reviewCardOutcome{}, false
	}
	if externalDistributionAnyProcessing(job) {
		return reviewCardOutcome{
			toastType: "info", toastContent: "文章正在同步分发，请勿重复操作",
		}, true
	}
	if cfg, err := loadExternalTargets(); err == nil && len(externalDistributionTargetsFor(job, cfg, externalQueueCard, nil)) > 0 {
		return reviewCardOutcome{}, false
	}
	switch externalDistributionSummaryState(job) {
	case publishExternalDistributionPolling:
		return reviewCardOutcome{toastType: "info", toastContent: "平台正在审核，结果出来会更新卡片"}, true
	case publishExternalDistributionSucceeded:
		text := "文章已同步至其他平台，无需重复操作"
		if externalDistributionAnyHeld(job) {
			text = "有平台停在草稿、没有发布，请看卡片"
		}
		return reviewCardOutcome{toastType: "info", toastContent: text}, true
	case publishExternalDistributionReconciliationRequired:
		return reviewCardOutcome{
			toastType: "error", toastContent: "外部分发结果待核对，系统不会重复同步",
		}, true
	case publishExternalDistributionFailed, publishExternalDistributionPartialFailed:
		return reviewCardOutcome{toastType: "error", toastContent: "外部分发有平台未完成，请查看卡片"}, true
	default:
		return reviewCardOutcome{
			toastType: "error", toastContent: "外部分发状态异常，请到管理后台核对",
		}, true
	}
}

// externalDistributionAnyHeld 有平台停在草稿、没发（读回与原文对不上，或 2026-10-30 之前只存草稿）。
func externalDistributionAnyHeld(job publishJob) bool {
	for _, lane := range job.ExternalDistributionLanes {
		if lane.State == publishExternalDistributionDraftSaved {
			return true
		}
	}
	return false
}

// refreshExternalDistributionResults 经分发服务、存草稿结果不明的 lane 每轮按幂等键查一次，把结果补回任务和审核卡
// （查到存好了照样转发布中再发）。发布中、审核中的由 followRobotLanes 每分钟跟。
func (p *publishPipeline) refreshExternalDistributionResults() {
	if p == nil || p.store == nil || publishWorkersPaused() {
		return
	}
	jobs, err := p.store.all()
	if err != nil {
		log.Printf("publish: 外发结果补查读取任务失败：%v", err)
		return
	}
	now := pipelineNow(p)
	var robot distributionRobotAPI
	for _, job := range jobs {
		for _, lane := range job.ExternalDistributionLanes {
			if !robotLaneAwaitingResult(lane, now) {
				continue
			}
			if robot == nil {
				if robot, err = p.robotClient(); err != nil {
					log.Printf("publish: 外发结果补查无法创建分发工具客户端：%v", err)
					return
				}
			}
			p.resolveRobotLaneWithClient(job.ID, lane, robot)
		}
	}
}

// registerExternalDistributionRoutes 外发的管理接口：替人点卡片、对账后重存、下线、补发、登记人工已发、改稿页、负责人。
func registerExternalDistributionRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	registerExternalDistributionEditRoutes(mux, p, auth)
	registerPublishDistributionOwnerRoutes(mux, p, auth)
	// 只做「更新到最新」的第二步（2026-11-30 用户：「我点按钮了之后，所有分发平台更新最新的」）：不动 FoodTalks，按网站现在的稿
	// 把经分发服务已发出去的第三方平台在原文上更新，链接不变、不另发、封面不动。{"dry_run":true} 只请分发服务打开修改页比一比、
	// 什么也不记，回每个平台要改的地方和还能改几次；真做和卡片同一段（记在每个平台上、刷卡片），回 202，结果看卡片或再 dry_run。
	mux.HandleFunc("POST /api/publish/jobs/{id}/external/update", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var body struct {
			DryRun bool `json:"dry_run"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"dry_run\":true}，或不带请求体")
			return
		}
		job, err := p.store.byID(id)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		if body.DryRun {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Minute)
			defer cancel()
			lanes, err := p.previewExternalUpdates(ctx, id)
			if err != nil {
				writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "dry_run": true, "lanes": lanes})
			return
		}
		if !requireDeploymentWritesActive(w) {
			return
		}
		job, err = p.requestExternalUpdates(id, requestActor(r, auth).openIDOr("admin"))
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		lanes := []map[string]any{}
		for _, lane := range job.ExternalDistributionLanes {
			if lane.Update.State != "" {
				lanes = append(lanes, map[string]any{"account_id": lane.AccountID, "name": lane.Name, "update_state": lane.Update.State, "update_error": lane.Update.Error})
			}
		}
		writeJSON(w, http.StatusAccepted, map[string]any{"job": newPublishSyncJobSummary(job), "lanes": lanes})
	}))

	// 待核对的外发：管理员在平台草稿箱核对、删掉多出来的稿之后，用当前正文再存一次。
	// 飞书卡片没有这个按钮，避免误点造成重复稿。
	mux.HandleFunc("POST /api/publish/jobs/{id}/retry-external-distribution", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.replaceExternalDistributionAfterReconcile(id, publishExternalAdminRetryActor)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "retried": true})
	}))

	// 替人点卡片上某个号的「同步至X」「重新同步至X」（2026-11-03）：运维和助手点不了飞书卡片。
	mux.HandleFunc("POST /api/publish/jobs/{id}/external-distribution/sync", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var body struct {
			AccountID string `json:"account_id"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil || strings.TrimSpace(body.AccountID) == "" {
			writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"account_id\":\"rec…\"}（多维表格「平台账号」的 record_id）")
			return
		}
		job, err := p.syncExternalAccountAsAdmin(id, body.AccountID)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "queued": true})
	}))

	// 把发到某个号上的这篇下线（2026-11-03 #340 读者投稿被误判原创、自动发出去）：经分发服务下线，做成了卡片那一行
	// 改「已下线」、灰字写 reason，不再自动发、不给重新同步。dry_run 只核对能不能下、不碰平台；分发服务还在做回 202，
	// 过一会儿再调同一个接口。真下线是对外动作，先问过用户。
	mux.HandleFunc("POST /api/publish/jobs/{id}/external-distribution/unpublish", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var body struct {
			AccountID string `json:"account_id"`
			Reason    string `json:"reason"`
			DryRun    bool   `json:"dry_run"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil ||
			strings.TrimSpace(body.AccountID) == "" || strings.TrimSpace(body.Reason) == "" {
			writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"account_id\":\"rec…\",\"reason\":\"为什么下线（写在卡片上）\",\"dry_run\":true}")
			return
		}
		if !body.DryRun && !requireDeploymentWritesActive(w) {
			return
		}
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Minute)
		defer cancel()
		lane, err := p.unpublishExternalAccount(ctx, id, body.AccountID, strings.TrimSpace(body.Reason), publishExternalAdminUnpublishActor, body.DryRun)
		summary := map[string]any{"account_id": lane.AccountID, "name": lane.Name, "state": lane.State, "url": lane.URL}
		switch {
		case errors.Is(err, errExternalUnpublishPending):
			writeJSON(w, http.StatusAccepted, map[string]any{"error": err.Error(), "lane": summary})
		case err != nil:
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "lane": summary})
		default:
			writeJSON(w, http.StatusOK, map[string]any{"dry_run": body.DryRun, "lane": summary})
		}
	}))

	// 存量原创补发到 auto 账号（2026-10-10 用户裁定）：只记待办，由自动外发按补发配额
	// 逐日推送；dry_run 只列名单。since 为 RFC3339，按公开时间筛选。
	mux.HandleFunc("POST /api/publish/external-distribution/auto-backfill", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Since  string `json:"since"`
			DryRun bool   `json:"dry_run"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"since\":\"2026-09-01T00:00:00+08:00\",\"dry_run\":true}")
			return
		}
		since, err := time.Parse(time.RFC3339, strings.TrimSpace(body.Since))
		if err != nil {
			writeError(w, http.StatusBadRequest, "since 必须是 RFC3339 时间")
			return
		}
		if !body.DryRun && !requireDeploymentWritesActive(w) {
			return
		}
		jobs, err := p.markExternalAutoBackfill(since, body.DryRun)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		items := make([]map[string]any, 0, len(jobs))
		for _, job := range jobs {
			items = append(items, map[string]any{"id": job.ID, "title": job.Title, "published_at": job.PublishedAt})
		}
		writeJSON(w, http.StatusOK, map[string]any{"dry_run": body.DryRun, "count": len(items), "jobs": items})
	}))

	// 某平台人工已发 / 补文章链接（2026-10-12）：登记成「人工已发」后自动外发不再推这个平台
	// （8 月头条号是人工发的，补百家号前先登记）。url 只认平台域名；不给 url 时 lookup=true
	// 按平台规则自动找（目前只有头条号），找不到不写；dry_run 只报告。
	mux.HandleFunc("POST /api/publish/jobs/{id}/external-distribution/manual", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var body externalManualRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "请求体必须是 JSON：{\"account_id\":\"…\",\"url\":\"https://…\"}，或 {\"account_id\":\"…\",\"lookup\":true,\"dry_run\":true}")
			return
		}
		if !body.DryRun && !requireDeploymentWritesActive(w) {
			return
		}
		res, err := p.registerExternalDistributionManual(r.Context(), id, body)
		if err != nil {
			status := http.StatusConflict
			if errors.Is(err, errExternalArticleNotFound) {
				status = http.StatusNotFound
			}
			writeJSON(w, status, map[string]any{"error": err.Error(), "result": res})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"result": res})
	}))
}

// publishExternalState 外发自己的锁、分发服务客户端和测试接缝（publishPipeline 内嵌）。
type publishExternalState struct {
	// distributionRobot 自己的分发服务客户端：原创文章存草稿到第三方平台（publish_external_robot.go），
	// 由已发布卡片人工点击，或原创稿公开后按 auto 账号自动外发；与网站主状态机正交，测试可注入 fake。
	distributionRobot func() (distributionRobotAPI, error)
	// 自动外发每轮扫描串行，避免两轮并发各自数配额、同一天超发。
	externalAutoMu sync.Mutex
	// 外发待修改提醒串行发送：同一轮提醒不会因并发重复回复、重复 @。
	externalReminderMu sync.Mutex
	// robotPublishing 正在调分发服务发布的 lane（「任务号/账号」）：同一条同一时间只调一次，跟进循环跳过它。
	robotPublishing sync.Map
	// 以下三个仅测试注入：提醒发送、AI 缩写建议、封面候选图上传（默认走审核应用与 MiMo）。
	externalReminderSender func(ctx context.Context, job publishJob, chatID, kind string, post map[string]any) (string, error)
	// reviewCardSentAt 审核卡的发送时间（外发提醒判断卡片还能不能改）；测试注入，生产读飞书。
	reviewCardSentAt func(ctx context.Context, job publishJob, chatID, messageID string) (time.Time, error)
	externalSuggest  func(ctx context.Context, kind, current string, min, max int) (string, error)
	// externalCaptionAI 仅测试注入：把超长图注的说明缩到 max 字以内（默认走 MiMo Flash）。
	externalCaptionAI     func(ctx context.Context, desc string, max int, countNote string) (string, error)
	externalCoverUploader func(ctx context.Context, job publishJob, imgURL string) (string, string, error)
	// distributionOwnerLister 仅测试注入：读取审核群成员（默认用审核应用调飞书）。
	distributionOwnerLister func(ctx context.Context, appProfileID, chatID string) ([]publishDistributionOwner, error)
	// distributionOwnerProfiler 仅测试注入：按 open_id 读审核群成员的飞书头像、部门、职务（默认用审核应用调飞书通讯录）。
	distributionOwnerProfiler func(ctx context.Context, appProfileID string, openIDs []string) (map[string]publishOwnerProfile, error)
	// externalCoverStore 仅测试注入：外发用的图（侧边栏上传的封面、放大的封面、压小的动图）转存（默认 OSS）。
	externalCoverStore func(ctx context.Context, name string, body []byte) (string, error)
}

// installExternalDistribution 接上分发服务；服务进程里外发账号（多维表格「平台账号」）经分发服务读，存一份在任务库旁边，
// 任务恢复与 worker 起来前先备好。
func installExternalDistribution(p *publishPipeline, deps publishPipelineDeps) {
	p.distributionRobot = newDistributionRobotClientFromEnv
	if deps.server {
		startDistributionDirectory(deps.store.path)
	}
}
