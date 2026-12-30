package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strconv"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

// 任务文件保留核对记录。只有接到本次人工重跑的实例持有一次放行。
type contribDraftGrant struct {
	draftID string
	review  contribDraftRetry
}

func (p *contribPipeline) restartJob(j *contribJob) {
	restartContrib(j)
	if r := j.DraftRetry; r != nil && j.checkFirstDraft() == nil {
		p.draftRetries.Store(j.ID, contribDraftGrant{j.DraftID, *r})
	}
}

func contribReviewURLs(j contribJob) contribMediaURLs {
	urls := contribMediaURLs{images: make(map[string]string, len(j.Images)), videos: make(map[string]string, len(j.Videos))}
	for id, img := range j.Images {
		urls.images[id] = img.URL
	}
	for id, v := range j.Videos {
		urls.videos[id] = v.URL
	}
	return urls
}

func contribNewsDigest(d foodtalks.NewsDetail) [sha256.Size]byte {
	return sha256.Sum256([]byte(strconv.Itoa(d.PublishStatus) + "\x00" + d.Title + "\x00" + d.Content))
}

// 公开意图、公开回执和旧草稿仍按原来的状态、标题、正文核对。
func contribNewsFingerprint(d foodtalks.NewsDetail) string {
	sum := contribNewsDigest(d)
	return hex.EncodeToString(sum[:])
}

func contribNewsDraftPrefix(id int64) string {
	return fmt.Sprintf("nd1:%016x:", id)
}

// 只在 readContribNews 核过编号后记草稿基准。前缀、编号和完整摘要共 64 字节，和旧十六进制值分得开。
func contribNewsDraftFingerprint(d foodtalks.NewsDetail) string {
	sum := contribNewsDigest(d)
	return contribNewsDraftPrefix(d.ID) + base64.RawURLEncoding.EncodeToString(sum[:])
}

func readContribNews(ctx context.Context, site contribSiteAPI, newsID int64) (foodtalks.NewsDetail, error) {
	d, err := site.GetNews(ctx, newsID)
	if err == nil && (newsID <= 0 || d.ID != newsID) {
		return foodtalks.NewsDetail{}, fmt.Errorf("%w：读回的资讯编号与稿件（%d）不符，请核对后台记录", errContribNeedsPerson, newsID)
	}
	return d, err
}

// checkFirstDraft 已有编号却没有首次读回基准时，只认本次人工核对。
// 旧任务的建稿意图也可能已被上次重跑清空，不能据此放行。
func (j contribJob) checkFirstDraft() error {
	if r := j.DraftRetry; r != nil {
		if j.Stage == contribStageStaging && j.NewsID > 0 && r.NewsID == j.NewsID && r.Version == j.Version &&
			r.ReviewedAt != "" && j.StagingIntentAt == "" && j.StagedVersion == 0 && j.StagedFingerprint == "" {
			return nil
		}
	} else if j.NewsID == 0 || j.StagedVersion != 0 || j.StagedFingerprint != "" {
		return nil
	}
	return fmt.Errorf("%w：新建草稿（%d）后未取得核对基准，请先核对后台再重跑", errContribNeedsPerson, j.NewsID)
}

func (j *contribJob) consumeDraftRetry() {
	if r := j.DraftRetry; r != nil {
		j.StagingIntentAt, j.DraftRetry = r.IntentAt, nil
	}
}

// checkUntouched 写之前读回来：还是上次写完的样子才往下写。
func (p *contribPipeline) checkUntouched(ctx context.Context, site contribSiteAPI, j contribJob) error {
	if err := j.checkFirstDraft(); err != nil {
		return err
	}
	d, err := readContribNews(ctx, site, j.NewsID)
	if err != nil {
		return fmt.Errorf("读回%s %d：%w", p.line.label(), j.NewsID, err)
	}
	// 原有在途稿仍按原规则比对旧值。新基准必须连编号一起匹配。
	if j.StagedFingerprint != "" && j.StagedFingerprint != contribNewsDraftFingerprint(d) &&
		j.StagedFingerprint != contribNewsFingerprint(d) {
		return fmt.Errorf("%w：%s后台这篇（%d）和上次写进去的不一样了，有人改过或发过，先去后台核对", errContribNeedsPerson, p.line.label(), j.NewsID)
	}
	if d.PublishStatus == foodtalks.PublishStatusPublished {
		return fmt.Errorf("%w：%s后台这篇（%d）已经公开了", errContribNeedsPerson, p.line.label(), j.NewsID)
	}
	return nil
}

// stepStage 写进隐藏草稿：一篇投稿只建一次，以后的版本更新同一篇。
func (p *contribPipeline) stepStage(job contribJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if job.flash() {
		// 客户快讯待审期间不写入 FoodTalks：快讯接口的修改没实测过，审稿图地址也不该进 FoodTalks 后台；点通过以后才建（publishFlash）。
		version := job.Version
		_, _, err := p.store.UpdateIf(job.ID, func(j contribJob) bool { return j.Stage == contribStageStaging && j.Version == version },
			func(j *contribJob) {
				j.Duplicate = nil
				j.Stage = contribStageAwaitingReview
				j.clearFailure()
			})
		return err
	}
	if err := job.checkFirstDraft(); err != nil {
		return err
	}
	if retry := job.DraftRetry; retry != nil {
		// 先消耗本实例的放行。即使撤销记录和后续记失败都没能落盘，也不能再次使用。
		if !p.draftRetries.CompareAndDelete(job.ID, contribDraftGrant{job.DraftID, *retry}) {
			return fmt.Errorf("%w：本次草稿核对已失效，请重新核对后台", errContribNeedsPerson)
		}
		// 接触站点前还要持久恢复保护。只有本次调用的局部副本可继续核号并更新。
		_, claimed, err := p.store.UpdateIf(job.ID, func(j contribJob) bool {
			return j.DraftID == job.DraftID && j.DraftRetry != nil && *j.DraftRetry == *retry && j.checkFirstDraft() == nil
		}, (*contribJob).consumeDraftRetry)
		if err != nil {
			return contribNeedsPerson{err}
		}
		if !claimed {
			return fmt.Errorf("%w：草稿核对记录已变，请重新核对后台", errContribNeedsPerson)
		}
	}
	site, err := p.site()
	if err != nil {
		return err
	}
	if job.NewsID == 0 && job.StagingIntentAt != "" {
		return fmt.Errorf("%w：上次建草稿没等到结果，不知道建没建成；去%s后台按标题「%s」找，确认没有再重跑", errContribNeedsPerson, p.line.label(), job.Content.Title)
	}
	news, err := p.buildNews(job, foodtalks.PublishStatusDraft, contribReviewURLs(job))
	if err != nil {
		return err
	}
	newsID := job.NewsID
	if newsID == 0 {
		if _, err := p.store.Update(job.ID, func(j *contribJob) { j.StagingIntentAt = p.now().UTC().Format(time.RFC3339) }); err != nil {
			return err
		}
		newsID, err = site.CreateNews(ctx, news)
		switch classifyFoodTalksWrite(err) {
		case foodTalksRejected: // 站上没动：撤回意图，凭证好了重来
			_, _ = p.store.Update(job.ID, func(j *contribJob) { j.StagingIntentAt = "" })
			return fmt.Errorf("建%s草稿：%w", p.line.label(), err)
		case foodTalksBusinessError: // 2026-12-15 用户选「都停下等人核对」：和文章那条线一样不自己重来
			return contribNeedsPerson{fmt.Errorf("建%s草稿：%w", p.line.label(), err)}
		case foodTalksUncertain:
			return fmt.Errorf("%w：建草稿结果不确定（%v）；去%s后台按标题「%s」找", errContribNeedsPerson, err, p.line.label(), job.Content.Title)
		}
		if _, err := p.store.Update(job.ID, func(j *contribJob) { j.NewsID = newsID }); err != nil {
			return err
		}
	} else {
		if err := p.checkUntouched(ctx, site, job); err != nil {
			return err
		}
		if err := site.UpdateNews(ctx, news); err != nil {
			return fmt.Errorf("更新%s草稿：%w", p.line.label(), err)
		}
	}
	d, err := readContribNews(ctx, site, newsID)
	if err != nil {
		return fmt.Errorf("读回%s草稿：%w", p.line.label(), err)
	}
	version := job.Version
	_, _, err = p.store.UpdateIf(job.ID, func(j contribJob) bool {
		return j.Stage == contribStageStaging && j.Version == version && j.NewsID == newsID
	}, func(j *contribJob) {
		j.Duplicate = nil
		j.PublishIntent = ""
		if job.DraftRetry != nil {
			j.StagingIntentAt = ""
		}
		j.StagedVersion = version
		j.StagedFingerprint = contribNewsDraftFingerprint(d)
		j.Stage = contribStageAwaitingReview
		j.clearFailure()
	})
	return err
}
