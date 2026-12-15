package main

// publish_source_resync.go — 已发布稿从原公众号重新抓取、排版并覆盖
// 同一个 FoodTalks 资讯 ID。它不改主 Stage；外调前先核对 CMS 正文，
// 发现人工改正文就停，其余全量 PUT 字段沿用 CMS 现值；已进入 PUT
// 窗口后则只能人工对账。这是卡片「更新到最新」的第一步，FoodTalks 改好了
// 再把已发出去的第三方平台在原文上更新（publish_external_update.go）。

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"
	"time"
)

const (
	publishSourceResyncQueued                 = "queued"
	publishSourceResyncPreparing              = "preparing"
	publishSourceResyncUpdating               = "updating"
	publishSourceResyncSucceeded              = "succeeded"
	publishSourceResyncFailed                 = "failed"
	publishSourceResyncReconciliationRequired = "reconciliation_required"
)

func publishSourceResyncProcessing(state string) bool {
	switch strings.TrimSpace(state) {
	case publishSourceResyncQueued, publishSourceResyncPreparing, publishSourceResyncUpdating:
		return true
	default:
		return false
	}
}

func publishSourceResyncBlocksOtherActions(job publishJob) bool {
	return publishSourceResyncProcessing(job.SourceResyncState) ||
		job.SourceResyncState == publishSourceResyncReconciliationRequired
}

// publishUpdateLatestCardVersion 卡片「更新到最新」按钮的版本：网站稿、FoodTalks 那一步的状态一变，旧卡按钮就失效。
func publishUpdateLatestCardVersion(job publishJob) string {
	payload, _ := json.Marshal(struct {
		ID              int64  `json:"id"`
		Stage           string `json:"stage"`
		NewsID          int64  `json:"news_id"`
		ContentHash     string `json:"content_hash"`
		ContentVersion  int64  `json:"content_version"`
		SiteContentHash string `json:"site_content_hash"`
		State           string `json:"state"`
		CompletedAt     string `json:"completed_at"`
	}{
		ID: job.ID, Stage: job.Stage, NewsID: job.FoodTalksNewsID,
		ContentHash: job.ContentHash, ContentVersion: job.ContentVersion,
		SiteContentHash: job.SiteContentHash, State: job.SourceResyncState,
		CompletedAt: job.SourceResyncCompletedAt,
	})
	digest := sha256.Sum256(payload)
	return fmt.Sprintf("update-latest-v1:%d:%x", job.ID, digest[:8])
}

func publishUpdateLatestVersionMatches(expected string, job publishJob) bool {
	expected = strings.TrimSpace(expected)
	want := publishUpdateLatestCardVersion(job)
	return expected != "" && cardTokenMatches(expected, want)
}

func validPublishedSourceResyncApproval(job publishJob) bool {
	if job.Stage != publishStagePublished ||
		strings.TrimSpace(job.SourceResyncApprovedBy) == "" ||
		strings.TrimSpace(job.SourceResyncApprovedAt) == "" ||
		strings.TrimSpace(job.SourceResyncApprovedVersion) == "" ||
		!publishContentVersionReadyForReview(job) {
		return false
	}
	want := publishReviewCardVersion(job)
	return cardTokenMatches(want, job.SourceResyncApprovedVersion)
}

func sourceResyncEligibility(job publishJob) error {
	if job.Stage != publishStagePublished {
		return fmt.Errorf("只有已在 FoodTalks 发布的文章才能重新同步，当前阶段为 %s", job.Stage)
	}
	if job.PublicationAction == publishPublicationActionManualCMS {
		return errors.New("这篇是后台人工发布稿，流水线不能覆盖")
	}
	if job.FoodTalksNewsID <= 0 || strings.TrimSpace(job.SourceURL) == "" {
		return errors.New("任务缺少 FoodTalks 资讯 ID 或公众号原文链接")
	}
	if err := publishStagingTargetMismatch(job); err != nil {
		return err
	}
	if publishSourceResyncBlocksOtherActions(job) {
		return errors.New("这篇文章正在重新同步，或上次结果待人工核对")
	}
	if externalUpdatesInFlight(job) {
		return errors.New("有第三方平台还在更新，等它更新完")
	}
	// 已外部分发的稿子照样可以更新（2026-10-10 用户裁定，取消原先「已分发不许覆盖」的限制）；2026-11-30 起
	// FoodTalks 改好了接着在原文上更新已发出去的第三方平台（publish_external_update.go）。
	if !validPersistedPublishApproval(job) {
		return errors.New("文章缺少与当前内容版本匹配的审核通过记录")
	}
	return nil
}

func updateLatestCardStateOutcome(job publishJob) (reviewCardOutcome, bool) {
	if publishSourceResyncProcessing(job.SourceResyncState) || externalUpdatesInFlight(job) {
		return reviewCardOutcome{
			toastType: "info", toastContent: "文章正在更新，请稍候",
			card: buildReviewDoneCard(job),
		}, true
	}
	if job.SourceResyncState == publishSourceResyncReconciliationRequired {
		return reviewCardOutcome{
			toastType: "error", toastContent: "更新结果待人工核对，系统不会重复覆盖",
			card: buildReviewDoneCard(job),
		}, true
	}
	return reviewCardOutcome{}, false
}

// handleUpdateLatestCardAction 卡片「更新到最新」：先更新 FoodTalks（requestSourceResync），改好了 finishSourceResync 再排上第三方平台。
func (p *publishPipeline) handleUpdateLatestCardAction(job publishJob, actor, version string) reviewCardOutcome {
	if outcome, handled := updateLatestCardStateOutcome(job); handled {
		return outcome
	}
	if !publishUpdateLatestVersionMatches(version, job) {
		return reviewCardOutcome{toastType: "error", toastContent: "卡片已过期，请使用最新卡片"}
	}
	next, err := p.requestSourceResync(job.ID, actor, version)
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: err.Error()}
	}
	return reviewCardOutcome{
		toastType: "success", toastContent: "已受理，正在更新到最新",
		card: buildReviewDoneCard(next),
	}
}

func (p *publishPipeline) requestSourceResync(jobID int64, actor, expectedVersion string) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.byID(jobID)
		return job, errPublishWorkersPaused
	}
	job, err := p.store.byID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if strings.TrimSpace(actor) == "" {
		return job, errors.New("重新同步必须由审核人从飞书卡片手动发起")
	}
	if err := sourceResyncEligibility(job); err != nil {
		return job, err
	}
	if !publishUpdateLatestVersionMatches(expectedVersion, job) {
		return job, errors.New("卡片已过期，请使用最新卡片")
	}
	requestedAt := pipelineNow(p).Format(time.RFC3339Nano)
	updated, swapped, err := p.store.updateIf(jobID, func(current publishJob) bool {
		return publishUpdateLatestVersionMatches(expectedVersion, current) && sourceResyncEligibility(current) == nil
	}, func(current *publishJob) {
		current.SourceResyncState = publishSourceResyncQueued
		current.SourceResyncRequestedBy = strings.TrimSpace(actor)
		current.SourceResyncRequestedAt = requestedAt
		current.SourceResyncCompletedAt = ""
		current.SourceResyncError = ""
		current.SourceResyncIntentKey = ""
		current.SourceResyncIntentAt = ""
		current.WaitingFoodTalksCredential = false
		cancelPublishNotification(current)
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		return updated, errors.New("文章状态刚刚变化，请刷新卡片后重试")
	}
	p.spawn(func() { p.runSourceResync(jobID) })
	if latest, loadErr := p.store.byID(jobID); loadErr == nil {
		return latest, nil
	}
	return updated, nil
}

func (p *publishPipeline) runSourceResync(jobID int64) {
	job, swapped, err := p.store.updateIf(jobID, func(current publishJob) bool {
		return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncQueued
	}, func(current *publishJob) {
		current.SourceResyncState = publishSourceResyncPreparing
		current.SourceResyncError = ""
	})
	if err != nil {
		log.Printf("publish: job %d 认领重新同步失败: %v", jobID, err)
		return
	}
	if !swapped {
		return
	}
	ctx := context.Background()
	candidate, nextNews, err := p.prepareSourceResync(ctx, job)
	if err != nil {
		p.markSourceResyncFailed(job, err)
		return
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		p.markSourceResyncFailed(job, err)
		return
	}
	live, err := ft.GetNews(ctx, job.FoodTalksNewsID)
	if err != nil {
		p.markSourceResyncFailed(job, fmt.Errorf("更新前读取 FoodTalks 现稿失败，未覆盖: %w", err))
		return
	}
	if foodTalksManualContentChanged(live.Content, job.ContentHTML, job.SiteContentHash) {
		p.markSourceResyncFailed(job, errors.New("检测到 FoodTalks 后台已有人工修改（正文），未覆盖"))
		return
	}
	preserveFoodTalksLiveMetadata(&nextNews, live)
	sourceCorrected, err := p.followSiteSourceJudgement(ctx, &nextNews, live, job, candidate)
	if err != nil {
		p.markSourceResyncFailed(job, err)
		return
	}
	if live.Content == nextNews.Content && live.TOC == nextNews.TOC && !sourceCorrected {
		p.finishSourceResync(job, candidate, nextNews)
		return
	}
	p.updateSourceResync(ctx, ft, job, candidate, nextNews)
}

func (p *publishPipeline) prepareSourceResync(ctx context.Context, job publishJob) (publishJob, foodTalksNews, error) {
	rulePackID, err := publishRulePackIDForJob(job)
	if err != nil {
		return job, foodTalksNews{}, err
	}
	fetched, err := p.fetchSourceResyncBlocks(ctx, job, rulePackID)
	if err != nil {
		return job, foodTalksNews{}, err
	}
	candidate := job
	candidate.BlocksJSON = fetched.BlocksJSON
	candidate.ReprintSourceChecked = false // 已发稿重新同步不跑 AI 预填，不能沿用上一版的回答。
	candidate.SourceRepostedFrom = strings.TrimSpace(fetched.RepostedFrom)
	candidate.OriginalSourceURL = preferOriginalSourceURL(fetched.OriginalSourceURL, job.OriginalSourceURL)
	p.ensureRepostOriginalURL(ctx, &candidate)
	result, err := p.render(publishRenderContext(ctx, rulePackID, candidate), candidate.Title, publishRenderSourceURL(candidate), candidate.BlocksJSON, true)
	if err != nil {
		return job, foodTalksNews{}, err
	}
	if err := validatePublishRenderResultForPack(result, rulePackID); err != nil {
		return job, foodTalksNews{}, err
	}
	if leak := publishHTMLWechatTrailerLeak(result.HTML); leak != "" {
		return job, foodTalksNews{}, fmt.Errorf("排版结果仍含公众号导流尾（%s），未覆盖", leak)
	}
	html, imageMap, err := p.mirrorSourceResyncImages(ctx, result.HTML, job.ImageMap, job.CoverURL)
	if err != nil {
		return job, foodTalksNews{}, err
	}
	seed := newPublishContentSeed(publishContentWebFetch, job.Title, job.SourceName, job.Author, candidate.BlocksJSON, job.CoverURL)
	candidate.ContentSource = publishContentWebFetch
	candidate.ContentHash = seed.Hash
	candidate.ContentVersion = job.ContentVersion + 1
	if candidate.ContentVersion < 1 {
		candidate.ContentVersion = 1
	}
	candidate.ContentHTML = html
	candidate.ImageMap = imageMap
	candidate.RulePresetID = result.ResolvedRule.PresetID
	candidate.RuleRevision = result.ResolvedRule.Revision
	candidate.RuleConfigHash = result.ResolvedRule.ConfigHash
	candidate.RuleSnapshotJSON = ""
	candidate.RendererBuildSHA = result.RendererBuildSHA
	candidate.RenderOutputHash = result.OutputHash
	freezePublishContent(&candidate, pipelineNow(p))
	news, err := p.buildSiteNews(ctx, candidate, foodTalksPublishStatusPublished)
	return candidate, news, err
}

func (p *publishPipeline) fetchSourceResyncBlocks(ctx context.Context, job publishJob, rulePackID string) (publishFetchedArticle, error) {
	if p.fetch == nil {
		return publishFetchedArticle{}, errors.New("排版工具缺少公众号原文抓取内核")
	}
	fetched, err := p.fetch(withPublishRulePackID(ctx, rulePackID), job.SourceURL)
	if err != nil {
		return publishFetchedArticle{}, fmt.Errorf("从公众号原文重新抓取失败: %w", err)
	}
	fetched.BlocksJSON = strings.TrimSpace(fetched.BlocksJSON)
	if fetched.BlocksJSON == "" {
		return publishFetchedArticle{}, errors.New("公众号原文未解析出可排版正文")
	}
	if title := strings.TrimSpace(fetched.Title); title != "" && normalizeSiteTitle(title) != normalizeSiteTitle(job.Title) {
		return publishFetchedArticle{}, fmt.Errorf("公众号标题已变为“%s”，为防止链接错配未覆盖网站稿", title)
	}
	return fetched, nil
}

// followSiteSourceJudgement 网站上的来源类型、来源跟着这次重新抓到的判定走：现稿上还是我们按旧判定写的（没人手改），
// 新判定又不一样，就照新判定改，来源类型变了分类一起改（2026-11-03 #337：公众号「转载」功能转来的轻食online，
// 旧判定把来源记成了自家号）。有人在后台改过来源的不动。回 true 是改了。
func (p *publishPipeline) followSiteSourceJudgement(ctx context.Context, news *foodTalksNews, live foodTalksNewsDetail, before, after publishJob) (bool, error) {
	oldType, oldName := siteSourceFor(before)
	newType, newName := siteSourceFor(after)
	sameName := func(a, b string) bool { return normalizeFoodTalksSourceName(a) == normalizeFoodTalksSourceName(b) }
	if oldType == newType && sameName(oldName, newName) {
		return false, nil
	}
	if live.SourceType != oldType || !sameName(live.SourceName, oldName) {
		return false, nil
	}
	if newType != oldType {
		primary, categories, err := siteCategoryIDsFor(newType)
		if err != nil {
			return false, err
		}
		news.PrimaryCategoryID, news.CategoryIDs = primary, categories
	}
	news.SourceType = newType
	news.SourceName, news.SourceID = newName, p.articleSourceID(ctx, after, newName)
	return true, nil
}

func (p *publishPipeline) mirrorSourceResyncImages(ctx context.Context, rawHTML, rawMap, cover string) (string, string, error) {
	imageMap := map[string]string{}
	if strings.TrimSpace(rawMap) != "" {
		if err := json.Unmarshal([]byte(rawMap), &imageMap); err != nil {
			return "", "", fmt.Errorf("已发布稿的图片映射无效: %w", err)
		}
	}
	known := map[string]bool{strings.TrimSpace(cover): true}
	for source, target := range imageMap {
		known[strings.TrimSpace(source)] = true
		known[strings.TrimSpace(target)] = true
	}
	pending := unpublishedImageSources(rawHTML, known)
	if err := p.uploadSourceResyncImages(ctx, pending, imageMap); err != nil {
		return "", "", err
	}
	html := rewriteImgSrcs(rawHTML, imageMap)
	if leak := publishHTMLWechatTrailerLeak(html); leak != "" {
		return "", "", fmt.Errorf("图片转存后正文仍含公众号导流尾（%s）", leak)
	}
	mapJSON, err := json.Marshal(imageMap)
	if err != nil {
		return "", "", err
	}
	return html, string(mapJSON), nil
}

func (p *publishPipeline) uploadSourceResyncImages(ctx context.Context, pending []string, imageMap map[string]string) error {
	if len(pending) > 0 && p.ossUpload == nil {
		return errors.New("最新正文含未转存图片，但当前没有 OSS 转存通道")
	}
	for attempt := 0; len(pending) > 0 && attempt < 2; attempt++ {
		results, err := p.ossUpload(ctx, pending)
		if err != nil {
			return fmt.Errorf("最新正文图片转存失败: %w", err)
		}
		missing := pending[:0]
		for _, source := range pending {
			if target := strings.TrimSpace(results[source]); target != "" {
				imageMap[source] = target
			} else {
				missing = append(missing, source)
			}
		}
		pending = missing
	}
	if len(pending) > 0 {
		return fmt.Errorf("以下图片转存失败，拒绝用缺图正文覆盖已发布稿：%s", strings.Join(pending, "、"))
	}
	return nil
}

func unpublishedImageSources(rawHTML string, known map[string]bool) []string {
	pending := []string{}
	seen := map[string]bool{}
	for _, source := range extractImgSrcs(rawHTML) {
		source = strings.TrimSpace(source)
		if source == "" || strings.HasPrefix(source, "data:") || known[source] || seen[source] {
			continue
		}
		seen[source] = true
		pending = append(pending, source)
	}
	return pending
}

func (p *publishPipeline) updateSourceResync(ctx context.Context, ft foodTalksAPI, job, candidate publishJob, news foodTalksNews) {
	intentKey := fmt.Sprintf("foodtalks-source-resync:job-%d:%s", job.ID, candidate.ContentHash)
	claimed, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncPreparing &&
			current.SourceResyncRequestedAt == job.SourceResyncRequestedAt && current.ContentVersion == job.ContentVersion
	}, func(current *publishJob) {
		current.SourceResyncState = publishSourceResyncUpdating
		current.SourceResyncIntentKey = intentKey
		current.SourceResyncIntentAt = pipelineNow(p).Format(time.RFC3339Nano)
	})
	if err != nil {
		p.markSourceResyncFailed(job, fmt.Errorf("持久化网站覆盖意图失败: %w", err))
		return
	}
	if !swapped {
		return
	}
	news.ID = job.FoodTalksNewsID
	now := pipelineNow(p)
	queued := 0
	updated, settled, _ := p.writeSite(siteWrite{
		in: siteIntentSourceResync, jobID: job.ID, key: intentKey,
		still: func(current publishJob) bool {
			return current.SourceResyncRequestedAt == claimed.SourceResyncRequestedAt
		},
		call: func() error { return ft.UpdateNews(ctx, news) },
		unsure: func(err error) string {
			return fmt.Sprintf("UpdateNews 结果不确定，系统不会自动重试（intent=%s）：%v", intentKey, err)
		},
		lost: func() string {
			return fmt.Sprintf("FoodTalks 已返回覆盖成功，但本地终态落盘不确定（intent=%s）", intentKey)
		},
		settle:  func(current *publishJob) { queued = applySourceResync(current, candidate, news, now) },
		done:    validPublishedSourceResyncApproval,
		release: func(current *publishJob) { current.SourceResyncCompletedAt = now.Format(time.RFC3339Nano) },
	})
	if settled {
		p.sourceResyncSettled(updated, queued)
	}
}

// finishSourceResync FoodTalks 上本来就是最新的：不外调，直接落成。
func (p *publishPipeline) finishSourceResync(job, candidate publishJob, news foodTalksNews) {
	now := pipelineNow(p)
	queued := 0
	updated, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncPreparing &&
			current.SourceResyncRequestedAt == job.SourceResyncRequestedAt && current.SourceResyncIntentKey == ""
	}, func(current *publishJob) { queued = applySourceResync(current, candidate, news, now) })
	if err == nil && swapped {
		p.sourceResyncSettled(updated, queued)
		return
	}
	if latest, loadErr := p.store.byID(job.ID); loadErr == nil && validPublishedSourceResyncApproval(latest) {
		p.schedulePublishNotification(latest.ID)
		return
	}
	p.markSourceResyncFailed(job, errors.New("最新正文已无需覆盖，但本地版本落盘失败，请重试"))
}

// applySourceResync 更新到最新落成：换上新版内容、记审核人，已发出去的第三方平台同一次写入排上；返回排上几个。
func applySourceResync(current *publishJob, candidate publishJob, news foodTalksNews, now time.Time) int {
	completedAt := now.Format(time.RFC3339Nano)
	current.OriginalSourceURL = candidate.OriginalSourceURL
	current.SourceRepostedFrom = candidate.SourceRepostedFrom
	current.OriginalSourceTitle = candidate.OriginalSourceTitle
	current.OriginalSourceTitleURL = candidate.OriginalSourceTitleURL
	current.BlocksJSON = candidate.BlocksJSON
	current.ReprintSourceChecked = candidate.ReprintSourceChecked
	current.ContentHTML = candidate.ContentHTML
	current.ImageMap = candidate.ImageMap
	current.ContentSource = candidate.ContentSource
	current.ContentHash = candidate.ContentHash
	current.ContentVersion = candidate.ContentVersion
	current.ContentFrozenVersion = candidate.ContentFrozenVersion
	current.ContentFrozenAt = candidate.ContentFrozenAt
	current.RulePresetID = candidate.RulePresetID
	current.RuleRevision = candidate.RuleRevision
	current.RuleConfigHash = candidate.RuleConfigHash
	current.RuleSnapshotJSON = ""
	current.RendererBuildSHA = candidate.RendererBuildSHA
	current.RenderOutputHash = candidate.RenderOutputHash
	current.SiteContentHash = publishRenderOutputHash(news.Content)
	current.SourceResyncState = publishSourceResyncSucceeded
	current.SourceResyncCompletedAt = completedAt
	current.SourceResyncError = ""
	current.SourceResyncIntentKey = ""
	current.SourceResyncIntentAt = ""
	current.SourceResyncApprovedBy = current.SourceResyncRequestedBy
	current.SourceResyncApprovedAt = completedAt
	current.SourceResyncApprovedVersion = publishReviewCardVersion(*current)
	enqueuePublishNotification(current, publishNotificationSourceResyncSucceeded)
	// 「更新到最新」第二步：FoodTalks 改好了（本来就一样也算），已发出去的第三方平台同一次写入排上（publish_external_update.go）。
	return queueExternalUpdates(current, current.SourceResyncRequestedBy, now.Format(time.RFC3339))
}

func (p *publishPipeline) sourceResyncSettled(updated publishJob, queued int) {
	p.schedulePublishNotification(updated.ID)
	if queued > 0 {
		p.spawnExternalWork(func() { p.runExternalUpdates(updated.ID) })
	}
}

// markSourceResyncFailed 外调前就没成。FoodTalks 不认凭证时记在等凭证，凭证好了自己接着做（retrySourceResync）。
func (p *publishPipeline) markSourceResyncFailed(job publishJob, cause error) {
	reason := sourceResyncReason(cause.Error())
	waiting := foodTalksRejectedBeforeWrite(cause)
	if waiting {
		reason = sourceResyncReason(publishAwaitingCredentialMessage(cause))
	}
	updated, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncPreparing &&
			current.SourceResyncRequestedAt == job.SourceResyncRequestedAt && current.SourceResyncIntentKey == ""
	}, func(current *publishJob) {
		current.SourceResyncState = publishSourceResyncFailed
		current.SourceResyncCompletedAt = pipelineNow(p).Format(time.RFC3339Nano)
		current.SourceResyncError = reason
		if waiting {
			current.WaitingFoodTalksCredential = true
		}
		enqueuePublishNotification(current, publishNotificationSourceResyncFailed)
	})
	if err != nil {
		log.Printf("publish: job %d 记录重新同步失败状态失败: %v", job.ID, err)
		return
	}
	if swapped {
		p.schedulePublishNotification(updated.ID)
	}
}

func sourceResyncReason(msg string) string {
	return truncateRunes(strings.Join(strings.Fields(msg), " "), 500)
}

// retrySourceResync 更新到最新等到了凭证：照原来那次请求接着做（还是那位审核人点的，过同一道闸）。
func (p *publishPipeline) retrySourceResync(jobID int64) (publishJob, error) {
	updated, swapped, err := p.store.updateIf(jobID, func(current publishJob) bool {
		return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncFailed &&
			current.WaitingFoodTalksCredential && sourceResyncEligibility(current) == nil
	}, func(current *publishJob) {
		current.SourceResyncState = publishSourceResyncQueued
		current.SourceResyncCompletedAt = ""
		current.SourceResyncError = ""
		current.WaitingFoodTalksCredential = false
		cancelPublishNotification(current)
	})
	if err != nil {
		return publishJob{}, err
	}
	if !swapped {
		return updated, errors.New("这篇的更新到最新不在等凭证，或现在不能更新")
	}
	p.spawn(func() { p.runSourceResync(jobID) })
	return updated, nil
}

func (p *publishPipeline) recoverSourceResync(job publishJob) {
	switch job.SourceResyncState {
	case publishSourceResyncQueued:
		p.spawn(func() { p.runSourceResync(job.ID) })
	case publishSourceResyncPreparing:
		reset, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
			return current.Stage == publishStagePublished && current.SourceResyncState == publishSourceResyncPreparing &&
				current.SourceResyncIntentKey == ""
		}, func(current *publishJob) {
			current.SourceResyncState = publishSourceResyncQueued
		})
		if err != nil {
			log.Printf("publish: job %d 恢复重新同步准备态失败: %v", job.ID, err)
		} else if swapped {
			p.spawn(func() { p.runSourceResync(reset.ID) })
		}
	case publishSourceResyncUpdating:
		p.markSiteReconciliation(siteIntentSourceResync, job.ID, job.SourceResyncIntentKey,
			"进程在 FoodTalks UpdateNews 调用窗口中断，结果不确定，启动时禁止自动重放")
	}
}

func foodTalksManualContentChanged(liveContent, storedContent, siteContentHash string) bool {
	if strings.TrimSpace(siteContentHash) != "" {
		return publishRenderOutputHash(liveContent) != siteContentHash
	}
	liveText := strings.Join(strings.Fields(htmlToPlainText(liveContent)), " ")
	storedText := strings.Join(strings.Fields(htmlToPlainText(storedContent)), " ")
	return liveText != storedText || !slices.Equal(extractImgSrcs(liveContent), extractImgSrcs(storedContent))
}

func preserveFoodTalksLiveMetadata(news *foodTalksNews, live foodTalksNewsDetail) {
	news.Title = live.Title
	news.CoverImg = live.CoverImg
	news.SourceType = live.SourceType
	news.SourceID = live.SourceID
	news.SourceName = live.SourceName
	news.Author = live.Author
	news.Summary = live.Summary
	news.NewsTags = append([]foodTalksNewsTag{}, live.NewsTags...)
	news.PublishStatus = live.PublishStatus
	news.IsPublic = boolInt(live.IsPublic)
	news.IsLatest = live.IsLatest
	news.ImgPreviewEnable = live.ImgPreviewEnable
	news.CommentEnable = live.CommentEnable
	news.PublishTime = live.PublishTime
	news.PrimaryCategoryID, news.CategoryIDs = foodTalksDetailCategoryIDs(live.NewsCategories)
	news.SEOTitle = live.SEOTitle
	news.SEOKeywords = live.SEOKeywords
	news.SEODescription = live.SEODescription
	news.NewsRelationIDs = foodTalksDetailNewsRelationIDs(live.NewsRelation)
	news.TopicSectionIDList = append([]int64{}, live.TopicSectionIDList...)
	news.RelatedCompanyIDs = foodTalksDetailCompanyIDs(live.RelatedCompanies)
	news.RelatedFoodpediaIDs = foodTalksDetailFoodpediaIDs(live.RelatedFoodpedias)
	news.Language = live.Language
}

func foodTalksDetailCategoryIDs(categories []foodTalksNewsCategoryDetail) (int64, []int64) {
	var primary int64
	ids := []int64{}
	var walk func([]foodTalksNewsCategoryDetail)
	walk = func(items []foodTalksNewsCategoryDetail) {
		for _, item := range items {
			if item.CategoryTagID > 0 {
				ids = append(ids, item.CategoryTagID)
			}
			if item.IsPrimary == 1 {
				primary = item.CategoryTagID
			}
			walk(item.ChildCategories)
		}
	}
	walk(categories)
	return primary, ids
}

// foodTalksDetailNewsRelationIDs 只取 relatedNewsId。旧版读错字段名后回落到 newsId，
// 写回时把相关文章全改成了本稿自己（2026-10-08 43083）；自引用一律丢弃。
func foodTalksDetailNewsRelationIDs(items []foodTalksNewsRelationDetail) []int64 {
	ids := make([]int64, 0, len(items))
	for _, item := range items {
		if item.RelatedNewsID > 0 && item.RelatedNewsID != item.NewsID {
			ids = append(ids, item.RelatedNewsID)
		}
	}
	return ids
}

func foodTalksDetailCompanyIDs(items []foodTalksRelatedCompanyDetail) []int64 {
	ids := make([]int64, 0, len(items))
	for _, item := range items {
		id := item.CompanyID
		if id == 0 {
			id = item.ID
		}
		ids = append(ids, id)
	}
	return ids
}

func foodTalksDetailFoodpediaIDs(items []foodTalksRelatedFoodpedia) []int64 {
	ids := make([]int64, 0, len(items))
	for _, item := range items {
		id := item.FoodpediaID
		if id == 0 {
			id = item.ID
		}
		ids = append(ids, id)
	}
	return ids
}

func registerSourceResyncRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	// 已发布稿按公众号原文重排并覆盖同一篇 FoodTalks 稿，与卡片「更新到最新」同一条路径（FoodTalks 后台有人改过正文就停）：
	// FoodTalks 改好了（本来就一样也算）接着把已发出去的第三方平台在原文上更新（publish_external_update.go），这一步是对外动作；
	// 给卡片已过 14 天点不了的旧稿用。?dry_run=1 只报告 FoodTalks 那一步能不能做，平台那一步先用 external/update 的 dry_run 看。
	mux.HandleFunc("POST /api/publish/jobs/{id}/source-resync", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.store.byID(id)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		if r.URL.Query().Get("dry_run") == "1" {
			res := map[string]any{"job": newPublishSyncJobSummary(job), "source_resync_state": job.SourceResyncState, "eligible": true, "dry_run": true}
			if err := sourceResyncEligibility(job); err != nil {
				res["eligible"], res["reason"] = false, err.Error()
			}
			writeJSON(w, http.StatusOK, res)
			return
		}
		if !requireDeploymentWritesActive(w) {
			return
		}
		job, err = p.requestSourceResync(id, requestActor(r, auth).openIDOr("admin"), publishUpdateLatestCardVersion(job))
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]any{"job": newPublishSyncJobSummary(job),
			"source_resync_state": job.SourceResyncState, "source_resync_error": job.SourceResyncError})
	}))
}

// monitorSourceResyncJob 重抓原文更新：处理中、失败（等凭证的不算近期失败）、结果不确定待核对。
func monitorSourceResyncJob(status *publishMonitoringStatus, watch *publishJobWatch, job publishJob, now time.Time, _ int64) {
	startedAge := publishMonitoringAge(now, publishSourceResyncStartedAt(job))
	if publishSourceResyncProcessing(job.SourceResyncState) {
		watch.noteProcessing(startedAge)
	}
	if job.SourceResyncState == publishSourceResyncFailed {
		watch.failures = append(watch.failures, publishMonitoringFailure{
			firstNonEmpty(job.SourceResyncCompletedAt, job.UpdatedAt), !status.waitingCredential(job)})
	}
	if job.SourceResyncState == publishSourceResyncReconciliationRequired {
		status.ReconciliationRequired++
		status.changesWhenOlderThan(now, startedAge, publishReconciliationCriticalAfter)
		if startedAge > status.OldestReconciliationAgeSeconds {
			status.OldestReconciliationAgeSeconds = startedAge
		}
	}
}

func publishSourceResyncStartedAt(job publishJob) string {
	if value := strings.TrimSpace(job.SourceResyncIntentAt); value != "" {
		return value
	}
	return strings.TrimSpace(job.SourceResyncRequestedAt)
}

// publishJobSourceResync 「更新到最新」的 FoodTalks 那一步（publishJob 内嵌，JSON 平铺）。
type publishJobSourceResync struct {
	// 已发布稿「更新到最新」的 FoodTalks 那一步（publish_source_resync.go）是不改主 Stage 的正交子流程。
	// updating 表示已可能发出 FoodTalks PUT，之后的断线只能对账。
	SourceResyncState           string `json:"source_resync_state,omitempty"`
	SourceResyncRequestedBy     string `json:"source_resync_requested_by,omitempty"`
	SourceResyncRequestedAt     string `json:"source_resync_requested_at,omitempty"`
	SourceResyncCompletedAt     string `json:"source_resync_completed_at,omitempty"`
	SourceResyncError           string `json:"source_resync_error,omitempty"`
	SourceResyncIntentKey       string `json:"source_resync_intent_key,omitempty"`
	SourceResyncIntentAt        string `json:"source_resync_intent_at,omitempty"`
	SourceResyncApprovedBy      string `json:"source_resync_approved_by,omitempty"`
	SourceResyncApprovedAt      string `json:"source_resync_approved_at,omitempty"`
	SourceResyncApprovedVersion string `json:"source_resync_approved_version,omitempty"`
}
