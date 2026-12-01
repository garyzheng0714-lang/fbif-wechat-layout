package main

// contrib_pipeline.go — 客户投稿这条线（2026-11-30 用户定：投稿先上 FoodTalks 测试站，审核卡发网站自动运营群）：
//
//	投稿系统交来冻结的一版 → 排版（和网页、文章同一个渲染器）、查风险（aiAssessRiskText，正文全文）
//	→ 写进 FoodTalks 测试站隐藏草稿（图用投稿系统的审稿图地址）→ 网站自动运营群出卡片（审核通过就发布；拒绝写原因推回投稿站，改完交新版再出一张卡）
//	→ 人点通过：从投稿系统取每张图、核对 sha256、传图床、读回再核对，换成图床地址后公开 → 状态推回投稿系统
//
// 和文章、快讯分开存（contrib_jobs.go），不进文章任务库，所以文章那边的外发、自动公开、首页轮播图、每周手改清单
// 从结构上碰不到投稿。只发测试站：代码里只取测试站的客户端，正式站等投稿栏目定了再开（框架方案待确认第 2 条）。
// FoodTalks 没有带条件的写入：每次写草稿、公开之前先读回来，和上次写完读回的那一份比，变了（有人在后台改过、
// 发过）就停下等人看，不覆盖。

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	contribConcurrent    = 2
	contribGiveUpAfter   = 24 * time.Hour
	contribImageMaxBytes = 12 << 20 // 投稿系统正文图 10 兆、封面 2 兆以内
	// contribCategorySourceType 来源类型仍按转载（SourceType 不动）；栏目不借转载那组，按投稿子类型放（contrib_category.go）。
	// 进不进首页、正式站开不开仍待用户定（框架方案待确认第 2 条）。
	contribCategorySourceType = 1
)

var contribRetryDelays = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}

// contribSiteAPI 投稿用到的 FoodTalks 接口（测试站客户端）。
type contribSiteAPI interface {
	CreateNews(ctx context.Context, n foodTalksNews) (int64, error)
	UpdateNews(ctx context.Context, n foodTalksNews) error
	GetNews(ctx context.Context, newsID int64) (foodTalksNewsDetail, error)
	PreviewToken(ctx context.Context, newsID int64) (string, error)
}

// contribCards 往网站自动运营群发投稿卡；卡上的封面要先传到发卡的应用。
type contribCards interface {
	flashCards
	appID() (string, error)
	uploadImage(ctx context.Context, data []byte) (string, error)
}

type contribPipeline struct {
	store      *contribJobStore
	render     func(ctx context.Context, c contribContent, member contribMember, ref contribImageRef) (publishRenderResult, error)
	risk       func(ctx context.Context, title, body, who string) (publishRiskAssessment, error)
	site       func() (contribSiteAPI, error)
	cards      contribCards
	fetchImage func(ctx context.Context, rawURL string) ([]byte, error)
	storeImage func(ctx context.Context, name, mime string, data []byte) (string, error)
	frontURL   string
	siteName   string
	now        func() time.Time

	*jobRunner
}

func newContribPipeline(store *contribJobStore) *contribPipeline {
	p := &contribPipeline{
		store:      store,
		render:     renderContribHTML,
		risk:       aiAssessRiskText,
		fetchImage: fetchContribImage,
		storeImage: storeContribImage,
		frontURL:   foodTalksSiteFrontURL(foodTalksSiteTest),
		siteName:   foodTalksSiteLabel(foodTalksSiteTest),
		now:        time.Now,
		site: func() (contribSiteAPI, error) {
			c, err := foodTalksClientForSite(foodTalksSiteTest)
			if err != nil {
				return nil, err
			}
			return c, nil
		},
	}
	p.jobRunner = newJobRunner(contribConcurrent, p.advance)
	return p
}

// renderContribHTML 投稿正文排成 FoodTalks 网站的样子：默认规则包、不出页脚（投稿的开头署名、文末声明还没定，
// 框架方案待确认第 9 条）、不算自家原创、出处写投稿公司。和投稿系统的假排版工具传的一样。
func renderContribHTML(ctx context.Context, c contribContent, member contribMember, ref contribImageRef) (publishRenderResult, error) {
	return callRenderService(ctx, contribRenderRequest(c, member, ref))
}

// contribRenderRequest 交给渲染服务的整份请求；testdata/contrib-render-request.json 存一份样例，Node 测试拿它真排一遍网站。
func contribRenderRequest(c contribContent, member contribMember, ref contribImageRef) map[string]any {
	return map[string]any{
		"title":      c.Title,
		"source":     "",
		"blocks":     c.layoutBlocks(ref),
		"isRepost":   false,
		"withFooter": false,
		"packId":     "ft-default",
		"ruleMode":   "latest",
		"provenance": articleProvenance{Original: false, Source: member.Company},
	}
}

func (p *contribPipeline) submit(sub contribSubmission) (contribJob, bool, error) {
	job, changed, err := p.store.submit(sub)
	if err == nil && changed {
		p.kick(job.ID)
	}
	return job, changed, err
}

// recover 启动时接着做没做完的，没送达的状态补推。
func (p *contribPipeline) recover() {
	if p == nil {
		return
	}
	p.store.requeueStatusCallbacks()
	p.store.callbacks.startSending()
	jobs, err := p.store.list()
	if err != nil {
		log.Printf("contrib: WARN 读投稿任务失败：%v", err)
		return
	}
	for _, j := range jobs {
		switch {
		case j.terminal(), j.Stage == contribStageFailed, j.Stage == contribStageReturned:
			continue
		// 待审核的卡在现在的群里、样子也没变就不动；上线换了卡片样子的，原位换新（stepCard → refreshCard）。
		case j.Stage == contribStageAwaitingReview && (p.cards == nil || (p.cardInReviewChat(j) && j.CardHash == reviewCardFingerprint(p.card(j)))):
			continue
		}
		if at, err := time.Parse(time.RFC3339, j.RetryAt); err == nil && at.After(p.now()) {
			p.scheduleAt(j.ID, at)
			continue
		}
		p.kick(j.ID)
	}
}

func (p *contribPipeline) advance(id int64) {
	for i := 0; i < 6; i++ {
		job, err := p.store.byID(id)
		if err != nil {
			log.Printf("contrib: WARN #%d %v", id, err)
			return
		}
		var stepErr error
		switch job.Stage {
		case contribStageReceived:
			stepErr = p.stepPrepare(job)
		case contribStageStaging:
			stepErr = p.stepStage(job)
		case contribStageAwaitingReview:
			p.stepCard(job)
			return
		case contribStagePublishing:
			stepErr = p.stepPublish(job)
		default:
			p.refreshCard(job)
			return
		}
		if stepErr != nil {
			p.fail(job, stepErr)
			return
		}
	}
}

// errContribNeedsPerson 自己重试没用、要人看的（建草稿结果不确定、后台有人改过）。
var errContribNeedsPerson = errors.New("要人看")

func (p *contribPipeline) fail(job contribJob, cause error) {
	now := p.now()
	since := now
	if t, err := time.Parse(time.RFC3339, job.FailingSince); err == nil {
		since = t
	}
	giveUp := errors.Is(cause, errContribNeedsPerson) || now.Sub(since) >= contribGiveUpAfter
	retryAt := now.Add(contribRetryDelays[min(job.Failures, len(contribRetryDelays)-1)])
	updated, err := p.store.update(job.ID, func(j *contribJob) {
		if j.Failures == 0 {
			j.FailingSince = now.UTC().Format(time.RFC3339)
		}
		j.Failures++
		j.Error = truncateRunes(cause.Error(), 500)
		j.FailedStage = job.Stage
		j.RetryAt = ""
		if giveUp {
			j.Stage = contribStageFailed
		} else {
			j.RetryAt = retryAt.UTC().Format(time.RFC3339)
		}
	})
	if err != nil {
		log.Printf("contrib: WARN #%d 记失败也没记上：%v（原因：%v）", job.ID, err, cause)
		return
	}
	log.Printf("contrib: #%d %s 没成（第 %d 次）：%v", job.ID, job.Stage, updated.Failures, cause)
	if giveUp {
		p.refreshCard(updated)
		return
	}
	p.scheduleAt(job.ID, retryAt)
}

// stepPrepare 排版、查风险、组装整套待发内容并算指纹。
func (p *contribPipeline) stepPrepare(job contribJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	if reason := job.Content.missing(); reason != "" {
		return fmt.Errorf("%w：投稿缺东西（%s）", errContribNeedsPerson, reason)
	}
	rendered, err := p.render(ctx, job.Content, job.Member, contribRefStored)
	if err != nil {
		return fmt.Errorf("排版：%w", err)
	}
	content, _ := publishSiteTocForContent(rendered.HTML, false)
	risk, err := p.risk(ctx, job.Content.Title, job.Content.plainText(), "contrib "+job.DraftID)
	if err != nil {
		return fmt.Errorf("风险检查：%w", err)
	}
	version := job.Version
	_, swapped, err := p.store.updateIf(job.ID, func(j contribJob) bool {
		return j.Stage == contribStageReceived && j.Version == version
	}, func(j *contribJob) {
		j.HTML = content
		j.RenderHash = rendered.OutputHash
		j.Risk = &risk
		j.FinalHash = contribFinalHash(*j)
		j.Stage = contribStageStaging
		j.clearFailure()
	})
	if err == nil && !swapped {
		log.Printf("contrib: #%d 排版时换了版本，丢掉这次结果", job.ID)
	}
	return err
}

// contribFinalHash 整套待发内容的指纹（框架方案 9.1）：标题、子类型、摘要、来源、署名、封面、图片、正文一起算，
// 图按内容的 sha256 记，批准后换成图床地址指纹不变。
func contribFinalHash(j contribJob) string {
	images := make([]string, 0, len(j.Images))
	for _, id := range j.Content.imageIDs() {
		images = append(images, j.Images[id].SHA256)
	}
	raw, _ := json.Marshal(map[string]any{
		"version": j.Version, "title": j.Content.Title, "subtype": j.Content.Subtype, "summary": contribSummary(j),
		"sourceName": contribSourceName(j), "author": strings.TrimSpace(j.Content.Author),
		"cover": j.Images[j.Content.CoverImageID].SHA256, "images": images, "html": j.HTML,
	})
	sum := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func contribSourceName(j contribJob) string {
	return strings.TrimSpace(firstNonEmpty(strings.TrimSpace(j.Content.SourceName), j.Member.Company))
}

// contribSummary 客户写的摘要；没写取正文前 100 字（同文章的兜底）。
func contribSummary(j contribJob) string {
	if s := strings.TrimSpace(j.Content.Summary); s != "" {
		return s
	}
	return truncateRunes(strings.Join(strings.Fields(j.Content.plainText()), " "), 100)
}

// buildNews 写进 FoodTalks 的一整份；urls 是每张图这次用的地址（草稿用审稿图地址，公开用图床地址）。
func (p *contribPipeline) buildNews(j contribJob, status int, urls map[string]string) (foodTalksNews, error) {
	html, err := withContribImageURLs(j.HTML, urls)
	if err != nil {
		return foodTalksNews{}, err
	}
	content, toc := publishSiteTocForContent(html, false)
	primary, categories, err := contribCategoryIDsFor(j.Content.Subtype, foodTalksSiteTest)
	if err != nil {
		return foodTalksNews{}, err
	}
	title := strings.TrimSpace(j.Content.Title)
	return foodTalksNews{
		ID:                j.NewsID,
		Title:             title,
		CoverImg:          urls[j.Content.CoverImageID],
		SourceType:        contribCategorySourceType,
		SourceName:        contribSourceName(j),
		Author:            strings.TrimSpace(j.Content.Author),
		Summary:           contribSummary(j),
		PublishStatus:     status,
		IsPublic:          1,
		IsLatest:          1,
		ImgPreviewEnable:  true,
		CommentEnable:     1,
		Content:           content,
		TOC:               toc,
		PublishTime:       sitePublishTime(j.CreatedAt, p.now()),
		PrimaryCategoryID: primary,
		CategoryIDs:       categories,
		Language:          "ZH",
		SEOTitle:          title + "-FoodTalks全球食品资讯",
	}, nil
}

func contribReviewURLs(j contribJob) map[string]string {
	urls := make(map[string]string, len(j.Images))
	for id, img := range j.Images {
		urls[id] = img.URL
	}
	return urls
}

// contribNewsFingerprint 后台这篇现在的样子（读回来的状态、标题、正文），用来认「有没有人在后台动过」。
func contribNewsFingerprint(d foodTalksNewsDetail) string {
	sum := sha256.Sum256([]byte(strconv.Itoa(d.PublishStatus) + "\x00" + d.Title + "\x00" + d.Content))
	return hex.EncodeToString(sum[:])
}

// checkUntouched 写之前读回来：还是上次写完的样子才往下写。
func (p *contribPipeline) checkUntouched(ctx context.Context, site contribSiteAPI, j contribJob) error {
	d, err := site.GetNews(ctx, j.NewsID)
	if err != nil {
		return fmt.Errorf("读回测试站 %d：%w", j.NewsID, err)
	}
	if j.StagedFingerprint != "" && contribNewsFingerprint(d) != j.StagedFingerprint {
		return fmt.Errorf("%w：测试站后台这篇（%d）和上次写进去的不一样了，有人改过或发过，先去后台核对", errContribNeedsPerson, j.NewsID)
	}
	if d.PublishStatus == foodTalksPublishStatusPublished {
		return fmt.Errorf("%w：测试站后台这篇（%d）已经公开了", errContribNeedsPerson, j.NewsID)
	}
	return nil
}

// stepStage 写进测试站隐藏草稿：一篇投稿只建一次，以后的版本更新同一篇。
func (p *contribPipeline) stepStage(job contribJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	site, err := p.site()
	if err != nil {
		return err
	}
	if job.NewsID == 0 && job.StagingIntentAt != "" {
		return fmt.Errorf("%w：上次建测试站草稿没等到结果，不知道建没建成；去测试站后台按标题「%s」找，确认没有再重跑", errContribNeedsPerson, job.Content.Title)
	}
	news, err := p.buildNews(job, foodTalksPublishStatusDraft, contribReviewURLs(job))
	if err != nil {
		return err
	}
	newsID := job.NewsID
	if newsID == 0 {
		if _, err := p.store.update(job.ID, func(j *contribJob) { j.StagingIntentAt = p.now().UTC().Format(time.RFC3339) }); err != nil {
			return err
		}
		newsID, err = site.CreateNews(ctx, news)
		if err != nil {
			if foodTalksCreateDefinitelyFailed(err) {
				_, _ = p.store.update(job.ID, func(j *contribJob) { j.StagingIntentAt = "" })
				return fmt.Errorf("建测试站草稿：%w", err)
			}
			return fmt.Errorf("%w：建测试站草稿结果不确定（%v）；去测试站后台按标题「%s」找", errContribNeedsPerson, err, job.Content.Title)
		}
		if _, err := p.store.update(job.ID, func(j *contribJob) { j.NewsID = newsID }); err != nil {
			return err
		}
	} else {
		if err := p.checkUntouched(ctx, site, job); err != nil {
			return err
		}
		if err := site.UpdateNews(ctx, news); err != nil {
			return fmt.Errorf("更新测试站草稿：%w", err)
		}
	}
	d, err := site.GetNews(ctx, newsID)
	if err != nil {
		return fmt.Errorf("读回测试站草稿：%w", err)
	}
	version := job.Version
	_, _, err = p.store.updateIf(job.ID, func(j contribJob) bool { return j.Stage == contribStageStaging && j.Version == version },
		func(j *contribJob) {
			j.StagedVersion = version
			j.StagedFingerprint = contribNewsFingerprint(d)
			j.Stage = contribStageAwaitingReview
			j.clearFailure()
		})
	return err
}

// foodTalksCreateDefinitelyFailed FoodTalks 明确回了错（业务码不为 0、4xx），这次肯定没建成，可以重来。
func foodTalksCreateDefinitelyFailed(err error) bool {
	var apiErr *foodTalksAPIError
	return errors.As(err, &apiErr) || errors.Is(err, errFoodTalksUnauthorized) || errors.Is(err, errFoodTalksGatewayBlocked)
}

func (p *contribPipeline) cardInReviewChat(j contribJob) bool {
	return p.cards != nil && j.CardMessageID != "" && j.CardChatID == p.cards.chatID()
}

// stepCard 这一版的卡还没发就发一张新的（批次加一）。同一版的旧卡（换了群、重发）原位改成作废；
// 上一版的卡已经是拒绝了、写着原因，不动它，群里留着每次拒绝的记录（2026-12-01 第二次提交时旧卡被改成作废）。
func (p *contribPipeline) stepCard(job contribJob) {
	if p.cards == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	job = p.cardCover(ctx, job)
	if p.cardInReviewChat(job) && job.CardBatch > 0 && job.CardVersion == job.Version {
		p.refreshCard(job)
		return
	}
	old := job
	next := job
	next.CardBatch++
	card := p.card(next)
	msgID, err := p.cards.send(ctx, card)
	if err != nil {
		log.Printf("contrib: WARN #%d 发卡没成：%v", job.ID, err)
		p.scheduleAt(job.ID, p.now().Add(5*time.Minute))
		return
	}
	chat, hash := p.cards.chatID(), reviewCardFingerprint(card)
	if _, err := p.store.update(job.ID, func(j *contribJob) {
		j.CardMessageID, j.CardChatID, j.CardBatch, j.CardVersion, j.CardHash = msgID, chat, next.CardBatch, job.Version, hash
	}); err != nil {
		log.Printf("contrib: WARN #%d 卡发出去了但没记上：%v", job.ID, err)
	}
	if old.CardMessageID != "" && old.CardMessageID != msgID && old.CardVersion == job.Version {
		if err := p.cards.update(ctx, old.CardMessageID, buildContribVoidCard(old, p.siteName)); err != nil {
			log.Printf("contrib: WARN #%d 旧卡改成作废没成（旧卡按钮照样点不动）：%v", job.ID, err)
		}
	}
}

// 封面缩略图按投稿规范建议的封面尺寸裁（500×344），审核人看到的就是列表里那样。
const contribCoverThumbWidth, contribCoverThumbHeight = 500, 344

// cardCover 发卡前把封面缩略图传到发卡的应用；传过的（同一张封面、同一个应用）不再传。
// 新版没有封面就去掉；取不到、对不上摘要、传不上都只是卡上不带封面，卡照发。
func (p *contribPipeline) cardCover(ctx context.Context, job contribJob) contribJob {
	app, err := p.cards.appID()
	if err != nil {
		return job
	}
	cover := contribCardCover{}
	if img, ok := job.Images[job.Content.CoverImageID]; ok {
		if job.CardCover.Key != "" && job.CardCover.App == app && job.CardCover.SHA256 == img.SHA256 {
			return job
		}
		coverCtx, cancel := context.WithTimeout(ctx, 15*time.Second) // 留出发卡的时间
		key, err := p.uploadCover(coverCtx, img)
		cancel()
		if err != nil {
			log.Printf("contrib: WARN #%d 卡上的封面没传成，先不带封面：%v", job.ID, err)
		} else {
			cover = contribCardCover{Key: key, App: app, SHA256: img.SHA256}
		}
	}
	if cover == job.CardCover {
		return job
	}
	updated, err := p.store.update(job.ID, func(j *contribJob) { j.CardCover = cover })
	if err != nil {
		log.Printf("contrib: WARN #%d 封面记不上：%v", job.ID, err)
		job.CardCover = cover
		return job
	}
	return updated
}

func (p *contribPipeline) uploadCover(ctx context.Context, img contribImage) (string, error) {
	data, err := p.fetchImage(ctx, img.URL)
	if err != nil {
		return "", err
	}
	if sha256Hex(data) != img.SHA256 {
		return "", errors.New("取到的封面和交稿时的不是同一张")
	}
	thumb, err := cropFeishuCoverJPEG(data, contribCoverThumbWidth, contribCoverThumbHeight)
	if err != nil {
		return "", err
	}
	return p.cards.uploadImage(ctx, thumb)
}

func (p *contribPipeline) card(j contribJob) map[string]any {
	return buildContribCard(j, p.siteName, contribPreviewURL(j.ID, j.Version))
}

func (p *contribPipeline) refreshCard(j contribJob) {
	if p.cards == nil || j.CardMessageID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	card := p.card(j)
	if err := p.cards.update(ctx, j.CardMessageID, card); err != nil {
		log.Printf("contrib: WARN #%d 更新卡片没成：%v", j.ID, err)
		return
	}
	hash := reviewCardFingerprint(card)
	_, _ = p.store.update(j.ID, func(cur *contribJob) { cur.CardHash = hash })
}

// contribDecisionBlocked 卡片上的按钮还认不认：只认待审核、同一版、同一批卡。
func contribDecisionBlocked(j contribJob, version, batch int) string {
	switch {
	case j.Stage == contribStagePublishing || j.Stage == contribStagePublished:
		return "已经通过了"
	case j.Stage == contribStageReturned:
		return "已经拒绝了"
	case j.Stage != contribStageAwaitingReview:
		return "这篇现在不能审（" + contribStageLabel(j.Stage) + "）"
	case j.Version != version || j.CardBatch != batch:
		return "卡片不是最新的，请用最新那张"
	}
	return ""
}

func (p *contribPipeline) approve(id int64, version, batch int, operator string) (contribJob, error) {
	cond := func(j contribJob) bool {
		return contribDecisionBlocked(j, version, batch) == "" && j.Risk != nil && j.Risk.Level != publishRiskBlock
	}
	now := p.now().UTC().Format(time.RFC3339)
	updated, swapped, err := p.store.updateIf(id, cond, func(j *contribJob) {
		j.Stage = contribStagePublishing
		j.ReviewedBy, j.ReviewedAt = operator, now
		j.clearFailure()
	})
	if err != nil {
		return contribJob{}, err
	}
	if !swapped {
		if reason := contribDecisionBlocked(updated, version, batch); reason != "" {
			return updated, errors.New(reason)
		}
		return updated, errors.New("风险检查判了不能发，只能拒绝")
	}
	p.kick(id)
	return updated, nil
}

// returnForRevision 拒绝，必须写原因：推回投稿站给投稿人看，他改完交新版；原因记进 Returns，新卡上列出来。
func (p *contribPipeline) returnForRevision(id int64, version, batch int, reason, operator string) (contribJob, error) {
	reason = truncateRunes(strings.TrimSpace(reason), 500)
	if reason == "" {
		return contribJob{}, errors.New("拒绝要写原因，投稿人会照着改")
	}
	now := p.now().UTC().Format(time.RFC3339)
	updated, swapped, err := p.store.updateIf(id, func(j contribJob) bool { return contribDecisionBlocked(j, version, batch) == "" },
		func(j *contribJob) {
			j.Stage = contribStageReturned
			j.Reason = reason
			j.Returns = append(j.Returns, contribReturn{Version: j.Version, Reason: reason, By: operator, At: now})
			j.ReviewedBy, j.ReviewedAt = operator, now
		})
	if err != nil {
		return contribJob{}, err
	}
	if !swapped {
		return updated, errors.New(contribDecisionBlocked(updated, version, batch))
	}
	return updated, nil
}

// stepPublish 转存图片（核对 sha256，传完读回再核对）→ 读回确认后台没人动过 → 公开 → 读回确认公开了。
func (p *contribPipeline) stepPublish(job contribJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	site, err := p.site()
	if err != nil {
		return err
	}
	for _, id := range job.Content.imageIDs() {
		if job.Mirrored[id] != "" {
			continue
		}
		img, ok := job.Images[id]
		if !ok {
			return fmt.Errorf("%w：图 %s 不在这一版的图片清单里", errContribNeedsPerson, id)
		}
		stored, err := p.mirrorImage(ctx, job.DraftID, id, img)
		if err != nil {
			return err
		}
		if job, err = p.store.update(job.ID, func(j *contribJob) {
			if j.Mirrored == nil {
				j.Mirrored = map[string]string{}
			}
			j.Mirrored[id] = stored
		}); err != nil {
			return err
		}
	}
	if job.StagedFingerprint == "" || job.NewsID == 0 {
		return fmt.Errorf("%w：这一版还没写进测试站草稿", errContribNeedsPerson)
	}
	if err := p.checkUntouched(ctx, site, job); err != nil {
		return err
	}
	news, err := p.buildNews(job, foodTalksPublishStatusPublished, job.Mirrored)
	if err != nil {
		return err
	}
	if err := site.UpdateNews(ctx, news); err != nil {
		return fmt.Errorf("公开：%w", err)
	}
	d, err := site.GetNews(ctx, job.NewsID)
	if err != nil {
		return fmt.Errorf("公开后读回：%w", err)
	}
	if d.PublishStatus != foodTalksPublishStatusPublished {
		return fmt.Errorf("公开后读回还不是公开状态（%d）", d.PublishStatus)
	}
	updated, err := p.store.update(job.ID, func(j *contribJob) {
		j.Stage = contribStagePublished
		j.ArticleURL = p.frontURL + "/news/" + strconv.FormatInt(j.NewsID, 10)
		j.PublishedAt = p.now().UTC().Format(time.RFC3339)
		j.StagedFingerprint = contribNewsFingerprint(d)
		j.clearFailure()
	})
	if err != nil {
		return err
	}
	log.Printf("contrib: #%d 已公开在 %s：%s", updated.ID, p.siteName, updated.ArticleURL)
	p.refreshCard(updated)
	return nil
}

// mirrorImage 从投稿系统取这张图，sha256 对上才传图床，传完读回来再对一次。
func (p *contribPipeline) mirrorImage(ctx context.Context, draftID, id string, img contribImage) (string, error) {
	data, err := p.fetchImage(ctx, img.URL)
	if err != nil {
		return "", fmt.Errorf("取图 %s：%w", id, err)
	}
	if got := sha256Hex(data); got != img.SHA256 {
		return "", fmt.Errorf("%w：图 %s 取回来的和交稿时记的不一样（sha256 %s，应为 %s）", errContribNeedsPerson, id, got[:12], img.SHA256[:12])
	}
	mime := http.DetectContentType(data)
	ext := map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif"}[mime]
	if ext == "" {
		return "", fmt.Errorf("%w：图 %s 不是 jpg、png、gif（%s）", errContribNeedsPerson, id, mime)
	}
	stored, err := p.storeImage(ctx, "contrib-"+draftID+"-"+id+ext, mime, data)
	if err != nil {
		return "", fmt.Errorf("传图 %s：%w", id, err)
	}
	back, err := p.fetchImage(ctx, stored)
	if err != nil {
		return "", fmt.Errorf("读回图 %s：%w", id, err)
	}
	if sha256Hex(back) != img.SHA256 {
		return "", fmt.Errorf("%w：图 %s 传上图床后读回来不是同一张（%s）", errContribNeedsPerson, id, stored)
	}
	return stored, nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

var contribImageClient = &http.Client{
	Timeout:       60 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// contribReviewImagePrefixes 投稿系统审稿图的地址前缀：测试站挂在 /test 下；正式站上线时在根上，到时再加 /files/review/。
var contribReviewImagePrefixes = []string{"/test/files/review/"}

const contribSiteHost = "mp.foodtalks.cn" // 投稿系统的网址

// contribReviewImageURLAllowed 交稿时的图只许是投稿系统的审稿图。
func contribReviewImageURLAllowed(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host != contribSiteHost || u.Fragment != "" ||
		strings.Contains(u.Path, "..") || u.RawPath != "" {
		return false
	}
	for _, prefix := range contribReviewImagePrefixes {
		if strings.HasPrefix(u.Path, prefix) && len(u.Path) > len(prefix) {
			return true
		}
	}
	return false
}

func fetchContribImage(ctx context.Context, rawURL string) ([]byte, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, errors.New("图片地址不对")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "FBIF-layout-contrib/1")
	resp, err := contribImageClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		return nil, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	data, err := readBoundedBody(resp.Body, contribImageMaxBytes)
	if err != nil {
		return nil, err
	}
	return data, nil
}

func storeContribImage(ctx context.Context, name, mime string, data []byte) (string, error) {
	results, err := ossUploadByBase64Images(ctx, map[string]string{name: "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data)})
	if err != nil {
		return "", err
	}
	stored := publicMediaURL(strings.TrimSpace(results[name]))
	if stored == "" {
		return "", errors.New("图床没回地址")
	}
	return stored, nil
}

// retry 失败的从失败那一步接着做（管理员确认过后台的情况再点）。建草稿结果不确定的，确认后台没有才重跑。
func (p *contribPipeline) retry(id int64) (contribJob, error) {
	updated, swapped, err := p.store.updateIf(id, func(j contribJob) bool { return j.Stage == contribStageFailed }, func(j *contribJob) {
		stage := j.FailedStage
		if stage == "" {
			stage = contribStageReceived
		}
		if stage == contribStageStaging && j.NewsID == 0 {
			j.StagingIntentAt = "" // 管理员确认过测试站后台没有这篇
		}
		if stage == contribStageStaging || stage == contribStagePublishing {
			j.StagedFingerprint = "" // 管理员核对过后台，按现在的样子接着写
		}
		j.Stage = stage
		j.clearFailure()
	})
	if err != nil {
		return contribJob{}, err
	}
	if !swapped {
		return updated, errors.New("只有失败的能重跑，这篇是" + contribStageLabel(updated.Stage))
	}
	p.kick(id)
	return updated, nil
}

func contribStageLabel(stage string) string {
	switch stage {
	case contribStageReceived:
		return "排版、查风险中"
	case contribStageStaging:
		return "写进测试站草稿中"
	case contribStageAwaitingReview:
		return "待审核"
	case contribStageReturned:
		return "已拒绝，等投稿人改"
	case contribStagePublishing:
		return "发布中"
	case contribStagePublished:
		return "已发布"
	case contribStageFailed:
		return "没成，等人看"
	}
	return stage
}
