package main

// contrib_pipeline.go — 客户投稿的一条线（2026-11-30 先上 FoodTalks 测试站；2026-12-03 用户定开正式站，
// 两条线各装一个 contribPipeline，见 contrib_line.go），审核卡都发网站自动运营群：
//
//	投稿系统交来冻结的一版 → 排版（和网页、文章同一个渲染器）、查风险（aiAssessRiskText，正文全文；查不成照样出卡）
//	→ 写进这条线那个 FoodTalks 站的隐藏草稿（图用投稿系统的审稿图地址）→ 网站自动运营群出卡片（审核通过就发布；拒绝写原因推回投稿站，改完交新版再出一张卡）
//	→ 人点通过：从投稿系统取每张图、每段视频，核对 sha256、传图床、读回再核对，换成图床地址后公开 → 状态推回投稿系统
//
// 和文章、快讯分开存（contrib_jobs.go），不进文章任务库，所以文章那边的外发、自动公开、首页轮播图、每周手改清单
// 从结构上碰不到投稿。FoodTalks 客户端只经 p.site 取，p.site 只是这条线的 siteClient。
// FoodTalks 没有带条件的写入：每次写草稿、公开之前先读回来，和上次写完读回的那一份比，变了（有人在后台改过、
// 发过）就停下等人看，不覆盖。
//
// 客户快讯（2026-12-14，框架方案 9.6 节）走同一条线、同一张卡、同样人点：待审期间不碰 FoodTalks（不建隐藏草稿），
// 点通过以后转存图片和视频、同站资讯快讯一起查重、先记尝试再用快讯新建接口建成即公开，读回在架才算发布（publishFlash）。
// 不进快讯任务库，不调模型写稿，不加 AI 说明，没有自动发布。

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
	// 进首页最新资讯（IsLatest，2026-12-03 用户定，框架方案待确认第 2 条）。
	contribCategorySourceType = 1
)

var contribRetryDelays = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 30 * time.Minute}

// contribSiteAPI 投稿用到的 FoodTalks 接口（这条线那个站的客户端）：资讯用前四个，客户快讯用后三个（foodtalks_flash.go）。
type contribSiteAPI interface {
	siteReader
	CreateNews(ctx context.Context, n foodTalksNews) (int64, error)
	UpdateNews(ctx context.Context, n foodTalksNews) error
	GetNews(ctx context.Context, newsID int64) (foodTalksNewsDetail, error)
	PreviewToken(ctx context.Context, newsID int64) (string, error)
	CreateFlash(ctx context.Context, f foodTalksNewFlash) (int64, error)
	GetFlash(ctx context.Context, id int64) (foodTalksFlash, error)
	SearchFlashes(ctx context.Context, title string, size int) ([]foodTalksFlash, error)
}

// contribCards 往网站自动运营群发投稿卡；卡上的封面要先传到发卡的应用。
type contribCards interface {
	flashCards
	appID() (string, error)
	uploadImage(ctx context.Context, data []byte) (string, error)
}

type contribPipeline struct {
	catalog    *siteCatalog
	line       contribLine
	store      *contribJobStore
	render     func(ctx context.Context, c contribContent, member contribMember, ref contribImageRef) (publishRenderResult, error)
	risk       func(ctx context.Context, title, body, who string) (publishRiskAssessment, error)
	site       func() (contribSiteAPI, error)
	cards      contribCards
	fetchImage func(ctx context.Context, rawURL string) ([]byte, error)
	storeImage func(ctx context.Context, name, mime string, data []byte) (string, error)
	// mirrorVideo 把一段投稿视频转存到图床，返回读回核对过的公开地址（contrib_video.go）；name 不带扩展名。
	mirrorVideo func(ctx context.Context, name string, v contribVideo) (string, error)
	now         func() time.Time

	*jobRunner
}

func newContribPipeline(line contribLine, store *contribJobStore, sites foodTalksClients) *contribPipeline {
	p := &contribPipeline{
		line:        line,
		store:       store,
		render:      renderContribHTML,
		risk:        aiAssessRiskText,
		fetchImage:  fetchContribImage,
		storeImage:  storeContribImage,
		mirrorVideo: contribVideoMirror{client: contribVideoClient}.mirror,
		now:         time.Now,
		site:        line.siteClient(sites),
	}
	p.jobRunner = newJobRunner(contribConcurrent, p.advance)
	return p
}

func (p *contribPipeline) logf(format string, args ...any) {
	log.Printf("contrib "+p.line.name+": "+format, args...)
}

// renderContribHTML 投稿正文排成 FoodTalks 网站的样子：默认规则包、不出页脚（开头、结尾都不加固定文字，不加署名、
// 不加免责声明，2026-12-03 用户定，框架方案待确认第 9 条）、不算自家原创、出处写投稿公司。作者写的照原样排（asWritten）：
// 不按公众号的规矩切文末导流段、不补也不改写「本文为…原创」声明、不删署名行（2026-12-03 用户：测试站复刻稿文末声明被改成
// FBIF 原创、后面的商务合作和二维码全没了，「这些毛病全部都要改」）。和投稿系统的假排版工具传的一样。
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
		"asWritten":  true,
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
		p.logf("WARN 读投稿任务失败：%v", err)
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
			p.logf("WARN #%d %v", id, err)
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
		p.logf("WARN #%d 记失败也没记上：%v（原因：%v）", job.ID, err, cause)
		return
	}
	p.logf("#%d %s 没成（第 %d 次）：%v", job.ID, job.Stage, updated.Failures, cause)
	if giveUp {
		p.refreshCard(updated)
		return
	}
	p.scheduleAt(job.ID, retryAt)
}

// stepPrepare 排版、查风险、组装整套待发内容并算指纹。查风险查不成也往下走、照样出卡（riskOrFallback），
// 它等多久由模型调用自己管（aiCallMaxDuration），不和排版共用一个时限。
func (p *contribPipeline) stepPrepare(job contribJob) error {
	if reason := job.Content.missing(); reason != "" {
		return fmt.Errorf("%w：投稿缺东西（%s）", errContribNeedsPerson, reason)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	rendered, err := p.render(ctx, job.Content, job.Member, contribRefStored)
	cancel()
	if err != nil {
		return fmt.Errorf("排版：%w", err)
	}
	content, _ := publishSiteTocForContent(rendered.HTML, false)
	risk := riskOrFallback(p.risk(context.Background(), job.Content.Title, riskBodyText(rendered.HTML), "contrib "+job.DraftID))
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
		p.logf("#%d 排版时换了版本，丢掉这次结果", job.ID)
	}
	return err
}

// contribFinalHash 整套待发内容的指纹（框架方案 9.1）：标题、子类型、摘要、来源、署名、封面、图片、视频、正文一起算，
// 图和视频按内容的 sha256 记，批准后换成图床地址指纹不变。没有视频的稿不带 videos，和以前算的一样。
// 客户快讯没有封面、FoodTalks 快讯没有摘要，这两样不算，另带 kind，和资讯的指纹分得开。
func contribFinalHash(j contribJob) string {
	images := make([]string, 0, len(j.Images))
	for _, id := range j.Content.imageIDs() {
		images = append(images, j.Images[id].SHA256)
	}
	fields := map[string]any{
		"version": j.Version, "title": j.Content.Title, "subtype": j.Content.Subtype, "summary": contribSummary(j),
		"sourceName": contribSourceName(j), "author": strings.TrimSpace(j.Content.Author),
		"cover": j.Images[j.Content.CoverImageID].SHA256, "images": images, "html": j.HTML,
	}
	if ids := j.Content.videoIDs(); len(ids) > 0 {
		videos := make([]string, 0, len(ids))
		for _, id := range ids {
			videos = append(videos, j.Videos[id].SHA256)
		}
		fields["videos"] = videos
	}
	if j.flash() {
		delete(fields, "cover")
		delete(fields, "summary")
		fields["kind"] = contribKindFlash
	}
	raw, _ := json.Marshal(fields)
	sum := sha256.Sum256(raw)
	return "sha256:" + hex.EncodeToString(sum[:])
}

func contribSourceName(j contribJob) string {
	return strings.TrimSpace(firstNonEmpty(strings.TrimSpace(j.Content.SourceName), j.Member.Company))
}

// contribSummary 客户写的摘要；没写取正文前 100 字（同文章的兜底），图片、视频的说明不算。
func contribSummary(j contribJob) string {
	if s := strings.TrimSpace(j.Content.Summary); s != "" {
		return s
	}
	return truncateRunes(strings.Join(strings.Fields(j.Content.summaryText()), " "), 100)
}

// buildNews 写进 FoodTalks 的一整份；urls 是每张图、每段视频这次用的地址（草稿用审稿地址，公开用图床地址）。
func (p *contribPipeline) buildNews(j contribJob, status int, urls contribMediaURLs) (foodTalksNews, error) {
	html, err := withContribMediaURLs(j.HTML, urls)
	if err != nil {
		return foodTalksNews{}, err
	}
	content, toc := publishSiteTocForContent(html, false)
	primary, categories, err := contribCategoryIDsFor(j.Content.Subtype)
	if err != nil {
		return foodTalksNews{}, err
	}
	news := foodTalksNewsDefaults(strings.TrimSpace(j.Content.Title))
	news.ID = j.NewsID
	news.CoverImg = urls.images[j.Content.CoverImageID]
	news.SourceType = contribCategorySourceType
	news.SourceName = contribSourceName(j)
	news.Author = strings.TrimSpace(j.Content.Author)
	news.Summary = contribSummary(j)
	news.PublishStatus = status
	news.Content = content
	news.TOC = toc
	news.PublishTime = sitePublishTime(j.CreatedAt, p.now())
	news.PrimaryCategoryID = primary
	news.CategoryIDs = categories
	return news, nil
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

// contribNewsFingerprint 后台这篇现在的样子（读回来的状态、标题、正文），用来认「有没有人在后台动过」。
func contribNewsFingerprint(d foodTalksNewsDetail) string {
	sum := sha256.Sum256([]byte(strconv.Itoa(d.PublishStatus) + "\x00" + d.Title + "\x00" + d.Content))
	return hex.EncodeToString(sum[:])
}

// checkUntouched 写之前读回来：还是上次写完的样子才往下写。
func (p *contribPipeline) checkUntouched(ctx context.Context, site contribSiteAPI, j contribJob) error {
	d, err := site.GetNews(ctx, j.NewsID)
	if err != nil {
		return fmt.Errorf("读回%s %d：%w", p.line.label(), j.NewsID, err)
	}
	if j.StagedFingerprint != "" && contribNewsFingerprint(d) != j.StagedFingerprint {
		return fmt.Errorf("%w：%s后台这篇（%d）和上次写进去的不一样了，有人改过或发过，先去后台核对", errContribNeedsPerson, p.line.label(), j.NewsID)
	}
	if d.PublishStatus == foodTalksPublishStatusPublished {
		return fmt.Errorf("%w：%s后台这篇（%d）已经公开了", errContribNeedsPerson, p.line.label(), j.NewsID)
	}
	return nil
}

// stepStage 写进隐藏草稿：一篇投稿只建一次，以后的版本更新同一篇。
func (p *contribPipeline) stepStage(job contribJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if job.flash() {
		// 客户快讯待审期间不碰 FoodTalks：快讯接口的修改没实测过，审稿图地址也不该进 FoodTalks 后台；点通过以后才建（publishFlash）。
		version := job.Version
		_, _, err := p.store.updateIf(job.ID, func(j contribJob) bool { return j.Stage == contribStageStaging && j.Version == version },
			func(j *contribJob) {
				j.Duplicate = nil
				j.Stage = contribStageAwaitingReview
				j.clearFailure()
			})
		return err
	}
	site, err := p.site()
	if err != nil {
		return err
	}
	if job.NewsID == 0 && job.StagingIntentAt != "" {
		return fmt.Errorf("%w：上次建草稿没等到结果，不知道建没建成；去%s后台按标题「%s」找，确认没有再重跑", errContribNeedsPerson, p.line.label(), job.Content.Title)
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
		switch classifyFoodTalksWrite(err) {
		case foodTalksRejected: // 站上没动：撤回意图，凭证好了重来
			_, _ = p.store.update(job.ID, func(j *contribJob) { j.StagingIntentAt = "" })
			return fmt.Errorf("建%s草稿：%w", p.line.label(), err)
		case foodTalksBusinessError: // 2026-12-15 用户选「都停下等人核对」：和文章那条线一样不自己重来
			return contribNeedsPerson{fmt.Errorf("建%s草稿：%w", p.line.label(), err)}
		case foodTalksUncertain:
			return fmt.Errorf("%w：建草稿结果不确定（%v）；去%s后台按标题「%s」找", errContribNeedsPerson, err, p.line.label(), job.Content.Title)
		}
		if _, err := p.store.update(job.ID, func(j *contribJob) { j.NewsID = newsID }); err != nil {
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
	d, err := site.GetNews(ctx, newsID)
	if err != nil {
		return fmt.Errorf("读回%s草稿：%w", p.line.label(), err)
	}
	version := job.Version
	_, _, err = p.store.updateIf(job.ID, func(j contribJob) bool { return j.Stage == contribStageStaging && j.Version == version },
		func(j *contribJob) {
			j.Duplicate = nil
			j.PublishIntent = ""
			j.StagedVersion = version
			j.StagedFingerprint = contribNewsFingerprint(d)
			j.Stage = contribStageAwaitingReview
			j.clearFailure()
		})
	return err
}

// contribNeedsPerson 让 fail 认出要人看，写给人看的原话不变。
type contribNeedsPerson struct{ err error }

func (e contribNeedsPerson) Error() string   { return e.err.Error() }
func (e contribNeedsPerson) Unwrap() []error { return []error{e.err, errContribNeedsPerson} }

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
		p.logf("WARN #%d 发卡没成：%v", job.ID, err)
		p.scheduleAt(job.ID, p.now().Add(5*time.Minute))
		return
	}
	chat, hash := p.cards.chatID(), reviewCardFingerprint(card)
	if _, err := p.store.update(job.ID, func(j *contribJob) {
		j.CardMessageID, j.CardChatID, j.CardBatch, j.CardVersion, j.CardHash = msgID, chat, next.CardBatch, job.Version, hash
	}); err != nil {
		p.logf("WARN #%d 卡发出去了但没记上：%v", job.ID, err)
	}
	if old.CardMessageID != "" && old.CardMessageID != msgID && old.CardVersion == job.Version {
		if err := p.cards.update(ctx, old.CardMessageID, buildContribVoidCard(old, p.line)); err != nil {
			p.logf("WARN #%d 旧卡改成作废没成（旧卡按钮照样点不动）：%v", job.ID, err)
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
			p.logf("WARN #%d 卡上的封面没传成，先不带封面：%v", job.ID, err)
		} else {
			cover = contribCardCover{Key: key, App: app, SHA256: img.SHA256}
		}
	}
	if cover == job.CardCover {
		return job
	}
	updated, err := p.store.update(job.ID, func(j *contribJob) { j.CardCover = cover })
	if err != nil {
		p.logf("WARN #%d 封面记不上：%v", job.ID, err)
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
	return buildContribCard(j, p.line, contribPreviewURL(p.line.name, j.ID, j.Version))
}

func (p *contribPipeline) refreshCard(j contribJob) {
	if p.cards == nil || j.CardMessageID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	card := p.card(j)
	if err := p.cards.update(ctx, j.CardMessageID, card); err != nil {
		p.logf("WARN #%d 更新卡片没成：%v", j.ID, err)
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

// stepPublish 转存图片和视频（核对 sha256，传完读回再核对）→ 读回确认后台没人动过 → 公开 → 读回确认公开了。
// 视频一段最大 200 兆，取、传、读回各走一遍，时限按视频数放宽。
func (p *contribPipeline) stepPublish(job contribJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute+time.Duration(len(job.Content.videoIDs()))*contribVideoStepBudget)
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
	for _, id := range job.Content.videoIDs() {
		if job.MirroredVideos[id] != "" {
			continue
		}
		v, ok := job.Videos[id]
		if !ok {
			return fmt.Errorf("%w：视频 %s 不在这一版的视频清单里", errContribNeedsPerson, id)
		}
		stored, err := p.mirrorVideo(ctx, "contrib-"+job.DraftID+"-"+id, v)
		if err != nil {
			return fmt.Errorf("转存视频 %s：%w", id, err)
		}
		if job, err = p.store.update(job.ID, func(j *contribJob) {
			if j.MirroredVideos == nil {
				j.MirroredVideos = map[string]string{}
			}
			j.MirroredVideos[id] = stored
		}); err != nil {
			return err
		}
	}
	if job.flash() {
		return p.publishFlash(ctx, site, job)
	}
	if job.StagedFingerprint == "" || job.NewsID == 0 {
		return fmt.Errorf("%w：这一版还没写进%s草稿", errContribNeedsPerson, p.line.label())
	}
	news, err := p.buildNews(job, foodTalksPublishStatusPublished, contribMediaURLs{images: job.Mirrored, videos: job.MirroredVideos})
	if err != nil {
		return err
	}
	unlock := p.line.site.lockWrite()
	defer unlock()
	if job.PublishIntent != "" {
		// 上次写入结果不明，先认回自己的公开记录，绝不覆盖后台改稿。
		d, err := site.GetNews(ctx, job.NewsID)
		if err != nil {
			return fmt.Errorf("公开后读回：%w", err)
		}
		if d.ID == job.NewsID && d.PublishStatus == foodTalksPublishStatusPublished && contribNewsFingerprint(d) == job.PublishIntent {
			return p.confirmPublication(job, d)
		}
		return fmt.Errorf("%w：上次公开结果不明，请核对本站原稿", errContribNeedsPerson)
	}
	q := siteCandidate{siteRef: siteRef{ID: job.NewsID}, title: news.Title, body: siteBody(news.Content)}
	match, err := p.catalog.lookup(ctx, p.line.site.key, site, q, p.now())
	if err != nil {
		return fmt.Errorf("FoodTalks 查重没完成：%w", err)
	}
	if match.found() && (job.Duplicate == nil || *job.Duplicate != match) {
		// 仍由人判断，不退稿。作废旧批次，在原卡上标出核对链接。
		_, _, err = p.store.updateIf(job.ID, func(j contribJob) bool { return j.Stage == contribStagePublishing && j.Version == job.Version }, func(j *contribJob) {
			j.Stage = contribStageAwaitingReview
			j.CardBatch++
			j.Duplicate = &match
			j.clearFailure()
		})
		return err
	}
	if err := p.checkUntouched(ctx, site, job); err != nil {
		return err
	}
	intent := contribNewsFingerprint(foodTalksNewsDetail{Title: news.Title, Content: news.Content, PublishStatus: foodTalksPublishStatusPublished})
	_, claimed, err := p.store.updateIf(job.ID, func(j contribJob) bool {
		return j.Stage == contribStagePublishing && j.Version == job.Version && j.PublishIntent == ""
	}, func(j *contribJob) { j.PublishIntent = intent })
	if err != nil || !claimed {
		return err
	}
	if err := site.UpdateNews(ctx, news); err != nil {
		return fmt.Errorf("公开：%w", err)
	}
	d, err := site.GetNews(ctx, job.NewsID)
	if err != nil {
		return fmt.Errorf("公开后读回：%w", err)
	}
	if d.ID != job.NewsID || d.PublishStatus != foodTalksPublishStatusPublished {
		return fmt.Errorf("公开后读回还不是公开状态（%d）", d.PublishStatus)
	}
	return p.confirmPublication(job, d)
}

func (p *contribPipeline) confirmPublication(job contribJob, d foodTalksNewsDetail) error {
	updated, err := p.store.update(job.ID, func(j *contribJob) {
		j.Stage = contribStagePublished
		j.ArticleURL = p.frontURL() + "/news/" + strconv.FormatInt(j.NewsID, 10)
		j.PublishedAt = p.now().UTC().Format(time.RFC3339)
		j.StagedFingerprint = contribNewsFingerprint(d)
		j.clearFailure()
	})
	if err != nil {
		return err
	}
	p.logf("#%d 已公开在 %s：%s", updated.ID, p.line.label(), updated.ArticleURL)
	p.refreshCard(updated)
	return nil
}

// publishFlash 客户快讯点通过、图和视频转存完以后：同站资讯和快讯一起查重 → 记尝试 → 快讯新建接口建成即公开 → 马上记编号 →
// 读回在架才算发布，回执网址是 /flash/{编号}。有编号的只读回、不再建；记了尝试没编号（上次结果不明）只认那之后建出来、
// 样子对得上的那条，认不回就停下等人，绝不建第二条。从查重到记下编号按站串行（foodTalksSite.lockWrite）。
func (p *contribPipeline) publishFlash(ctx context.Context, site contribSiteAPI, job contribJob) error {
	content, err := withContribMediaURLs(job.HTML, contribMediaURLs{images: job.Mirrored, videos: job.MirroredVideos})
	if err != nil {
		return err
	}
	title := strings.TrimSpace(job.Content.Title)
	unlock := p.line.site.lockWrite()
	defer unlock()
	if job.FlashID == 0 && job.PublishIntent != "" {
		id, err := p.reclaimFlash(ctx, site, job, title)
		if err != nil {
			return err
		}
		if job, err = p.store.update(job.ID, func(j *contribJob) { j.FlashID = id }); err != nil {
			return err
		}
	}
	if job.FlashID == 0 {
		q := siteCandidate{siteRef: siteRef{Flash: true}, title: title, body: siteBody(content)}
		match, err := p.catalog.lookup(ctx, p.line.site.key, site, q, p.now())
		if err != nil {
			return fmt.Errorf("FoodTalks 查重没完成：%w", err)
		}
		if match.found() && (job.Duplicate == nil || *job.Duplicate != match) {
			// 和资讯一样仍由人判断，不退稿：作废旧批次，在原卡上标出核对链接。
			_, _, err = p.store.updateIf(job.ID, func(j contribJob) bool { return j.Stage == contribStagePublishing && j.Version == job.Version }, func(j *contribJob) {
				j.Stage = contribStageAwaitingReview
				j.CardBatch++
				j.Duplicate = &match
				j.clearFailure()
			})
			return err
		}
		intent, at := contribFlashFingerprint(title, content), p.now().UTC().Format(time.RFC3339)
		_, claimed, err := p.store.updateIf(job.ID, func(j contribJob) bool {
			return j.Stage == contribStagePublishing && j.Version == job.Version && j.PublishIntent == "" && j.FlashID == 0
		}, func(j *contribJob) { j.PublishIntent, j.FlashIntentAt = intent, at })
		if err != nil || !claimed {
			return err
		}
		id, err := site.CreateFlash(ctx, foodTalksNewFlash{Title: title, Content: content, Publish: true})
		switch classifyFoodTalksWrite(err) {
		case foodTalksRejected:
			_, _ = p.store.update(job.ID, func(j *contribJob) { j.PublishIntent, j.FlashIntentAt = "", "" })
			return fmt.Errorf("建%s快讯：%w", p.line.label(), err)
		case foodTalksBusinessError:
			return contribNeedsPerson{fmt.Errorf("建%s快讯：%w", p.line.label(), err)}
		case foodTalksUncertain:
			return fmt.Errorf("建%s快讯结果不明（%v），下次先按标题找回、不再新建", p.line.label(), err)
		}
		if job, err = p.store.update(job.ID, func(j *contribJob) { j.FlashID = id }); err != nil {
			return err
		}
	}
	got, err := site.GetFlash(ctx, job.FlashID)
	switch {
	case err != nil:
		return fmt.Errorf("读回%s快讯 %d：%w", p.line.label(), job.FlashID, err)
	case got.ID != job.FlashID:
		return fmt.Errorf("%w：%s快讯 %d 读回编号不符（%d）", errContribNeedsPerson, p.line.label(), job.FlashID, got.ID)
	case got.IsBanned != 0:
		return fmt.Errorf("%w：%s快讯 %d 已被下架，先去后台核对", errContribNeedsPerson, p.line.label(), job.FlashID)
	case got.PublishStatus != foodTalksPublishStatusPublished:
		return fmt.Errorf("%s快讯 %d 读回还不是公开状态（%d）", p.line.label(), job.FlashID, got.PublishStatus)
	}
	updated, err := p.store.update(job.ID, func(j *contribJob) {
		j.Stage = contribStagePublished
		j.ArticleURL = p.frontURL() + "/flash/" + strconv.FormatInt(j.FlashID, 10)
		j.PublishedAt = p.now().UTC().Format(time.RFC3339)
		j.clearFailure()
	})
	if err != nil {
		return err
	}
	p.logf("#%d 客户快讯已公开在 %s：%s", updated.ID, p.line.label(), updated.ArticleURL)
	p.refreshCard(updated)
	return nil
}

// reclaimFlash 上次建快讯没等到结果：按标题找点通过之后建出来、标题和正文都对得上的那条认回来；找不到就停下等人。
func (p *contribPipeline) reclaimFlash(ctx context.Context, site contribSiteAPI, job contribJob, title string) (int64, error) {
	found, err := flashesCreatedSince(ctx, site, title, job.FlashIntentAt)
	if err != nil {
		return 0, fmt.Errorf("按标题找上次建的%s快讯：%w", p.line.label(), err)
	}
	for _, f := range found {
		d, err := site.GetFlash(ctx, f.ID)
		if err != nil {
			return 0, fmt.Errorf("读回%s快讯 %d：%w", p.line.label(), f.ID, err)
		}
		if d.ID == f.ID && contribFlashFingerprint(d.Title, d.Content) == job.PublishIntent {
			return f.ID, nil
		}
	}
	return 0, fmt.Errorf("%w：上次建%s快讯没等到结果，按标题「%s」没找到对得上的那条，不会再建；去后台核对，确认没有再点重跑",
		errContribNeedsPerson, p.line.label(), title)
}

// contribFlashFingerprint 要发的快讯认不认得回来：标题加去掉版式的正文（FoodTalks 存的时候可能改写标签）。
func contribFlashFingerprint(title, content string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(title) + "\x00" + siteBody(content)))
	return hex.EncodeToString(sum[:])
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
			j.StagingIntentAt = "" // 管理员确认过后台没有这篇
		}
		if stage == contribStageStaging || stage == contribStagePublishing {
			j.StagedFingerprint = "" // 管理员核对过后台，按现在的样子接着写
		}
		if stage == contribStagePublishing && j.flash() && j.FlashID == 0 {
			j.PublishIntent, j.FlashIntentAt = "", "" // 管理员核对过后台没有这条快讯；重跑照样先查重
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
		return "写进隐藏草稿中"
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

// frontURL 这条线那个站前台网址的前缀（不带结尾斜杠）。
func (p *contribPipeline) frontURL() string { return p.line.site.frontURL() }
