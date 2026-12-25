package main

// publish_jobs.go — 发布流水线任务的 JSON 文件存储（施工图 S1，WORKLOG-publish-pipeline-
// in-layout-2026-07-10.md）。贴仓库既有范式（rulePresetStore）：进程内 sync.Mutex 串行化
// 全部读写 + 临时文件原子替换写，零新依赖；进程重启后 failed / awaiting_review 任务不丢。

import (
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/jobline"
	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
)

// 状态机阶段全集（施工图 S2 + M5 的 enriching）：
//
//	created → fetching → rendering → mirroring → enriching → assessing → staging → awaiting_review
//	        → [review approve] → publicizing → publicizing_updating → published
//	                                      └→ publicize_reconciliation_required
//	        → [published] → unpublishing → unpublishing_updating → offline
//	                                      └→ unpublish_reconciliation_required
//	        → [offline] → republishing → republishing_updating → published
//	                                      └→ republish_reconciliation_required
//	        → [review reject]  → rejected（终态；FoodTalks 侧留草稿不动）
//	任一步失败 → failed（failed_stage 记录续跑起点，retry 端点续跑）
const (
	publishStageCreated   = "created"
	publishStageFetching  = "fetching"
	publishStageRendering = "rendering"
	publishStageMirroring = "mirroring"
	publishStageEnriching = "enriching" // M5：AI 预填发布参数（只产元数据，绝不改 content_html）
	publishStageAssessing = "assessing" // 发布红线风险检查（只产结构化提示，绝不改正文）
	// assessing_review 只用于历史 awaiting_review / 人工绑定已有草稿的补检；
	// 完成后直接回 awaiting_review，不再 PUT 草稿，避免丢审核态。
	publishStageAssessingReview = "assessing_review"
	publishStageStaging         = "staging"
	// staging_creating 表示 CreateNews 调用意图已持久化、但 foodtalks_news_id 尚未可靠落盘。
	// 该阶段绝不能自动重放 POST；重启后转 reconciliation_required 等人工核对。
	publishStageStagingCreating                 = "staging_creating"
	publishStageReconciliationRequired          = "reconciliation_required"
	publishStageAwaitingReview                  = "awaiting_review"
	publishStagePublicizing                     = "publicizing" // approve 已持久化，尚未发出外部 PUT
	publishStagePublicizingUpdating             = "publicizing_updating"
	publishStagePublicizeReconciliationRequired = "publicize_reconciliation_required"
	publishStagePublished                       = "published"
	publishStageUnpublishing                    = "unpublishing" // 人工下线已接受，尚未发出外部 PUT
	publishStageUnpublishingUpdating            = "unpublishing_updating"
	publishStageUnpublishReconciliationRequired = "unpublish_reconciliation_required"
	publishStageOffline                         = "offline"
	publishStageRepublishing                    = "republishing" // 人工重新发布已接受，尚未发出外部 PUT
	publishStageRepublishingUpdating            = "republishing_updating"
	publishStageRepublishReconciliationRequired = "republish_reconciliation_required"
	publishStageRejected                        = "rejected"
	publishStageSupersededDuplicate             = "superseded_duplicate"
	publishStageFailed                          = "failed"
	// abandoned 是失败单的结案终态：原文已失效、或测试站旧锚点不再处理。
	// 仍占 source_key，避免同一链接再建一文；不计入 failed_jobs_recent。
	publishStageAbandoned = "abandoned"
)

// publishJob 一条「公众号 → FoodTalks 网站」发布任务（字段清单来自施工图 S1）。
type publishJob struct {
	opsRecord
	ReprintReviewReason string     `json:"reprint_review_reason,omitempty"`
	ReprintPolicyBlock  string     `json:"reprint_policy_block,omitempty"`
	EarlyPolicyNote     string     `json:"early_policy_note,omitempty"`
	EarlyPolicyState    string     `json:"early_policy_state,omitempty"`
	ReprintEvent        string     `json:"reprint_event,omitempty"`
	ReprintFollowup     bool       `json:"reprint_followup,omitempty"`
	CrossDuplicate      *siteMatch `json:"cross_duplicate,omitempty"`
	ID                  int64      `json:"id"`
	SourceKey           string     `json:"source_key"`                    // 归一化幂等键（normalizeSiteSourceKey）
	SourceAliases       []string   `json:"source_aliases,omitempty"`      // 抓取后解出的同文规范身份（短链↔长链去重）
	SourceURL           string     `json:"source_url"`                    // 用户提交的原始公众号文章链接
	OriginalSourceURL   string     `json:"original_source_url,omitempty"` // 公众号「阅读原文」指向的原文地址（转载稿声明链接优先用它）
	// OriginalSourceTitle 抓回原文核验过正文后记下的原文真标题，转载声明《》里用；
	// OriginalSourceTitleURL 是它所属的原文链接，与 OriginalSourceURL 对不上就作废（见 publishOriginalTitleForRender）。
	OriginalSourceTitle    string `json:"original_source_title,omitempty"`
	OriginalSourceTitleURL string `json:"original_source_title_url,omitempty"`
	// SourceCoverURL / SourceDigest 公众号原封面（转存前原址）与摘要。网站封面、摘要与
	// 公众号保持一致（2026-10-07 用户裁定）；AI 只在缺值时兜底。
	SourceCoverURL string `json:"source_cover_url,omitempty"`
	SourceDigest   string `json:"source_digest,omitempty"`
	// SourceDeclaredOriginal 公众号上标了「原创」（页面 _copyright_stat 是 1），抓原文时记下；算不算 FBIF 原创的凭据之一（publishArticleProvenance）。
	SourceDeclaredOriginal bool `json:"source_declared_original,omitempty"`
	// 自动转载只有在 AI 明确回答过这一版的出处时，才能把空出处当作没有另署来源。
	ReprintSourceChecked bool `json:"reprint_source_checked,omitempty"`
	// SourceRepostedFrom 用公众号「转载」功能转来的（页面开头「以下文章来源于X」），X 是原号名；转载出处以它为准（publishArticleProvenance）。
	SourceRepostedFrom string `json:"source_reposted_from,omitempty"`
	Stage              string `json:"stage"`
	FailedStage        string `json:"failed_stage,omitempty"` // stage=failed 时的续跑起点
	Error              string `json:"error,omitempty"`
	Title              string `json:"title,omitempty"`
	SourceName         string `json:"source_name,omitempty"`  // 公众号名（fetching 阶段解析）
	RulePackID         string `json:"rule_pack_id,omitempty"` // 网站排版规则包 ID；空值兼容旧任务，按 ft-default 处理
	Classification     string `json:"classification,omitempty"`
	Classifier         string `json:"classifier_version,omitempty"`
	SupersededByJobID  int64  `json:"superseded_by_job_id,omitempty"`
	BlocksJSON         string `json:"blocks_json,omitempty"` // 中立 Block[] 序列化（先落库再推进，链接过期不回源）
	ContentHTML        string `json:"content_html,omitempty"`
	RulePresetID       string `json:"rule_preset_id,omitempty"`
	RuleRevision       int    `json:"rule_revision,omitempty"`
	RuleConfigHash     string `json:"rule_config_hash,omitempty"`
	RuleSnapshotJSON   string `json:"rule_snapshot_json,omitempty"` // 历史兼容字段；最新规则模式不再写入
	RendererBuildSHA   string `json:"renderer_build_sha,omitempty"`
	RenderOutputHash   string `json:"render_output_hash,omitempty"`
	LayoutNotice       string `json:"layout_notice,omitempty"`
	CoverURL           string `json:"cover_url,omitempty"`
	ImageMap           string `json:"image_map,omitempty"` // {原图url: OSS url}，转存幂等锚点
	// StageRetries 当前这一步（搬图、排版或发布前查重）已排了几次重试。
	StageRetries int `json:"stage_retries,omitempty"`
	// 查重只等下一次到点，服务重启也能认回；不靠失败文案推断是否发过。
	CheckRetryAt string `json:"check_retry_at,omitempty"`
	// 最新一次草稿进站写入的正文（含站内链接和目录），恢复前据此识别后台手改。
	DraftContentHash string `json:"draft_content_hash,omitempty"`
	// 空数组代表已核实没有候选，旧稿缺字段才按标签回查。
	CompanyOptions []siteCompanyOption `json:"company_options,omitzero"`
	// 自动转载发卡时定稿。来源编号与 FoodTalks 图床转存映射在审核后获取，不改 ReprintNews、不参与正文版本。
	ReprintNews      *foodtalks.News   `json:"reprint_news,omitempty"`
	ReprintSourceID  int64             `json:"reprint_source_id,omitempty"`
	ReprintSiteMedia map[string]string `json:"reprint_site_media,omitempty"`
	// 首次确认发布才有的进站时间，不改动已签名的 ReprintNews。旧已发稿仍沿用原值。
	ReprintSitePublishTime string `json:"reprint_site_publish_time,omitempty"`
	// WaitingFoodTalksCredential 这次落 failed 是 FoodTalks 不认凭证（请求没进到业务，站上没动）：
	// 凭证好了（重启或鉴权结论翻回有效）自己接着做，不等人点重试（publish_foodtalks_credential_wait.go）。
	WaitingFoodTalksCredential bool `json:"waiting_foodtalks_credential,omitempty"`
	// 内容版本：每换一次正文 ContentVersion 加一，审核只认冻结的那一版。ContentSource 现在只写
	// web_fetch；旧任务可能留着已下线的 official_api/supplier。
	ContentSource        string `json:"content_source,omitempty"`
	ContentHash          string `json:"content_hash,omitempty"`
	ContentVersion       int64  `json:"content_version,omitempty"`
	ContentFrozenVersion int64  `json:"content_frozen_version,omitempty"`
	ContentFrozenAt      string `json:"content_frozen_at,omitempty"`
	// SiteContentHash 是最近一次由流水线成功 PUT 的站点正文指纹。
	// 已发布稿回源更新前用它识别 CMS 人工改稿，命中时拒绝覆盖。
	SiteContentHash     string `json:"site_content_hash,omitempty"`
	ContentConflict     bool   `json:"content_conflict,omitempty"`
	ContentConflictNote string `json:"content_conflict_note,omitempty"`
	FoodTalksNewsID     int64  `json:"foodtalks_news_id,omitempty"`
	// 草稿建在哪个 FoodTalks 环境（test/production，口径同 foodTalksURLTarget）。
	// 环境守卫据此拒绝拿着 A 环境的资讯 id 去 B 环境读写（见 publish_target_guard.go）。
	StagingTarget string `json:"staging_target,omitempty"`
	// FoodTalksSite 这篇发到哪个 FoodTalks：空=正式站，test=测试站（含只读的历史转载）。
	// 建单时定下、永不改；读写 FoodTalks 一律经 p.siteAPI(job)（foodtalks_site.go）。
	FoodTalksSite string `json:"foodtalks_site,omitempty"`
	// Flow 机器入口带来的流程：空=普通稿，auto_reprint=资讯订阅的自动转载（publish_reprint.go）。建单时定下。
	Flow        string `json:"flow,omitempty"`
	ArticleURL  string `json:"article_url,omitempty"`
	PublishedAt string `json:"published_at,omitempty"`
	// 内嵌的几组字段各在自己的功能文件里定义，JSON 照旧平铺、键序不变（TestPublishJobEveryFieldOnDisk 守着），别挪位置。
	publishJobPublication
	publishJobExternalLanes
	// 风险检查里确定无疑的错误：复核后在审核卡话题里 @ 校对负责人（publish_proofread.go），不挡同步。
	ProofreadReminder publishProofreadReminder `json:"proofread_reminder,omitzero"`
	publishJobExternalOutbox
	publishJobSourceResync
	publishJobTrailerRepair
	publishJobIntents
	// M5 AI 预填发布参数（enriching 阶段落库；AI 失败时是规则兜底值，任务照常推进）。
	// 口径见 docs/editorial-norms-foodtalks.md（M7 从编辑部历史文章倒推）。
	Summary   string           `json:"summary,omitempty"`    // 摘要（一句话钩子 10~40 字；兜底=正文纯文本前 40 字）
	Tags      []string         `json:"tags,omitempty"`       // 标签（1~3 个，词表优先；兜底为空）
	Author    string           `json:"author,omitempty"`     // 正文识别的作者署名（宁空勿造；不回落 source_name）
	AISource  string           `json:"ai_source,omitempty"`  // 正文声明的原始出处（自家号转发他人文章时命中；决定 sourceType/sourceName）
	AINotes   string           `json:"ai_notes,omitempty"`   // AI 优化说明（人话 2-4 句；兜底="AI 预填未执行（原因）"）
	RiskLevel string           `json:"risk_level,omitempty"` // pass / warning / block；block 禁止 approve
	RiskItems []riskcheck.Item `json:"risk_items,omitempty"` // 五类红线的证据与原因（含 certainty 分层）
	// RiskHeadline 审核卡首屏那句话（≤100 字）。旧任务为空时由
	// riskcheck.HeadlineOrFallback 现场合成，不需要数据迁移。
	RiskHeadline string `json:"risk_headline,omitempty"`
	RiskNotes    string `json:"risk_notes,omitempty"`
	RiskRaw      string `json:"risk_raw,omitempty"` // 模型解析失败时留痕，最多 2000 字
	publishJobNotification
	publishJobReview
	// SiteDuplicateNewsID 同题防重标记：CMS 上与本任务同题且已发布的另一篇资讯 id
	//（多为运营手工发布），发卡/刷卡时 best effort 更新，卡片据此标红提醒。
	SiteDuplicateNewsID int64 `json:"site_duplicate_news_id,omitempty"`
	publishJobReviewCard
	// AutoPublishEligible 本次进入待审核是否为该稿第一次进审核（从未发过审核卡、从未被审核）。
	// 自动发布只作用于新同步稿（红线 26）；老稿回源重排/重新暂存再进审核一律 false。
	AutoPublishEligible bool `json:"auto_publish_eligible,omitempty"`
	// ReviewEnteredAt 第一次进待审核的时间，存储层写盘时盖章、之后不改（updateIfLocked），哪条路进的都算。
	// 卡片发没发出去都算进过审核，之后重排、重新暂存再进审核都不是新稿，不自动公开。
	ReviewEnteredAt string `json:"review_entered_at,omitempty"`
	publishJobReviewCardCover
	// HomeBanner 这篇当 FoodTalks 官网首页轮播图的记录（只有 FBIF食品饮料创新的头条有，publish_home_banner.go）。
	HomeBanner publishHomeBanner `json:"home_banner,omitzero"`
	// StatusCallback 资讯订阅登记的回调：状态（sync-status 那份摘要）每变一次推一次（publish_status_callback.go）。
	StatusCallback statuscallback.Record `json:"status_callback,omitzero"`
	publishJobEditInfo
	// ManualPublishCallback 人工贴链接直发公开到正式站后推给资讯订阅的回执（publish_manual_callback.go）。
	ManualPublishCallback statuscallback.Record `json:"manual_publish_callback,omitzero"`
	// SelectionBasis 资讯订阅投递自动转载时随 site-sync 附带的选稿理由（≤140 字），用于在飞书通知卡直出。
	SelectionBasis string `json:"selection_basis,omitempty"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

// publishEditSummary 编辑器改稿后的轻量化统计（不含正文 HTML），随 publish.job.status 增量回传给资讯订阅。
type publishEditSummary struct {
	ProofreadApplied int `json:"proofread_applied,omitempty"`
	BlocksRemoved    int `json:"blocks_removed,omitempty"`
	CharsDelta       int `json:"chars_delta,omitempty"`
}

func (s *publishEditSummary) isZero() bool {
	return s == nil || (s.ProofreadApplied == 0 && s.BlocksRemoved == 0 && s.CharsDelta == 0)
}

// reprintEditBaseline 自动转载待审定稿时的基线，用来对比编辑修改了哪些字段与增减字数。
type reprintEditBaseline struct {
	Title       string   `json:"title,omitempty"`
	Summary     string   `json:"summary,omitempty"`
	CoverURL    string   `json:"cover_url,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	CategoryKey string   `json:"category_key,omitempty"`
	SourceName  string   `json:"source_name,omitempty"`
	SourceType  int      `json:"source_type,omitempty"`
	BodyText    string   `json:"body_text,omitempty"`
	FormatHash  string   `json:"format_hash,omitempty"`
	CompanyIDs  []int64  `json:"company_ids,omitempty"`
	BodyMedia   []string `json:"body_media,omitempty"`
	FooterHash  string   `json:"footer_hash,omitempty"`
}

// publishJobEditInfo 编辑器改稿记录（内嵌于 publishJob，JSON 平铺）。
type publishJobEditInfo struct {
	EditedBy        string               `json:"edited_by,omitempty"`
	EditedByName    string               `json:"edited_by_name,omitempty"`
	EditFields      []string             `json:"edit_fields,omitempty"`
	EditSummary     *publishEditSummary  `json:"edit_summary,omitempty"`
	ReprintBaseline *reprintEditBaseline `json:"reprint_baseline,omitempty"`
}

// risk 存在这一单上的风险结论（审核卡首屏、纯文本降级都按它）。
func (j publishJob) risk() riskcheck.Assessment {
	return riskcheck.Assessment{Level: j.RiskLevel, Headline: j.RiskHeadline, Items: j.RiskItems, Notes: j.RiskNotes, Raw: j.RiskRaw}
}

// terminal 终态判定：published / rejected / abandoned 之后任务盖棺；failed 不算终态（可 retry 续跑），
// 因此同 source_key 再提交会幂等返回 failed 任务而不是建新单。
func (j publishJob) terminal() bool { return publishStageClassOf(j.Stage) == publishStageClassDone }

type publishJobDocument = jobline.Doc[publishJob]

type publishJobStore struct {
	jobline.Store[publishJob]
	reviewReady chan struct{} // 正式站转载新进待审或恢复可审核时，通知后台重新计算最近到期时间。
}

// publishJobsPath 存储路径：env PUBLISH_JOBS_PATH 优先；否则跟随规则存储所在目录
// （与 rule-presets.json 同目录规则）；再否则默认 data/publish-jobs.json。
func publishJobsPath(rulesPath string) string {
	if v := publishJobsPathSetting(); v != "" {
		return v
	}
	if strings.TrimSpace(rulesPath) != "" {
		return filepath.Join(filepath.Dir(rulesPath), "publish-jobs.json")
	}
	return filepath.Join(defaultDataDir, "publish-jobs.json")
}

func newPublishJobStore(path string) *publishJobStore {
	if strings.TrimSpace(path) == "" {
		path = filepath.Join(defaultDataDir, "publish-jobs.json")
	}
	s := &publishJobStore{reviewReady: make(chan struct{}, 1)}
	s.Setup(path, jobline.Spec[publishJob]{
		IndexJobs: true,
		What:      "发布任务", Tmp: ".publish-jobs-*.json",
		ReadOnly: publishJob.retiredOps,
		ID:       func(j publishJob) int64 { return j.ID },
		Callback: func(j *publishJob) *statuscallback.Record { return &j.StatusCallback },
		Stamp:    stampPublishStatusCallback,
		Changed:  s.publishJobChanged,
		Migrate:  migratePublishJob,
	})
	return s
}

// publishJobChanged 每次改任务、写盘前：各功能记自己的账，再盖更新时间和进待审核的时刻。
func (s *publishJobStore) publishJobChanged(jobs []publishJob, j *publishJob, was publishJob, now time.Time) {
	clearPublicizeRetries(j, was)
	j.flow().recordOps(jobs, j, was)
	stamp := now.UTC().Format(time.RFC3339)
	j.UpdatedAt = stamp
	if j.Stage == publishStageAwaitingReview && j.ReviewEnteredAt == "" {
		j.ReviewEnteredAt = stamp
		if was.Stage == j.Stage && j.reviewCloseBlocked() == "" {
			// 旧待审稿补送回执或刷新卡片时，不能把这次写盘当作首次进审核。
			j.ReviewEnteredAt = j.CreatedAt
		}
	}
	// 这里只唤醒，不在写锁内读库。收到信号后要等写锁释放，按实际落盘结果算。
	if due := j.reviewDeadline(); !due.IsZero() && !due.Equal(was.reviewDeadline()) {
		select {
		case s.reviewReady <- struct{}{}:
		default:
		}
	}
}

// migratePublishJob 旧版代码写下、现在不会再出现的样子，打开任务库时改一遍。
func migratePublishJob(j *publishJob) bool {
	retired := retireYunsuoLanes(j)
	card := migrateExpiredExternalCard(j)
	notice := migrateExpiredPublishNotification(j)
	return retired || card || notice
}

var errPublishFlowConflict = errors.New("这篇原文已由另一条流程受理，不能改走其他流程")

// createSeeded 建单 + source_key 永久幂等收敛：同 key 只允许存在一条任务，包含 published /
// rejected 等终态。网站没有安全删除与服务端幂等 API，终态释放 key 会重复建文。
// seed 是调用方提供的初始内容，与任务创建原子写入（不需要就传 nil）。官方 API 正文直入时不能先建空任务再补正文：进程若在两次写之间退出，
// 恢复 worker 会误走网页 fetching，破坏“正文只来自官方 API”的契约。
//
// 去重按「站点 + 来源」：seed 定下 FoodTalksSite（不定就是正式站），同一篇在测试站发过不挡正式站，
// 同站的转载和普通文章不能串用彼此的回执、审核权限和回调地址。
func (s *publishJobStore) createSeeded(sourceKey, sourceURL string, seed func(*publishJob)) (publishJob, bool, error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.ReadLocked()
	if err != nil {
		return publishJob{}, false, err
	}
	now := s.Now().UTC().Format(time.RFC3339)
	job := publishJob{
		ID:        doc.NextID,
		SourceKey: sourceKey,
		SourceURL: sourceURL,
		Stage:     publishStageCreated,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if seed != nil {
		seed(&job)
	}
	for _, j := range doc.Jobs {
		if publishJobHasSourceKey(j, job.FoodTalksSite, sourceKey) {
			if reprintOpsLine.owns(j) != reprintOpsLine.owns(job) {
				// 群里重复交来已公开的普通稿，只回公开标题和链接，不把原任务权限或回调带进另一条线。
				if job.Group != nil && j.Stage == publishStagePublished && j.ArticleURL != "" {
					return publishJob{Stage: j.Stage, Title: j.Title, ArticleURL: j.ArticleURL}, false, nil
				}
				return publishJob{}, false, errPublishFlowConflict
			}
			return j, false, nil
		}
	}
	doc.NextID++
	doc.Jobs = append(doc.Jobs, job)
	if err := s.WriteLocked(doc); err != nil {
		return publishJob{}, false, err
	}
	return job, true, nil
}

func publishJobHasSourceKey(job publishJob, site, sourceKey string) bool {
	if job.FoodTalksSite != site {
		return false
	}
	if publishSourceKeysEqual(job.SourceKey, sourceKey) {
		return true
	}
	for _, alias := range job.SourceAliases {
		if publishSourceKeysEqual(alias, sourceKey) {
			return true
		}
	}
	return false
}

// publishSourceKeysEqual 让旧存储中曾把 sn 写进 key 的长链与新版
// biz/mid/idx 身份无缝兼容，避免上线后因 key 算法升级反而重复建文。
func publishSourceKeysEqual(a, b string) bool {
	return canonicalPublishSourceKey(a) == canonicalPublishSourceKey(b)
}

func canonicalPublishSourceKey(key string) string {
	if !strings.HasPrefix(key, "site:") {
		return key
	}
	if normalized, err := normalizeSiteSourceKey(strings.TrimPrefix(key, "site:")); err == nil {
		return normalized
	}
	return key
}

// claimSourceAlias 在抓取到公众号页面的 og:url / 最终 URL 后，原子声明
// 规范文章身份。两个不同短链或短/长链同时抓取时，只有一个 job 能抢到
// alias；输家在 CreateNews 之前显式停单，不会制造第二篇网站文章。
func (s *publishJobStore) claimSourceAlias(id int64, sourceKey string) (job publishJob, conflictingID int64, err error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.ReadLocked()
	if err != nil {
		return publishJob{}, 0, err
	}
	idx := -1
	for i := range doc.Jobs {
		if doc.Jobs[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return publishJob{}, 0, fmt.Errorf("发布任务 #%d 不存在", id)
	}
	if doc.Jobs[idx].retiredOps() {
		return doc.Jobs[idx], 0, errors.New(retiredOpsMessage)
	}
	site := doc.Jobs[idx].FoodTalksSite
	for i := range doc.Jobs {
		if i != idx && publishJobHasSourceKey(doc.Jobs[i], site, sourceKey) {
			return doc.Jobs[i], doc.Jobs[i].ID, nil
		}
	}
	if publishJobHasSourceKey(doc.Jobs[idx], site, sourceKey) {
		return doc.Jobs[idx], 0, nil
	}
	doc.Jobs[idx].SourceAliases = append(doc.Jobs[idx].SourceAliases, sourceKey)
	doc.Jobs[idx].UpdatedAt = s.Now().UTC().Format(time.RFC3339)
	if err := s.WriteLocked(doc); err != nil {
		return publishJob{}, 0, err
	}
	return doc.Jobs[idx], 0, nil
}

// list 按 id 降序（新单在前）返回至多 limit 条摘要。大字段（blocks/content_html/image_map）
// 清空——列表是管理面速览，全文走 GET /api/publish/jobs/{id}。
func (s *publishJobStore) list(limit int) ([]publishJob, error) {
	s.Mu.Lock()
	defer s.Mu.Unlock()
	doc, err := s.ReadLocked()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 20
	}
	out := make([]publishJob, 0, limit)
	for i := len(doc.Jobs) - 1; i >= 0 && len(out) < limit; i-- {
		j := doc.Jobs[i]
		j.BlocksJSON = ""
		j.ContentHTML = ""
		j.ImageMap = ""
		j.ExternalDistributionLanes = append([]publishExternalLane(nil), j.ExternalDistributionLanes...)
		for k := range j.ExternalDistributionLanes {
			j.ExternalDistributionLanes[k].PayloadJSON = ""
		}
		j.RiskRaw = ""
		out = append(out, j)
	}
	return out, nil
}

// setFailed 显式落败：记录失败阶段与人话原因，retry 端点凭 FailedStage 续跑。
func (s *publishJobStore) setFailed(id int64, failedStage, errMsg string) (publishJob, error) {
	return s.Update(id, func(j *publishJob) {
		j.Stage = publishStageFailed
		j.FailedStage = failedStage
		j.Error = errMsg
		j.WaitingFoodTalksCredential = false
	})
}

// publishJobIntents 对 FoodTalks 不可逆的几次外调各自先落的意图（publishJob 内嵌，JSON 平铺）。
type publishJobIntents struct {
	// FoodTalks CreateNews 没有服务端幂等键：外调前先持久化本地 intent。
	// 调用结果不确定时凭此转人工核对，禁止自动 POST 第二次。
	StagingIntentKey string `json:"staging_intent_key,omitempty"`
	StagingIntentAt  string `json:"staging_intent_at,omitempty"`
	// 公开 PUT 同样先落意图：publicizing_updating 表示已可能向 FoodTalks
	// 发出不可逆请求，崩溃/断线后只能人工核对，不得盲目重放。
	PublicizeIntentKey string `json:"publicize_intent_key,omitempty"`
	PublicizeIntentAt  string `json:"publicize_intent_at,omitempty"`
	// 下线 / 重新发布同样先落 intent；进入 updating 后结果不确定只能人工对账。
	UnpublishIntentKey string `json:"unpublish_intent_key,omitempty"`
	UnpublishIntentAt  string `json:"unpublish_intent_at,omitempty"`
	RepublishIntentKey string `json:"republish_intent_key,omitempty"`
	RepublishIntentAt  string `json:"republish_intent_at,omitempty"`
}
