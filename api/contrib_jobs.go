package main

// contrib_jobs.go — 客户投稿任务库：投稿系统的一篇稿（draftId）永久一条，和文章、快讯任务分开存，一条线一个文件
// （在文章任务库旁边，contrib_line.go），写法同快讯任务库。投稿系统交新版本只在拒绝（退回修改）以后收（框架方案 8.1）。
//
// 状态推回投稿系统：只推客户看得到的几项（contribState：状态、版本、哈希、拒绝原因、文章链接），每变一次序号加一；
// 请求体就是这一份、用这条线投稿系统那把回调钥匙签（Standard Webhooks，whsec_ 写法），收件地址写死在这条线上（contrib_line.go）。
// 投稿系统对账查 GET /api/contrib/v1/submissions/{draftId} 回同一份、同一个序号。
//
// 客户快讯（2026-12-14，框架方案 9.6 节）和资讯同一个任务库、同一套状态：一篇稿第一次交来是什么类型就一直是什么类型，
// FoodTalks 上的编号分开记（资讯 NewsID、快讯 FlashID），两边同号也认得开。

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/jobline"
	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
)

const (
	contribStageReceived       = "received"        // 收下这一版，等排版、查风险
	contribStageStaging        = "staging"         // 写进这条线那个 FoodTalks 站的隐藏草稿
	contribStageAwaitingReview = "awaiting_review" // 等人在卡片上点
	contribStageReturned       = "returned"        // 拒绝了，等投稿人改完交新版本
	contribStagePublishing     = "publishing"      // 人点了通过：转存图片、公开
	contribStagePublished      = "published"
	contribStageFailed         = "failed" // 自己重试到头还没成，或建草稿结果不确定，等人看
)

type contribJob struct {
	Duplicate     *siteMatch `json:"duplicate,omitempty"`
	PublishIntent string     `json:"publish_intent,omitempty"`
	ID            int64      `json:"id"`
	DraftID       string     `json:"draft_id"`
	CreatedAt     string     `json:"created_at"`
	UpdatedAt     string     `json:"updated_at"`

	Stage        string `json:"stage"`
	FailedStage  string `json:"failed_stage,omitempty"`
	Error        string `json:"error,omitempty"`
	Failures     int    `json:"failures,omitempty"`
	FailingSince string `json:"failing_since,omitempty"` // 这一步第一次没成的时刻，自己重试满 24 小时转人工
	RetryAt      string `json:"retry_at,omitempty"`

	// 投稿系统交来的这一版（冻结）
	Version int                     `json:"version"`
	Hash    string                  `json:"hash"`
	Member  contribMember           `json:"member"`
	Content contribContent          `json:"content"`
	Images  map[string]contribImage `json:"images"`
	Videos  map[string]contribVideo `json:"videos,omitempty"`

	// 客户交的 Content / Hash 始终冻结。编辑改稿只追加记录，按客户版本隔离。
	FlashReviews []contribFlashReview `json:"flash_reviews,omitempty"`

	// 这一版排出来、查过的
	HTML       string                `json:"html,omitempty"` // 图是占位地址
	RenderHash string                `json:"render_hash,omitempty"`
	FinalHash  string                `json:"final_hash,omitempty"` // 整套待发内容的指纹（contribFinalHash）
	Risk       *riskcheck.Assessment `json:"risk,omitempty"`

	NewsID          int64  `json:"foodtalks_news_id,omitempty"` // 一篇投稿 FoodTalks 上只建一次，以后的版本都更新它
	StagingIntentAt string `json:"staging_intent_at,omitempty"` // 调新建之前先记；断在中间不重建，转人工
	StagedVersion   int    `json:"staged_version,omitempty"`    // 草稿里是第几版
	// StagedFingerprint 上次核对通过的草稿基准，兼容旧任务的十六进制指纹。有草稿、没核对完的存 contribDraftUnverified。
	StagedFingerprint string `json:"staged_fingerprint,omitempty"`

	// 收新版时旧正文会被替换。只保留用上一版冻结稿核对过的草稿依据。
	PreviousDraft *contribDraftBaseline `json:"previous_draft,omitempty"`

	// 每次写草稿前先记。只有本次写入的回执能回填编号、保存新基准并清除标记。
	DraftWriteID string `json:"draft_write_id,omitempty"`
	// 管理员核对现有草稿后，只允许在本次重跑中更新一次。
	DraftRetry *contribDraftRetry `json:"draft_retry,omitempty"`
	// 这样重写之前，后台那篇原来的样子。点的人不一定看到了最新的改稿，盖错了从这里找回。
	Overwritten []foodtalks.NewsDetail `json:"overwritten_drafts,omitempty"`

	// FlashID 客户快讯在 FoodTalks 上的快讯编号：点通过以后才建、建成即公开，只建一次。
	FlashID int64 `json:"foodtalks_flash_id,omitempty"`
	// FlashIntentAt 调快讯新建之前记的时刻（PublishIntent 同时记要发的样子）；结果不明时只认这之后建出来、样子对得上的那条。
	FlashIntentAt string `json:"flash_intent_at,omitempty"`

	CardMessageID  string           `json:"card_message_id,omitempty"`
	CardChatID     string           `json:"card_chat_id,omitempty"`
	CardBatch      int              `json:"card_batch,omitempty"`   // 重新发卡、改稿或发现新撞稿时递增，旧页面不能审批
	CardVersion    int              `json:"card_version,omitempty"` // 现在这张卡是哪一版的；换版就发新卡
	CardHash       string           `json:"card_hash,omitempty"`    // 群里那张卡现在长什么样；上线后卡片样子变了，没审完的原位换新
	CardCover      contribCardCover `json:"card_cover,omitempty"`
	ReviewedBy     string           `json:"reviewed_by,omitempty"`
	ReviewedByName string           `json:"reviewed_by_name,omitempty"`
	ReviewedAt     string           `json:"reviewed_at,omitempty"`
	Reason         string           `json:"reason,omitempty"`   // 这一版拒绝的原因（推给投稿站，投稿人看）
	Returns        []contribReturn  `json:"returns,omitempty"`  // 每次拒绝：第几次提交、原因；交新版也留着，新卡上列出来
	Comments       []contribComment `json:"comments,omitempty"` // 后台审稿记录：给客户的实时反馈与内部同事讨论（只增不删）

	Mirrored       map[string]string `json:"mirrored,omitempty"`        // 图片编号 → 转存后的公开地址（通过以后才传，同一张只传一次）
	MirroredVideos map[string]string `json:"mirrored_videos,omitempty"` // 视频编号 → 转存后的公开地址，同上
	ArticleURL     string            `json:"article_url,omitempty"`
	PublishedAt    string            `json:"published_at,omitempty"`

	StatusCallback statuscallback.Record `json:"status_callback,omitempty"`
}

// contribDraftBaseline 把已核对的指纹绑定到这一版和这篇资讯，旧十六进制值本身不含编号。
type contribDraftBaseline struct {
	Version     int    `json:"version"`
	NewsID      int64  `json:"news_id"`
	Fingerprint string `json:"fingerprint"`
}

// contribDraftRetry 随任务保存，区分同一篇、同一版的多次人工核对。
type contribDraftRetry struct {
	NewsID        int64  `json:"news_id"`
	Version       int    `json:"version"`
	StagedVersion int    `json:"staged_version,omitempty"`
	ReviewedAt    string `json:"reviewed_at"`
	IntentAt      string `json:"intent_at,omitempty"` // 原建稿意图
}

// contribCardCover 卡上的封面缩略图：发卡前传到发卡的飞书应用（卡片回调要当场回新卡，不能现传图）。
// img_key 跟着应用走，封面换了或发卡应用换了都要重传。
type contribCardCover struct {
	Key    string `json:"key,omitempty"`
	App    string `json:"app,omitempty"`
	SHA256 string `json:"sha256,omitempty"`
}

// contribReturn 一次拒绝。
type contribReturn struct {
	Version int    `json:"version"`
	Reason  string `json:"reason"`
	By      string `json:"by,omitempty"`
	ByName  string `json:"by_name,omitempty"`
	At      string `json:"at,omitempty"`
}

// contribComment 后台审核记录（visibility: "customer" 发给客户实时可见；"internal" 仅公司内部同事可见）。
type contribComment struct {
	ID         string `json:"id"`
	AuthorID   string `json:"authorId,omitempty"`
	Author     string `json:"author"`
	Department string `json:"department,omitempty"`
	Role       string `json:"role,omitempty"`
	Visibility string `json:"visibility,omitempty"`
	Version    int    `json:"version,omitempty"`
	Body       string `json:"body"`
	At         string `json:"at"`
}

// contribFeedback 推给投稿站的客户可见修改建议（不含内部讨论，格式同投稿系统 internal/layout.Feedback）。
type contribFeedback struct {
	ID      string `json:"id"`
	Version int    `json:"version"`
	Author  string `json:"author,omitempty"`
	Body    string `json:"body"`
	At      string `json:"at"`
}

func (j *contribJob) clearFailure() {
	j.Failures, j.FailingSince, j.Error, j.FailedStage, j.RetryAt = 0, "", "", "", ""
}

func (j contribJob) terminal() bool {
	return j.Stage == contribStagePublished
}

// flash 这篇是客户快讯（类型跟着第一次交来的那一版，之后不许换）。
func (j contribJob) flash() bool { return j.Content.flash() }

// contribState 推给投稿系统、对账回的那一份（投稿系统 internal/layout.State）。
type contribState struct {
	DraftID        string            `json:"draftId"`
	Version        int               `json:"version"`
	Hash           string            `json:"hash"`
	Seq            int64             `json:"seq"`
	Status         string            `json:"status"`
	Reason         string            `json:"reason"`
	URL            string            `json:"url"`
	EditedByEditor bool              `json:"editedByEditor"`
	Feedbacks      []contribFeedback `json:"feedbacks,omitempty"`
}

// contribStatus 客户看到的状态：内部出错客户仍看到待审核，由监控找同事（框架方案 8.2）。
func contribStatus(j contribJob) string {
	switch j.Stage {
	case contribStageReturned:
		return "returned"
	case contribStagePublishing:
		return "publishing"
	case contribStagePublished:
		return "published"
	case contribStageFailed:
		if j.FailedStage == contribStagePublishing {
			return "publishing"
		}
	}
	return "pending"
}

func newContribState(j contribJob) contribState {
	s := contribState{DraftID: j.DraftID, Version: j.Version, Hash: j.Hash, Seq: j.StatusCallback.Seq, Status: contribStatus(j)}
	if s.Status == "returned" {
		s.Reason = j.Reason
	}
	if s.Status == "published" {
		s.URL = j.ArticleURL
		s.EditedByEditor = j.flashReview() != nil
	}
	for _, c := range j.Comments {
		if c.Visibility != "customer" {
			continue
		}
		ver := c.Version
		if ver <= 0 {
			ver = j.Version
		}
		s.Feedbacks = append(s.Feedbacks, contribFeedback{
			ID:      c.ID,
			Version: ver,
			Author:  c.Author,
			Body:    c.Body,
			At:      c.At,
		})
	}
	return s
}

// stampContribStatusCallback 客户看得到的几项变了，序号加一、记下这一版待推。
func stampContribStatusCallback(j *contribJob) bool {
	state := newContribState(*j)
	state.Seq = 0
	b, _ := json.Marshal(state)
	sum := sha256.Sum256(b)
	return statuscallback.Stamp(&j.StatusCallback, state, hex.EncodeToString(sum[:16]), j.UpdatedAt)
}

// contribStatusBody 推送的请求体：记下的那一版，序号填上发送时的那一版。
func contribStatusBody(e statuscallback.Entry) ([]byte, error) {
	var s contribState
	if err := json.Unmarshal(e.Snapshot, &s); err != nil {
		return nil, err
	}
	s.Seq = e.Seq
	return json.Marshal(s)
}

type contribJobDocument = jobline.Doc[contribJob]

type contribJobStore struct {
	jobline.Store[contribJob]
	callbackURL string // 这条线投稿系统收状态的地址，建单时记进任务
}

func newContribJobStore(line contribLine, path string) *contribJobStore {
	s := &contribJobStore{callbackURL: line.callbackURL}
	s.Setup(path, jobline.Spec[contribJob]{
		What: "投稿任务", Tmp: ".contrib-jobs-*.json",
		ID:       func(j contribJob) int64 { return j.ID },
		Callback: func(j *contribJob) *statuscallback.Record { return &j.StatusCallback },
		Stamp:    stampContribStatusCallback,
		Changed: func(_ []contribJob, j *contribJob, _ contribJob, now time.Time) {
			j.UpdatedAt = now.UTC().Format(time.RFC3339)
		},
	})
	s.Callbacks = newStatusCallbackSender("contrib.status", line.callbackIDPrefix)
	s.Callbacks.Ledger = s
	s.Callbacks.Encode = contribStatusBody
	s.Callbacks.Key = line.webhookKey
	s.Callbacks.Peer = "投稿系统（" + line.label() + "）"
	return s
}

func (s *contribJobStore) stamp() string { return s.Now().UTC().Format(time.RFC3339) }

// contribSubmission 投稿系统交来的一版（已核过哈希和图片清单）。
type contribSubmission struct {
	DraftID string
	Version int
	Hash    string
	Member  contribMember
	Content contribContent
	Images  map[string]contribImage
	Videos  map[string]contribVideo
}

var (
	errContribVersionConflict = errors.New("version_conflict") // 同一版本、内容不一样
	errContribStaleVersion    = errors.New("stale_version")    // 比现在的旧
	errContribNotReturned     = errors.New("not_returned")     // 新版本只在拒绝以后收
	errContribKindChanged     = errors.New("kind_changed")     // 第一次交来以后不许在资讯和快讯之间换
)

// submit 收一版：没有就建；同版同哈希回原样（changed=false）；拒绝以后收新版本、从排版重来。
func (s *contribJobStore) submit(sub contribSubmission) (contribJob, bool, error) {
	s.Mu.Lock()
	doc, err := s.ReadLocked()
	if err != nil {
		s.Mu.Unlock()
		return contribJob{}, false, err
	}
	idx := -1
	for i := range doc.Jobs {
		if doc.Jobs[i].DraftID == sub.DraftID {
			idx = i
			break
		}
	}
	now := s.stamp()
	if idx >= 0 {
		cur := doc.Jobs[idx]
		switch {
		case sub.Version == cur.Version && sub.Hash == cur.Hash:
			s.Mu.Unlock()
			return cur, false, nil
		case sub.Version == cur.Version:
			s.Mu.Unlock()
			return cur, false, errContribVersionConflict
		case sub.Version < cur.Version:
			s.Mu.Unlock()
			return cur, false, errContribStaleVersion
		case cur.Stage != contribStageReturned:
			s.Mu.Unlock()
			return cur, false, errContribNotReturned
		case sub.Content.flash() != cur.flash():
			s.Mu.Unlock()
			return cur, false, errContribKindChanged
		}
		j := &doc.Jobs[idx]
		// 必须先核对旧版。若旧稿本来就不符，仍收下新版，更新后台草稿时等人核对。
		if j.PreviousDraft = cur.frozenDraftBaseline(); j.PreviousDraft == nil {
			j.dropDraftBaseline()
		}
		j.Version, j.Hash, j.Member, j.Content, j.Images, j.Videos = sub.Version, sub.Hash, sub.Member, sub.Content, sub.Images, sub.Videos
		j.Stage = contribStageReceived
		j.Duplicate = nil
		j.clearFailure()
		j.HTML, j.RenderHash, j.FinalHash, j.Risk, j.Reason = "", "", "", nil, ""
		j.ReviewedBy, j.ReviewedByName, j.ReviewedAt = "", "", ""
		j.UpdatedAt = now
	} else {
		doc.Jobs = append(doc.Jobs, contribJob{ID: doc.NextID, DraftID: sub.DraftID, CreatedAt: now, UpdatedAt: now,
			Stage: contribStageReceived, Version: sub.Version, Hash: sub.Hash, Member: sub.Member, Content: sub.Content,
			Images: sub.Images, Videos: sub.Videos, StatusCallback: statuscallback.Record{URL: s.callbackURL}})
		doc.NextID++
		idx = len(doc.Jobs) - 1
	}
	job, queued, err := s.CommitLocked(doc, idx)
	s.Mu.Unlock()
	if err != nil {
		return contribJob{}, false, err
	}
	s.Push(job, queued)
	return job, true, nil
}

func (s *contribJobStore) byID(id int64) (contribJob, error) {
	return s.find(func(j contribJob) bool { return j.ID == id }, fmt.Sprintf("投稿任务 #%d 不存在", id))
}

func (s *contribJobStore) byDraft(draftID string) (contribJob, error) {
	return s.find(func(j contribJob) bool { return j.DraftID == draftID }, "没有这篇投稿")
}

func (s *contribJobStore) all() ([]contribJob, error) {
	doc, err := s.Read()
	if err != nil {
		return nil, err
	}
	return doc.Jobs, nil
}

var errContribNotFound = errors.New("not_found")

func (s *contribJobStore) find(match func(contribJob) bool, msg string) (contribJob, error) {
	doc, err := s.Read()
	if err != nil {
		return contribJob{}, err
	}
	for _, j := range doc.Jobs {
		if match(j) {
			return j, nil
		}
	}
	return contribJob{}, fmt.Errorf("%w：%s", errContribNotFound, msg)
}

// 草稿守卫：写 FoodTalks 隐藏草稿前后的核对，和任务记录放在一起，因为判断全靠任务里存的版本、编号和指纹。
//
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

// contribFailure 认出是哪一次失败：换了版、又写过草稿，或重跑后再停下，都不是同一次。
type contribFailure struct {
	version               int
	stage, writeID, since string
}

func (j contribJob) failure() contribFailure {
	return contribFailure{j.Version, j.FailedStage, j.DraftWriteID, j.FailingSince}
}

// contribViewer 谁在看哪个任务。
type contribViewer struct {
	who string
	id  int64
}

// replyShown 把任务交给 who 看，送出去了才记下他看到的是哪一次失败。响应卡住、断在半路，或只要响应头的不记，他没看到这一次。
func (p *contribPipeline) replyShown(w http.ResponseWriter, r *http.Request, who string, body any, jobs ...contribJob) {
	if writeJSON(w, http.StatusOK, body) != nil || r.Method != http.MethodGet {
		return
	}
	if err := http.NewResponseController(w).Flush(); err != nil && !errors.Is(err, http.ErrNotSupported) {
		return
	}
	for _, j := range jobs {
		if j.Stage == contribStageFailed {
			p.failuresSeen.Store(contribViewer{who, j.ID}, j.failure())
		}
	}
}

// retryAs 人点重跑。写草稿那步的重跑算他核对过后台，会重写草稿（restartContrib），所以他看过的得是现在这次失败：
// 旧页面没刷新，不知道稿件换过版、编辑又改过后台，不能当他同意。
func (p *contribPipeline) retryAs(who string, id int64) (contribJob, error) {
	return p.RetryIf(id, func(j contribJob) error {
		if j.flash() || j.FailedStage != contribStageStaging {
			return nil
		}
		if seen, _ := p.failuresSeen.Load(contribViewer{who, id}); seen == j.failure() {
			return nil
		}
		return errors.New("没有重跑：你还没看过这次失败。请刷新页面（用接口的先重新查询这篇），看清失败原因、核对后台再点")
	})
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

const contribNewsDraftMark = "nd1:"

func contribNewsDraftPrefix(id int64) string {
	return fmt.Sprintf(contribNewsDraftMark+"%016x:", id)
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

// contribDraftUnverified 后台已有这篇草稿、但没有核对过的基准（对不上原稿，或正在写还没读回）时的占位值。
// 回退前的旧版只看基准：留空就直接写，和后台一致也写，都会盖掉编辑在后台的改稿；见到认不出的值才停下等人核对。
const contribDraftUnverified = "unverified"

func (j contribJob) hasDraftBaseline() bool {
	return j.StagedFingerprint != "" && j.StagedFingerprint != contribDraftUnverified
}

// checkDraftID 写过草稿的任务一定有编号，依据和收新版时留下的上一版依据里也都记着写的是哪一篇，每一处都要对得上。
// 对不上是任务记录坏了：再写会盖掉别的稿，或多建一篇。重跑也不放行，记录原样留着，编号修好就能接着走。
func (j contribJob) checkDraftID() error {
	bound := strings.HasPrefix(j.StagedFingerprint, contribNewsDraftMark)
	if (j.NewsID > 0 || j.StagedVersion == 0) &&
		(!bound || strings.HasPrefix(j.StagedFingerprint, contribNewsDraftPrefix(j.NewsID))) &&
		(j.PreviousDraft == nil || j.PreviousDraft.NewsID == j.NewsID) {
		return nil
	}
	return fmt.Errorf("%w：任务里记的草稿编号（%d）和写草稿时的对不上，再写可能盖掉别的稿。已停止写入，重跑也不会写，请找技术核对任务记录", errContribNeedsPerson, j.NewsID)
}

func (j *contribJob) dropDraftBaseline() {
	if j.checkDraftID() != nil {
		return
	}
	j.StagedFingerprint = ""
	if j.NewsID > 0 {
		j.StagedFingerprint = contribDraftUnverified
	}
}

func (j contribJob) matchesDraft(d foodtalks.NewsDetail) bool {
	return j.StagedFingerprint == contribNewsDraftFingerprint(d) || j.StagedFingerprint == contribNewsFingerprint(d)
}

// 历史任务可能把首次读回的外改稿存成了基准。必须用当时冻结的版本和审稿地址重建写入值。
// 只比写进草稿的标题和正文，不比 FinalHash：它还含摘要、来源，规则一改旧任务就对不上，重跑也过不去。
func (j contribJob) frozenDraftBaseline() *contribDraftBaseline {
	if j.flash() || j.NewsID <= 0 || j.Version <= 0 || j.StagedVersion != j.Version || j.StagedFingerprint == "" ||
		j.DraftWriteID != "" || j.DraftRetry != nil || j.PublishIntent != "" {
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
	if err := j.checkDraftID(); err != nil {
		return err
	}
	if j.StagedVersion == j.Version {
		if j.frozenDraftBaseline() != nil {
			return nil
		}
	} else if old := j.PreviousDraft; j.Stage == contribStageStaging && old != nil && j.StagedVersion > 0 &&
		j.StagedVersion < j.Version && old.Version == j.StagedVersion && old.NewsID == j.NewsID && old.Fingerprint == j.StagedFingerprint {
		// 换版只认收稿时留下的旧版依据，绝不拿新版正文推断上版写过什么。
		return nil
	}
	next := "确认不留后台改动再重跑，会按投稿原稿重写并重新送审"
	if j.Stage == contribStagePublishing {
		next = "重跑只退回待审核，不动后台草稿。不留后台改动的，再退给投稿人重新交一版" // 见 restartContrib
	}
	return fmt.Errorf("%w：草稿（%d）的基准与原投稿不符，或缺少对应版本的原稿。已停止写入，请人工核对后台草稿。%s", errContribNeedsPerson, j.NewsID, next)
}

// 即使后台又改回了上一版，未确认的更新也不能自动重写。
// 旧任务可能只剩版本号，基准已被上次人工重跑清空，也须重新核对。
func (j contribJob) checkDraftWrite() error {
	if err := j.checkDraftID(); err != nil {
		return err
	}
	if j.DraftWriteID != "" {
		return fmt.Errorf("%w：草稿（%d）上次写入未核实，请核对后台再重跑", errContribNeedsPerson, j.NewsID)
	}
	if r := j.DraftRetry; r != nil {
		if j.Stage == contribStageStaging && j.NewsID > 0 && r.NewsID == j.NewsID && r.Version == j.Version &&
			r.ReviewedAt != "" && j.StagingIntentAt == "" && r.StagedVersion == j.StagedVersion && !j.hasDraftBaseline() {
			return nil
		}
	} else if j.NewsID == 0 || j.hasDraftBaseline() {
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

// keepOverwritten 同样的只留一份：反复重跑时，后台多半已是我们自己写的那篇。
func (j *contribJob) keepOverwritten(d foodtalks.NewsDetail) {
	if !slices.ContainsFunc(j.Overwritten, func(o foodtalks.NewsDetail) bool { return reflect.DeepEqual(o, d) }) {
		j.Overwritten = append(j.Overwritten, d)
	}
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
		j.dropDraftBaseline() // 一开始写，写之前的样子就作废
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

// checkUntouched 写之前读回来：还是上次写完的样子才往下写。读到的样子一并交回。
func (p *contribPipeline) checkUntouched(ctx context.Context, site contribSiteAPI, j contribJob) (foodtalks.NewsDetail, error) {
	if err := j.checkDraftWrite(); err != nil {
		return foodtalks.NewsDetail{}, err
	}
	d, err := readContribNews(ctx, site, j.NewsID)
	if err != nil {
		return d, fmt.Errorf("读回%s %d：%w", p.line.label(), j.NewsID, err)
	}
	// 原有在途稿仍按原规则比对旧值。新基准必须连编号一起匹配。
	if j.hasDraftBaseline() && !j.matchesDraft(d) {
		return d, fmt.Errorf("%w：%s后台这篇（%d）和上次写进去的不一样了，有人改过或发过，先去后台核对", errContribNeedsPerson, p.line.label(), j.NewsID)
	}
	if d.PublishStatus == foodtalks.PublishStatusPublished {
		return d, fmt.Errorf("%w：%s后台这篇（%d）已经公开了", errContribNeedsPerson, p.line.label(), j.NewsID)
	}
	return d, nil
}

// overwriteDraft 用 news 盖掉后台那篇，重写草稿和公开都走这里。seen 是核对时的样子，之后还要落盘，任务多时能有几百毫秒，
// 所以紧贴写入再读一次，这会儿有人改过就不盖。只比原文，不算指纹，长稿算一遍又是好几毫秒。
// 出了错、站上也肯定没动时，untouched 为真。
func overwriteDraft(ctx context.Context, site contribSiteAPI, seen foodtalks.NewsDetail, news foodtalks.News) (untouched bool, err error) {
	now, err := readContribNews(ctx, site, seen.ID)
	if err == nil && (now.PublishStatus != seen.PublishStatus || now.Title != seen.Title || now.Content != seen.Content) {
		err = fmt.Errorf("%w：草稿（%d）刚又有人改过或发过，先去后台核对", errContribNeedsPerson, seen.ID)
	}
	if err != nil {
		return true, err
	}
	err = site.UpdateNews(ctx, news)
	return foodTalksRejectedBeforeWrite(err), err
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
	var seen foodtalks.NewsDetail
	if newsID != 0 {
		if seen, err = p.checkUntouched(ctx, site, job); err != nil {
			return err
		}
		if job.DraftRetry != nil { // 人核对过的，不和旧值比。先留底再盖，留不成就不写
			if _, err := p.store.Update(job.ID, func(j *contribJob) { j.keepOverwritten(seen) }); err != nil {
				return fmt.Errorf("覆盖草稿前留底：%w", err)
			}
		}
	}
	if job.DraftRetry == nil {
		writeID, err = p.beginDraftWrite(job)
		if err != nil {
			return err
		}
	}
	checked := job
	job.dropDraftBaseline()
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
		_, bound, err := p.store.UpdateIf(job.ID, creating, func(j *contribJob) {
			j.NewsID = newsID
			j.dropDraftBaseline()
		})
		if err != nil {
			return err
		}
		if !bound {
			return fmt.Errorf("%w：建稿记录已变，请核对后台新建的草稿（%d）", errContribNeedsPerson, newsID)
		}
		job.StagedFingerprint = contribDraftUnverified
	} else if untouched, err := overwriteDraft(ctx, site, seen, news); err != nil {
		// 站上没动：刚核对过的依据还作数，放回去，凭证、网络好了自己重来。人工核对只放行一次，没有依据可放回。
		if untouched && checked.hasDraftBaseline() {
			_, _, _ = p.store.UpdateIf(job.ID, func(j contribJob) bool { return j.ownsDraftWrite(job, newsID, writeID) },
				func(j *contribJob) { j.StagedFingerprint, j.DraftWriteID = checked.StagedFingerprint, "" })
		}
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
