package main

// flash_jobs.go — 快讯任务库：一篇资讯订阅文章（article_id）一条，永久去重。和文章任务分开存（flash-jobs.json，
// 在文章任务库旁边），读写同一个任务库（internal/jobline）。
// 状态推给资讯订阅走同一个发送器，事件类型 publish.flash.status（docs/publish-status-callback.md）。

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"path/filepath"
	"time"

	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/jobline"
	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	flashStageOffline        = "offline"
	flashStageUnpublishing   = "unpublishing"
	flashStageQueued         = "queued"          // 收下了，等取原文
	flashStageWriting        = "writing"         // 取原文、照规范写
	flashStageChecking       = "checking"        // 对原文、查风险、查不推荐说法
	flashStageAwaitingReview = "awaiting_review" // 等人在卡片上点
	flashStagePublishing     = "publishing"      // 人点了通过，正在发到 FoodTalks
	flashStagePublished      = "published"       // FoodTalks 上看得见了
	flashStageRejected       = "rejected"        // 人点不发或系统清理旧卡
	flashStageSkipped        = "skipped"         // 按规矩不写：资讯订阅判了不该写、网站已经发过同一件事、原文不够写
	flashStageFailed         = "failed"          // 重试到头还没成，等人看

	flashStatusCallbackEventType = "publish.flash.status"
)

// flashDraft 一版快讯，字段照规范「三、标准交付格式」：标题、正文 2–3 段、来源、编辑核实提示（有才写）。
type flashDraft struct {
	Title  string           `json:"title"`
	Body   []string         `json:"body"`
	Source flashDraftSource `json:"source"`
	Hints  []string         `json:"hints,omitempty"`
}

type flashDraftSource struct {
	Name        string `json:"name"`
	Title       string `json:"title"`
	URL         string `json:"url"`
	PublishedAt string `json:"published_at"`
}

// flashChecks 对某一版（Version）查出的问题。
type flashChecks struct {
	Version     int                  `json:"version"`
	Risk        riskcheck.Assessment `json:"risk"`
	Unsupported []string             `json:"unsupported,omitempty"` // 原文里找不到依据的说法
	Avoid       []string             `json:"avoid,omitempty"`       // 规范表格里不推荐的说法
	CheckedAt   string               `json:"checked_at"`
}

type flashJob struct {
	opsRecord
	FlashForced       bool   `json:"flash_forced,omitempty"`
	ReviewEnteredAt   string `json:"review_entered_at,omitempty"`
	UnpublishedAt     string `json:"unpublished_at,omitempty"`
	UnpublishActor    string `json:"unpublish_actor,omitempty"`
	UnpublishIntentAt string `json:"unpublish_intent_at,omitempty"`
	RetryStartedAt    string `json:"retry_started_at,omitempty"`
	FoodTalksSite     string `json:"foodtalks_site,omitempty"` // test 或 production；历史空值只代表测试站
	ID                int64  `json:"id"`
	ArticleID         string `json:"article_id"`
	SourceURL         string `json:"source_url,omitempty"` // 资讯订阅交来时带的链接，只记着
	EventID           string `json:"event_id,omitempty"`
	CreatedAt         string `json:"created_at"`
	UpdatedAt         string `json:"updated_at"`

	Stage       string `json:"stage"`
	FailedStage string `json:"failed_stage,omitempty"`
	Error       string `json:"error,omitempty"`
	Failures    int    `json:"failures,omitempty"`     // 这一阶段连着失败几次
	RetryAt     string `json:"retry_at,omitempty"`     // 下次自己再试的时间
	SkipReason  string `json:"skip_reason,omitempty"`  // 为什么不写
	DuplicateOf string `json:"duplicate_of,omitempty"` // 网站上已有的同一件事（标题或链接）

	Source       *flashSourceDoc `json:"source,omitempty"`        // 取到的原文
	Earliest     *flashSourceDoc `json:"earliest,omitempty"`      // 同一件事更早的别家报道（取得到才有）
	SpecRevision int64           `json:"spec_revision,omitempty"` // 照第几版规范写的
	SpecNote     string          `json:"spec_note,omitempty"`     // 没用上最新版规范的原因

	Version  int         `json:"version,omitempty"` // 稿子第几版：AI 写的是 1，人每改一次加一
	Draft    *flashDraft `json:"draft,omitempty"`
	EditedBy string      `json:"edited_by,omitempty"`
	// PublishAfterCheck 点了改好并发布的人：这一版查完没有挡发布的风险就直接发，有就回到待审核。
	PublishAfterCheck string       `json:"publish_after_check,omitempty"`
	Checks            *flashChecks `json:"checks,omitempty"`
	Usage             aiTokenUsage `json:"usage"` // 这一篇一共用掉的 token

	CardMessageID string `json:"card_message_id,omitempty"`
	CardChatID    string `json:"card_chat_id,omitempty"` // 卡发在哪个群；中台换了审核群，没审完的就往新群重发一张
	CardHash      string `json:"card_hash,omitempty"`    // 群里那张卡现在长什么样；上线后卡片样子变了，没审完的原位换新
	// 系统清理没有按钮回调可以捎回新卡，随不发决定记下待更新，重启补改原卡。
	CardUpdateState    string `json:"card_update_state,omitempty"`
	CardUpdateAttempts int    `json:"card_update_attempts,omitempty"`
	ReviewedBy         string `json:"reviewed_by,omitempty"`
	ReviewedAt         string `json:"reviewed_at,omitempty"`

	// 发布：先记 PublishIntentAt 再调 FoodTalks；断在中间下次先按标题找，找到就认，不建第二条。
	PublishIntentAt string `json:"publish_intent_at,omitempty"`
	PublishAttempts int    `json:"publish_attempts,omitempty"` // 调过几次新建（调之前先记）
	FlashID         int64  `json:"foodtalks_flash_id,omitempty"`
	FlashURL        string `json:"flash_url,omitempty"`
	PublishedAt     string `json:"published_at,omitempty"`

	StatusCallback statuscallback.Record `json:"status_callback,omitempty"`
}

func (j *flashJob) clearFailure() {
	j.Failures, j.Error, j.FailedStage, j.RetryAt = 0, "", "", ""
}

func (j flashJob) terminal() bool {
	switch j.Stage {
	case flashStagePublished, flashStageRejected, flashStageSkipped, flashStageOffline:
		return true
	}
	return false
}

// flashJobSummary 推给资讯订阅、接口回的那一份。
type flashJobSummary struct {
	*OpsSummary
	UnpublishedAt string `json:"unpublished_at,omitempty"`
	FoodTalksSite string `json:"foodtalks_site"`
	EditedBy      string `json:"edited_by,omitempty"`
	ReviewedAt    string `json:"reviewed_at,omitempty"`
	ID            int64  `json:"id"`
	ArticleID     string `json:"article_id"`
	SourceURL     string `json:"source_url,omitempty"`
	Stage         string `json:"stage"`
	FailedStage   string `json:"failed_stage,omitempty"`
	Error         string `json:"error,omitempty"`
	SkipReason    string `json:"skip_reason,omitempty"`
	DuplicateOf   string `json:"duplicate_of,omitempty"`
	Title         string `json:"title,omitempty"`
	FlashID       int64  `json:"foodtalks_flash_id,omitempty"`
	FlashURL      string `json:"flash_url,omitempty"`
	PublishedAt   string `json:"published_at,omitempty"`
	ReviewedBy    string `json:"reviewed_by,omitempty"`
	CreatedAt     string `json:"created_at"`
	UpdatedAt     string `json:"updated_at"`
}

func newFlashJobSummary(j flashJob) flashJobSummary {
	s := flashJobSummary{OpsSummary: j.summary(), UnpublishedAt: j.UnpublishedAt, FoodTalksSite: j.target(), EditedBy: j.EditedBy, ReviewedAt: j.ReviewedAt, ID: j.ID, ArticleID: j.ArticleID, SourceURL: j.SourceURL, Stage: j.Stage, FailedStage: j.FailedStage,
		Error: j.Error, SkipReason: j.SkipReason, DuplicateOf: j.DuplicateOf, FlashID: j.FlashID, FlashURL: j.FlashURL,
		PublishedAt: j.PublishedAt, ReviewedBy: j.ReviewedBy, CreatedAt: j.CreatedAt, UpdatedAt: j.UpdatedAt}
	if j.Draft != nil {
		s.Title = j.Draft.Title
	}
	return s
}

func stampFlashStatusCallback(j *flashJob) bool {
	if j.StatusCallback.URL == "" {
		return false
	}
	summary := newFlashJobSummary(*j)
	fpSource := summary
	fpSource.UpdatedAt = ""
	b, _ := json.Marshal(fpSource)
	sum := sha256.Sum256(b)
	return statuscallback.Stamp(&j.StatusCallback, summary, hex.EncodeToString(sum[:16]), j.UpdatedAt)
}

type flashJobDocument = jobline.Doc[flashJob]

type flashJobStore struct {
	jobline.Store[flashJob]
}

func newFlashJobStore(path string) *flashJobStore {
	s := &flashJobStore{}
	s.Setup(path, jobline.Spec[flashJob]{
		What: "快讯任务", Tmp: ".flash-jobs-*.json",
		ReadOnly: flashJob.retiredOps,
		ID:       func(j flashJob) int64 { return j.ID },
		Callback: func(j *flashJob) *statuscallback.Record { return &j.StatusCallback },
		Stamp:    stampFlashStatusCallback,
		Changed:  flashJobChanged,
	})
	s.Callbacks = newStatusCallbackSender(flashStatusCallbackEventType, "layout-flash")
	s.Callbacks.Ledger = s
	return s
}

// flashJobChanged 每次改完、写盘前：下线的记一笔运营账（24 小时两篇自动稿被下线就暂停），进待审核记时刻，盖更新时间。
func flashJobChanged(jobs []flashJob, j *flashJob, was flashJob, now time.Time) {
	if j.Stage == flashStageOffline && was.Stage != j.Stage {
		flashSafety(jobs, now).stopIfNeeded(&j.opsRecord, now)
	}
	stamp := now.UTC().Format(time.RFC3339)
	if j.Stage == flashStageAwaitingReview && j.ReviewEnteredAt == "" {
		j.ReviewEnteredAt = stamp
	}
	if j.Group != nil && j.Stage != was.Stage && j.ReviewedBy != publishStaleCleanupActor {
		j.CardUpdateState, j.CardUpdateAttempts = "", 0
		if j.Stage == flashStageAwaitingReview || j.Stage == flashStageFailed || j.terminal() {
			// 通过机审之后才绑定选项卡。它不是一张已经进入人工审核的卡。
			if j.CardMessageID == "" {
				j.CardChatID = j.Group.ReviewChat()
				if !j.otherGroup() {
					j.CardMessageID = j.Group.ChoiceCard
				}
			}
			j.CardUpdateState = publishNotificationStatePending
		}
	}
	j.UpdatedAt = stamp
}

// flashJobsPath 在文章任务库旁边。
func flashJobsPath(publishJobsPath string) string {
	if v := flashJobsPathSetting(); v != "" {
		return v
	}
	return filepath.Join(filepath.Dir(publishJobsPath), "flash-jobs.json")
}

func (s *flashJobStore) stamp() string { return s.Now().UTC().Format(time.RFC3339) }

// create 按 article_id 去重：有就原样返回（existing=true），没有就建一条排队。
func (s *flashJobStore) create(articleID, sourceURL, callbackURL string) (flashJob, bool, error) {
	return s.createWithGroup(articleID, sourceURL, callbackURL, nil)
}

func (s *flashJobStore) createWithGroup(articleID, sourceURL, callbackURL string, group *groupintake.Origin) (flashJob, bool, error) {
	s.Mu.Lock()
	doc, err := s.ReadLocked()
	if err != nil {
		s.Mu.Unlock()
		return flashJob{}, false, err
	}
	at, existing := -1, false
	key, _ := normalizeSiteSourceKey(sourceURL)
	var samePage *flashJob
	for i := range doc.Jobs {
		j := &doc.Jobs[i]
		if j.retiredOps() {
			continue
		}
		if j.ArticleID == articleID {
			at, existing = i, true
			break
		}
		// 临时收录后同一篇可能又随订阅进库。不同编号不共用回调，更不能借群指令批准旧任务。
		if key != "" && (group != nil || j.Group != nil) && samePage == nil {
			other, _ := normalizeSiteSourceKey(j.SourceURL)
			if other == key || j.Group != nil && siteSourceID(j.Group.URL) == key ||
				group != nil && other != "" && siteSourceID(group.URL) == other {
				samePage = j
			}
		}
	}
	if !existing && samePage != nil && group != nil {
		s.Mu.Unlock()
		return *samePage, true, nil
	}
	if existing {
		// 后来交的带了回调地址：登记上并马上推一次当前状态。规矩同文章任务（registerStatusCallback）：
		// 同一个地址重复登记不动，除非上次已放弃或对方回过 410；版本号接着往上加，不清零。
		cb := doc.Jobs[at].StatusCallback
		if callbackURL == "" || (cb.URL == callbackURL && cb.State == "") {
			s.Mu.Unlock()
			return doc.Jobs[at], true, nil
		}
		cb.URL, cb.State, cb.StateAt, cb.Error, cb.Fingerprint = callbackURL, "", "", "", ""
		doc.Jobs[at].StatusCallback = cb
		doc.Jobs[at].UpdatedAt = s.stamp()
	} else {
		now := s.stamp()
		job := flashJob{FoodTalksSite: foodTalksMain.name, ID: doc.NextID, ArticleID: articleID, SourceURL: sourceURL, Stage: flashStageQueued, CreatedAt: now, UpdatedAt: now}
		job.Group = group
		job.AutoIntake = group == nil && flashOpsLine.policy().enabled
		job.StatusCallback.URL = callbackURL
		if samePage != nil {
			// 群内临时稿先到，后来入公共池的资讯仍用自己的编号和回执地址，只登记查重结果。
			job.Stage, job.SkipReason, job.AutoIntake = flashStageSkipped, "这篇原文已通过飞书交稿，不重复发布。", false
			job.machineReview = machineReview{reviewBlock, job.SkipReason}
			if samePage.Stage == flashStagePublished {
				job.DuplicateOf = samePage.FlashURL
			}
		}
		doc.NextID++
		doc.Jobs = append(doc.Jobs, job)
		at = len(doc.Jobs) - 1
	}
	job, queued, err := s.CommitLocked(doc, at)
	s.Mu.Unlock()
	if err != nil {
		return flashJob{}, false, err
	}
	s.Push(job, queued)
	return job, existing, nil
}
