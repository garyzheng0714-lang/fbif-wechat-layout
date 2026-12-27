package main

// publish_external_drafts.go — 外发推送前检查与平台改稿。
//
// 2026-10-12 用户裁定：「标题超限（比如头条标题限制 30 个字，但我们写了 31 或 32 个字），
// 应该支持在群里 @ 对应的人，提醒去更换标题和封面图」「摘要字数超限也是同理」「能否直接在
// 卡片里改好？不过这里一定要做好引导，提示清楚要把什么改成什么」。
//
// 草稿存进平台后系统不再改它，所以检查放在存草稿前：每个平台按分发服务给的限制
// （distribution_platforms.go）查标题、摘要字数与封面尺寸，有问题这个平台先不推、不占
// 名额，记成「待修改」；审核卡（feishu_review_card_distribution.go）在这个平台的块里直接给出
// 现在是什么、要求多少、建议改成什么，并 @ 署名里的作者、对不上才 @ 分发负责人（publish_external_reminders.go）。
// 改的只是这个平台推出去的版本，公众号和网站上的文章不动。改好后马上重新检查，通过即推
// （auto 账号仍按平台配额排队）。

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	publishExternalIssueTitle   = "title"
	publishExternalIssueSummary = "summary"
	publishExternalIssueCover   = "cover"

	// 封面候选：只看正文前 15 张图，最多给 6 张（卡片里三张一行）。
	publishExternalCoverScan       = 15
	publishExternalCoverCandidates = 6
	// 上传的封面最多留几张（侧边栏可以多次上传）。
	publishExternalUploadedCovers = 3
)

// publishExternalDraft 一个平台推送前的待改项与人改过的值，按账号一条。
type publishExternalDraft struct {
	AccountID string `json:"account_id"`
	// 人给这个平台改过的值；空表示用文章原值。
	Title    string `json:"title,omitempty"`
	Summary  string `json:"summary,omitempty"`
	CoverURL string `json:"cover_url,omitempty"`
	EditedBy string `json:"edited_by,omitempty"`
	EditedAt string `json:"edited_at,omitempty"`
	// 最近一次推送前检查发现的问题；空表示可以推。
	Issues    []publishExternalIssue `json:"issues,omitempty"`
	CheckedAt string                 `json:"checked_at,omitempty"`
	// 检查时文章的标题/摘要/封面/正文摘要；文章变了就要重查，没变就不必每轮都去网站取稿。
	CheckedMaterial string `json:"checked_material,omitempty"`
	// 建议改成的标题/摘要（先在标点处截短，AI 缩写好了再换上）。
	SuggestedTitle   string `json:"suggested_title,omitempty"`
	SuggestedSummary string `json:"suggested_summary,omitempty"`
	SuggestedBy      string `json:"suggested_by,omitempty"` // cut / ai
	// PreparedFor 后台已为哪一次检查（CheckedAt）准备过 AI 建议与卡片图；同一次检查只准备一回。
	PreparedFor string `json:"prepared_for,omitempty"`
	// 可换的封面：正文里够大的图，加上侧边栏上传的图。
	Candidates []publishExternalCoverCandidate `json:"candidates,omitempty"`
	// Captions 超了这个平台图注上限的图注缩成的（原图注 → 缩写），推的时候按原图注换上；文章改了、对不上的不用
	// （publish_external_captions.go）。
	Captions map[string]string `json:"captions,omitempty"`
	// Images 超了这个平台正文图上限的动图压小转存的（原地址 → 压小的地址），推的时候按原地址换上
	// （publish_external_images.go）。
	Images map[string]string `json:"images,omitempty"`
}

type publishExternalIssue struct {
	Field   string `json:"field"`
	Current string `json:"current,omitempty"`
	Length  int    `json:"length,omitempty"`
	Min     int    `json:"min,omitempty"`
	Max     int    `json:"max,omitempty"`
	// 封面：现在的尺寸与平台下限；Missing 表示没有可用的封面。
	Width     int  `json:"width,omitempty"`
	Height    int  `json:"height,omitempty"`
	MinWidth  int  `json:"min_width,omitempty"`
	MinHeight int  `json:"min_height,omitempty"`
	Missing   bool `json:"missing,omitempty"`
}

// tooShort 标题不到平台下限；别的字数问题都是超了上限。
func (i publishExternalIssue) tooShort() bool {
	return i.Field == publishExternalIssueTitle && i.Length < i.Min
}

type publishExternalCoverCandidate struct {
	URL    string `json:"url"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	// 飞书卡片里展示用的图（按审核应用上传，换应用后重传）。
	ImgKey     string `json:"img_key,omitempty"`
	ImgApp     string `json:"img_app,omitempty"`
	UploadedBy string `json:"uploaded_by,omitempty"`
}

func externalDraftIndex(job publishJob, accountID string) int {
	accountID = strings.TrimSpace(accountID)
	for i, draft := range job.ExternalDistributionDrafts {
		if strings.TrimSpace(draft.AccountID) == accountID {
			return i
		}
	}
	return -1
}

func externalDraftFor(job publishJob, accountID string) (publishExternalDraft, bool) {
	if i := externalDraftIndex(job, accountID); i >= 0 {
		return job.ExternalDistributionDrafts[i], true
	}
	return publishExternalDraft{AccountID: strings.TrimSpace(accountID)}, false
}

func setExternalDraft(job *publishJob, draft publishExternalDraft) {
	if i := externalDraftIndex(*job, draft.AccountID); i >= 0 {
		job.ExternalDistributionDrafts[i] = draft
		return
	}
	job.ExternalDistributionDrafts = append(job.ExternalDistributionDrafts, draft)
}

// externalDraftMaterial 文章层面会影响检查结果的字段。
func externalDraftMaterial(job publishJob) string {
	material, _ := json.Marshal([]string{job.Title, job.Summary, job.CoverURL, job.ContentHash,
		strconv.FormatInt(job.ContentVersion, 10), strconv.FormatInt(job.ContentFrozenVersion, 10)})
	digest := sha256.Sum256(material)
	return fmt.Sprintf("sha256:%x", digest[:12])
}

// externalDraftBlocked 这个平台卡在待修改、文章和平台规则都没变：等人改，不必再去网站取稿重查。
// 平台规则改过（如 2026-10-13 头条号标题 20→30 字、10-20 英文数字算半个字）就重查一次，过了照常推：
// 标题按记下的那一句用现在的规则重算，结果不一样就是规则变了。
func externalDraftBlocked(job publishJob, target externalAccount) bool {
	draft, ok := externalDraftFor(job, target.ID)
	if !ok || len(draft.Issues) == 0 || draft.CheckedMaterial != externalDraftMaterial(job) {
		return false
	}
	profile := platformForAccount(target)
	for _, issue := range draft.Issues {
		switch issue.Field {
		case publishExternalIssueTitle:
			if again := profile.titleIssue(issue.Current); again == nil || *again != issue {
				return false
			}
		case publishExternalIssueSummary:
			if issue.Max != profile.SummaryMax {
				return false
			}
		case publishExternalIssueCover:
			if issue.MinWidth != profile.CoverMinWidth || issue.MinHeight != profile.CoverMinHeight {
				return false
			}
		}
	}
	return true
}

// externalJobNeedsFix 有平台待修改（还没推、卡在推送前检查）。
func externalJobNeedsFix(job publishJob) bool {
	for _, draft := range job.ExternalDistributionDrafts {
		if len(draft.Issues) > 0 {
			if _, pushed := externalLaneFor(job, draft.AccountID); !pushed {
				return true
			}
		}
	}
	return false
}

func runeLen(value string) int { return len([]rune(value)) }

// externalEffectiveTitle 推给这个平台的标题（人改过的优先）。
func externalEffectiveTitle(job publishJob, draft publishExternalDraft) string {
	if title := plaintext.CompactSpaces(draft.Title); title != "" {
		return title
	}
	return plaintext.CompactSpaces(job.Title)
}

func externalEffectiveSummary(job publishJob, draft publishExternalDraft) string {
	if summary := plaintext.CompactSpaces(draft.Summary); summary != "" {
		return summary
	}
	return plaintext.CompactSpaces(job.Summary)
}

// externalTextIssues 标题、摘要的字数检查（纯计算，卡片回调里也能当场重算）。
func externalTextIssues(job publishJob, profile distributionPlatform, draft publishExternalDraft) []publishExternalIssue {
	var issues []publishExternalIssue
	if issue := profile.titleIssue(externalEffectiveTitle(job, draft)); issue != nil {
		issues = append(issues, *issue)
	}
	if profile.SummaryMax > 0 {
		if summary := externalEffectiveSummary(job, draft); runeLen(summary) > profile.SummaryMax {
			issues = append(issues, publishExternalIssue{Field: publishExternalIssueSummary, Current: summary, Length: runeLen(summary), Max: profile.SummaryMax})
		}
	}
	return issues
}

// externalCoverIssue 封面检查：人换过封面就查那张；否则与推送同口径（chooseDistributionCover：公众号封面，
// 会插封面的平台以图开头时用开头那张，没有公众号封面才用正文第一张够大的图）。读不到尺寸的不拦。
func externalCoverIssue(job publishJob, profile distributionPlatform, draft publishExternalDraft, blocks []Block, imageMap map[string]string) *publishExternalIssue {
	if profile.CoverMinWidth <= 0 && profile.CoverMinHeight <= 0 {
		return nil
	}
	tooSmall := func(src string) *publishExternalIssue {
		width, height, ok := distributionImageSize(src)
		if !ok || profile.coverFits(width, height) {
			return nil
		}
		return &publishExternalIssue{Field: publishExternalIssueCover, Current: src, Width: width, Height: height,
			MinWidth: profile.CoverMinWidth, MinHeight: profile.CoverMinHeight}
	}
	if chosen := outbound.PublicMediaURL(strings.TrimSpace(draft.CoverURL)); chosen != "" {
		for _, candidate := range draft.Candidates {
			if candidate.URL == chosen && profile.coverFits(candidate.Width, candidate.Height) {
				return nil
			}
		}
		return tooSmall(chosen)
	}
	cover := prepareDistribution(blocks, imageMap, profile, wechatCoverURL(job, imageMap), "").Cover
	if cover == "" {
		return &publishExternalIssue{Field: publishExternalIssueCover, Missing: true,
			MinWidth: profile.CoverMinWidth, MinHeight: profile.CoverMinHeight}
	}
	return tooSmall(cover)
}

// externalPreflight 推送前按这个平台的规则检查（会读图片尺寸，只在后台调用）。返回问题、
// 以及有封面问题时可换的封面（正文里够大的图 + 之前上传过的图）。
func externalPreflight(job publishJob, target externalAccount, draft publishExternalDraft) ([]publishExternalIssue, []publishExternalCoverCandidate) {
	profile := platformForAccount(target)
	issues := externalTextIssues(job, profile, draft)
	blocks, imageMap, err := decodeDistributionSource(job.BlocksJSON, job.ImageMap)
	if err != nil {
		// 正文都解不开，交给构造 payload 那一步报错（受理前失败），这里不另记。
		return issues, nil
	}
	cover := externalCoverIssue(job, profile, draft, blocks, imageMap)
	if cover == nil {
		return issues, draft.Candidates
	}
	issues = append(issues, *cover)
	candidates := distributionCoverCandidates(blocks, imageMap, profile, publishExternalCoverScan, publishExternalCoverCandidates)
	return issues, mergeExternalCoverCandidates(candidates, draft.Candidates)
}

// mergeExternalCoverCandidates 新算的正文候选在前，保留旧的 img_key 与上传的图。
func mergeExternalCoverCandidates(fresh, previous []publishExternalCoverCandidate) []publishExternalCoverCandidate {
	byURL := map[string]publishExternalCoverCandidate{}
	for _, candidate := range previous {
		byURL[candidate.URL] = candidate
	}
	out := make([]publishExternalCoverCandidate, 0, len(fresh)+len(previous))
	seen := map[string]bool{}
	for _, candidate := range fresh {
		if old, ok := byURL[candidate.URL]; ok {
			candidate.ImgKey, candidate.ImgApp, candidate.UploadedBy = old.ImgKey, old.ImgApp, old.UploadedBy
		}
		seen[candidate.URL] = true
		out = append(out, candidate)
	}
	for _, candidate := range previous {
		if candidate.UploadedBy != "" && !seen[candidate.URL] {
			seen[candidate.URL] = true
			out = append(out, candidate)
		}
	}
	return out
}

// addExternalCoverCandidates 并进新量过的图；上传的图只留最近几张。
func addExternalCoverCandidates(current, added []publishExternalCoverCandidate) []publishExternalCoverCandidate {
	out := append([]publishExternalCoverCandidate(nil), current...)
	for _, candidate := range added {
		replaced := false
		for i := range out {
			if out[i].URL == candidate.URL {
				if candidate.UploadedBy == "" {
					candidate.UploadedBy = out[i].UploadedBy
				}
				candidate.ImgKey, candidate.ImgApp = out[i].ImgKey, out[i].ImgApp
				out[i], replaced = candidate, true
			}
		}
		if !replaced {
			out = append(out, candidate)
		}
	}
	uploaded := 0
	for i := len(out) - 1; i >= 0; i-- {
		if out[i].UploadedBy == "" {
			continue
		}
		if uploaded++; uploaded > publishExternalUploadedCovers {
			out = append(out[:i], out[i+1:]...)
		}
	}
	return out
}

// externalFallbackSuggestions 建议值的保底：在标点处截到平台上限。AI 缩写好了再换（publish_external_reminders.go）。
// 标题太短截不出来，不给保底。
func externalFallbackSuggestions(draft *publishExternalDraft) {
	for _, issue := range draft.Issues {
		switch issue.Field {
		case publishExternalIssueTitle:
			if issue.tooShort() {
				continue
			}
			if draft.SuggestedTitle == "" || runeLen(draft.SuggestedTitle) > issue.Max {
				draft.SuggestedTitle = truncateTitleAtPause(issue.Current, issue.Min, issue.Max)
				draft.SuggestedBy = "cut"
			}
		case publishExternalIssueSummary:
			if draft.SuggestedSummary == "" || runeLen(draft.SuggestedSummary) > issue.Max {
				draft.SuggestedSummary = truncateTitleAtPause(issue.Current, 1, issue.Max)
				draft.SuggestedBy = "cut"
			}
		}
	}
}

// recordExternalPreflight 把一次推送前检查的结果写进 draft（锁内调用）。
func recordExternalPreflight(job *publishJob, target externalAccount, issues []publishExternalIssue, candidates []publishExternalCoverCandidate, material, now string) {
	draft, _ := externalDraftFor(*job, target.ID)
	if draft.CheckedMaterial != material {
		// 文章改过：旧建议是按旧标题/摘要写的，作废重来。
		draft.SuggestedTitle, draft.SuggestedSummary, draft.SuggestedBy = "", "", ""
	}
	draft.Issues = issues
	draft.CheckedAt = now
	draft.CheckedMaterial = material
	draft.Candidates = candidates
	if len(issues) == 0 {
		draft.SuggestedTitle, draft.SuggestedSummary, draft.SuggestedBy = "", "", ""
	} else {
		externalFallbackSuggestions(&draft)
	}
	setExternalDraft(job, draft)
}

func externalIssueFields(issues []publishExternalIssue) map[string]publishExternalIssue {
	out := map[string]publishExternalIssue{}
	for _, issue := range issues {
		out[issue.Field] = issue
	}
	return out
}

// externalDraftEdit 一次人工修改（卡片表单或侧边栏）。nil 字段表示这次没改。
type externalDraftEdit struct {
	Title    *string
	Summary  *string
	CoverURL *string
	// Candidates 服务端刚量过尺寸的图（侧边栏选的正文图、上传的图），并进可选封面。
	Candidates  []publishExternalCoverCandidate
	coverUpload bool
}

var errExternalDraftNothingToEdit = errors.New("这个平台已经交给分发工具，内容不能再改")

// externalDraftLockedError 带上平台名的「不能再改」，errors.Is 仍认作 errExternalDraftNothingToEdit。
type externalDraftLockedError struct{ message string }

func (e *externalDraftLockedError) Error() string { return e.message }
func (e *externalDraftLockedError) Is(target error) bool {
	return target == errExternalDraftNothingToEdit
}

// externalDraftLocked 这个平台已经交出去、内容不能再改时报的错。
func externalDraftLocked(profile distributionPlatform) error {
	return &externalDraftLockedError{"这个平台已经交给分发工具，内容不能再改；要改请到" + profile.Name + "后台改"}
}

func applyExternalDraftText(job publishJob, profile distributionPlatform, draft publishExternalDraft, edit externalDraftEdit) (publishExternalDraft, error) {
	if edit.Title != nil {
		title := plaintext.CompactSpaces(*edit.Title)
		if title == "" {
			return draft, fmt.Errorf("%s标题不能为空", profile.Name)
		}
		if issue := profile.titleIssue(title); issue != nil && issue.tooShort() {
			return draft, fmt.Errorf("%s标题至少 %d 字%s，现在 %d 字", profile.Name, issue.Min, profile.titleCountParen(), issue.Length)
		} else if issue != nil {
			return draft, fmt.Errorf("%s标题最多 %d 字，现在 %d 字，还要删 %d 字", profile.Name, issue.Max, issue.Length, issue.Length-issue.Max)
		}
		if title == plaintext.CompactSpaces(job.Title) {
			title = ""
		}
		draft.Title = title
	}
	if edit.Summary != nil {
		summary := plaintext.CompactSpaces(*edit.Summary)
		if profile.SummaryMax > 0 && runeLen(summary) > profile.SummaryMax {
			n := runeLen(summary)
			return draft, fmt.Errorf("%s摘要最多 %d 字，现在 %d 字，还要删 %d 字", profile.Name, profile.SummaryMax, n, n-profile.SummaryMax)
		}
		if summary == plaintext.CompactSpaces(job.Summary) {
			summary = ""
		}
		draft.Summary = summary
	}
	return draft, nil
}

// 上传时仅允许略过仍有同一问题的单个文字字段。不能丢掉另一项修改，
// 也不能让已改好的旧文字替代本次无效输入，导致换图后立即推送。
func externalDraftWithText(job publishJob, target externalAccount, profile distributionPlatform, edit externalDraftEdit) (publishExternalDraft, error) {
	draft, _ := externalDraftFor(job, target.ID)
	edited, err := applyExternalDraftText(job, profile, draft, edit)
	if err != nil && edit.coverUpload && (edit.Title == nil || edit.Summary == nil) {
		for _, issue := range externalTextIssues(job, profile, draft) {
			if (edit.Title != nil && issue.Field == publishExternalIssueTitle) ||
				(edit.Summary != nil && issue.Field == publishExternalIssueSummary) {
				return draft, nil
			}
		}
	}
	return edited, err
}

// applyExternalDraftEdit 校验并写入修改，当场重算标题、摘要与封面问题（不读网络：封面只认
// 候选里记过尺寸的图）。返回修改后的 draft。
func applyExternalDraftEdit(job publishJob, target externalAccount, edit externalDraftEdit, actor string, now time.Time) (publishExternalDraft, error) {
	profile := platformForAccount(target)
	if lane, pushed := externalLaneFor(job, target.ID); pushed && !externalLaneEditable(lane) {
		return publishExternalDraft{}, externalDraftLocked(profile)
	}
	draft, err := externalDraftWithText(job, target, profile, edit)
	if err != nil {
		return draft, err
	}
	if len(edit.Candidates) > 0 {
		draft.Candidates = addExternalCoverCandidates(draft.Candidates, edit.Candidates)
	}
	issues := externalTextIssues(job, profile, draft)
	coverIssue, hadCoverIssue := externalIssueFields(draft.Issues)[publishExternalIssueCover]
	if edit.CoverURL != nil {
		chosen := strings.TrimSpace(*edit.CoverURL)
		var picked *publishExternalCoverCandidate
		for i := range draft.Candidates {
			if draft.Candidates[i].URL == chosen {
				picked = &draft.Candidates[i]
				break
			}
		}
		if picked == nil {
			return draft, errors.New("只能从给出的图片里选封面，或在侧边栏上传一张")
		}
		if !profile.coverFits(picked.Width, picked.Height) {
			return draft, fmt.Errorf("这张图 %d×%d，%s封面至少 %d×%d", picked.Width, picked.Height, profile.Name, profile.CoverMinWidth, profile.CoverMinHeight)
		}
		draft.CoverURL = chosen
	} else if hadCoverIssue && strings.TrimSpace(draft.CoverURL) == "" {
		issues = append(issues, coverIssue)
	}
	draft.Issues = issues
	draft.EditedBy = strings.TrimSpace(actor)
	draft.EditedAt = now.UTC().Format(time.RFC3339)
	return draft, nil
}

// submitExternalDraftEdit 卡片表单与侧边栏共用的唯一修改入口：锁内校验并写入，问题都清了就
// 立即安排推送——auto 账号挂回自动外发待办（按配额推），其余账号直接按卡片发起推送。
func (p *publishPipeline) submitExternalDraftEdit(jobID int64, accountID string, edit externalDraftEdit, actor string) (publishJob, error) {
	if publishWorkersPaused() {
		job, _ := p.store.ByID(jobID)
		return job, errPublishWorkersPaused
	}
	cfg, err := loadExternalTargets()
	if err != nil {
		return publishJob{}, err
	}
	job, err := p.store.ByID(jobID)
	if err != nil {
		return publishJob{}, err
	}
	target, ok := cfg.jobTarget(job, accountID)
	if !ok {
		return publishJob{}, errors.New("分发平台配置已变化，请使用最新卡片")
	}
	if strings.TrimSpace(actor) == "" {
		return publishJob{}, errors.New("修改必须由审核群成员或分发负责人发起")
	}
	var editErr error
	var saved publishExternalDraft
	updated, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		if eligibility := externalDistributionEligibility(current); eligibility != nil {
			editErr = eligibility
			return false
		}
		saved, editErr = applyExternalDraftEdit(current, target, edit, actor, pipelineNow(p))
		return editErr == nil
	}, func(current *publishJob) {
		setExternalDraft(current, saved)
		ready := len(saved.Issues) == 0
		if ready && target.Auto {
			if _, pushed := externalLaneFor(*current, target.ID); !pushed && current.ExternalDistributionAutoPending == "" {
				current.ExternalDistributionAutoPending = publishExternalAutoKindPublish
				current.ExternalDistributionAutoError = ""
			}
		}
		noteExternalReminderProgress(current)
		enqueueExternalDistributionCardUpdate(current)
	})
	if err != nil {
		return updated, err
	}
	if !swapped {
		if editErr != nil {
			return updated, editErr
		}
		return updated, errors.New("文章状态已变化，请使用最新卡片")
	}
	p.scheduleExternalDistributionCardUpdate(jobID)
	p.scheduleExternalReminder(jobID)
	if len(saved.Issues) > 0 {
		return updated, nil
	}
	if target.Auto {
		if _, pushed := externalLaneFor(updated, target.ID); !pushed {
			p.kickExternalAutoDistribution()
			return updated, nil
		}
	}
	// 非 auto 账号，或受理前失败的 auto 账号：人已经确认过，直接推这一个平台。
	pushed, pushErr := p.queueExternalDistribution(jobID, actor, "", externalQueueCard,
		map[string]bool{strings.TrimSpace(target.ID): true})
	if pushErr != nil && !errors.Is(pushErr, errExternalLanesNotQueued) && !errors.Is(pushErr, errExternalLanesNeedFix) {
		return pushed, pushErr
	}
	return pushed, nil
}

// externalDistributionDraftSignature 卡片版本里各平台待改项与改过的值：别人先改了，旧卡的表单就失效。
func externalDistributionDraftSignature(job publishJob) []string {
	out := make([]string, 0, len(job.ExternalDistributionDrafts))
	for _, draft := range job.ExternalDistributionDrafts {
		fields := make([]string, 0, len(draft.Issues))
		for _, issue := range draft.Issues {
			fields = append(fields, issue.Field)
		}
		material, _ := json.Marshal([]string{draft.AccountID, strings.Join(fields, ","), draft.Title, draft.Summary, draft.CoverURL, draft.EditedAt})
		digest := sha256.Sum256(material)
		out = append(out, fmt.Sprintf("%x", digest[:6]))
	}
	return out
}
