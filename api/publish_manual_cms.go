package main

// 运营已在 FoodTalks 后台把文章公开时，流水线只对账、不覆盖正文（红线 26）。
// 本文件把任务记为 published，并把群里已有审核卡原位改成「已发布」，
// 备注「这篇文章是人工手动后台发布」。禁止走 UpdateNews / review approve。
//
// 2026-12-23 合并收口：
//   1. 主路径由 FoodTalks-资讯订阅 采集到新的官网文章后经 POST /api/publish/cms-published-sync 推送触发，零额外官网查询；
//   2. 本服务的定时对账仅作低频单页兜底（每轮至多拉 1 页最新 100 条已发布列表，默认白天 30 分钟 / 其余 1 小时）；
//   3. 仅比对群里未过期的有效审核卡（排除无卡、飞书 14 天过期、自动转载 30 小时超期、7 天外旧单）；群里没有待比对卡片时直接跳过，不发请求。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/foodtalks"
)

// 定时对账只看最近有动静的稿：生产上 24 次后台手工发布全在建单/发卡后 51 小时内，
// 超过窗口或卡片已过期的单子不进入比对列表；更老的稿手工发布后仍可走 ack-cms-published 补记。
const (
	cmsSyncLookback        = 7 * 24 * time.Hour
	feishuCardUpdateMaxAge = 14 * 24 * time.Hour
	cmsSyncRecentPageSize  = 100
)

type recentPublishedNewsLister interface {
	ListRecentPublishedNews(ctx context.Context, size int) ([]foodtalks.NewsListItem, error)
}

func foodTalksAlreadyPublishedDraftError(err error) bool {
	if err == nil {
		return false
	}
	var apiErr *foodtalks.APIError
	if errors.As(err, &apiErr) {
		return strings.Contains(apiErr.Msg, "不允许将已发布的资讯改为草稿状态")
	}
	return strings.Contains(err.Error(), "不允许将已发布的资讯改为草稿状态")
}

func publishJobHasReviewCard(job publishJob) bool {
	return strings.TrimSpace(job.ReviewCardMsgID) != "" || len(job.ReviewCardMsgIDs) > 0
}

func publishJobCardExpired(job publishJob, now time.Time) bool {
	if job.NotificationState == publishNotificationStateExpired {
		return true
	}
	if reprintOpsLine.owns(job) && job.reviewExpired(now) {
		return true
	}
	if raw := strings.TrimSpace(job.NotificationSentAt); raw != "" {
		if sentAt, err := time.Parse(time.RFC3339, raw); err == nil && !sentAt.IsZero() && !now.Before(sentAt.Add(feishuCardUpdateMaxAge)) {
			return true
		}
	}
	return false
}

// cmsSyncEligible 判断一张任务是否属于群里仍在等待比对且未过期的卡片。
// 已经过期的卡片、没有在群里发过卡的任务或超出近期窗口的旧单都不加入比对列表。
func cmsSyncEligible(job publishJob, now time.Time) bool {
	if job.Stage == publishStagePublished || !publishJobCanAckManualCMS(job) {
		return false
	}
	if !publishJobHasReviewCard(job) || publishJobCardExpired(job, now) {
		return false
	}
	return cmsPublicationSyncRecent(job, now.Add(-cmsSyncLookback))
}

func publishJobCanAckManualCMS(job publishJob) bool {
	if job.retiredOps() || publishContentHasUncertainIntent(job) {
		return false
	}
	// 正式站自动转载待审时不提前建官网草稿（FoodTalksNewsID==0）；2026-12-22 用户决定纳入后台手工发布对账，
	// 编辑复制正文去 FoodTalks 后台手动发出去后，通过资讯订阅推送或低频兜底对账按近期同题认回并原位更新群里待审转载卡。
	if reprintOpsLine.owns(job) {
		switch job.Stage {
		case publishStageAwaitingReview:
			return strings.TrimSpace(job.Title) != "" || (job.ReprintNews != nil && strings.TrimSpace(job.ReprintNews.Title) != "")
		case publishStageFailed, publishStagePublished:
			return job.FoodTalksNewsID > 0
		default:
			return false
		}
	}
	if job.FoodTalksNewsID <= 0 {
		return false
	}
	switch job.Stage {
	case publishStagePublicizingUpdating, publishStageStagingCreating,
		publishStageReconciliationRequired, publishStagePublicizeReconciliationRequired,
		publishStageUnpublishReconciliationRequired, publishStageRepublishReconciliationRequired,
		publishStageUnpublishing, publishStageUnpublishingUpdating,
		publishStageRepublishing, publishStageRepublishingUpdating,
		publishStageOffline:
		return false
	default:
		return true
	}
}

func reprintCandidateTitles(job publishJob) []string {
	titles := make([]string, 0, 2)
	addTitle := func(raw string) {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			return
		}
		norm := normalizeSiteTitle(raw)
		for _, prev := range titles {
			if normalizeSiteTitle(prev) == norm {
				return
			}
		}
		titles = append(titles, raw)
	}
	addTitle(job.Title)
	if job.ReprintNews != nil {
		addTitle(job.ReprintNews.Title)
	}
	return titles
}

// matchManualCMSItem 在一批已发布官网列表里为单个任务找对应条目。
func matchManualCMSItem(job publishJob, items []foodtalks.NewsListItem, now time.Time) (foodtalks.NewsListItem, bool) {
	if !reprintOpsLine.owns(job) {
		if job.FoodTalksNewsID <= 0 {
			return foodtalks.NewsListItem{}, false
		}
		for _, item := range items {
			if item.ID == job.FoodTalksNewsID && item.PublishStatus == foodtalks.PublishStatusPublished && item.IsBanned == 0 {
				return item, true
			}
		}
		return foodtalks.NewsListItem{}, false
	}
	titles := reprintCandidateTitles(job)
	norms := make([]string, 0, len(titles))
	for _, t := range titles {
		if n := normalizeSiteTitle(t); n != "" {
			norms = append(norms, n)
		}
	}
	for _, item := range items {
		if item.ID <= 0 || item.PublishStatus != foodtalks.PublishStatusPublished || item.IsBanned != 0 {
			continue
		}
		if job.FoodTalksNewsID > 0 {
			if item.ID == job.FoodTalksNewsID {
				return item, true
			}
			continue
		}
		itemTitle := normalizeSiteTitle(item.Title)
		if itemTitle == "" {
			continue
		}
		titleMatched := false
		for _, want := range norms {
			if itemTitle == want {
				titleMatched = true
				break
			}
		}
		if !titleMatched {
			continue
		}
		if rawTime := strings.TrimSpace(item.PublishTime); rawTime != "" {
			if at, parseErr := time.ParseInLocation("2006-01-02 15:04:05", rawTime, beijing.Zone); parseErr == nil && now.Sub(at) > siteDuplicateAutoCloseWindow {
				continue
			}
		}
		return item, true
	}
	return foodtalks.NewsListItem{}, false
}

func (p *publishPipeline) findOwnPublishedCMSNews(ctx context.Context, job publishJob) (foodtalks.NewsListItem, bool, error) {
	if job.retiredOps() || !p.hasSiteAPI(job) {
		return foodtalks.NewsListItem{}, false, nil
	}
	if !reprintOpsLine.owns(job) && job.FoodTalksNewsID <= 0 {
		return foodtalks.NewsListItem{}, false, nil
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		return foodtalks.NewsListItem{}, false, err
	}
	if reprintOpsLine.owns(job) {
		return p.findReprintPublishedCMSNews(ctx, ft, job)
	}
	items, err := ft.SearchNewsByTitle(ctx, job.Title)
	if err != nil {
		return foodtalks.NewsListItem{}, false, err
	}
	matched, ok := matchManualCMSItem(job, items, pipelineNow(p))
	return matched, ok, nil
}

func (p *publishPipeline) findReprintPublishedCMSNews(ctx context.Context, ft foodTalksAPI, job publishJob) (foodtalks.NewsListItem, bool, error) {
	now := pipelineNow(p)
	for _, title := range reprintCandidateTitles(job) {
		items, err := ft.SearchNewsByTitle(ctx, title)
		if err != nil {
			return foodtalks.NewsListItem{}, false, err
		}
		if matched, ok := matchManualCMSItem(job, items, now); ok {
			return matched, true, nil
		}
	}
	return foodtalks.NewsListItem{}, false, nil
}

func (p *publishPipeline) ackManualCMSPublication(ctx context.Context, jobID int64) (publishJob, error) {
	return p.ackManualCMSPublicationWithMatch(ctx, jobID, nil)
}

func (p *publishPipeline) ackManualCMSPublicationWithMatch(ctx context.Context, jobID int64, prematched *foodtalks.NewsListItem) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if !reprintOpsLine.owns(job) && job.FoodTalksNewsID <= 0 {
		return job, errors.New("任务还没有对应的网站文章，不能记为后台已发布")
	}
	if !publishJobCanAckManualCMS(job) {
		return job, fmt.Errorf("任务当前阶段（%s）不能记为后台已发布", job.Stage)
	}
	var matched foodtalks.NewsListItem
	var published bool
	if prematched != nil {
		matched, published = matchManualCMSItem(job, []foodtalks.NewsListItem{*prematched}, pipelineNow(p))
	} else {
		matched, published, err = p.findOwnPublishedCMSNews(ctx, job)
		if err != nil {
			return job, fmt.Errorf("核对网站是否已发布失败，未改任务状态: %w", err)
		}
	}
	if !published {
		return job, errors.New("网站上这篇还不是已发布状态，不能改卡片")
	}
	if job.Stage == publishStagePublished {
		if job.PublicationAction != publishPublicationActionManualCMS {
			return job, errors.New("任务已经是审核通过发布，无需再标后台发布")
		}
		refreshed, refreshErr := p.refreshReviewCard(ctx, job.ID, false)
		if refreshErr != nil {
			return job, fmt.Errorf("任务已是已发布，但刷新群卡片失败: %w", refreshErr)
		}
		return refreshed, nil
	}

	newsID := job.FoodTalksNewsID
	if newsID <= 0 {
		newsID = matched.ID
	}
	if newsID <= 0 {
		return job, errors.New("任务还没有对应的网站文章，不能记为后台已发布")
	}

	isReprint := reprintOpsLine.owns(job)
	hours := defaultPublishUnpublishWindowHours
	if isReprint {
		// 自动转载经 CMS 手工发布后以后台为准，不在排版工具开放下线覆盖。
		hours = 0
	} else if pack, packErr := publishRulePackIDForJob(job); packErr == nil {
		if h, policyErr := p.snapshotPublishLifecyclePolicy(pack, publishResolvedRule{
			AccountID:  pack,
			PresetID:   job.RulePresetID,
			Revision:   job.RuleRevision,
			ConfigHash: job.RuleConfigHash,
			Source:     "server",
		}); policyErr == nil {
			hours = h
		}
	}
	publishedAt := pipelineNow(p)
	if isReprint && strings.TrimSpace(matched.PublishTime) != "" {
		if parsed, parseErr := time.ParseInLocation("2006-01-02 15:04:05", strings.TrimSpace(matched.PublishTime), beijing.Zone); parseErr == nil && !parsed.After(publishedAt.Add(5*time.Minute)) {
			publishedAt = parsed.UTC()
		}
	}
	articleURL := publishJobFrontURL(job) + "/news/" + strconv.FormatInt(newsID, 10)
	updated, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.FoodTalksNewsID == job.FoodTalksNewsID &&
			publishJobCanAckManualCMS(current) &&
			current.Stage != publishStagePublished
	}, func(j *publishJob) {
		j.Stage = publishStagePublished
		j.FailedStage = ""
		j.Error = ""
		j.FoodTalksNewsID = newsID
		j.ArticleURL = articleURL
		j.PublishedAt = publishedAt.Format(time.RFC3339)
		j.UnpublishWindowHours = hours
		j.UnpublishPolicySet = true
		j.UnpublishWindowUntil = publishWindowUntil(publishedAt, hours)
		j.PublicationAction = publishPublicationActionManualCMS
		j.PublicationActor = ""
		j.PublicationActionAt = publishedAt.Format(time.RFC3339)
		cancelPublishNotification(j)
		markPublishedFollowUps(j, publishedAt)
	})
	if err != nil {
		return job, err
	}
	if !swapped {
		latest, loadErr := p.store.ByID(job.ID)
		if loadErr != nil {
			return job, fmt.Errorf("任务状态刚刚变化，请刷新后重试")
		}
		if latest.Stage == publishStagePublished && latest.PublicationAction == publishPublicationActionManualCMS {
			refreshed, refreshErr := p.refreshReviewCard(ctx, latest.ID, false)
			if refreshErr != nil {
				return latest, fmt.Errorf("任务已是已发布，但刷新群卡片失败: %w", refreshErr)
			}
			return refreshed, nil
		}
		return latest, fmt.Errorf("任务当前阶段（%s）不能记为后台已发布", latest.Stage)
	}
	p.kickPublishedFollowUps()
	// 自动转载在已投递过审核卡（或测试环境无 deliverySettings）时原位刷卡；
	// 若从没发过卡则不凭空补发新卡。
	if isReprint && p.deliverySettings != nil && !publishJobHasReviewCard(updated) {
		return updated, nil
	}
	refreshed, refreshErr := p.refreshReviewCard(ctx, updated.ID, false)
	if refreshErr != nil {
		if isReprint && !errors.Is(refreshErr, feishu.ErrMessageExpired) {
			if queued, queuedOK, qErr := p.store.UpdateIf(updated.ID, func(cur publishJob) bool {
				return cur.Stage == publishStagePublished && cur.NotificationKind == ""
			}, func(j *publishJob) {
				enqueuePublishNotification(j, publishNotificationPublished)
			}); qErr == nil && queuedOK {
				p.schedulePublishNotification(queued.ID)
			}
		}
		return updated, fmt.Errorf("已记为后台发布，但刷新群卡片失败: %w", refreshErr)
	}
	p.recordPublishedRepost(ctx, refreshed)
	return refreshed, nil
}

func (p *publishPipeline) cmsPublicationSyncInterval() time.Duration {
	if p != nil && p.cmsSyncInterval > 0 {
		return p.cmsSyncInterval
	}
	return intervals.cmsWait(pipelineNow(p))
}

// startCMSPublicationSync 后台把文章公开后的低频兜底对账。主路径由 FoodTalks-资讯订阅
// 采集到新官网文章后推送 POST /api/publish/cms-published-sync；这里仅按时段兜底
// （默认白天 30 分钟、其余 1 小时），且群里无未过期待比对卡片时直接跳过，不请求官网。
//
// 这个死循环自己起 goroutine，不进发布 worker 池：放进池里会一直占一个 worker，
// 退出时池子永远等不到它结束，每次部署重启都干等满 30 秒才退出（exit 1），
// 这 30 秒端口已关，监控探针和 Feed 回调全是 502（2026-11-01 查实）。
func (p *publishPipeline) startCMSPublicationSync() {
	if p == nil {
		return
	}
	go func() {
		for {
			p.syncManualCMSPublications(context.Background())
			time.Sleep(p.cmsPublicationSyncInterval())
		}
	}()
}

// cmsPublicationSyncRecent 建单或最近一次发卡不早于 since。重新同步会重发审核卡，
// 稿子随之回到对账范围。时间读不出来时照旧对账，宁多查不漏改卡。
func cmsPublicationSyncRecent(job publishJob, since time.Time) bool {
	parsed := false
	for _, stamp := range []string{job.CreatedAt, job.NotificationSentAt} {
		at, err := time.Parse(time.RFC3339, stamp)
		if err != nil {
			continue
		}
		parsed = true
		if !at.Before(since) {
			return true
		}
	}
	return !parsed
}

func (p *publishPipeline) manualCMSReconcileCandidates(now time.Time) ([]publishJob, error) {
	if p == nil || p.store == nil {
		return nil, nil
	}
	jobs, err := p.store.All()
	if err != nil {
		return nil, err
	}
	var out []publishJob
	for _, job := range jobs {
		if cmsSyncEligible(job, now) {
			out = append(out, job)
		}
	}
	return out, nil
}

func (p *publishPipeline) syncManualCMSPublications(ctx context.Context) {
	if p == nil || p.store == nil || publishWorkersPaused() {
		return
	}
	if ctx == nil {
		ctx = context.Background()
	}
	now := pipelineNow(p)
	candidates, err := p.manualCMSReconcileCandidates(now)
	if err != nil {
		log.Printf("publish: 读取后台发布对账任务失败：%v", err)
		return
	}
	// 群里没有未过期的待比对卡片时直接返回，不向 FoodTalks 发起任何请求。
	if len(candidates) == 0 {
		return
	}
	// 按站点分组，每个站点本轮只拉 1 页最新已发布列表，内存里一次比完所有候选。
	siteOrder := make([]string, 0, 1)
	bySite := make(map[string][]publishJob, 1)
	for _, job := range candidates {
		if _, ok := bySite[job.FoodTalksSite]; !ok {
			siteOrder = append(siteOrder, job.FoodTalksSite)
		}
		bySite[job.FoodTalksSite] = append(bySite[job.FoodTalksSite], job)
	}
	for _, site := range siteOrder {
		group := bySite[site]
		sample := group[0]
		if !p.hasSiteAPI(sample) {
			continue
		}
		ft, apiErr := p.siteAPI(sample)
		if apiErr != nil {
			log.Printf("publish: 后台发布对账获取站点客户端失败：%v", apiErr)
			continue
		}
		if lister, ok := ft.(recentPublishedNewsLister); ok {
			items, listErr := lister.ListRecentPublishedNews(ctx, cmsSyncRecentPageSize)
			if listErr != nil {
				if errors.Is(listErr, foodtalks.ErrUnauthorized) {
					log.Printf("publish: 后台发布对账本轮中止（凭证失效）：%v", listErr)
					return
				}
				log.Printf("publish: 后台发布对账读取近期已发布列表失败：%v", listErr)
				continue
			}
			for _, job := range group {
				matched, hit := matchManualCMSItem(job, items, now)
				if !hit {
					continue
				}
				if _, ackErr := p.ackManualCMSPublicationWithMatch(ctx, job.ID, &matched); ackErr != nil {
					log.Printf("publish: 后台发布后更新群卡失败（任务 #%d）：%v", job.ID, ackErr)
				}
			}
			continue
		}
		// 仅限窄桩测试回退到逐篇查询。
		for _, job := range group {
			matched, published, checkErr := p.findOwnPublishedCMSNews(ctx, job)
			if checkErr != nil {
				if errors.Is(checkErr, foodtalks.ErrUnauthorized) {
					log.Printf("publish: 后台发布对账本轮中止（任务 #%d 起）：%v", job.ID, checkErr)
					return
				}
				log.Printf("publish: 后台发布对账失败（任务 #%d）：%v", job.ID, checkErr)
				continue
			}
			if !published {
				continue
			}
			if _, ackErr := p.ackManualCMSPublicationWithMatch(ctx, job.ID, &matched); ackErr != nil {
				log.Printf("publish: 后台发布后更新群卡失败（任务 #%d）：%v", job.ID, ackErr)
			}
		}
	}
}

type cmsPublishedArticleInput struct {
	NewsID      int64  `json:"news_id"`
	Title       string `json:"title"`
	PublishedAt string `json:"published_at,omitempty"`
}

type cmsPublishedSyncRequest struct {
	Site     string                     `json:"site,omitempty"`
	Articles []cmsPublishedArticleInput `json:"articles"`
}

type cmsPublishedSyncResult struct {
	Checked int `json:"checked"`
	Matched int `json:"matched"`
	Updated int `json:"updated"`
	Errors  int `json:"errors,omitempty"`
}

func formatPublishedAtBeijing(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if at, err := time.Parse(time.RFC3339, raw); err == nil {
		return at.In(beijing.Zone).Format("2006-01-02 15:04:05")
	}
	if at, err := time.ParseInLocation("2006-01-02 15:04:05", raw, beijing.Zone); err == nil {
		return at.In(beijing.Zone).Format("2006-01-02 15:04:05")
	}
	return ""
}

// reconcileCMSPublishedArticles 接收 FoodTalks-资讯订阅 采集到的新官网文章，
// 只在本地比对群里未过期的正式站待比对卡片，命中即原位改卡，不额外请求 FoodTalks 后台。
func (p *publishPipeline) reconcileCMSPublishedArticles(ctx context.Context, items []foodtalks.NewsListItem) (cmsPublishedSyncResult, error) {
	if p == nil || p.store == nil || len(items) == 0 {
		return cmsPublishedSyncResult{}, nil
	}
	now := pipelineNow(p)
	candidates, err := p.manualCMSReconcileCandidates(now)
	if err != nil {
		return cmsPublishedSyncResult{}, err
	}
	var mainCandidates []publishJob
	for _, job := range candidates {
		if job.FoodTalksSite == foodTalksSiteMain {
			mainCandidates = append(mainCandidates, job)
		}
	}
	res := cmsPublishedSyncResult{Checked: len(mainCandidates)}
	if len(mainCandidates) == 0 {
		return res, nil
	}
	for _, job := range mainCandidates {
		matched, hit := matchManualCMSItem(job, items, now)
		if !hit {
			continue
		}
		res.Matched++
		if _, ackErr := p.ackManualCMSPublicationWithMatch(ctx, job.ID, &matched); ackErr != nil {
			res.Errors++
			log.Printf("publish: 官网新文章推送更新群卡失败（任务 #%d）：%v", job.ID, ackErr)
			continue
		}
		res.Updated++
	}
	return res, nil
}

func registerManualCMSRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	mux.HandleFunc("POST /api/publish/jobs/{id}/ack-cms-published", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "任务")
		if !ok {
			return
		}
		job, err := p.ackManualCMSPublication(r.Context(), id)
		if err != nil {
			writeAdminRefused(w, http.StatusBadRequest, err, "job", newPublishSyncJobSummary(job))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "acked": true})
	}))

	// FoodTalks-资讯订阅 采到新的官网已发布文章后推到这里，本服务只和群里未过期的待比对卡片做本地比对并原位改卡。
	mux.HandleFunc("POST /api/publish/cms-published-sync", withSubmitOrAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		var req cmsPublishedSyncRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		site := strings.TrimSpace(req.Site)
		if site != "" && site != foodTalksMain.name {
			writeError(w, http.StatusBadRequest, "only production site is supported")
			return
		}
		if len(req.Articles) == 0 || len(req.Articles) > 100 {
			writeError(w, http.StatusBadRequest, "articles must contain 1 to 100 items")
			return
		}
		items := make([]foodtalks.NewsListItem, 0, len(req.Articles))
		for _, art := range req.Articles {
			title := strings.TrimSpace(art.Title)
			if art.NewsID <= 0 || title == "" {
				writeError(w, http.StatusBadRequest, "each article requires positive news_id and non-empty title")
				return
			}
			items = append(items, foodtalks.NewsListItem{
				ID:            art.NewsID,
				Title:         title,
				PublishStatus: foodtalks.PublishStatusPublished,
				IsBanned:      0,
				PublishTime:   formatPublishedAtBeijing(art.PublishedAt),
			})
		}
		res, err := p.reconcileCMSPublishedArticles(r.Context(), items)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, res)
	}))
}
