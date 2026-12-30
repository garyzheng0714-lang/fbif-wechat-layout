package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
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
	if r := j.DraftRetry; r != nil && j.checkDraftWrite() == nil {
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

func (j contribJob) matchesDraft(d foodtalks.NewsDetail) bool {
	return j.StagedFingerprint == contribNewsDraftFingerprint(d) || j.StagedFingerprint == contribNewsFingerprint(d)
}

// 历史任务可能把首次读回的外改稿存成了基准。必须用当时冻结的版本和审稿地址重建写入值。
func (j contribJob) frozenDraftBaseline() *contribDraftBaseline {
	if j.flash() || j.NewsID <= 0 || j.Version <= 0 || j.StagedVersion != j.Version || j.StagedFingerprint == "" ||
		j.DraftWriteID != "" || j.DraftRetry != nil || j.PublishIntent != "" {
		return nil
	}
	if j.FinalHash != "" && j.FinalHash != contribFinalHash(j) {
		return nil
	}
	news, err := j.newsBody(contribReviewURLs(j))
	if err != nil || news.Title == "" || strings.TrimSpace(news.Content) == "" {
		return nil
	}
	expected := foodtalks.NewsDetail{
		ID: j.NewsID, PublishStatus: foodtalks.PublishStatusDraft, Title: news.Title, Content: news.Content,
	}
	if !j.matchesDraft(expected) {
		return nil
	}
	return &contribDraftBaseline{Version: j.Version, NewsID: j.NewsID, Fingerprint: j.StagedFingerprint}
}

func (j contribJob) checkDraftBaseline() error {
	if j.StagedVersion == j.Version {
		if j.frozenDraftBaseline() != nil {
			return nil
		}
	} else if old := j.PreviousDraft; j.Stage == contribStageStaging && old != nil && j.StagedVersion > 0 &&
		j.StagedVersion < j.Version && old.Version == j.StagedVersion && old.NewsID == j.NewsID && old.Fingerprint == j.StagedFingerprint {
		// 换版只认收稿时留下的旧版依据，绝不拿新版正文推断上版写过什么。
		return nil
	}
	return fmt.Errorf("%w：草稿（%d）的基准与原投稿不符，或缺少对应版本的原稿。已停止写入，请人工核对后台草稿", errContribNeedsPerson, j.NewsID)
}

// 即使后台又改回了上一版，未确认的更新也不能自动重写。
// 旧任务可能只剩版本号，基准已被上次人工重跑清空，也须重新核对。
func (j contribJob) checkDraftWrite() error {
	if j.DraftWriteID != "" {
		return fmt.Errorf("%w：草稿（%d）上次写入未核实，请核对后台再重跑", errContribNeedsPerson, j.NewsID)
	}
	if r := j.DraftRetry; r != nil {
		if j.Stage == contribStageStaging && j.NewsID > 0 && r.NewsID == j.NewsID && r.Version == j.Version &&
			r.ReviewedAt != "" && j.StagingIntentAt == "" && r.StagedVersion == j.StagedVersion && j.StagedFingerprint == "" {
			return nil
		}
	} else if j.NewsID == 0 || j.StagedFingerprint != "" {
		return nil
	}
	return fmt.Errorf("%w：草稿（%d）缺少核对基准，请先核对后台再重跑", errContribNeedsPerson, j.NewsID)
}

func (j *contribJob) consumeDraftRetry() {
	if r := j.DraftRetry; r != nil {
		j.StagingIntentAt, j.DraftRetry = r.IntentAt, nil
	}
}

func (j contribJob) sameStagingDraft(job contribJob, newsID int64) bool {
	// 入队后任务文件可能再次写入。登记意图和收回执时都要确认旧版依据仍在。
	samePrevious := j.PreviousDraft == job.PreviousDraft ||
		(j.PreviousDraft != nil && job.PreviousDraft != nil && *j.PreviousDraft == *job.PreviousDraft)
	return samePrevious && j.Stage == contribStageStaging && j.DraftID == job.DraftID && j.Version == job.Version &&
		j.NewsID == newsID && j.StagedVersion == job.StagedVersion && j.StagedFingerprint == job.StagedFingerprint
}

func (j contribJob) ownsDraftWrite(job contribJob, newsID int64, writeID string) bool {
	return j.sameStagingDraft(job, newsID) && j.DraftRetry == nil && j.DraftWriteID == writeID
}

// beginDraftWrite 先把保护写回任务。人工核对须在接触站点前消耗，普通更新在核对旧稿后才登记。
func (p *contribPipeline) beginDraftWrite(job contribJob) (string, error) {
	retry := job.DraftRetry
	if retry != nil && !p.draftRetries.CompareAndDelete(job.ID, contribDraftGrant{job.DraftID, *retry}) {
		return "", fmt.Errorf("%w：本次草稿核对已失效，请重新核对后台", errContribNeedsPerson)
	}
	// 同一稿同一版可能在相同时刻再次核对，时间戳不足以区分迟到的回执。
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return "", fmt.Errorf("生成草稿写入编号：%w", err)
	}
	writeID := hex.EncodeToString(id[:])
	_, claimed, err := p.store.UpdateIf(job.ID, func(j contribJob) bool {
		if !j.sameStagingDraft(job, job.NewsID) || j.StagingIntentAt != job.StagingIntentAt || j.DraftWriteID != "" {
			return false
		}
		if retry == nil {
			return j.DraftRetry == nil
		}
		return j.DraftRetry != nil && *j.DraftRetry == *retry
	}, func(j *contribJob) {
		if j.NewsID == 0 {
			j.StagingIntentAt = p.now().UTC().Format(time.RFC3339)
		}
		j.consumeDraftRetry()
		j.DraftWriteID = writeID
	})
	if err != nil {
		if retry != nil {
			return "", contribNeedsPerson{err}
		}
		return "", err
	}
	if !claimed {
		return "", fmt.Errorf("%w：草稿核对记录已变，请重新核对后台", errContribNeedsPerson)
	}
	return writeID, nil
}

// checkUntouched 写之前读回来：还是上次写完的样子才往下写。
func (p *contribPipeline) checkUntouched(ctx context.Context, site contribSiteAPI, j contribJob) error {
	if err := j.checkDraftWrite(); err != nil {
		return err
	}
	d, err := readContribNews(ctx, site, j.NewsID)
	if err != nil {
		return fmt.Errorf("读回%s %d：%w", p.line.label(), j.NewsID, err)
	}
	// 原有在途稿仍按原规则比对旧值。新基准必须连编号一起匹配。
	if j.StagedFingerprint != "" && !j.matchesDraft(d) {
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
	if job.NewsID == 0 && job.StagingIntentAt != "" {
		return fmt.Errorf("%w：上次建草稿没等到结果，不知道建没建成；去%s后台按标题「%s」找，确认没有再重跑", errContribNeedsPerson, p.line.label(), job.Content.Title)
	}
	if err := job.checkDraftWrite(); err != nil {
		return err
	}
	if job.NewsID != 0 && job.DraftRetry == nil {
		if err := job.checkDraftBaseline(); err != nil {
			return err
		}
	}
	var writeID string
	if job.DraftRetry != nil {
		var err error
		writeID, err = p.beginDraftWrite(job)
		if err != nil {
			return err
		}
	}
	site, err := p.site()
	if err != nil {
		return err
	}
	news, err := p.buildNews(job, foodtalks.PublishStatusDraft, contribReviewURLs(job))
	if err != nil {
		return err
	}
	newsID := job.NewsID
	if newsID != 0 {
		if err := p.checkUntouched(ctx, site, job); err != nil {
			return err
		}
	}
	if job.DraftRetry == nil {
		writeID, err = p.beginDraftWrite(job)
		if err != nil {
			return err
		}
	}
	if newsID == 0 {
		creating := func(j contribJob) bool { return j.ownsDraftWrite(job, 0, writeID) }
		newsID, err = site.CreateNews(ctx, news)
		switch classifyFoodTalksWrite(err) {
		case foodTalksRejected: // 站上没动：撤回意图，凭证好了重来
			_, _, _ = p.store.UpdateIf(job.ID, creating, func(j *contribJob) { j.StagingIntentAt, j.DraftWriteID = "", "" })
			return fmt.Errorf("建%s草稿：%w", p.line.label(), err)
		case foodTalksBusinessError: // 2026-12-15 用户选「都停下等人核对」：和文章那条线一样不自己重来
			return contribNeedsPerson{fmt.Errorf("建%s草稿：%w", p.line.label(), err)}
		case foodTalksUncertain:
			return fmt.Errorf("%w：建草稿结果不确定（%v）；去%s后台按标题「%s」找", errContribNeedsPerson, err, p.line.label(), job.Content.Title)
		}
		_, bound, err := p.store.UpdateIf(job.ID, creating, func(j *contribJob) { j.NewsID = newsID })
		if err != nil {
			return err
		}
		if !bound {
			return fmt.Errorf("%w：建稿记录已变，请核对后台新建的草稿（%d）", errContribNeedsPerson, newsID)
		}
	} else if err := site.UpdateNews(ctx, news); err != nil {
		return fmt.Errorf("更新%s草稿：%w", p.line.label(), err)
	}
	d, err := readContribNews(ctx, site, newsID)
	if err != nil {
		return fmt.Errorf("读回%s草稿：%w", p.line.label(), err)
	}
	// 媒体地址和目录都已在 buildNews 里处理。只接受本次实际提交的草稿。
	if d.PublishStatus != foodtalks.PublishStatusDraft || d.Title != news.Title || d.Content != news.Content {
		return fmt.Errorf("%w：草稿（%d）读回的状态、标题或正文与本次写入不符，请核对后台", errContribNeedsPerson, newsID)
	}
	_, saved, err := p.store.UpdateIf(job.ID, func(j contribJob) bool {
		return j.ownsDraftWrite(job, newsID, writeID)
	}, func(j *contribJob) {
		j.Duplicate = nil
		j.PublishIntent = ""
		j.StagingIntentAt, j.DraftWriteID = "", ""
		j.PreviousDraft = nil
		j.StagedVersion = job.Version
		j.StagedFingerprint = contribNewsDraftFingerprint(d)
		j.Stage = contribStageAwaitingReview
		j.clearFailure()
	})
	if err == nil && !saved {
		return fmt.Errorf("%w：草稿（%d）写入记录已变，请核对后台", errContribNeedsPerson, newsID)
	}
	return err
}
