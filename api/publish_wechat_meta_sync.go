package main

// publish_wechat_meta_sync.go — 已发布稿的封面/摘要与公众号对齐（2026-10-07 用户裁定：
// 网站摘要要跟公众号文章保持一致；#263 页脚名片封面事故后补修存量）。
//
// 只改封面、摘要，公众号「原创」「转载」标记变了时连带来源（followSiteSourceJudgement），且只改没人手工动过的：
// 网站现值仍等于流水线当初写的值（或现值本身就是页脚模板图）才替换；正文、标题、标签等全部按 CMS 现稿原样写回（CMS 手工稿为准）。

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
)

type wechatMetaSyncResult struct {
	JobID           int64 `json:"job_id"`
	FoodTalksNewsID int64 `json:"foodtalks_news_id"`
	CoverChanged    bool  `json:"cover_changed"`
	SummaryChanged  bool  `json:"summary_changed"`
	// SourceChanged 公众号上「原创」「转载」标记变了，网站来源跟着新判定改了（现稿上有人改过来源的不动）。
	SourceChanged bool   `json:"source_changed,omitempty"`
	CoverKept     string `json:"cover_kept,omitempty"`   // 未替换原因
	SummaryKept   string `json:"summary_kept,omitempty"` // 未替换原因
	Cover         string `json:"cover,omitempty"`
	Summary       string `json:"summary,omitempty"`
}

func wechatCoverMatchesBaseline(liveCover, storedCover string, coverTemplate bool) bool {
	if liveCover == storedCover {
		return true
	}
	if !coverTemplate {
		return false
	}
	// 模板识别来自本地旧稿，不能据此覆盖站上另选的封面。
	baseline := publishImageIdentity(storedCover)
	return baseline != "" && publishImageIdentity(liveCover) == baseline
}

func (p *publishPipeline) syncPublishedWechatMeta(ctx context.Context, jobID int64) (wechatMetaSyncResult, error) {
	res := wechatMetaSyncResult{JobID: jobID}
	if publishWorkersPaused() {
		return res, errPublishWorkersPaused
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		return res, err
	}
	res.FoodTalksNewsID = job.FoodTalksNewsID
	if job.Stage != publishStagePublished || job.FoodTalksNewsID <= 0 {
		return res, fmt.Errorf("任务 #%d 不是已发布稿（%s），待审核稿请用 refetch_latest 重排", jobID, job.Stage)
	}
	if err := publishStagingTargetMismatch(job); err != nil {
		return res, err
	}
	if err := publishedEditConflict(job); err != nil {
		return res, err
	}
	fetched, _, err := p.refetchPublishedWechat(ctx, job, wechatRefetch{
		fetchFailed: "抓取公众号原文失败", titleChanged: "公众号标题已变为“%s”，为防链接错配未同步",
	})
	if err != nil {
		return res, err
	}

	newCover := ""
	if src := strings.TrimSpace(fetched.CoverURL); src != "" {
		mapped, upErr := p.ossUpload(ctx, []string{src})
		if upErr != nil || strings.TrimSpace(mapped[src]) == "" {
			return res, fmt.Errorf("公众号原封面转存失败: %v", upErr)
		}
		newCover = mapped[src]
	}
	digest := strings.TrimSpace(fetched.Digest)
	// 「原创」「转载」标记也跟着这次抓到的走：网站上的来源还是按旧判定写的才改（2026-11-03 #337，同「更新到最新」）。
	refreshed := job
	applyWechatSourceMeta(&refreshed, fetched)

	ft, err := p.siteAPI(job)
	if err != nil {
		return res, err
	}
	coverTemplate := publishCoverIsTemplateImage(job.CoverURL, extractImgSrcs(job.ContentHTML), publishArticleImageSet(job))
	if _, _, err := p.editLiveNews(ctx, ft, job, liveNewsEdit{
		readFailed: "读取网站现稿失败，未同步",
		edit: func(news *foodtalks.News, live foodtalks.NewsDetail) (bool, error) {
			switch {
			case newCover == "":
				res.CoverKept = "公众号原文没有封面"
			case live.CoverImg == newCover:
				res.Cover = newCover
			case wechatCoverMatchesBaseline(live.CoverImg, job.CoverURL, coverTemplate):
				news.CoverImg, res.Cover, res.CoverChanged = newCover, newCover, true
			default:
				res.CoverKept = "网站封面已被人工修改"
			}
			switch {
			case digest == "":
				res.SummaryKept = "公众号原文没有摘要"
			case live.Summary == digest:
				res.Summary = digest
			case live.Summary == job.Summary:
				news.Summary, res.Summary, res.SummaryChanged = digest, digest, true
			default:
				res.SummaryKept = "网站摘要已被人工修改"
			}
			sourceChanged, err := p.followSiteSourceJudgement(ctx, news, live, job, refreshed)
			res.SourceChanged = sourceChanged
			return res.CoverChanged || res.SummaryChanged || sourceChanged, err
		},
	}); err != nil {
		return res, err
	}

	storeCoverChanged := res.Cover != "" && res.Cover != job.CoverURL
	_, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.Stage == publishStagePublished && current.ContentVersion == job.ContentVersion
	}, func(j *publishJob) {
		applyWechatSourceMeta(j, fetched)
		if storeCoverChanged {
			j.CoverURL = res.Cover
			j.ReviewCoverImgKey = "" // 卡片封面跟着换，refreshReviewCard 会重新上传
		}
		if res.Summary != "" {
			j.Summary = res.Summary
		}
	})
	if err != nil {
		return res, err
	}
	if !swapped {
		return res, errors.New("同步期间任务状态已变化，本地记录未更新（网站侧已写入的字段保持不变）")
	}
	if storeCoverChanged || res.SummaryChanged {
		if _, cardErr := p.refreshReviewCard(ctx, jobID, false); cardErr != nil {
			log.Printf("publish: WARN 任务 #%d 封面/摘要同步后刷新审核卡失败: %v", jobID, cardErr)
		}
	}
	return res, nil
}

func registerPublishWechatMetaRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	// 已发布稿的封面/摘要与公众号对齐：只替换没人手工改过的字段，其余按网站现稿原样写回。
	mux.HandleFunc("POST /api/publish/jobs/{id}/sync-wechat-meta", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "任务")
		if !ok {
			return
		}
		res, err := p.syncPublishedWechatMeta(r.Context(), id)
		if err != nil {
			writeAdminRefused(w, http.StatusConflict, err, "result", res)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"result": res})
	}))
}
