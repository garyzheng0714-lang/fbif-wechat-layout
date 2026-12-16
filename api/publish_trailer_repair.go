package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

type wechatTrailerRepairItem struct {
	JobID           int64  `json:"job_id"`
	FoodTalksNewsID int64  `json:"foodtalks_news_id,omitempty"`
	Title           string `json:"title,omitempty"`
	Leak            string `json:"leak,omitempty"`
	Error           string `json:"error,omitempty"`
	Repaired        bool   `json:"repaired,omitempty"`
}

type wechatTrailerRepairReport struct {
	Matched  int                       `json:"matched"`
	Repaired int                       `json:"repaired"`
	Failed   int                       `json:"failed"`
	Results  []wechatTrailerRepairItem `json:"results"`
}

const (
	trailerRepairUpdating               = "updating"
	trailerRepairReconciliationRequired = "reconciliation_required"
)

// publishJobTrailerRepair 切导流尾写 FoodTalks 那一步（publishJob 内嵌，JSON 平铺），不改主 Stage。
// updating 是可能已发出 UpdateNews，之后断了只能对账；reconciliation_required 是结果不确定，等人再点一次修复：
// 先读线上稿，已经切好的只记到本地，还是旧稿的才再写。
type publishJobTrailerRepair struct {
	TrailerRepairState     string `json:"trailer_repair_state,omitempty"`
	TrailerRepairIntentKey string `json:"trailer_repair_intent_key,omitempty"`
	TrailerRepairIntentAt  string `json:"trailer_repair_intent_at,omitempty"`
	TrailerRepairError     string `json:"trailer_repair_error,omitempty"`
}

func (j publishJob) repairableTestDraft() bool {
	return j.editableTestReprint() && j.Stage == publishStageAwaitingReview && !j.AutoPublishEligible && j.PublicizeIntentKey == "" && j.ReviewedBy == "" && j.ApprovedRiskVersion == ""
}
func trailerRepairEligibility(job publishJob, testNewsID int64, expectedStage string) error {
	if job.ReprintCMSEdited {
		return errors.New("后台已改稿，不能按原文重排覆盖")
	}
	if testNewsID != 0 || expectedStage != "" {
		if !job.editableTestReprint() || job.FoodTalksNewsID != testNewsID || expectedStage != job.Stage || (!job.repairableTestDraft() && job.Stage != publishStagePublished) {
			return errors.New("指定的测试站转载稿编号或状态不符，未修改")
		}
	} else if job.Stage != publishStagePublished {
		return fmt.Errorf("任务阶段 %s 不是已发布，不能覆盖线上正文", job.Stage)
	}
	if job.PublicationAction == publishPublicationActionManualCMS {
		return errors.New("这篇是后台人工发布稿，流水线不能覆盖")
	}
	if job.FoodTalksNewsID <= 0 {
		return fmt.Errorf("任务 #%d 没有 FoodTalks 资讯 id", job.ID)
	}
	if err := publishStagingTargetMismatch(job); err != nil {
		return err
	}
	if strings.TrimSpace(job.BlocksJSON) == "" {
		return fmt.Errorf("任务 #%d 缺少可重放的结构化正文", job.ID)
	}
	if publishSourceResyncBlocksOtherActions(job) {
		return errors.New("这篇正在更新到最新，或上次更新结果待人工核对，先等它")
	}
	if job.TrailerRepairState == trailerRepairUpdating {
		return errors.New("上一次切尾修复还在写 FoodTalks，等它回来")
	}
	return nil
}

// trailerRepair 一次切尾修复备好的：切好尾、图已转存的正文，和写进 FoodTalks 的正文、目录。
type trailerRepair struct {
	html     string
	imageMap string
	render   publishRenderResult
	site     foodtalks.News
}

// apply 落到任务上；siteContent 是 FoodTalks 上现在的正文。
func (r trailerRepair) apply(j *publishJob, siteContent string) {
	j.ContentHTML = r.html
	j.ImageMap = r.imageMap
	recordSiteRender(j, r.render, publishRenderOutputHash(r.html))
	if j.repairableTestDraft() {
		h := publishRenderOutputHash(siteContent)
		if j.DraftContentHash != h {
			j.ContentVersion++
			j.ContentFrozenVersion = j.ContentVersion
			j.machineReview = machineReview{reviewHold, "排版已修正，请重新预览并人工确认"}
		}
		j.DraftContentHash = h
	} else {
		j.SiteContentHash = publishRenderOutputHash(siteContent)
	}
	j.Error = ""
	j.FailedStage = ""
	j.publishJobTrailerRepair = publishJobTrailerRepair{}
}

// repairPublishedWechatTrailer 对已公开任务按当前规则重排，切掉导流尾后改 FoodTalks 上的正文和目录（红线 38）。
// 和更新到最新一样先读线上稿：正文有人在 FoodTalks 后台改过就不覆盖；写前落意图，结果不确定转人工对账。
// 不改 stage、不改 content_version、不重开审核：这是排版事故修复，不是新发布。
func (p *publishPipeline) repairPublishedWechatTrailer(ctx context.Context, jobID int64) (publishJob, error) {
	return p.repairWechatTrailer(ctx, jobID, 0, "")
}

func (p *publishPipeline) repairWechatTrailer(ctx context.Context, jobID, testNewsID int64, expectedStage string) (publishJob, error) {
	if publishWorkersPaused() {
		return publishJob{}, errPublishWorkersPaused
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	if err := trailerRepairEligibility(job, testNewsID, expectedStage); err != nil {
		return job, err
	}
	repair, err := p.prepareTrailerRepair(ctx, job)
	if err != nil {
		return job, err
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		return job, err
	}
	news, wrote, err := p.editLiveNews(ctx, ft, job, liveNewsEdit{
		readFailed: "切尾前读取 FoodTalks 现稿失败，未覆盖",
		edit: func(news *foodtalks.News, live foodtalks.NewsDetail) (bool, error) {
			if testNewsID > 0 {
				status := foodtalks.PublishStatusPublished
				if job.repairableTestDraft() {
					status = foodtalks.PublishStatusDraft
				}
				if live.ID != testNewsID || live.IsBanned != 0 || live.PublishStatus != status || !reprintFieldsMatch(job, live) {
					return false, errors.New("测试站现稿字段、编号或状态已变化，未覆盖")
				}
			}
			news.Content, news.TOC = repair.site.Content, repair.site.TOC
			if live.Content == news.Content && live.TOC == news.TOC {
				return false, nil // 线上已经是切好的（上次写成了、本地没记上）：只记到本地。
			}
			if testNewsID > 0 {
				expected := job.SiteContentHash
				if job.repairableTestDraft() {
					expected = job.DraftContentHash
				} else if expected == "" && job.ReviewedByName != "" && publishRenderOutputHash(job.ContentHTML) == job.DraftContentHash {
					// 旧的已发稿只记了草稿摘要，只还原发布时实际插入的那一行署名。
					expected = publishRenderOutputHash(withReprintEditorLine(job.ContentHTML, job.reprintEditor()))
				}
				if expected == "" || publishRenderOutputHash(live.Content) != expected {
					return false, errors.New("无法确认测试站正文未经人工修改，未覆盖")
				}
				return true, nil
			}
			if foodTalksManualContentChanged(live.Content, job.ContentHTML, job.SiteContentHash) {
				return false, errors.New("检测到 FoodTalks 后台已有人工修改（正文），未覆盖；导流尾请在 FoodTalks 后台手动删")
			}
			return true, nil
		},
		write: func(news foodtalks.News) error { return p.writeTrailerRepair(ctx, ft, job, repair, news) },
	})
	if err != nil {
		if latest, loadErr := p.store.ByID(job.ID); loadErr == nil {
			return latest, err
		}
		return job, err
	}
	if wrote {
		return p.store.ByID(job.ID)
	}
	updated, swapped, err := p.store.UpdateIf(job.ID, trailerRepairUnchanged(job), func(current *publishJob) {
		repair.apply(current, news.Content)
	})
	if err != nil {
		return job, err
	}
	if !swapped {
		return updated, errors.New("任务状态刚刚变化，请刷新后重试修复")
	}
	return updated, nil
}

// trailerRepairUnchanged 从读任务到落意图（或落本地）之间，这篇没被别处动过。
func trailerRepairUnchanged(job publishJob) func(publishJob) bool {
	return func(current publishJob) bool {
		return current.Stage == job.Stage && (current.Stage == publishStagePublished || current.repairableTestDraft()) && current.FoodTalksSite == job.FoodTalksSite && current.DraftContentHash == job.DraftContentHash && current.ContentVersion == job.ContentVersion &&
			current.FoodTalksNewsID == job.FoodTalksNewsID && current.ContentHTML == job.ContentHTML &&
			current.SiteContentHash == job.SiteContentHash && current.TrailerRepairState == job.TrailerRepairState &&
			!publishSourceResyncBlocksOtherActions(current)
	}
}

// prepareTrailerRepair 按当前规则重排（固定切尾）、转存新出现的图，组装出要写进 FoodTalks 的正文。
func (p *publishPipeline) prepareTrailerRepair(ctx context.Context, job publishJob) (trailerRepair, error) {
	rulePackID, err := publishRulePackIDForJob(job)
	if err != nil {
		return trailerRepair{}, err
	}
	if !job.editableTestReprint() {
		p.ensureRepostOriginalURL(ctx, &job)
	}
	result, err := p.renderSiteBody(ctx, rulePackID, job, "重排结果仍含公众号导流尾（%s）")
	if err != nil {
		return trailerRepair{}, err
	}

	imageMap := map[string]string{}
	if strings.TrimSpace(job.ImageMap) != "" {
		if err := json.Unmarshal([]byte(job.ImageMap), &imageMap); err != nil {
			return trailerRepair{}, fmt.Errorf("任务 #%d 的图片映射无效：%w", job.ID, err)
		}
	}
	html := rewriteImgSrcs(result.HTML, imageMap)
	cover := strings.TrimSpace(job.CoverURL)
	pending := pendingImageSources(extractImgSrcs(html), func(src string) bool {
		_, done := imageMap[src]
		return done || (cover != "" && src == cover)
	})
	if len(pending) > 0 {
		if p.ossUpload == nil {
			return trailerRepair{}, fmt.Errorf("重排后仍有未转存图片，且当前没有转存通道：%s", strings.Join(pending, "、"))
		}
		missing, err := imageMirror{
			upload: p.ossUpload, attempts: 1,
			failed: func(err error) error { return fmt.Errorf("修复转存图片失败：%w", err) },
		}.run(ctx, pending, imageMap)
		if err != nil {
			return trailerRepair{}, err
		}
		if len(missing) > 0 {
			return trailerRepair{}, fmt.Errorf("以下图片转存失败，拒绝用缺图正文覆盖已发布稿：%s", strings.Join(missing, "、"))
		}
		html = rewriteImgSrcs(html, imageMap)
	}
	if leak := publishHTMLWechatTrailerLeak(html); leak != "" {
		return trailerRepair{}, fmt.Errorf("转存后正文仍含公众号导流尾（%s）", leak)
	}
	mapJSON, err := json.Marshal(imageMap)
	if err != nil {
		return trailerRepair{}, err
	}
	repair := trailerRepair{html: html, imageMap: string(mapJSON), render: result}
	assembled := job
	assembled.ContentHTML = html
	status := foodtalks.PublishStatusPublished
	if job.repairableTestDraft() {
		status = foodtalks.PublishStatusDraft
	}
	repair.site, err = p.buildSiteNews(ctx, assembled, status)
	return repair, err
}

// writeTrailerRepair 落意图、改 FoodTalks、认结果（writeSite）；写成了才把切好的正文记到本地。
func (p *publishPipeline) writeTrailerRepair(ctx context.Context, ft foodTalksAPI, job publishJob, repair trailerRepair, news foodtalks.News) error {
	siteHash := publishRenderOutputHash(news.Content)
	intentKey := fmt.Sprintf("foodtalks-trailer-repair:job-%d:%s", job.ID, siteHash)
	_, swapped, err := p.store.UpdateIf(job.ID, trailerRepairUnchanged(job), func(current *publishJob) {
		current.TrailerRepairState = trailerRepairUpdating
		current.TrailerRepairIntentKey = intentKey
		current.TrailerRepairIntentAt = pipelineNow(p).Format(time.RFC3339Nano)
		current.TrailerRepairError = ""
	})
	if err != nil {
		return fmt.Errorf("落切尾意图失败，未覆盖：%w", err)
	}
	if !swapped {
		return errors.New("任务状态刚刚变化，请刷新后重试修复")
	}
	news.ID = job.FoodTalksNewsID
	_, _, err = p.writeSite(siteWrite{
		in: siteIntentTrailerRepair, jobID: job.ID, key: intentKey,
		call: func() error { return ft.UpdateNews(ctx, news) },
		unsure: func(err error) string {
			return fmt.Sprintf("UpdateNews 结果不确定，系统不会自动重试（intent=%s）；%s：%v", intentKey, trailerRepairReconcileHint, err)
		},
		lost: func() string {
			return fmt.Sprintf("FoodTalks 已返回改好，但本地落盘不确定（intent=%s）；%s", intentKey, trailerRepairReconcileHint)
		},
		settle: func(current *publishJob) { repair.apply(current, news.Content) },
		done: func(current publishJob) bool {
			if current.repairableTestDraft() {
				return current.TrailerRepairState == "" && current.DraftContentHash == siteHash
			}
			return current.TrailerRepairState == "" && current.SiteContentHash == siteHash
		},
	})
	return err
}

const trailerRepairReconcileHint = "先到 FoodTalks 后台看这篇，再点一次修复：线上已切好的只记到本地，还是旧稿的才再写"

// recoverTrailerRepair 启动时还停在外调窗口的：进程在 UpdateNews 中途断了，结果不确定，转人工对账、不自动重放。
func (p *publishPipeline) recoverTrailerRepair(job publishJob) {
	if job.TrailerRepairState == trailerRepairUpdating {
		p.markSiteReconciliation(siteIntentTrailerRepair, job.ID, job.TrailerRepairIntentKey,
			"进程在 FoodTalks UpdateNews 调用窗口中断，结果不确定；"+trailerRepairReconcileHint)
	}
}

// monitorTrailerRepairJob 切尾修复结果不确定、等人核对的，记进待核对。
func monitorTrailerRepairJob(status *publishMonitoringStatus, _ *publishJobWatch, job publishJob, now time.Time, _ int64) {
	if job.TrailerRepairState == trailerRepairReconciliationRequired {
		status.noteReconciliation(now, publishMonitoringAge(now, job.TrailerRepairIntentAt))
	}
}

func (p *publishPipeline) repairPublishedWechatTrailerLeaks(ctx context.Context, jobID int64) (wechatTrailerRepairReport, error) {
	report := wechatTrailerRepairReport{}
	jobs, err := p.store.All()
	if err != nil {
		return report, err
	}
	for _, job := range jobs {
		if job.Stage != publishStagePublished {
			continue
		}
		if jobID > 0 && job.ID != jobID {
			continue
		}
		leak := publishHTMLWechatTrailerLeak(job.ContentHTML)
		if leak == "" && jobID == 0 {
			continue
		}
		report.Matched++
		item := wechatTrailerRepairItem{
			JobID:           job.ID,
			FoodTalksNewsID: job.FoodTalksNewsID,
			Title:           job.Title,
			Leak:            leak,
		}
		if leak == "" {
			item.Error = "正文未检出公众号导流尾，跳过"
			report.Failed++
			report.Results = append(report.Results, item)
			continue
		}
		if _, err := p.repairPublishedWechatTrailer(ctx, job.ID); err != nil {
			item.Error = err.Error()
			report.Failed++
			report.Results = append(report.Results, item)
			continue
		}
		item.Repaired = true
		report.Repaired++
		report.Results = append(report.Results, item)
	}
	return report, nil
}

func registerTrailerRepairRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	// 已公开稿若带着微信导流尾，按当前规则重排后覆盖 FoodTalks。不改审核状态。
	mux.HandleFunc("POST /api/publish/jobs/{id}/repair-wechat-trailer", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "任务")
		if !ok {
			return
		}
		q := r.URL.Query()
		var testID int64
		if q.Has("test_reprint_id") || q.Has("expected_stage") {
			v, err := strconv.ParseInt(q.Get("test_reprint_id"), 10, 64)
			if err != nil || v <= 0 || q.Get("expected_stage") == "" {
				writeError(w, http.StatusBadRequest, "请同时指定测试站资讯编号与预期状态")
				return
			}
			testID = v
		}
		job, err := p.repairWechatTrailer(r.Context(), id, testID, q.Get("expected_stage"))
		if err != nil {
			writeAdminRefused(w, http.StatusBadRequest, err, "job", newPublishSyncJobSummary(job))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "repaired": true})
	}))

	mux.HandleFunc("POST /api/publish/repair-wechat-trailer", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		report, err := p.repairPublishedWechatTrailerLeaks(r.Context(), 0)
		if err != nil {
			writeAdminRefused(w, http.StatusInternalServerError, err, "report", report)
			return
		}
		writeJSON(w, http.StatusOK, report)
	}))
}
