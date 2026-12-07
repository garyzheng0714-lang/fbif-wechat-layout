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
	"sync"
	"time"
)

func normalizeSiteTitle(s string) string {
	s = strings.TrimSpace(s)
	return strings.Join(strings.Fields(s), "")
}

// findPublishedSiteDuplicate 在 CMS 中查找与任务同题、已发布、且不是本任务锚点
// 资讯的文章。命中返回该条列表项。
func (p *publishPipeline) findPublishedSiteDuplicate(ctx context.Context, job publishJob) (foodTalksNewsListItem, bool, error) {
	title := strings.TrimSpace(job.Title)
	if title == "" || !p.hasSiteAPI(job) {
		return foodTalksNewsListItem{}, false, nil
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		return foodTalksNewsListItem{}, false, err
	}
	items, err := ft.SearchNewsByTitle(ctx, title)
	if err != nil {
		return foodTalksNewsListItem{}, false, err
	}
	want := normalizeSiteTitle(title)
	for _, item := range items {
		if item.PublishStatus != foodTalksPublishStatusPublished {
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
	return foodTalksNewsListItem{}, false, nil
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
	publishedAt, err := time.ParseInLocation("2006-01-02 15:04:05", strings.TrimSpace(dup.PublishTime), publishSiteTimeZone)
	if err != nil || p.now().Sub(publishedAt) > siteDuplicateAutoCloseWindow {
		return nil
	}
	_, swapped, err := p.store.updateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageStaging && current.ContentVersion == job.ContentVersion && current.PendingContentHash == ""
	}, func(current *publishJob) {
		current.Stage = publishStageSupersededDuplicate
		current.SiteDuplicateNewsID = dup.ID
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
	updated, updateErr := p.store.update(job.ID, func(current *publishJob) {
		current.SiteDuplicateNewsID = id
	})
	if updateErr != nil {
		log.Printf("publish: WARN 保存同题标记失败（任务 #%d）: %v", job.ID, updateErr)
		job.SiteDuplicateNewsID = id
		return job
	}
	return updated
}

// publishTitleLocks 同一个站、同一个标题的稿翻公开时排队（2026-12-01 Codex 复审）：两个来源不同的同题稿
// 同时查重，都看见对方还是草稿，就会都公开。拿着锁查重、翻公开，后一篇查重时就能看到前一篇已公开。
// 只管本进程；排版工具只有一个进程在跑发布。
var publishTitleLocks = struct {
	mu    sync.Mutex
	locks map[string]*publishTitleLock
}{locks: map[string]*publishTitleLock{}}

type publishTitleLock struct {
	mu   sync.Mutex
	refs int
}

// lockPublishTitle 拿这篇稿所在站、标题的锁，返回放锁函数；没人等了就把锁从表里删掉。
func lockPublishTitle(job publishJob) (unlock func()) {
	key := job.FoodTalksSite + "\x00" + normalizeSiteTitle(job.Title)
	publishTitleLocks.mu.Lock()
	l := publishTitleLocks.locks[key]
	if l == nil {
		l = &publishTitleLock{}
		publishTitleLocks.locks[key] = l
	}
	l.refs++
	publishTitleLocks.mu.Unlock()
	l.mu.Lock()
	return func() {
		l.mu.Unlock()
		publishTitleLocks.mu.Lock()
		if l.refs--; l.refs == 0 {
			delete(publishTitleLocks.locks, key)
		}
		publishTitleLocks.mu.Unlock()
	}
}

// sitePublishDuplicateGate 翻公开前的硬闸：命中同题已发布稿或查询失败均返回错误。
// 调用方要拿着 lockPublishTitle 的锁一直到翻公开有结果。
func (p *publishPipeline) sitePublishDuplicateGate(ctx context.Context, job publishJob) error {
	dup, found, err := p.findPublishedSiteDuplicate(ctx, job)
	if err != nil {
		return fmt.Errorf("同题防重检查失败，按 fail closed 不公开（可重试）: %w", err)
	}
	if found {
		return fmt.Errorf("站上已有同名已发布文章（news/%d，来源 %s）：手工发布优先，不重复发布；请驳回本稿，确需以本稿为准时先下线该文章", dup.ID, strings.TrimSpace(dup.SourceName))
	}
	return nil
}
