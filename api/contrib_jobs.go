package main

// contrib_jobs.go — 客户投稿任务库：投稿系统的一篇稿（draftId）永久一条，和文章、快讯任务分开存（contrib-jobs.json，
// 在文章任务库旁边），写法同快讯任务库。投稿系统交新版本只在拒绝（退回修改）以后收（框架方案 8.1）。
//
// 状态推回投稿系统：只推客户看得到的几项（contribState：状态、版本、哈希、拒绝原因、文章链接），每变一次序号加一；
// 请求体就是这一份、用投稿系统那把回调钥匙签（Standard Webhooks，whsec_ 写法），收件地址写死本机投稿系统。
// 投稿系统对账查 GET /api/contrib/v1/submissions/{draftId} 回同一份、同一个序号。

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	contribStageReceived       = "received"        // 收下这一版，等排版、查风险
	contribStageStaging        = "staging"         // 写进 FoodTalks 测试站隐藏草稿
	contribStageAwaitingReview = "awaiting_review" // 等人在卡片上点
	contribStageReturned       = "returned"        // 拒绝了，等投稿人改完交新版本
	contribStagePublishing     = "publishing"      // 人点了通过：转存图片、公开
	contribStagePublished      = "published"
	contribStageFailed         = "failed" // 自己重试到头还没成，或建草稿结果不确定，等人看

	contribWebhookSecretEnv = "CONTRIB_WEBHOOK_SECRET" // 中台 contrib.webhook
)

// contribCallbackURL 投稿系统收状态的地址：本机直连（框架方案 9.4：收件方写死在 L，不由请求带）。
var contribCallbackURL = "http://127.0.0.1:18230/internal/contrib/status"

type contribJob struct {
	ID        int64  `json:"id"`
	DraftID   string `json:"draft_id"`
	CreatedAt string `json:"created_at"`
	UpdatedAt string `json:"updated_at"`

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

	// 这一版排出来、查过的
	HTML       string                 `json:"html,omitempty"` // 图是占位地址
	RenderHash string                 `json:"render_hash,omitempty"`
	FinalHash  string                 `json:"final_hash,omitempty"` // 整套待发内容的指纹（contribFinalHash）
	Risk       *publishRiskAssessment `json:"risk,omitempty"`

	NewsID          int64  `json:"foodtalks_news_id,omitempty"` // 一篇投稿 FoodTalks 上只建一次，以后的版本都更新它
	StagingIntentAt string `json:"staging_intent_at,omitempty"` // 调新建之前先记；断在中间不重建，转人工
	StagedVersion   int    `json:"staged_version,omitempty"`    // 草稿里是第几版
	// StagedFingerprint 上次写完读回来的后台样子（contribNewsFingerprint）；再写之前比一下，不一样就是有人动过
	StagedFingerprint string `json:"staged_fingerprint,omitempty"`

	CardMessageID string           `json:"card_message_id,omitempty"`
	CardChatID    string           `json:"card_chat_id,omitempty"`
	CardBatch     int              `json:"card_batch,omitempty"`   // 每发一张新卡加一，按钮带着它，旧卡点不动
	CardVersion   int              `json:"card_version,omitempty"` // 现在这张卡是哪一版的；换版就发新卡
	CardHash      string           `json:"card_hash,omitempty"`    // 群里那张卡现在长什么样；上线后卡片样子变了，没审完的原位换新
	CardCover     contribCardCover `json:"card_cover,omitempty"`
	ReviewedBy    string           `json:"reviewed_by,omitempty"`
	ReviewedAt    string           `json:"reviewed_at,omitempty"`
	Reason        string           `json:"reason,omitempty"`  // 这一版拒绝的原因（推给投稿站，投稿人看）
	Returns       []contribReturn  `json:"returns,omitempty"` // 每次拒绝：第几次提交、原因；交新版也留着，新卡上列出来

	Mirrored    map[string]string `json:"mirrored,omitempty"` // 图片编号 → 转存后的公开地址（通过以后才传，同一张只传一次）
	ArticleURL  string            `json:"article_url,omitempty"`
	PublishedAt string            `json:"published_at,omitempty"`

	StatusCallback publishStatusCallback `json:"status_callback,omitempty"`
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
	At      string `json:"at,omitempty"`
}

func (j *contribJob) clearFailure() {
	j.Failures, j.FailingSince, j.Error, j.FailedStage, j.RetryAt = 0, "", "", "", ""
}

func (j contribJob) terminal() bool {
	return j.Stage == contribStagePublished
}

// contribState 推给投稿系统、对账回的那一份（投稿系统 internal/layout.State）。
type contribState struct {
	DraftID        string `json:"draftId"`
	Version        int    `json:"version"`
	Hash           string `json:"hash"`
	Seq            int64  `json:"seq"`
	Status         string `json:"status"`
	Reason         string `json:"reason"`
	URL            string `json:"url"`
	EditedByEditor bool   `json:"editedByEditor"`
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
	}
	return s
}

// stampContribStatusCallback 客户看得到的几项变了，序号加一、记下这一版待推。
func stampContribStatusCallback(j *contribJob) bool {
	state := newContribState(*j)
	state.Seq = 0
	b, _ := json.Marshal(state)
	sum := sha256.Sum256(b)
	return stampStatusCallback(&j.StatusCallback, state, hex.EncodeToString(sum[:16]), j.UpdatedAt)
}

// contribStatusBody 推送的请求体：记下的那一版，序号填上发送时的那一版。
func contribStatusBody(e publishStatusCallbackEntry) ([]byte, error) {
	var s contribState
	if err := json.Unmarshal(e.snapshot, &s); err != nil {
		return nil, err
	}
	s.Seq = e.seq
	return json.Marshal(s)
}

// contribWebhookKey 读 whsec_<base64> 写法的回调钥匙，至少 24 字节（和投稿系统 internal/webhook 同一个规矩）。
func contribWebhookKey() ([]byte, error) {
	raw, ok := strings.CutPrefix(strings.TrimSpace(os.Getenv(contribWebhookSecretEnv)), "whsec_")
	if !ok {
		return nil, errors.New("没配投稿回调钥匙（中台 " + contribWebhookSecretEnv + "，要写成 whsec_<base64>）")
	}
	key, err := base64.StdEncoding.DecodeString(raw)
	if err != nil || len(key) < 24 {
		return nil, errors.New("投稿回调钥匙不对（中台 " + contribWebhookSecretEnv + "，至少 24 字节的 base64）")
	}
	return key, nil
}

type contribJobDocument struct {
	NextID int64        `json:"next_id"`
	Jobs   []contribJob `json:"jobs"`
}

type contribJobStore struct {
	path      string
	mu        sync.Mutex
	callbacks *publishStatusCallbacks
	now       func() time.Time
}

func newContribJobStore(path string) *contribJobStore {
	s := &contribJobStore{path: path, now: time.Now}
	s.callbacks = newStatusCallbackSender("contrib.status", "layout-contrib")
	s.callbacks.ledger = s
	s.callbacks.encode = contribStatusBody
	s.callbacks.key = contribWebhookKey
	s.callbacks.peer = "投稿系统"
	return s
}

func contribJobsPath(publishJobsPath string) string {
	if v := strings.TrimSpace(os.Getenv("CONTRIB_JOBS_PATH")); v != "" {
		return v
	}
	return filepath.Join(filepath.Dir(publishJobsPath), "contrib-jobs.json")
}

func (s *contribJobStore) readLocked() (contribJobDocument, error) {
	doc := contribJobDocument{NextID: 1}
	b, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			return doc, nil
		}
		return doc, err
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return contribJobDocument{NextID: 1}, fmt.Errorf("投稿任务存储损坏（%s）: %w", s.path, err)
	}
	for _, j := range doc.Jobs {
		if j.ID >= doc.NextID {
			doc.NextID = j.ID + 1
		}
	}
	return doc, nil
}

func (s *contribJobStore) stamp() string { return s.now().UTC().Format(time.RFC3339) }

// contribSubmission 投稿系统交来的一版（已核过哈希和图片清单）。
type contribSubmission struct {
	DraftID string
	Version int
	Hash    string
	Member  contribMember
	Content contribContent
	Images  map[string]contribImage
}

var (
	errContribVersionConflict = errors.New("version_conflict") // 同一版本、内容不一样
	errContribStaleVersion    = errors.New("stale_version")    // 比现在的旧
	errContribNotReturned     = errors.New("not_returned")     // 新版本只在拒绝以后收
)

// submit 收一版：没有就建；同版同哈希回原样（changed=false）；拒绝以后收新版本、从排版重来。
func (s *contribJobStore) submit(sub contribSubmission) (contribJob, bool, error) {
	s.mu.Lock()
	doc, err := s.readLocked()
	if err != nil {
		s.mu.Unlock()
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
			s.mu.Unlock()
			return cur, false, nil
		case sub.Version == cur.Version:
			s.mu.Unlock()
			return cur, false, errContribVersionConflict
		case sub.Version < cur.Version:
			s.mu.Unlock()
			return cur, false, errContribStaleVersion
		case cur.Stage != contribStageReturned:
			s.mu.Unlock()
			return cur, false, errContribNotReturned
		}
		j := &doc.Jobs[idx]
		j.Version, j.Hash, j.Member, j.Content, j.Images = sub.Version, sub.Hash, sub.Member, sub.Content, sub.Images
		j.Stage = contribStageReceived
		j.clearFailure()
		j.HTML, j.RenderHash, j.FinalHash, j.Risk, j.Reason = "", "", "", nil, ""
		j.ReviewedBy, j.ReviewedAt = "", ""
		j.UpdatedAt = now
	} else {
		doc.Jobs = append(doc.Jobs, contribJob{ID: doc.NextID, DraftID: sub.DraftID, CreatedAt: now, UpdatedAt: now,
			Stage: contribStageReceived, Version: sub.Version, Hash: sub.Hash, Member: sub.Member, Content: sub.Content,
			Images: sub.Images, StatusCallback: publishStatusCallback{URL: contribCallbackURL}})
		doc.NextID++
		idx = len(doc.Jobs) - 1
	}
	queued := stampContribStatusCallback(&doc.Jobs[idx])
	if err := writeDurableJSON(s.path, ".contrib-jobs-*.json", doc); err != nil {
		s.mu.Unlock()
		return contribJob{}, false, err
	}
	job := doc.Jobs[idx]
	s.mu.Unlock()
	if queued {
		s.callbacks.enqueue(job.ID, job.StatusCallback)
	}
	return job, true, nil
}

func (s *contribJobStore) byID(id int64) (contribJob, error) {
	return s.find(func(j contribJob) bool { return j.ID == id }, fmt.Sprintf("投稿任务 #%d 不存在", id))
}

func (s *contribJobStore) byDraft(draftID string) (contribJob, error) {
	return s.find(func(j contribJob) bool { return j.DraftID == draftID }, "没有这篇投稿")
}

var errContribNotFound = errors.New("not_found")

func (s *contribJobStore) find(match func(contribJob) bool, msg string) (contribJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.readLocked()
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

func (s *contribJobStore) list() ([]contribJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	doc, err := s.readLocked()
	if err != nil {
		return nil, err
	}
	jobs := append([]contribJob(nil), doc.Jobs...)
	sort.Slice(jobs, func(a, b int) bool { return jobs[a].ID > jobs[b].ID })
	return jobs, nil
}

// updateIf cond 成立才改；改完写盘，客户看得到的变了就排上推送。
func (s *contribJobStore) updateIf(id int64, cond func(contribJob) bool, mutate func(*contribJob)) (contribJob, bool, error) {
	s.mu.Lock()
	doc, err := s.readLocked()
	if err != nil {
		s.mu.Unlock()
		return contribJob{}, false, err
	}
	for i := range doc.Jobs {
		if doc.Jobs[i].ID != id {
			continue
		}
		if cond != nil && !cond(doc.Jobs[i]) {
			job := doc.Jobs[i]
			s.mu.Unlock()
			return job, false, nil
		}
		mutate(&doc.Jobs[i])
		doc.Jobs[i].UpdatedAt = s.stamp()
		queued := stampContribStatusCallback(&doc.Jobs[i])
		if err := writeDurableJSON(s.path, ".contrib-jobs-*.json", doc); err != nil {
			s.mu.Unlock()
			return contribJob{}, false, err
		}
		job := doc.Jobs[i]
		s.mu.Unlock()
		if queued {
			s.callbacks.enqueue(job.ID, job.StatusCallback)
		}
		return job, true, nil
	}
	s.mu.Unlock()
	return contribJob{}, false, fmt.Errorf("投稿任务 #%d 不存在", id)
}

func (s *contribJobStore) update(id int64, mutate func(*contribJob)) (contribJob, error) {
	job, _, err := s.updateIf(id, nil, mutate)
	return job, err
}

func (s *contribJobStore) updateStatusCallback(id int64, cond func(publishStatusCallback) bool, mutate func(*publishStatusCallback)) error {
	_, _, err := s.updateIf(id, func(j contribJob) bool { return cond(j.StatusCallback) }, func(j *contribJob) { mutate(&j.StatusCallback) })
	return err
}

func (s *contribJobStore) requeueStatusCallbacks() {
	jobs, err := s.list()
	if err != nil {
		return
	}
	for _, j := range jobs {
		s.callbacks.enqueue(j.ID, j.StatusCallback)
	}
}
