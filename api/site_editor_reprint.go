package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func (p *publishPipeline) saveReprintEditorDraft(
	ctx context.Context,
	id int64,
	req siteEditorDraftPayload,
	actor authActor,
	user authUser,
) (publishJob, int, error) {
	current, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(current) || current.retiredOps() {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	if current.Stage != publishStageAwaitingReview {
		return current, http.StatusConflict, fmt.Errorf("这篇稿件当前已进入「%s」状态，不能再修改", current.Stage)
	}
	if strings.TrimSpace(req.ReviewVersion) == "" || !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(current)) {
		return current, http.StatusConflict, errors.New("稿件状态已在飞书审核卡或其他页面更新，请刷新后核对最新版本")
	}
	cat, err := resolveSiteEditorCategory(req.CategoryKey, req.SourceType)
	if err != nil {
		return current, http.StatusBadRequest, err
	}
	coverURL, contentHTML, err := p.mirrorSiteEditorMedia(ctx, req.CoverURL, req.ContentHTML)
	if err != nil {
		return current, http.StatusBadRequest, err
	}
	news, cleanTags, err := p.assembleSiteEditorNews(ctx, current, req.Title, req.Summary, coverURL, req.Author, req.SourceName, req.SourceType, cat, req.Tags, contentHTML)
	if err != nil {
		return current, http.StatusBadRequest, err
	}

	var newRisk *riskcheck.Assessment
	var newProofread *publishProofreadReminder
	if reprintRiskInputChanged(current, req.Title, news.Content) {
		tmp := current
		tmp.Title = news.Title
		tmp.ContentHTML = news.Content
		if assessed, hasAssess := p.assessEditorRisk(ctx, tmp); hasAssess {
			newRisk = &assessed
			tmp.RiskLevel, tmp.RiskHeadline, tmp.RiskItems, tmp.RiskNotes, tmp.RiskRaw =
				assessed.Level, assessed.Headline, assessed.Items, assessed.Notes, assessed.Raw
			if want := publishProofreadWant(tmp); want != "" {
				if findings, pfErr := p.verifyProofread(ctx, tmp); pfErr == nil {
					newProofread = &publishProofreadReminder{Want: want, Checked: want, Findings: findings}
				}
			} else {
				newProofread = &publishProofreadReminder{}
			}
		}
	}

	actorID := actor.openIDOr(actor.id())
	actorName := strings.TrimSpace(user.Name)
	versionMismatch := false
	updated, swapped, err := p.store.UpdateIf(id, func(cur publishJob) bool {
		if cur.Stage != publishStageAwaitingReview || cur.retiredOps() {
			return false
		}
		if !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(cur)) {
			versionMismatch = true
			return false
		}
		return true
	}, func(j *publishJob) {
		if j.ReprintBaseline == nil {
			base := buildReprintBaseline(*j)
			j.ReprintBaseline = &base
		}
		newsCopy := news
		j.ReprintNews = &newsCopy
		j.Title = news.Title
		j.Summary = news.Summary
		j.CoverURL = news.CoverImg
		j.Tags = cleanTags
		j.Author = news.Author
		j.ContentHTML = news.Content
		j.ContentVersion++
		j.ContentFrozenVersion = j.ContentVersion
		j.ContentHash = publishRenderOutputHash(news.Content)
		if newRisk != nil {
			j.RiskLevel = newRisk.Level
			j.RiskHeadline = newRisk.Headline
			j.RiskItems = newRisk.Items
			j.RiskNotes = newRisk.Notes
			j.RiskRaw = newRisk.Raw
		}
		if newProofread != nil {
			j.ProofreadReminder = *newProofread
		}
		prevProofread := 0
		prevRemoved := 0
		if j.EditSummary != nil {
			prevProofread = j.EditSummary.ProofreadApplied
			prevRemoved = j.EditSummary.BlocksRemoved
		}
		proofreadTotal := max(prevProofread, req.ProofreadApplied)
		removedTotal := max(prevRemoved, req.BlocksRemoved)
		fields, summary := computeReprintEditDiff(*j.ReprintBaseline, news, cleanTags, proofreadTotal, removedTotal)
		j.EditFields = fields
		j.EditSummary = summary
		if len(fields) > 0 || summary != nil {
			j.EditedBy = actorID
			j.EditedByName = actorName
		} else {
			j.EditedBy = ""
			j.EditedByName = ""
		}
	})
	if err != nil {
		return current, http.StatusInternalServerError, err
	}
	if !swapped {
		if versionMismatch {
			return updated, http.StatusConflict, errors.New("稿件在保存期间被飞书或其他页面更新，请刷新后重试")
		}
		return updated, http.StatusConflict, fmt.Errorf("稿件当前已进入「%s」状态，不能再修改", updated.Stage)
	}
	if updated.ReviewCardMsgID != "" {
		p.scheduleReviewBatchCardRefresh(updated.ID)
	}
	return updated, http.StatusOK, nil
}

// 保存和发布预检都按标题与正文纯文本判断要不要复核。
func reprintRiskInputChanged(job publishJob, title, html string) bool {
	return strings.TrimSpace(title) != strings.TrimSpace(job.Title) ||
		normalizedPlainText(html) != normalizedPlainText(stripReprintEditorLine(job.previewContent()))
}

func (p *publishPipeline) assessEditorRisk(ctx context.Context, job publishJob) (riskcheck.Assessment, bool) {
	plain := plaintext.HTMLToPlain(job.ContentHTML)
	if view, ok := p.articleChecker.cachedDone(job.Title, plain); ok {
		level := riskcheck.LevelPass
		items := make([]riskcheck.Item, 0, len(view.Issues)+len(view.Notes))
		for _, it := range view.Issues {
			lvl := it.Level
			if lvl == riskcheck.LevelBlock {
				level = riskcheck.LevelBlock
			} else if level == riskcheck.LevelPass {
				level = riskcheck.LevelWarning
			}
			items = append(items, riskcheck.Item{
				Category:  it.Label,
				Level:     lvl,
				Certainty: "confirmed",
				Evidence:  it.Evidence,
				Reason:    it.Reason,
			})
		}
		for _, it := range view.Notes {
			if level == riskcheck.LevelPass {
				level = riskcheck.LevelWarning
			}
			items = append(items, riskcheck.Item{
				Category:  it.Label,
				Level:     it.Level,
				Certainty: "needs_verify",
				Evidence:  it.Evidence,
				Reason:    it.Reason,
			})
		}
		if len(view.Fixes) > 0 && level == riskcheck.LevelPass {
			level = riskcheck.LevelWarning
		}
		return riskcheck.Assessment{Level: level, Items: items}, true
	}
	if p == nil || p.assessRisk == nil {
		return riskcheck.Assessment{}, false
	}
	assessed, err := p.assessRisk(ctx, job)
	if err != nil {
		log.Printf("site-editor: 风险复核失败（%s）：%v", plaintext.TruncateRunes(job.Title, 40), err)
		return riskcheck.Fallback(assessed.Raw, err), true
	}
	return assessed, true
}

func (p *publishPipeline) precheckReprintEditor(ctx context.Context, id int64, req siteEditorDraftPayload, user authUser) (siteEditorPrecheckResponse, int, error) {
	job, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(job) || job.retiredOps() {
		return siteEditorPrecheckResponse{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	resp := siteEditorPrecheckResponse{
		CanPublish:   true,
		Blockers:     []string{},
		Warnings:     []string{},
		RiskLevel:    job.RiskLevel,
		ArticleCheck: articleCheckViewFromJob(job),
		ResolvedTags: []string{},
		Publisher:    siteEditorPublisher(user),
	}
	if !resp.Publisher.HasRealName {
		resp.Blockers = append(resp.Blockers, "当前登录账号缺少真实姓名，无法填写责任编辑，请联系管理员补全飞书姓名")
	}
	if job.Stage != publishStageAwaitingReview {
		resp.Blockers = append(resp.Blockers, fmt.Sprintf("稿件当前处于「%s」状态，无法再次发布", job.Stage))
	} else if req.ReviewVersion != "" && !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(job)) {
		resp.Blockers = append(resp.Blockers, "稿件在飞书审核卡或其他页面已有更新，请刷新页面核对最新版本")
	}

	candidate := job
	catKey := req.CategoryKey
	sourceType := req.SourceType
	if strings.TrimSpace(req.Title) != "" {
		candidate.Title = strings.TrimSpace(req.Title)
	}
	if strings.TrimSpace(req.CoverURL) != "" {
		candidate.CoverURL = strings.TrimSpace(req.CoverURL)
	}
	if strings.TrimSpace(req.ContentHTML) != "" {
		candidate.ContentHTML = stripReprintEditorLine(req.ContentHTML)
	} else {
		candidate.ContentHTML = stripReprintEditorLine(job.previewContent())
	}
	if strings.TrimSpace(req.SourceName) != "" {
		candidate.SourceName = strings.TrimSpace(req.SourceName)
	}
	if req.Tags != nil {
		candidate.Tags = sanitizeEditorTags(req.Tags)
	}
	if catKey == "" && job.ReprintNews != nil {
		catKey = siteCategoryKey(job.ReprintNews.CategoryIDs)
		sourceType = job.ReprintNews.SourceType
	}
	cat, catErr := resolveSiteEditorCategory(catKey, sourceType)
	if catErr != nil {
		resp.Blockers = append(resp.Blockers, catErr.Error())
	} else {
		resp.CategoryLabel = cat.Label
	}
	if strings.TrimSpace(candidate.Title) == "" {
		resp.Blockers = append(resp.Blockers, "文章标题不能为空")
	}
	if strings.TrimSpace(candidate.CoverURL) == "" {
		resp.Blockers = append(resp.Blockers, "请先选择或上传文章封面图")
	}
	if normalizedPlainText(candidate.ContentHTML) == "" {
		resp.Blockers = append(resp.Blockers, "文章正文不能为空")
	}
	if leak := publishHTMLWechatTrailerLeak(candidate.ContentHTML); leak != "" {
		resp.Blockers = append(resp.Blockers, fmt.Sprintf("正文仍含公众号导流尾（%s），请删除后再发布", leak))
	}
	if sourceType == 1 && strings.TrimSpace(candidate.SourceName) == "" {
		resp.Blockers = append(resp.Blockers, "转载文章必须填写来源出处")
	}

	// 标题和正文与保存时用相同口径，预检不写回定稿。
	if reprintRiskInputChanged(job, candidate.Title, candidate.ContentHTML) {
		if assessed, ok := p.assessEditorRisk(ctx, candidate); ok {
			candidate.RiskLevel, candidate.RiskHeadline, candidate.RiskItems, candidate.RiskNotes =
				assessed.Level, assessed.Headline, assessed.Items, assessed.Notes
			resp.RiskLevel = assessed.Level
			resp.ArticleCheck = articleCheckViewFromJob(candidate)
		}
	}
	if resp.ArticleCheck.Status == articleCheckFailed {
		resp.Warnings = append(resp.Warnings, resp.ArticleCheck.Error)
	}
	if resp.RiskLevel == riskcheck.LevelBlock || articleCheckHasBlock(resp.ArticleCheck) {
		resp.Blockers = append(resp.Blockers, "存在阻断级风险项，请先修改正文消除风险后再发布")
	}
	resp.UnresolvedProofread = len(resp.ArticleCheck.Fixes)

	// 查重 + 授权/禁转核对（fresh=true，只读、不写站）。
	if p.hasSiteAPI(candidate) {
		if ft, ftErr := p.siteAPI(candidate); ftErr != nil {
			resp.Blockers = append(resp.Blockers, "FoodTalks 正式站暂不可用："+ftErr.Error())
		} else {
			ev := p.reprintEvidence(ctx, candidate, ft, true)
			if ev.prohibited != "" {
				resp.Blockers = append(resp.Blockers, ev.prohibited)
			}
			if ev.unavailable != "" {
				resp.Blockers = append(resp.Blockers, ev.unavailable)
			}
			if ev.lookupErr != nil {
				resp.Blockers = append(resp.Blockers, "官网已发布稿查重未完成，暂不可发布")
			}
			if ev.duplicate.found() {
				if !ev.duplicate.Kind.needsReview() {
					resp.Blockers = append(resp.Blockers, ev.duplicate.reason())
				} else {
					resp.Warnings = append(resp.Warnings, ev.duplicate.reason())
				}
			}
			if ev.manual != "" {
				resp.Warnings = append(resp.Warnings, ev.manual)
			}
			for _, nt := range p.siteNewsTagsFor(ctx, candidate) {
				if name := strings.TrimSpace(nt.TagName); name != "" {
					resp.ResolvedTags = append(resp.ResolvedTags, name)
				}
			}
		}
	} else {
		resp.Blockers = append(resp.Blockers, "FoodTalks 正式站发布接口未配置")
	}

	resp.CanPublish = len(resp.Blockers) == 0
	return resp, http.StatusOK, nil
}

func (p *publishPipeline) publishReprintFromEditor(
	ctx context.Context,
	id int64,
	req siteEditorDraftPayload,
	actor authActor,
	user authUser,
) (publishJob, int, error) {
	realName := strings.TrimSpace(user.Name)
	if realName == "" {
		return publishJob{}, http.StatusBadRequest, errors.New("当前登录账号缺少真实姓名，无法署责任编辑，暂不可发布")
	}
	current, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(current) || current.retiredOps() {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	if current.Stage != publishStageAwaitingReview {
		return current, http.StatusConflict, fmt.Errorf("这篇稿件当前已进入「%s」状态，不能重复发布", current.Stage)
	}
	if strings.TrimSpace(req.ReviewVersion) == "" || !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(current)) {
		return current, http.StatusConflict, errors.New("稿件状态已在飞书审核卡或其他页面更新，请刷新后核对最新版本")
	}

	// 若请求携带了与当前定稿不同的改动，先经同一保存逻辑落盘并校验风险；未改动时保持原样，不误记 edited_by。
	if strings.TrimSpace(req.ContentHTML) != "" && strings.TrimSpace(req.Title) != "" && reprintDraftDiffersFromJob(current, req) {
		saved, status, saveErr := p.saveReprintEditorDraft(ctx, id, req, actor, user)
		if saveErr != nil {
			return saved, status, saveErr
		}
		current = saved
	}
	if current.RiskLevel == riskcheck.LevelBlock {
		return current, http.StatusUnprocessableEntity, errors.New("存在阻断级风险项，请先修改消除风险后再发布")
	}
	if strings.TrimSpace(current.CoverURL) == "" && (current.ReprintNews == nil || strings.TrimSpace(current.ReprintNews.CoverImg) == "") {
		return current, http.StatusBadRequest, errors.New("请先选择或上传文章封面图后再发布")
	}

	actorOpenID := actor.openIDOr(actor.id())
	expectedVersion := publishReviewCardVersion(current)
	reviewedAt := pipelineNow(p).Format(time.RFC3339)
	versionMismatch := false
	approved, swapped, err := p.store.UpdateIf(id, func(cur publishJob) bool {
		if !feishucard.TokenMatches(expectedVersion, publishReviewCardVersion(cur)) {
			versionMismatch = true
			return false
		}
		return cur.Stage == publishStageAwaitingReview && cur.ReprintNews != nil &&
			cur.flow().mayReview(p, cur, actorOpenID, expectedVersion) &&
			riskcheck.AllowsManualApprove(cur.RiskLevel) && cur.RiskLevel != riskcheck.LevelBlock &&
			publishStagingTargetMismatch(cur) == nil &&
			publishContentVersionReadyForReview(cur)
	}, func(j *publishJob) {
		j.Stage = publishStagePublicizing
		j.FailedStage = ""
		j.Error = ""
		j.ReviewedBy = actorOpenID
		j.ReviewedAt = reviewedAt
		j.ReviewAction = publishReviewApprove
		j.flow().onApprove(j, actorOpenID, reviewedAt)
		// 与飞书卡审批唯一差异：编辑器已持有登录编辑真名，直接写入 ReviewedByName，避免公开前再查群成员。
		j.ReviewedByName = realName
		j.ReviewForced = false
		j.ApprovedRiskVersion = publishReviewCardVersion(*j)
		j.PublicizeIntentKey = ""
		j.PublicizeIntentAt = ""
		cancelPublishNotification(j)
	})
	if err != nil {
		return current, http.StatusInternalServerError, err
	}
	if !swapped {
		if versionMismatch {
			return approved, http.StatusConflict, errors.New("稿件刚刚已被飞书或其他页面操作，请刷新核对最新状态")
		}
		return approved, http.StatusConflict, fmt.Errorf("稿件当前阶段（%s）不允许发布", approved.Stage)
	}

	// 同步执行建隐藏稿 + 翻公开 + 原位刷新飞书卡，让浏览器立即拿到确切结果。
	p.runJob(id)
	latest, loadErr := p.store.ByID(id)
	if loadErr != nil {
		return approved, http.StatusInternalServerError, loadErr
	}
	switch latest.Stage {
	case publishStagePublished:
		return latest, http.StatusOK, nil
	case publishStageAwaitingReview:
		reason := plaintext.FirstNonEmpty(latest.MachineReviewReason, latest.Error, "发布前复核未通过，已退回待审")
		return latest, http.StatusUnprocessableEntity, errors.New(reason)
	case publishStagePublicizeReconciliationRequired, publishStageReconciliationRequired:
		return latest, http.StatusConflict, errors.New(plaintext.FirstNonEmpty(latest.Error, "官网发布结果不确定，请前往 FoodTalks 后台核对"))
	default:
		return latest, http.StatusBadGateway, errors.New(plaintext.FirstNonEmpty(latest.Error, "发布未完成，请稍后核对"))
	}
}

func (p *publishPipeline) rejectReprintFromEditor(
	_ context.Context,
	id int64,
	expectedVersion, actorOpenID, actorName string,
	refusal reviewRefusal,
) (publishJob, error) {
	current, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(current) || current.retiredOps() {
		return publishJob{}, errors.New("找不到这篇自动转载任务")
	}
	expectedVersion = strings.TrimSpace(expectedVersion)
	if expectedVersion == "" || !feishucard.TokenMatches(expectedVersion, publishReviewCardVersion(current)) {
		return current, errors.New("稿件状态已在飞书审核卡或其他页面更新，请刷新后核对最新版本")
	}
	return p.rejectWithRiskVersion(id, actorOpenID, actorName, expectedVersion, refusal)
}

func (p *publishPipeline) unpublishFromEditor(
	ctx context.Context,
	id int64,
	expectReprint bool,
	actorOpenID, expectedVersion, reason string,
) (publishJob, int, error) {
	current, err := p.store.ByID(id)
	if err != nil {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇发布任务")
	}
	if expectReprint && !reprintOpsLine.owns(current) {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	if !expectReprint && current.Flow != publishFlowManualEditor {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇手动发布任务")
	}
	now := pipelineNow(p)
	versionMismatch := false
	busy := false
	claimed, swapped, err := p.store.UpdateIf(id, func(cur publishJob) bool {
		if cur.AutoPublished && optionalReason([]string{reason}) == "" {
			return false
		}
		busy = p.editingNews(cur)
		return !busy && publishUnpublishRequestEligible(cur, expectedVersion, now, &versionMismatch)
	}, func(cur *publishJob) {
		cur.flow().onUnpublishRequest(cur, []string{reason})
		cur.Stage = publishStageUnpublishing
		cur.FailedStage = ""
		cur.Error = ""
		cur.UnpublishIntentKey = ""
		cur.UnpublishIntentAt = ""
		cur.PublicationAction = publishPublicationActionUnpublish
		cur.PublicationActor = strings.TrimSpace(actorOpenID)
		cur.PublicationActionAt = now.Format(time.RFC3339)
		cancelPublishNotification(cur)
	})
	if err != nil {
		return current, http.StatusInternalServerError, err
	}
	if !swapped {
		if claimed.AutoPublished && optionalReason([]string{reason}) == "" {
			return claimed, http.StatusBadRequest, errors.New("请选择下线原因")
		}
		if busy {
			return claimed, http.StatusConflict, errLiveNewsBusy
		}
		return claimed, http.StatusConflict, publishUnpublishRequestError(claimed, now, versionMismatch)
	}
	if err := p.stageUnpublish(ctx, claimed); err != nil {
		latest, _ := p.store.ByID(id)
		return latest, http.StatusBadGateway, err
	}
	latest, loadErr := p.store.ByID(id)
	if loadErr != nil {
		return claimed, http.StatusInternalServerError, loadErr
	}
	if !expectReprint {
		p.syncLinkedReprintsOnManualUnpublish(latest, actorOpenID)
	}
	return latest, http.StatusOK, nil
}

// ---- 人工贴链接直发：AI 预填、发布前闸门、安全直发与回执 ----
