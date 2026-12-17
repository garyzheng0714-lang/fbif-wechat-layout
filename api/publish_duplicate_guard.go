package main

// 同题防重（2026-08-14 用户裁定）：流水线的 source_key 幂等只认自己建的任务，
// 看不见运营在 CMS 后台手工另建的同题文章——实测 #78/#80 的草稿与手工发布的
// 62773/62774 同题并存，审核人一点「通过」就会出现两篇一模一样的公开文章。
// 三道防线：
//  1. 草稿进站前查一次：站上 30 天内已发布同名稿就自动记重复终止，不建草稿、不发审核卡
//     （2026-12-07 用户选「重复稿直接自动关掉」：卡上只有发布按钮，重复稿没人关、一直挂着）；
//  2. 待审核卡发送/刷新时按标题查 CMS 已发布同名稿，卡上标红提醒（best effort）；
//  3. stagePublicize 翻公开前再查一次，命中即 fail closed——手工发布优先（红线 26），
//     宁可发布失败也不产生重复稿；查询本身失败同样 fail closed。

import (
	"context"
	"fmt"
	"log"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
)

func normalizeSiteTitle(s string) string {
	s = strings.TrimSpace(s)
	return strings.Join(strings.Fields(s), "")
}

// findPublishedSiteDuplicate 在 CMS 中查找与任务同题、已发布、且不是本任务锚点
// 资讯的文章。命中返回该条列表项。
func (p *publishPipeline) findPublishedSiteDuplicate(ctx context.Context, job publishJob) (foodtalks.NewsListItem, bool, error) {
	title := strings.TrimSpace(job.Title)
	if title == "" || !p.hasSiteAPI(job) {
		return foodtalks.NewsListItem{}, false, nil
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		return foodtalks.NewsListItem{}, false, err
	}
	if reprintOpsLine.owns(job) {
		reader, ok := ft.(reprintReader)
		if !ok {
			return foodtalks.NewsListItem{}, false, fmt.Errorf("无法读取已发布列表")
		}
		list, err := p.catalog.opsRows(ctx, reader, pipelineNow(p), false)
		if err != nil {
			return foodtalks.NewsListItem{}, false, err
		}
		want := normalizeSiteTitle(title)
		for _, row := range list.rows {
			if !row.Flash && row.ID != job.FoodTalksNewsID && normalizeSiteTitle(row.title) == want {
				return foodtalks.NewsListItem{ID: row.ID, Title: row.title, PublishTime: row.publishedAt, PublishStatus: foodtalks.PublishStatusPublished}, true, nil
			}
		}
		return foodtalks.NewsListItem{}, false, nil
	}
	items, err := ft.SearchNewsByTitle(ctx, title)
	if err != nil {
		return foodtalks.NewsListItem{}, false, err
	}
	want := normalizeSiteTitle(title)
	for _, item := range items {
		if item.PublishStatus != foodtalks.PublishStatusPublished || item.IsBanned != 0 {
			continue
		}
		if item.ID == job.FoodTalksNewsID {
			continue
		}
		if normalizeSiteTitle(item.Title) != want {
			continue
		}
		return item, true, nil
	}
	return foodtalks.NewsListItem{}, false, nil
}

// siteDuplicateAutoCloseWindow 站上同名稿在这段时间内发布的，才认定是同一篇、进站前自动关；更早的同名稿
// 可能是隔了很久的同题新文，照旧进审核、卡上标红，由人定。
const siteDuplicateAutoCloseWindow = 30 * 24 * time.Hour

// closeRecentSiteDuplicate 草稿进站前调用：站上 siteDuplicateAutoCloseWindow 内已发布同名文章时，把任务记成
// 重复终止（不建草稿、不发审核卡），返回包着 errPublishDuplicateSuperseded 的错误让推进器收手。
// 查不成、没命中、发布时间读不出或不算近期都返回 nil，照常进审核。
func (p *publishPipeline) closeRecentSiteDuplicate(ctx context.Context, job publishJob) error {
	dup, found, err := p.findPublishedSiteDuplicate(ctx, job)
	if err != nil {
		log.Printf("publish: WARN 进站前同题查询失败（任务 #%d），照常进审核: %v", job.ID, err)
		return nil
	}
	if !found {
		return nil
	}
	publishedAt, err := time.ParseInLocation("2006-01-02 15:04:05", strings.TrimSpace(dup.PublishTime), beijing.Zone)
	if err != nil || p.now().Sub(publishedAt) > siteDuplicateAutoCloseWindow {
		return nil
	}
	_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageStaging && current.ContentVersion == job.ContentVersion
	}, func(current *publishJob) {
		current.Stage = publishStageSupersededDuplicate
		current.SiteDuplicateNewsID = dup.ID
		current.flow().onSiteDuplicate(current)
		current.FailedStage = ""
		current.Error = fmt.Sprintf("站上已有同名已发布文章（news/%d，来源 %s）：手工发布优先，本稿自动关闭、不进审核",
			dup.ID, strings.TrimSpace(dup.SourceName))
	})
	if err != nil {
		return fmt.Errorf("记重复终止失败: %w", err)
	}
	if !swapped {
		return errPublishContentSuperseded
	}
	log.Printf("publish: 任务 #%d 站上已有同名已发布稿 news/%d，自动关闭、不进审核", job.ID, dup.ID)
	return fmt.Errorf("%w: site news/%d", errPublishDuplicateSuperseded, dup.ID)
}

// refreshSiteDuplicateFlag 供待审核卡发送/刷新前调用：best effort 更新任务上的
// 同题标记（查询失败只记日志，不阻塞发卡——发布前的硬闸才是安全兜底）。
func (p *publishPipeline) refreshSiteDuplicateFlag(ctx context.Context, job publishJob) publishJob {
	dup, found, err := p.findPublishedSiteDuplicate(ctx, job)
	if err != nil {
		log.Printf("publish: WARN 同题防重查询失败（任务 #%d，卡片提醒可能缺失，发布前仍会硬校验）: %v", job.ID, err)
		return job
	}
	var id int64
	if found {
		id = dup.ID
	}
	if job.SiteDuplicateNewsID == id {
		return job
	}
	updated, updateErr := p.store.Update(job.ID, func(current *publishJob) {
		current.SiteDuplicateNewsID = id
	})
	if updateErr != nil {
		log.Printf("publish: WARN 保存同题标记失败（任务 #%d）: %v", job.ID, updateErr)
		job.SiteDuplicateNewsID = id
		return job
	}
	return updated
}

// sitePublishDuplicateGate 翻公开前的硬闸：命中同题已发布稿或查询失败均返回错误。
// 调用方要拿着 foodTalksSite.lockWrite 的锁一直到翻公开有结果。
func (p *publishPipeline) sitePublishDuplicateGate(ctx context.Context, job publishJob) error {
	dup, found, err := p.findPublishedSiteDuplicate(ctx, job)
	if err != nil {
		return publishCheckUnavailable("同题防重检查失败，暂不公开：%w", err)
	}
	if found {
		return fmt.Errorf("站上已有同名已发布文章（news/%d，来源 %s）：手工发布优先，不重复发布；请驳回本稿，确需以本稿为准时先下线该文章", dup.ID, strings.TrimSpace(dup.SourceName))
	}
	return nil
}

// 同一事件或同名独立报道由人看过原稿再定。同源同文须先消除重复，不能靠重复点通过绕过。
func (p *publishPipeline) holdDuplicate(job publishJob, match siteMatch) error {
	_, swapped, err := p.store.UpdateIf(job.ID, job.publicizeAttempt().matches, func(j *publishJob) {
		j.Stage = publishStageAwaitingReview
		j.Error = ""
		j.CrossDuplicate = &match
		j.AutoPublishEligible = false
		j.ApprovedRiskVersion = ""
		j.ReviewAction = ""
		j.ReviewedByName = ""
		enqueuePublishNotification(j, publishNotificationReviewPending)
	})
	if err != nil {
		return err
	}
	if swapped {
		p.schedulePublishNotification(job.ID)
	}
	return errPublishContentSuperseded
}
