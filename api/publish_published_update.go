package main

// publish_published_update.go — 改已经公开的 FoodTalks 稿，各处的做法都在这张表里（红线 26：CMS 手工稿为准）：
//
//	谁                               人工改过的                         外调前落 intent  改什么
//	更新到最新（source-resync）       正文被人改过就不覆盖，其余按现稿   落，不确定进核对  正文、目录；来源判定变了且没人改过，来源跟着改
//	切导流尾（repair-wechat-trailer） 正文被人改过就不覆盖，其余按现稿   落，不确定进核对  正文、目录
//	封面摘要对齐（sync-wechat-meta）  只换没人改过的封面、摘要           不落              封面、摘要
//	补链接（repair-links）            在现稿上改几处                     不落              正文几处；来源类型、来源、分类
//
// 都先读现稿（editLiveNews），没改到的字段一律按现稿写回；回公众号重抓走 refetchPublishedWechat。
// 切导流尾 2026-12-15 起先读现稿、写前落意图（用户选「改成先读线上稿」）；按天整篇覆盖的补 CMS 字段工具同日删掉。

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// FoodTalks 整稿写回也会带上公开状态。下线与更新正文必须互斥，直到写入结果确定。
// 切尾修复自己负责核对上一次写入，核对入口只排除其它写入和仍在途的请求。
func publishedEditConflict(job publishJob) error {
	switch {
	case publishSourceResyncBlocksOtherActions(job):
		return errors.New("这篇文章正在重新同步，或上次结果待人工核对")
	case job.TrailerRepairState == trailerRepairUpdating:
		return errors.New("这篇文章正在切导流尾，请等修复完成")
	case job.TrailerRepairState != "":
		return errors.New("切导流尾修复结果待核对，请在管理后台再点一次切尾修复")
	}
	return nil
}

type liveNewsKey struct {
	site string
	id   int64
}

func (p *publishPipeline) editingNews(job publishJob) bool {
	_, busy := p.liveNewsEdits.Load(liveNewsKey{job.FoodTalksSite, job.FoodTalksNewsID})
	return busy
}

var errLiveNewsBusy = errors.New("这篇 FoodTalks 文章正在修改，请等本次修改完成")

type liveNewsEdit struct {
	readFailed string
	dryRun     bool
	edit       func(news *foodtalks.News, live foodtalks.NewsDetail) (bool, error)
	write      func(news foodtalks.News) error
}

// 四种修改都要独占同站同一篇的读写过程，否则后写的会连同旧的公开状态一起覆盖回去。
// 两种直接写回的操作没有持久化意图，拿到位置后再读任务。另两种在落意图时自行比对。
func (p *publishPipeline) editLiveNews(ctx context.Context, ft foodTalksAPI, job publishJob, how liveNewsEdit) (foodtalks.News, bool, error) {
	newsID := job.FoodTalksNewsID
	if !how.dryRun {
		key := liveNewsKey{job.FoodTalksSite, newsID}
		if _, busy := p.liveNewsEdits.LoadOrStore(key, struct{}{}); busy {
			return foodtalks.News{}, false, errLiveNewsBusy
		}
		defer p.liveNewsEdits.Delete(key)
		if how.write == nil && job.ID > 0 {
			current, err := p.store.ByID(job.ID)
			if err != nil {
				return foodtalks.News{}, false, err
			}
			if current.Stage != publishStagePublished || current.FoodTalksNewsID != newsID || current.FoodTalksSite != job.FoodTalksSite || current.ContentVersion != job.ContentVersion {
				return foodtalks.News{}, false, errors.New("任务状态已变化，未写入 FoodTalks")
			}
			if err := publishedEditConflict(current); err != nil {
				return foodtalks.News{}, false, err
			}
		}
	}
	live, err := ft.GetNews(ctx, newsID)
	if err != nil {
		return foodtalks.News{}, false, fmt.Errorf("%s: %w", how.readFailed, err)
	}
	news := foodtalks.News{ID: newsID, Content: live.Content, TOC: live.TOC}
	preserveFoodTalksLiveMetadata(&news, live)
	write, err := how.edit(&news, live)
	if err != nil || !write || how.dryRun {
		return news, false, err
	}
	if how.write != nil {
		return news, true, how.write(news)
	}
	if err := ft.UpdateNews(ctx, news); err != nil {
		return news, true, fmt.Errorf("写回网站失败: %w", err)
	}
	return news, true, nil
}

// wechatRefetch 两处报错原文不同（卡片和管理接口原样显示），各自传。needBlocks：要重排正文的，没解析出正文块就停。
type wechatRefetch struct {
	fetchFailed  string
	titleChanged string
	needBlocks   bool
}

// refetchPublishedWechat 回公众号把已公开稿重抓一次，回抓到的和用的规则包。标题变了就停：
// 公众号同一个链接换了文章时，不拿别篇覆盖网站稿。
func (p *publishPipeline) refetchPublishedWechat(ctx context.Context, job publishJob, how wechatRefetch) (publishFetchedArticle, string, error) {
	rulePackID, err := publishRulePackIDForJob(job)
	if err != nil {
		return publishFetchedArticle{}, "", err
	}
	if p.fetch == nil {
		return publishFetchedArticle{}, "", errors.New("排版工具缺少公众号原文抓取内核")
	}
	fetched, err := p.fetch(withPublishRulePackID(ctx, rulePackID), job.SourceURL)
	if err != nil {
		return publishFetchedArticle{}, "", fmt.Errorf("%s: %w", how.fetchFailed, err)
	}
	if how.needBlocks {
		if fetched.BlocksJSON = strings.TrimSpace(fetched.BlocksJSON); fetched.BlocksJSON == "" {
			return publishFetchedArticle{}, "", errors.New("公众号原文未解析出可排版正文")
		}
	}
	if title := strings.TrimSpace(fetched.Title); title != "" && normalizeSiteTitle(title) != normalizeSiteTitle(job.Title) {
		return publishFetchedArticle{}, "", fmt.Errorf(how.titleChanged, title)
	}
	return fetched, rulePackID, nil
}

// siteSource 网站上的来源类型、来源名和分类（组装、更新到最新跟新判定、补链接三处写同一套）。
type siteSource struct {
	sourceType  int
	sourceName  string
	primary     int64
	categoryIDs []int64
}

// siteSourceFields 来源判定见 siteSourceFor；分类按原创/转载分派，见 siteCategoryIDsFor。
func siteSourceFields(job publishJob) (siteSource, error) {
	sourceType, sourceName := siteSourceFor(job)
	primary, categories, err := siteCategoryIDsFor(sourceType)
	if err != nil {
		return siteSource{}, err
	}
	return siteSource{sourceType: sourceType, sourceName: sourceName, primary: primary, categoryIDs: categories}, nil
}

func preserveFoodTalksLiveMetadata(news *foodtalks.News, live foodtalks.NewsDetail) {
	news.Title = live.Title
	news.CoverImg = live.CoverImg
	news.SourceType = live.SourceType
	news.SourceID = live.SourceID
	news.SourceName = live.SourceName
	news.Author = live.Author
	news.Summary = live.Summary
	news.NewsTags = append([]foodtalks.NewsTag{}, live.NewsTags...)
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
