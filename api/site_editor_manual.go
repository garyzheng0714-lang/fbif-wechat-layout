package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func (p *publishPipeline) enrichManualArticle(
	ctx context.Context,
	title, sourceName, sourceURL, sourceCoverURL, sourceDigest, author, contentHTML string,
	candidateImages []string,
) map[string]any {
	tmp := publishJob{
		Flow:           publishFlowManualEditor,
		Title:          strings.TrimSpace(title),
		SourceName:     strings.TrimSpace(sourceName),
		SourceURL:      strings.TrimSpace(sourceURL),
		SourceCoverURL: strings.TrimSpace(sourceCoverURL),
		SourceDigest:   strings.TrimSpace(sourceDigest),
		Author:         strings.TrimSpace(author),
		ContentHTML:    contentHTML,
	}
	var enriched publishEnrichment
	if p != nil && p.enrich != nil {
		var err error
		enriched, err = p.enrich(ctx, tmp)
		if err != nil {
			enriched = fallbackEnrichment(tmp, err)
		}
	} else {
		enriched = fallbackEnrichment(tmp, errors.New("AI 预填未配置"))
	}

	if enriched.Fallback && p != nil && p.hasSiteAPI(tmp) {
		opts := p.findCompanyOptionsWithFallback(ctx, tmp, enriched.CompanySubjects, nil, true)
		var fallbackSubjects []string
		for _, o := range opts {
			if o.Primary {
				fallbackSubjects = append(fallbackSubjects, o.Word)
			}
		}
		if len(fallbackSubjects) > 0 {
			enriched.CompanySubjects = fallbackSubjects
		} else {
			enriched.CompanySubjects = nil
		}
	}

	// 封面与摘要优先保留公众号原值（红线：公众号原封面/摘要优先，AI 仅兜底）。
	cover := strings.TrimSpace(sourceCoverURL)
	if cover == "" {
		cover = strings.TrimSpace(enriched.CoverURL)
	}
	if cover == "" && len(candidateImages) > 0 {
		for _, u := range candidateImages {
			if u = strings.TrimSpace(u); u != "" && !strings.HasPrefix(u, "data:") {
				cover = u
				break
			}
		}
	}
	summary := strings.TrimSpace(sourceDigest)
	if summary == "" {
		summary = strings.TrimSpace(enriched.Summary)
	}
	resolvedAuthor := strings.TrimSpace(author)
	if resolvedAuthor == "" {
		resolvedAuthor = strings.TrimSpace(enriched.Author)
	}

	tmp.AISource = strings.TrimSpace(enriched.SourceName)
	original, resolvedSource, _ := publishArticleProvenance(tmp)
	sourceType := 1
	if original {
		sourceType = 0
	}
	if resolvedSource == "" {
		resolvedSource = plaintext.FirstNonEmpty(tmp.AISource, tmp.SourceName)
	}
	_, origKey, repostKey := siteEditorCategories()
	catKey := repostKey
	if sourceType == 0 {
		catKey = origKey
	}
	tags := sanitizeEditorTags(enriched.Tags)
	if tags == nil {
		tags = []string{}
	}
	return map[string]any{
		"cover_url":        cover,
		"summary":          summary,
		"tags":             tags,
		"company_subjects": enriched.CompanySubjects,
		"company_mentions": enriched.CompanyMentions,
		"author":           resolvedAuthor,
		"source_name":      resolvedSource,
		"source_type":      sourceType,
		"category_key":     catKey,
		"notes":            enriched.Notes,
	}
}

func (p *publishPipeline) precheckManualPublish(ctx context.Context, req siteEditorDraftPayload, user authUser) (siteEditorPrecheckResponse, int, error) {
	resp := siteEditorPrecheckResponse{
		CanPublish:   true,
		Blockers:     []string{},
		Warnings:     []string{},
		RiskLevel:    riskcheck.LevelPass,
		ArticleCheck: articleCheckView{Status: articleCheckOff, Fixes: []publishProofreadFinding{}, Issues: []articleCheckItem{}, Notes: []articleCheckItem{}},
		ResolvedTags: []string{},
		Publisher:    siteEditorPublisher(user),
	}
	if !resp.Publisher.HasRealName {
		resp.Blockers = append(resp.Blockers, "当前登录账号缺少真实姓名，无法核验审核人身份，请联系管理员补全飞书姓名")
	}
	cat, catErr := resolveSiteEditorCategory(req.CategoryKey, req.SourceType)
	if catErr != nil {
		resp.Blockers = append(resp.Blockers, catErr.Error())
	} else {
		resp.CategoryLabel = cat.Label
	}
	title := strings.TrimSpace(req.Title)
	coverURL := strings.TrimSpace(req.CoverURL)
	contentHTML := stripReprintEditorLine(strings.TrimSpace(req.ContentHTML))
	sourceName := strings.TrimSpace(req.SourceName)

	if title == "" {
		resp.Blockers = append(resp.Blockers, "文章标题不能为空")
	}
	if coverURL == "" {
		resp.Blockers = append(resp.Blockers, "请先选择或上传文章封面图")
	}
	if normalizedPlainText(contentHTML) == "" {
		resp.Blockers = append(resp.Blockers, "文章正文不能为空")
	}
	if leak := publishHTMLWechatTrailerLeak(contentHTML); leak != "" {
		resp.Blockers = append(resp.Blockers, fmt.Sprintf("正文仍含公众号导流尾（%s），请删除后再发布", leak))
	}
	if req.SourceType != 0 && req.SourceType != 1 {
		resp.Blockers = append(resp.Blockers, "文章来源类型只能是原创或转载")
	}
	if req.SourceType == 1 && sourceName == "" {
		resp.Blockers = append(resp.Blockers, "转载文章必须填写来源出处")
	}

	tmpJob := publishJob{
		Flow:          publishFlowManualEditor,
		FoodTalksSite: foodTalksSiteMain,
		Title:         title,
		Summary:       strings.TrimSpace(req.Summary),
		CoverURL:      coverURL,
		Author:        strings.TrimSpace(req.Author),
		SourceName:    sourceName,
		SourceURL:     strings.TrimSpace(req.SourceURL),
		Tags:          sanitizeEditorTags(req.Tags),
		ContentHTML:   contentHTML,
	}

	checks := []editorCheck{
		{"risk", func(resp *siteEditorPrecheckResponse) {
			if title == "" || normalizedPlainText(contentHTML) == "" {
				return
			}
			tmpJob := tmpJob
			assessed, ok := p.assessEditorRisk(ctx, tmpJob)
			if !ok {
				return
			}
			tmpJob.RiskLevel, tmpJob.RiskHeadline, tmpJob.RiskItems, tmpJob.RiskNotes = assessed.Level, assessed.Headline, assessed.Items, assessed.Notes
			resp.RiskLevel = assessed.Level
			view, cached := p.articleChecker.cachedDone(title, riskcheck.BodyText(contentHTML))
			if !cached {
				view = articleCheckViewFromJob(tmpJob)
			}
			resp.ArticleCheck = view
			resp.UnresolvedProofread = len(view.Fixes)
			if assessed.Level == riskcheck.LevelBlock || articleCheckHasBlock(view) {
				resp.RiskLevel = riskcheck.LevelBlock
				resp.Blockers = append(resp.Blockers, "存在阻断级风险项，请先修改正文消除风险后再发布")
			} else if assessed.Headline != "" && assessed.Level == riskcheck.LevelWarning {
				resp.Warnings = append(resp.Warnings, assessed.Headline)
			}
		}},
		{"duplicates", func(resp *siteEditorPrecheckResponse) { // 2. 30 天 + 标题查重 + 跨线查重（只读）。
			if p.hasSiteAPI(tmpJob) {
				if ft, ftErr := p.siteAPI(tmpJob); ftErr != nil {
					resp.Blockers = append(resp.Blockers, "FoodTalks 正式站暂不可用："+ftErr.Error())
				} else {
					if dup, found, dupErr := p.findPublishedSiteDuplicate(ctx, tmpJob); dupErr != nil {
						resp.Blockers = append(resp.Blockers, "同题防重检查失败，暂不可发布："+dupErr.Error())
					} else if found {
						resp.Blockers = append(resp.Blockers, fmt.Sprintf("FoodTalks 已有同名已发布文章（news/%d），避免重复发布", dup.ID))
					}
					if p.catalog != nil {
						match, matchErr := p.catalog.lookup(ctx, tmpJob.FoodTalksSite, ft, newsCandidate(tmpJob), pipelineNow(p))
						if matchErr != nil {
							resp.Blockers = append(resp.Blockers, "官网近 30 天查重未完成，暂不可发布")
						} else if match.found() {
							if !match.Kind.needsReview() {
								resp.Blockers = append(resp.Blockers, match.reason())
							} else {
								resp.Warnings = append(resp.Warnings, match.reason())
							}
						}
					}
				}
			} else {
				resp.Blockers = append(resp.Blockers, "FoodTalks 正式站发布接口未配置")
			}
		}},
		p.editorTagCheck(ctx, tmpJob, req),
	}
	if req.SourceType == 1 && sourceName != "" {
		checks = append(checks, editorCheck{"permission", func(resp *siteEditorPrecheckResponse) {
			check := p.checkReprint
			if check == nil {
				check = fetchReprintPermission
			}
			perm, permErr := check(ctx, reprintPolicyRequest{
				Account: sourceName,
				Origin:  sourceName,
				URL:     strings.TrimSpace(req.SourceURL),
				Fresh:   true,
			})
			if permErr != nil || perm.Reason == "" || (perm.Action != "allow" && perm.Action != "review" && perm.Action != "block") {
				resp.Blockers = append(resp.Blockers, "转载名单或授权状态核对未完成，暂不可发布")
			} else if perm.Action == "block" {
				resp.Blockers = append(resp.Blockers, perm.Reason)
			} else if perm.Action == "review" {
				resp.Warnings = append(resp.Warnings, perm.Reason)
			}
		}})
	}
	runEditorChecks(ctx, &resp, checks...)
	return resp, http.StatusOK, nil
}

func (p *publishPipeline) publishManualFromEditor(
	ctx context.Context,
	req siteEditorDraftPayload,
	actor authActor,
	user authUser,
) (publishJob, int, error) {
	realName := strings.TrimSpace(user.Name)
	if realName == "" {
		return publishJob{}, http.StatusBadRequest, errors.New("当前登录账号缺少真实姓名，无法记录审核人，暂不可发布")
	}
	cat, err := resolveSiteEditorCategory(req.CategoryKey, req.SourceType)
	if err != nil {
		return publishJob{}, http.StatusBadRequest, err
	}
	editorStep(ctx, "media")
	coverURL, contentHTML, err := p.mirrorSiteEditorMedia(ctx, req.CoverURL, req.ContentHTML)
	if err != nil {
		return publishJob{}, http.StatusBadRequest, err
	}
	if strings.TrimSpace(coverURL) == "" {
		return publishJob{}, http.StatusBadRequest, errors.New("请先选择或上传文章封面图")
	}

	baseJob := publishJob{
		Flow:          publishFlowManualEditor,
		FoodTalksSite: foodTalksSiteMain,
		SourceURL:     strings.TrimSpace(req.SourceURL),
		SourceName:    strings.TrimSpace(req.SourceName),
		Title:         strings.TrimSpace(req.Title),
		Summary:       strings.TrimSpace(req.Summary),
		CoverURL:      coverURL,
		Author:        strings.TrimSpace(req.Author),
		Tags:          sanitizeEditorTags(req.Tags),
		ContentHTML:   contentHTML,
	}
	newsForStore, cleanTags, err := p.assembleSiteEditorNews(ctx, baseJob, req, coverURL, cat, contentHTML)
	if err != nil {
		return publishJob{}, http.StatusBadRequest, err
	}
	baseJob.Title = newsForStore.Title
	baseJob.Summary = newsForStore.Summary
	baseJob.CoverURL = newsForStore.CoverImg
	baseJob.Tags = cleanTags
	baseJob.Author = newsForStore.Author
	baseJob.ContentHTML = newsForStore.Content

	editorStep(ctx, "risk")
	// 1. 风险硬闸（阻断级严禁发布）。
	assessed, hasAssess := p.assessEditorRisk(ctx, baseJob)
	if err := ctx.Err(); err != nil {
		return publishJob{}, http.StatusRequestTimeout, err
	}
	if !hasAssess {
		assessed = riskcheck.Assessment{Level: riskcheck.LevelWarning, Headline: "未配置风险复核模型，人工确认发布"}
	}
	if assessed.Level == riskcheck.LevelBlock {
		return publishJob{}, http.StatusUnprocessableEntity, errors.New("存在阻断级风险项，已禁止发布，请先修改正文消除风险")
	}
	baseJob.RiskLevel, baseJob.RiskHeadline, baseJob.RiskItems, baseJob.RiskNotes, baseJob.RiskRaw =
		assessed.Level, assessed.Headline, assessed.Items, assessed.Notes, assessed.Raw

	editorStep(ctx, "checks")
	// 2. 取正式站 API 并加同站写锁，串行执行查重、授权核对、建隐藏稿、翻公开、读回确认。
	ft, err := p.siteAPI(baseJob)
	if err != nil {
		return publishJob{}, http.StatusServiceUnavailable, errors.New("FoodTalks 正式站发布接口暂不可用：" + err.Error())
	}
	unlock := foodTalksMain.lockWrite()
	defer unlock()

	if err := p.sitePublishDuplicateGate(ctx, baseJob); err != nil {
		return publishJob{}, http.StatusConflict, err
	}
	if p.catalog != nil {
		match, matchErr := p.catalog.lookup(ctx, baseJob.FoodTalksSite, ft, newsCandidate(baseJob), pipelineNow(p))
		if matchErr != nil {
			return publishJob{}, http.StatusServiceUnavailable, errors.New("官网近 30 天查重未完成，暂不发布")
		}
		if match.found() && !match.Kind.needsReview() {
			return publishJob{}, http.StatusConflict, errors.New(match.reason())
		}
	}
	if req.SourceType == 1 {
		check := p.checkReprint
		if check == nil {
			check = fetchReprintPermission
		}
		perm, permErr := check(ctx, reprintPolicyRequest{
			Account: newsForStore.SourceName,
			Origin:  newsForStore.SourceName,
			URL:     baseJob.SourceURL,
			Fresh:   true,
		})
		if permErr != nil || perm.Reason == "" || (perm.Action != "allow" && perm.Action != "review" && perm.Action != "block") {
			return publishJob{}, http.StatusServiceUnavailable, errors.New("转载名单或授权状态核对未完成，暂不发布")
		}
		if perm.Action == "block" {
			return publishJob{}, http.StatusUnprocessableEntity, errors.New(perm.Reason)
		}
	}

	// 解析来源 ID（转载必成，原创尽量匹配）。
	if newsForStore.SourceName != "" {
		if req.SourceType == 1 {
			sourceID, srcErr := reprintSourceID(ctx, ft, newsForStore.SourceName)
			if srcErr != nil {
				return publishJob{}, http.StatusBadGateway, srcErr
			}
			newsForStore.SourceID = sourceID
		} else {
			newsForStore.SourceID = p.articleSourceID(ctx, baseJob, newsForStore.SourceName)
		}
	}

	editorStep(ctx, "draft")
	// 3. 落任务与建隐藏稿意图（staging_creating），防结果不确定时重复 CreateNews。
	now := pipelineNow(p)
	nowStr := now.Format(time.RFC3339)
	newsForStore.PublishTime = foodtalks.PublishTime(nowStr, now)
	actorOpenID := actor.openIDOr(actor.id())
	sourceKey := fmt.Sprintf("manual:%d:%s", now.UnixNano(), hashShort(newsForStore.Title+"\x00"+baseJob.SourceURL))
	newsForStoreCopy := newsForStore
	job, _, err := p.store.createSeeded(sourceKey, baseJob.SourceURL, func(j *publishJob) {
		j.Flow = publishFlowManualEditor
		j.FoodTalksSite = foodTalksSiteMain
		j.RulePackID = sitePublishRulePackID
		j.Title = newsForStore.Title
		j.Summary = newsForStore.Summary
		j.CoverURL = newsForStore.CoverImg
		j.Author = newsForStore.Author
		j.SourceName = newsForStore.SourceName
		j.Tags = cleanTags
		j.ContentSource = "manual_editor"
		j.ContentHTML = newsForStore.Content
		j.ContentHash = publishRenderOutputHash(newsForStore.Content)
		j.ContentVersion = 1
		j.ContentFrozenVersion = 1
		j.ContentFrozenAt = nowStr
		j.ReprintNews = &newsForStoreCopy
		j.ReprintSourceID = newsForStore.SourceID
		j.RiskLevel = assessed.Level
		j.RiskHeadline = assessed.Headline
		j.RiskItems = assessed.Items
		j.RiskNotes = assessed.Notes
		j.RiskRaw = assessed.Raw
		j.ReviewedBy = actorOpenID
		j.ReviewedByName = realName
		j.ReviewedAt = nowStr
		j.ReviewAction = publishReviewApprove
		j.ApprovedRiskVersion = publishReviewCardVersion(*j)
		j.Stage = publishStageStagingCreating
		j.StagingIntentKey = fmt.Sprintf("foodtalks-manual-create:%s", sourceKey)
		j.StagingIntentAt = nowStr
	})
	if err != nil {
		return publishJob{}, http.StatusInternalServerError, fmt.Errorf("保存发布任务失败：%w", err)
	}

	// 4. 第一步写站：CreateNews(0) 建隐藏稿。
	hiddenNews := newsForStore
	hiddenNews.PublishStatus = foodtalks.PublishStatusDraft
	newsID, createErr := ft.CreateNews(ctx, hiddenNews)
	if createErr != nil || newsID <= 0 {
		errMsg := "创建官网隐藏稿结果不确定，请前往 FoodTalks 后台按标题核对后再处理"
		if createErr != nil {
			errMsg += "：" + createErr.Error()
		}
		updated, _ := p.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStageReconciliationRequired
			j.Error = errMsg
		})
		return updated, http.StatusBadGateway, errors.New(errMsg)
	}

	editorStep(ctx, "release")
	// 5. 落盘 newsID 与公开意图（publicizing_updating），再执行 UpdateNews(1)。
	publicizeIntentKey := fmt.Sprintf("foodtalks-manual-publicize:job-%d", job.ID)
	createdTarget := foodTalksSiteTarget(job.FoodTalksSite)
	job, err = p.store.Update(job.ID, func(j *publishJob) {
		j.FoodTalksNewsID = newsID
		j.StagingTarget = createdTarget
		j.DraftContentHash = publishRenderOutputHash(hiddenNews.Content)
		j.Stage = publishStagePublicizingUpdating
		j.PublicizeIntentKey = publicizeIntentKey
		j.PublicizeIntentAt = pipelineNow(p).Format(time.RFC3339)
		j.UnpublishWindowHours = defaultPublishUnpublishWindowHours
		j.UnpublishPolicySet = true
		j.PublicationAction = publishPublicationActionPublish
		j.PublicationActor = actorOpenID
		j.PublicationActionAt = nowStr
	})
	if err != nil {
		return job, http.StatusInternalServerError, fmt.Errorf("官网隐藏稿已创建（news/%d），但本地记录写入失败：%w", newsID, err)
	}

	publicNews := hiddenNews
	publicNews.ID = newsID
	publicNews.PublishStatus = foodtalks.PublishStatusPublished
	if pubErr := ft.UpdateNews(ctx, publicNews); pubErr != nil {
		errMsg := fmt.Sprintf("翻公开请求结果不确定（news/%d），请在 FoodTalks 后台核对文章是否已公开：%v", newsID, pubErr)
		updated, _ := p.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStagePublicizeReconciliationRequired
			j.Error = errMsg
		})
		return updated, http.StatusBadGateway, errors.New(errMsg)
	}

	editorStep(ctx, "verify")
	// 6. GetNews 读回确认已公开后，才落终态并异步发送 publish.manual.published 回执。
	detail, getErr := ft.GetNews(ctx, newsID)
	if getErr != nil || detail.PublishStatus != foodtalks.PublishStatusPublished {
		errMsg := fmt.Sprintf("文章已提交公开（news/%d），但读回核对未确认公开状态，请前往 FoodTalks 后台核实", newsID)
		if getErr != nil {
			errMsg += "：" + getErr.Error()
		}
		updated, _ := p.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStagePublicizeReconciliationRequired
			j.Error = errMsg
		})
		return updated, http.StatusConflict, errors.New(errMsg)
	}

	publishedAt := pipelineNow(p)
	publishedAtStr := publishedAt.Format(time.RFC3339)
	articleURL := publishJobFrontURL(job) + "/news/" + strconv.FormatInt(newsID, 10)
	var wakeManualCallback bool
	finalJob, err := p.store.Update(job.ID, func(j *publishJob) {
		j.Stage = publishStagePublished
		j.FailedStage = ""
		j.Error = ""
		j.ArticleURL = articleURL
		j.SiteContentHash = publishRenderOutputHash(publicNews.Content)
		j.PublishedAt = publishedAtStr
		j.UnpublishWindowUntil = publishWindowUntil(publishedAt, j.UnpublishWindowHours)
		wakeManualCallback = stampManualPublishCallback(j, publishedAtStr)
	})
	if err != nil {
		return job, http.StatusInternalServerError, fmt.Errorf("文章已在官网公开（%s），但本地终态保存失败：%w", articleURL, err)
	}
	if wakeManualCallback {
		p.enqueueManualPublishCallback(finalJob)
	}
	p.syncAwaitingReprintsOnManualPublish(finalJob, newsForStore, actorOpenID, realName)
	return finalJob, http.StatusOK, nil
}

func awaitingReprintMatchesManualPublish(other, manual publishJob, manualSourceKey, manualRawURL, manualTitle string, now time.Time) bool {
	if other.ID == manual.ID || !reprintOpsLine.owns(other) || other.FoodTalksNewsID != 0 ||
		!cmsSyncEligible(other, now) {
		return false
	}
	if manualSourceKey != "" && publishJobHasSourceKey(other, foodTalksSiteMain, manualSourceKey) {
		return true
	}
	if manualRawURL != "" {
		if strings.TrimSpace(other.SourceURL) == manualRawURL || strings.TrimSpace(other.OriginalSourceURL) == manualRawURL {
			return true
		}
	}
	if manualTitle != "" {
		if normalizeSiteTitle(other.Title) == manualTitle {
			return true
		}
		if other.ReprintNews != nil && normalizeSiteTitle(other.ReprintNews.Title) == manualTitle {
			return true
		}
	}
	return false
}

// syncAwaitingReprintsOnManualPublish 编辑另开排版工具贴链接或粘贴正文直发 FoodTalks 正式站成功后，
// 若任务库中已有同源或同题、且在群里未过期的待审自动转载单，同步置为已发布并原位更新原群卡片。
func (p *publishPipeline) syncAwaitingReprintsOnManualPublish(finalJob publishJob, publishedNews foodtalks.News, actorOpenID, realName string) {
	if p == nil || p.store == nil || finalJob.Stage != publishStagePublished || finalJob.FoodTalksNewsID <= 0 {
		return
	}
	jobs, err := p.store.ReadOnlyJobs()
	if err != nil {
		log.Printf("site-editor: 手动直发 #%d 后查找关联待审转载失败：%v", finalJob.ID, err)
		return
	}
	manualRawURL := strings.TrimSpace(finalJob.SourceURL)
	manualSourceKey := ""
	if manualRawURL != "" {
		if key, keyErr := normalizeSiteSourceKey(manualRawURL); keyErr == nil {
			manualSourceKey = key
		}
	}
	manualTitle := normalizeSiteTitle(finalJob.Title)
	if manualSourceKey == "" && manualRawURL == "" && manualTitle == "" {
		return
	}
	now := pipelineNow(p)
	for _, other := range jobs {
		if !awaitingReprintMatchesManualPublish(other, finalJob, manualSourceKey, manualRawURL, manualTitle, now) {
			continue
		}
		newsCopy := publishedNews
		newsCopy.ID = 0
		updated, swapped, updErr := p.store.UpdateIf(other.ID, func(cur publishJob) bool {
			return awaitingReprintMatchesManualPublish(cur, finalJob, manualSourceKey, manualRawURL, manualTitle, now)
		}, func(j *publishJob) {
			j.Stage = publishStagePublished
			j.FailedStage = ""
			j.Error = ""
			j.FoodTalksNewsID = finalJob.FoodTalksNewsID
			j.StagingTarget = foodTalksSiteTarget(j.FoodTalksSite)
			j.ArticleURL = finalJob.ArticleURL
			j.PublishedAt = finalJob.PublishedAt
			j.SiteContentHash = finalJob.SiteContentHash
			j.ReprintNews = &newsCopy
			j.ReviewedBy = actorOpenID
			j.ReviewedByName = realName
			j.ReviewedAt = finalJob.PublishedAt
			j.ReviewAction = publishReviewApprove
			j.PublicationAction = publishPublicationActionPublish
			j.PublicationActor = actorOpenID
			j.PublicationActionAt = finalJob.PublishedAt
			// 下线权保留在发起直发的 manual_editor 单上，避免两条记录同时对同一官网文章下线。
			j.UnpublishWindowHours = 0
			j.UnpublishPolicySet = true
			j.UnpublishWindowUntil = ""
			enqueuePublishNotification(j, publishNotificationPublished)
		})
		if updErr != nil {
			log.Printf("site-editor: 手动直发 #%d 同步关联转载 #%d 失败：%v", finalJob.ID, other.ID, updErr)
			continue
		}
		if swapped {
			p.schedulePublishNotification(updated.ID)
		}
	}
}

// syncLinkedReprintsOnManualUnpublish 手动直发单下线后，联动把指向同一官网资讯的自动转载卡更新为已下线。
func (p *publishPipeline) syncLinkedReprintsOnManualUnpublish(manualJob publishJob, actorOpenID string) {
	if p == nil || p.store == nil || manualJob.Stage != publishStageOffline || manualJob.FoodTalksNewsID <= 0 {
		return
	}
	jobs, err := p.store.All()
	if err != nil {
		log.Printf("site-editor: 手动直发 #%d 下线后查找关联转载失败：%v", manualJob.ID, err)
		return
	}
	unpublishedAt := strings.TrimSpace(manualJob.UnpublishedAt)
	if unpublishedAt == "" {
		unpublishedAt = pipelineNow(p).Format(time.RFC3339)
	}
	for _, other := range jobs {
		if other.ID == manualJob.ID || !reprintOpsLine.owns(other) || other.retiredOps() ||
			other.Stage != publishStagePublished || other.FoodTalksNewsID != manualJob.FoodTalksNewsID {
			continue
		}
		updated, swapped, updErr := p.store.UpdateIf(other.ID, func(cur publishJob) bool {
			return reprintOpsLine.owns(cur) && !cur.retiredOps() &&
				cur.Stage == publishStagePublished && cur.FoodTalksNewsID == manualJob.FoodTalksNewsID
		}, func(j *publishJob) {
			j.Stage = publishStageOffline
			j.FailedStage = ""
			j.Error = ""
			j.UnpublishedAt = unpublishedAt
			j.PublicationAction = publishPublicationActionUnpublish
			j.PublicationActor = strings.TrimSpace(actorOpenID)
			j.PublicationActionAt = unpublishedAt
			if manualJob.UnpublishReason != "" {
				j.UnpublishReason = manualJob.UnpublishReason
			}
			enqueuePublishNotification(j, publishNotificationOffline)
		})
		if updErr != nil {
			log.Printf("site-editor: 手动直发 #%d 下线同步关联转载 #%d 失败：%v", manualJob.ID, other.ID, updErr)
			continue
		}
		if swapped {
			p.schedulePublishNotification(updated.ID)
		}
	}
}
