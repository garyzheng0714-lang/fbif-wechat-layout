package main

// publish_published_update.go — 改已经公开的 FoodTalks 稿，各处的做法都在这张表里（红线 26：CMS 手工稿为准）：
//
//	谁                               读现稿  人工改过的                         外调前落 intent  改什么
//	更新到最新（source-resync）       读      正文被人改过就不覆盖，其余按现稿   落，不确定进核对  正文、目录；来源判定变了且没人改过，来源跟着改
//	封面摘要对齐（sync-wechat-meta）  读      只换没人改过的封面、摘要           不落              封面、摘要
//	补链接（repair-links）            读      在现稿上改几处                     不落              正文几处；来源类型、来源、分类
//	切导流尾（repair-wechat-trailer） 不读    按任务整篇重新组装后覆盖           不落              全部字段
//	补 CMS 字段（cms-resync）         不读    同上                               不落              全部字段
//
// 读现稿的三处走 editLiveNews，不读的两处走 putAssembledNews；回公众号重抓走 refetchPublishedWechat。
// 后两处不读现稿、几处不落 intent 是现状，改不改等用户定。

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// liveNewsEdit editLiveNews 的做法。readFailed 是读现稿失败时报错的开头；edit 在现稿上改，回 false 不写；
// write 是怎么写回，nil 就直接 UpdateNews（不落 intent），失败报「写回网站失败」。
type liveNewsEdit struct {
	readFailed string
	edit       func(news *foodTalksNews, live foodTalksNewsDetail) (bool, error)
	write      func(news foodTalksNews) error
}

// editLiveNews 读网站现稿，没改到的字段一律按现稿写回。回改完的稿和要不要写。
func (p *publishPipeline) editLiveNews(ctx context.Context, ft foodTalksAPI, newsID int64, how liveNewsEdit) (foodTalksNews, bool, error) {
	live, err := ft.GetNews(ctx, newsID)
	if err != nil {
		return foodTalksNews{}, false, fmt.Errorf("%s: %w", how.readFailed, err)
	}
	news := foodTalksNews{ID: newsID, Content: live.Content, TOC: live.TOC}
	preserveFoodTalksLiveMetadata(&news, live)
	write, err := how.edit(&news, live)
	if err != nil || !write {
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

// siteUpdateError 网站稿已组装好，UpdateNews 这一步失败（调用方各自说清本地改到了哪）。
type siteUpdateError struct{ err error }

func (e siteUpdateError) Error() string { return e.err.Error() }
func (e siteUpdateError) Unwrap() error { return e.err }

// putAssembledNews 按任务整篇重新组装、覆盖网站稿，不读现稿。组装失败回零值。
func (p *publishPipeline) putAssembledNews(ctx context.Context, ft foodTalksAPI, job publishJob) (foodTalksNews, error) {
	news, err := p.buildSiteNews(ctx, job, foodTalksPublishStatusPublished)
	if err != nil {
		return foodTalksNews{}, err
	}
	news.ID = job.FoodTalksNewsID
	if err := ft.UpdateNews(ctx, news); err != nil {
		return news, siteUpdateError{err}
	}
	return news, nil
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
