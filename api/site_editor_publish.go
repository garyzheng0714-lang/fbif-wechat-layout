package main

// site_editor_publish.go — FoodTalks 网站编辑器（/ft/ft-default）统一承接两类发稿：
//  1. 飞书审核卡点进来的待审自动转载（/ft/ft-default?publish_job=<id>）：载入定稿、保存修改、
//     发布前检查、确认发布、不发、8 小时下线、查看入选依据；review_version 与飞书原卡共用 CAS 锁防重发；
//     编辑改动写入 edited_by / edit_fields / edit_summary 随 publish.job.status 回传资讯订阅。
//  2. 编辑手动贴链接/正文直发 FoodTalks 正式站：AI 元数据补全、发布前检查（真名、30 天+标题查重、
//     reprint-check、风险核查）、确认直发（intent 持久化 → 建隐藏稿 → 翻公开 → GetNews 读回确认 →
//     异步签名推送 publish.manual.published 到资讯订阅）、8 小时下线。
//
// 所有接口强制 withFoodTalksPublisher（fail-closed）；待审与未点确认前严禁调用任何官网写接口。

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
	xhtml "golang.org/x/net/html"
)

const siteEditorMaxBodyBytes = 4 << 20

// siteEditorCategoryOption FoodTalks 编辑器可选分类（全部为正式/测试站核实过的合法栏目编号）。
type siteEditorCategoryOption struct {
	Key        string  `json:"key"`
	Label      string  `json:"label"`
	PrimaryID  int64   `json:"primary_id"`
	IDs        []int64 `json:"ids"`
	DefaultFor *int    `json:"default_for,omitempty"` // 0=原创默认，1=转载默认
}

type siteEditorReasonOption struct {
	Code  string `json:"code"`
	Label string `json:"label"`
}

type siteEditorPublisherInfo struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	HasRealName bool   `json:"has_real_name"`
}

func intPtr(v int) *int { return &v }

func siteCategoryKey(ids []int64) string {
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		if id > 0 {
			parts = append(parts, strconv.FormatInt(id, 10))
		}
	}
	return strings.Join(parts, ",")
}

// siteEditorCategories 返回合法的 FoodTalks 栏目清单：前两项随 env 原创/转载默认联动，其余来自核实过的栏目表。
func siteEditorCategories() ([]siteEditorCategoryOption, string, string) {
	origPrimary, origIDs, origErr := siteCategoryIDsFor(0)
	if origErr != nil {
		origPrimary, origIDs = 52, []int64{52, 58}
	}
	repostPrimary, repostIDs, repostErr := siteCategoryIDsFor(1)
	if repostErr != nil {
		repostPrimary, repostIDs = 53, []int64{53}
	}
	origKey := siteCategoryKey(origIDs)
	repostKey := siteCategoryKey(repostIDs)

	seen := map[string]bool{}
	out := make([]siteEditorCategoryOption, 0, 6)
	add := func(opt siteEditorCategoryOption) {
		if opt.Key == "" || seen[opt.Key] {
			return
		}
		seen[opt.Key] = true
		out = append(out, opt)
	}
	add(siteEditorCategoryOption{
		Key: origKey, Label: "独家专栏 / 有料", PrimaryID: origPrimary, IDs: origIDs, DefaultFor: intPtr(0),
	})
	add(siteEditorCategoryOption{
		Key: repostKey, Label: "食品新闻", PrimaryID: repostPrimary, IDs: repostIDs, DefaultFor: intPtr(1),
	})
	add(siteEditorCategoryOption{
		Key: "53,74", Label: "食品新闻 / 热点解读", PrimaryID: 53, IDs: []int64{53, 74},
	})
	add(siteEditorCategoryOption{
		Key: "55,93", Label: "行业趋势", PrimaryID: 55, IDs: []int64{55, 93},
	})
	add(siteEditorCategoryOption{
		Key: "55,92", Label: "独家报道", PrimaryID: 55, IDs: []int64{55, 92},
	})
	return out, origKey, repostKey
}

func resolveSiteEditorCategory(key string, sourceType int) (siteEditorCategoryOption, error) {
	options, origKey, repostKey := siteEditorCategories()
	key = strings.TrimSpace(key)
	if key == "" {
		if sourceType == 0 {
			key = origKey
		} else {
			key = repostKey
		}
	}
	for _, opt := range options {
		if opt.Key == key {
			return opt, nil
		}
	}
	return siteEditorCategoryOption{}, fmt.Errorf("不支持的网站分类 %q，请从下拉列表选择合法分类", key)
}

func siteEditorRejectReasons() []siteEditorReasonOption {
	out := make([]siteEditorReasonOption, 0, len(opsReasons))
	for _, r := range opsReasons {
		out = append(out, siteEditorReasonOption{Code: r.code, Label: r.label})
	}
	return out
}

func siteEditorPublisher(user authUser) siteEditorPublisherInfo {
	name := strings.TrimSpace(user.Name)
	return siteEditorPublisherInfo{
		ID:          user.ID,
		Name:        name,
		AvatarURL:   strings.TrimSpace(user.AvatarURL),
		HasRealName: name != "",
	}
}

// ---- 正文清洗、重组装与编辑 diff ----

var (
	siteHeadingTocIDRe = regexp.MustCompile(`(?is)<(h[23])(\s[^>]*?)?\s+id="mctoc_[^"]*"([^>]*)>`)
	siteEditorLineRe   = regexp.MustCompile(`(?is)<p[^>]*>\s*(?:<span[^>]*>\s*)*` + regexp.QuoteMeta(reprintEditorPrefix) + `[^<]*(?:</span>\s*)*</p>`)
	siteFooterMarkerRe = regexp.MustCompile(`(?is)<(?:div|section)[^>]*data-block-id=`)
)

func stripSiteTocAnchors(contentHTML string) string {
	return siteHeadingTocIDRe.ReplaceAllString(contentHTML, "<$1$2$3>")
}

func stripReprintEditorLine(contentHTML string) string {
	return strings.TrimSpace(siteEditorLineRe.ReplaceAllString(contentHTML, ""))
}

func splitSiteBodyAndFooter(contentHTML string) (body, footer string) {
	cut := -1
	if loc := reprintTipParagraphRe.FindStringIndex(contentHTML); loc != nil {
		cut = loc[0]
		if strings.HasSuffix(contentHTML[:cut], reprintBlankLine) {
			cut -= len(reprintBlankLine)
		}
	}
	if loc := siteFooterMarkerRe.FindStringIndex(contentHTML); loc != nil && (cut < 0 || loc[0] < cut) {
		cut = loc[0]
	}
	if cut < 0 {
		return contentHTML, ""
	}
	return contentHTML[:cut], contentHTML[cut:]
}

func hashShort(s string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(s)))
	return hex.EncodeToString(sum[:12])
}

func normalizedPlainText(contentHTML string) string {
	return strings.Join(strings.Fields(plaintext.HTMLToPlain(contentHTML)), " ")
}

func newsTagNames(tags []foodtalks.NewsTag, fallback []string) []string {
	if len(tags) > 0 {
		out := make([]string, 0, len(tags))
		for _, t := range tags {
			if name := strings.TrimSpace(t.TagName); name != "" {
				out = append(out, name)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	out := make([]string, 0, len(fallback))
	for _, name := range fallback {
		if name = strings.TrimSpace(name); name != "" {
			out = append(out, name)
		}
	}
	return out
}

func sanitizeEditorTags(in []string) []string {
	out := make([]string, 0, enrichMaxTags)
	seen := map[string]bool{}
	for _, raw := range in {
		tag := strings.TrimSpace(raw)
		if tag == "" || seen[tag] || publishSiteTagBlocked(tag) {
			continue
		}
		seen[tag] = true
		out = append(out, tag)
		if len(out) >= enrichMaxTags {
			break
		}
	}
	return out
}

func buildReprintBaseline(job publishJob) reprintEditBaseline {
	title := strings.TrimSpace(job.Title)
	summary := strings.TrimSpace(job.Summary)
	cover := strings.TrimSpace(job.CoverURL)
	tags := newsTagNames(nil, job.Tags)
	sourceName := strings.TrimSpace(job.SourceName)
	sourceType := 1
	contentHTML := job.ContentHTML
	catKey := ""
	if job.ReprintNews != nil {
		n := job.ReprintNews
		if t := strings.TrimSpace(n.Title); t != "" {
			title = t
		}
		summary = strings.TrimSpace(n.Summary)
		cover = strings.TrimSpace(n.CoverImg)
		if len(n.NewsTags) > 0 {
			tags = newsTagNames(n.NewsTags, job.Tags)
		}
		sourceName = strings.TrimSpace(n.SourceName)
		sourceType = n.SourceType
		contentHTML = n.Content
		catKey = siteCategoryKey(n.CategoryIDs)
	}
	if catKey == "" {
		if _, ids, err := siteCategoryIDsFor(sourceType); err == nil {
			catKey = siteCategoryKey(ids)
		}
	}
	body, footer := splitSiteBodyAndFooter(stripReprintEditorLine(contentHTML))
	return reprintEditBaseline{
		Title:       title,
		Summary:     summary,
		CoverURL:    cover,
		Tags:        tags,
		CategoryKey: catKey,
		SourceName:  sourceName,
		SourceType:  sourceType,
		BodyText:    normalizedPlainText(body),
		BodyMedia:   extractImgSrcs(body),
		FooterHash:  hashShort(footer),
	}
}

func computeReprintEditDiff(base reprintEditBaseline, news foodtalks.News, tags []string, proofreadApplied, blocksRemoved int) ([]string, *publishEditSummary) {
	fields := make([]string, 0, 9)
	if strings.TrimSpace(news.Title) != strings.TrimSpace(base.Title) {
		fields = append(fields, "title")
	}
	if strings.TrimSpace(news.Summary) != strings.TrimSpace(base.Summary) {
		fields = append(fields, "summary")
	}
	if strings.TrimSpace(news.CoverImg) != strings.TrimSpace(base.CoverURL) {
		fields = append(fields, "cover")
	}
	curTags := newsTagNames(news.NewsTags, tags)
	if !slices.Equal(curTags, base.Tags) {
		fields = append(fields, "tags")
	}
	if siteCategoryKey(news.CategoryIDs) != base.CategoryKey {
		fields = append(fields, "category")
	}
	if strings.TrimSpace(news.SourceName) != strings.TrimSpace(base.SourceName) || news.SourceType != base.SourceType {
		fields = append(fields, "source")
	}
	body, footer := splitSiteBodyAndFooter(stripReprintEditorLine(news.Content))
	newBodyText := normalizedPlainText(body)
	newBodyMedia := extractImgSrcs(body)
	if newBodyText != base.BodyText {
		fields = append(fields, "body_text")
	}
	if !slices.Equal(newBodyMedia, base.BodyMedia) {
		fields = append(fields, "body_media")
	}
	if hashShort(footer) != base.FooterHash {
		fields = append(fields, "footer")
	}
	fields = normalizePublishEditFields(fields)

	charsDelta := utf8.RuneCountInString(newBodyText) - utf8.RuneCountInString(base.BodyText)
	if proofreadApplied < 0 {
		proofreadApplied = 0
	}
	if blocksRemoved < 0 {
		blocksRemoved = 0
	}
	summary := &publishEditSummary{
		ProofreadApplied: proofreadApplied,
		BlocksRemoved:    blocksRemoved,
		CharsDelta:       charsDelta,
	}
	if summary.isZero() {
		summary = nil
	}
	return fields, summary
}

func reprintDraftDiffersFromJob(job publishJob, req siteEditorDraftPayload) bool {
	base := buildReprintBaseline(job)
	if strings.TrimSpace(req.Title) != strings.TrimSpace(base.Title) ||
		strings.TrimSpace(req.Summary) != strings.TrimSpace(base.Summary) ||
		strings.TrimSpace(req.CoverURL) != strings.TrimSpace(base.CoverURL) ||
		strings.TrimSpace(req.SourceName) != strings.TrimSpace(base.SourceName) ||
		req.SourceType != base.SourceType {
		return true
	}
	if cat, err := resolveSiteEditorCategory(req.CategoryKey, req.SourceType); err == nil && cat.Key != base.CategoryKey {
		return true
	}
	if !slices.Equal(sanitizeEditorTags(req.Tags), base.Tags) {
		return true
	}
	if req.ProofreadApplied > 0 || req.BlocksRemoved > 0 {
		return true
	}
	curAuthor := strings.TrimSpace(job.Author)
	if job.ReprintNews != nil {
		curAuthor = strings.TrimSpace(job.ReprintNews.Author)
	}
	if strings.TrimSpace(req.Author) != curAuthor {
		return true
	}
	body, footer := splitSiteBodyAndFooter(stripReprintEditorLine(req.ContentHTML))
	if normalizedPlainText(body) != base.BodyText ||
		!slices.Equal(extractImgSrcs(body), base.BodyMedia) ||
		hashShort(footer) != base.FooterHash {
		return true
	}
	return false
}

func articleCheckViewFromJob(job publishJob) articleCheckView {
	fixes := make([]publishProofreadFinding, 0, len(job.ProofreadReminder.Findings))
	fixedKeys := map[string]bool{}
	for _, f := range job.ProofreadReminder.Findings {
		fixes = append(fixes, f)
		if ev := strings.Join(strings.Fields(f.Evidence), " "); ev != "" {
			fixedKeys[ev] = true
		}
		if w := strings.Join(strings.Fields(f.Wrong), " "); w != "" {
			fixedKeys[w] = true
		}
	}
	var fixedIndices []int
	candIdx := -1
	for _, item := range job.RiskItems {
		if publishProofreadCandidate(item) {
			candIdx++
			ev := strings.Join(strings.Fields(item.Evidence), " ")
			if fixedKeys[ev] {
				fixedIndices = append(fixedIndices, candIdx)
			} else {
				for _, f := range fixes {
					if w := strings.TrimSpace(f.Wrong); w != "" && strings.Contains(ev, w) {
						fixedIndices = append(fixedIndices, candIdx)
						break
					}
				}
			}
		}
	}
	issues, notes := articleCheckLayers(job.RiskItems, fixedIndices)
	status := articleCheckDone
	if !riskcheck.LevelKnown(job.RiskLevel) && len(fixes) == 0 && len(issues) == 0 && len(notes) == 0 {
		status = articleCheckOff
	}
	return articleCheckView{
		Status: status,
		Fixes:  fixes,
		Issues: issues,
		Notes:  notes,
	}
}

func (c *articleChecker) cachedDone(title, text string) (articleCheckView, bool) {
	if c == nil {
		return articleCheckView{}, false
	}
	key := articleCheckKey(strings.TrimSpace(title), strings.TrimSpace(text))
	c.mu.Lock()
	defer c.mu.Unlock()
	c.dropExpiredLocked()
	job, ok := c.jobs[key]
	if !ok || job == nil || job.view.Status != articleCheckDone {
		return articleCheckView{}, false
	}
	return job.view, true
}

func articleCheckHasBlock(view articleCheckView) bool {
	for _, item := range view.Issues {
		if item.Level == riskcheck.LevelBlock {
			return true
		}
	}
	return false
}

func isOwnImageURL(raw string, ownHosts map[string]bool) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || !u.IsAbs() || !strings.EqualFold(u.Scheme, "https") {
		return false
	}
	return ownHosts[strings.ToLower(strings.TrimSpace(u.Hostname()))]
}

// mirrorSiteEditorMedia 把正文和封面里不在 FBIF 自家图床上的外链图片与站内 /assets/ 模板图批量转存 OSS。
// 任何一张外部图片转存失败或存在 blob:/doc-cache 临时图一律 fail closed。
func (p *publishPipeline) mirrorSiteEditorMedia(ctx context.Context, coverURL, contentHTML string) (string, string, error) {
	coverURL = strings.TrimSpace(coverURL)
	ownHosts := layoutOwnImageHosts()
	srcs := extractImgSrcs(contentHTML)
	all := make([]string, 0, len(srcs)+1)
	if coverURL != "" {
		all = append(all, coverURL)
	}
	all = append(all, srcs...)
	var localAssets []string
	localSeen := map[string]bool{}
	for _, src := range all {
		lower := strings.ToLower(strings.TrimSpace(src))
		if strings.HasPrefix(lower, "blob:") || strings.HasPrefix(lower, "/api/doc-cache/") || strings.HasPrefix(lower, "/layout/api/doc-cache/") || strings.HasPrefix(lower, "docx-image://") {
			return coverURL, contentHTML, fmt.Errorf("存在尚未转存的临时图片（%s），请重新导入或上传后再发布", plaintext.TruncateRunes(src, 80))
		}
		if strings.HasPrefix(lower, "data:") {
			return coverURL, contentHTML, errors.New("存在未上传的本地内联图片，请上传到图床后再发布")
		}
		if _, ok := localAssetPublicRelPath(src); ok && !localSeen[src] {
			localSeen[src] = true
			localAssets = append(localAssets, src)
		}
	}

	imageMap := map[string]string{}
	if len(localAssets) > 0 {
		if err := p.mirrorLocalAssetImages(ctx, localAssets, imageMap); err != nil {
			return coverURL, contentHTML, err
		}
	}

	pending := pendingImageSources(all, func(src string) bool {
		if _, done := imageMap[src]; done {
			return true
		}
		return isOwnImageURL(src, ownHosts) || !isHTTPURL(src)
	})
	if len(pending) > 0 {
		if p == nil || p.ossUpload == nil {
			return coverURL, contentHTML, fmt.Errorf("图片转存服务未配置，无法转存外部图片（共 %d 张）", len(pending))
		}
		missing, err := imageMirror{
			upload:   p.ossUpload,
			attempts: 2,
			failed:   func(err error) error { return fmt.Errorf("图片批量转存 OSS 失败：%w", err) },
		}.run(ctx, pending, imageMap)
		if err != nil {
			return coverURL, contentHTML, err
		}
		if len(missing) > 0 {
			return coverURL, contentHTML, fmt.Errorf("有 %d 张外部图片转存 OSS 失败，为避免官网图裂已停止发布（首张：%s）", len(missing), plaintext.TruncateRunes(missing[0], 100))
		}
	}
	if mapped, ok := imageMap[coverURL]; ok && mapped != "" {
		coverURL = mapped
	}
	if len(imageMap) > 0 {
		contentHTML = rewriteImgSrcs(contentHTML, imageMap)
	}
	return coverURL, contentHTML, nil
}

func localAssetPublicRelPath(src string) (string, bool) {
	trimmed := strings.TrimSpace(src)
	if strings.HasPrefix(trimmed, "/assets/") {
		return strings.TrimPrefix(trimmed, "/"), true
	}
	if strings.HasPrefix(trimmed, "/layout/assets/") {
		return strings.TrimPrefix(trimmed, "/layout/"), true
	}
	return "", false
}

func (p *publishPipeline) mirrorLocalAssetImages(ctx context.Context, assetPaths []string, imageMap map[string]string) error {
	baseDir := strings.TrimSpace(p.publicDir)
	if baseDir != "" && wechatUploadEndpoint() != "" {
		b64 := make(map[string]string, len(assetPaths))
		absBase, err := filepath.Abs(baseDir)
		if err != nil {
			return fmt.Errorf("解析静态素材目录失败：%w", err)
		}
		for _, src := range assetPaths {
			rel, ok := localAssetPublicRelPath(src)
			if !ok {
				return fmt.Errorf("非法模板图片路径：%s", src)
			}
			full := filepath.Clean(filepath.Join(absBase, filepath.FromSlash(rel)))
			if !strings.HasPrefix(full, absBase+string(filepath.Separator)) {
				return fmt.Errorf("非法模板图片路径：%s", src)
			}
			raw, readErr := os.ReadFile(full)
			if readErr != nil {
				return fmt.Errorf("读取模板图片失败（%s）：%w", src, readErr)
			}
			ct := mime.TypeByExtension(strings.ToLower(filepath.Ext(full)))
			if ct == "" {
				ct = http.DetectContentType(raw)
			}
			b64[src] = "data:" + ct + ";base64," + base64.StdEncoding.EncodeToString(raw)
		}
		results, err := ossUploadByBase64Images(ctx, b64)
		if err != nil {
			return fmt.Errorf("模板图片转存 OSS 失败：%w", err)
		}
		for _, src := range assetPaths {
			target := strings.TrimSpace(results[src])
			if target == "" {
				return fmt.Errorf("模板图片转存 OSS 未返回地址（%s）", src)
			}
			imageMap[src] = target
		}
		return nil
	}
	if p == nil || p.ossUpload == nil {
		return fmt.Errorf("图片转存服务未配置，无法转存模板图片（%s）", assetPaths[0])
	}
	origin := publishPreviewBaseURL()
	urls := make([]string, 0, len(assetPaths))
	byFull := make(map[string]string, len(assetPaths))
	for _, src := range assetPaths {
		fullURL := origin + src
		urls = append(urls, fullURL)
		byFull[fullURL] = src
	}
	results, err := p.ossUpload(ctx, urls)
	if err != nil {
		return fmt.Errorf("模板图片转存 OSS 失败：%w", err)
	}
	for fullURL, src := range byFull {
		target := strings.TrimSpace(results[fullURL])
		if target == "" {
			return fmt.Errorf("模板图片转存 OSS 未返回地址（%s）", src)
		}
		imageMap[src] = target
	}
	return nil
}

// assembleSiteEditorNews 将编辑提交的标题、摘要、封面、标签、分类、出处、正文重组装为合法的 foodtalks.News
// （公司库链接、合法标签映射、mctoc 目录均幂等重算；不含「责任编辑」行，避免二次写入叠行）。
func (p *publishPipeline) assembleSiteEditorNews(
	ctx context.Context,
	baseJob publishJob,
	title, summary, coverURL, author, sourceName string,
	sourceType int,
	cat siteEditorCategoryOption,
	tags []string,
	contentHTML string,
) (foodtalks.News, []string, error) {
	title = strings.TrimSpace(title)
	summary = strings.TrimSpace(summary)
	coverURL = strings.TrimSpace(coverURL)
	author = strings.TrimSpace(author)
	sourceName = strings.TrimSpace(sourceName)
	tags = sanitizeEditorTags(tags)

	if title == "" {
		return foodtalks.News{}, nil, errors.New("文章标题不能为空")
	}
	if sourceType != 0 && sourceType != 1 {
		return foodtalks.News{}, nil, errors.New("文章来源类型只能是原创（0）或转载（1）")
	}
	if sourceType == 1 && sourceName == "" {
		return foodtalks.News{}, nil, errors.New("转载文章必须填写来源出处")
	}
	cleanContent := stripReprintEditorLine(strings.TrimSpace(contentHTML))
	if normalizedPlainText(cleanContent) == "" {
		return foodtalks.News{}, nil, errors.New("文章正文不能为空")
	}
	if leak := publishHTMLWechatTrailerLeak(cleanContent); leak != "" {
		return foodtalks.News{}, nil, fmt.Errorf("正文仍含公众号导流尾（%s），请删去后再保存或发布", leak)
	}
	if err := validateEditorContentHTML(cleanContent); err != nil {
		return foodtalks.News{}, nil, err
	}
	cleanContent = stripSiteTocAnchors(stripCompanyLinks(cleanContent))

	tmpJob := baseJob
	tmpJob.Title = title
	tmpJob.Summary = summary
	tmpJob.CoverURL = coverURL
	tmpJob.Author = author
	tmpJob.SourceName = sourceName
	tmpJob.Tags = tags
	tmpJob.ContentHTML = cleanContent

	enriched, relatedCompanyIDs := p.applySiteCompanyLinks(ctx, tmpJob)
	newsTags := p.siteNewsTagsFor(ctx, tmpJob)
	mote := publishSiteIsMoteArticle(tmpJob)
	finalContent, toc := publishSiteTocForContent(enriched, mote)

	news := foodtalks.NewsDefaults(title)
	news.CoverImg = coverURL
	news.SourceType = sourceType
	news.SourceName = sourceName
	news.Author = author
	news.Summary = summary
	news.NewsTags = newsTags
	news.Content = finalContent
	news.TOC = toc
	news.RelatedCompanyIDs = relatedCompanyIDs
	news.PrimaryCategoryID = cat.PrimaryID
	news.CategoryIDs = append([]int64(nil), cat.IDs...)
	if baseJob.ReprintNews != nil && strings.TrimSpace(baseJob.ReprintNews.PublishTime) != "" {
		news.PublishTime = baseJob.ReprintNews.PublishTime
	} else {
		news.PublishTime = foodtalks.PublishTime(baseJob.CreatedAt, pipelineNow(p))
	}
	return news, tags, nil
}

// siteEditorAllowedTags 编辑器提交定稿允许的正文 HTML 标签白名单（fail-closed，防御存储型 XSS）。
var siteEditorAllowedTags = map[string]bool{
	"p": true, "br": true, "hr": true, "div": true, "section": true, "article": true,
	"span": true, "strong": true, "b": true, "em": true, "i": true, "u": true,
	"s": true, "del": true, "ins": true, "sup": true, "sub": true, "small": true,
	"mark": true, "code": true, "pre": true, "blockquote": true, "q": true, "cite": true,
	"h1": true, "h2": true, "h3": true, "h4": true, "h5": true, "h6": true,
	"ul": true, "ol": true, "li": true, "dl": true, "dt": true, "dd": true,
	"a": true, "img": true, "figure": true, "figcaption": true, "picture": true,
	"source": true, "video": true, "audio": true,
	"table": true, "thead": true, "tbody": true, "tfoot": true, "tr": true, "th": true, "td": true,
	"caption": true, "colgroup": true, "col": true, "wbr": true, "ruby": true, "rt": true, "rp": true,
}

var (
	cssCommentRe = regexp.MustCompile(`(?s)/\*.*?\*/`)
	cssDangerRe  = regexp.MustCompile(`(?i)(expression\s*\(|javascript\s*:|vbscript\s*:|@import|url\s*\(|-moz-binding|behavior\s*:)`)
)

// validateEditorContentHTML 服务端安全校验编辑器提交的正文 HTML：
// 只放行白名单标签、禁止任何 on* 事件属性/危险协议/危险 CSS 表达式，不合格直接拒收。
func validateEditorContentHTML(rawHTML string) error {
	tok := xhtml.NewTokenizer(strings.NewReader(rawHTML))
	for {
		tt := tok.Next()
		switch tt {
		case xhtml.ErrorToken:
			if tok.Err() == nil || tok.Err().Error() == "EOF" {
				return nil
			}
			return fmt.Errorf("正文 HTML 格式异常：%v", tok.Err())
		case xhtml.StartTagToken, xhtml.SelfClosingTagToken:
			rawTag, hasAttr := tok.TagName()
			tag := strings.ToLower(string(rawTag))
			if !siteEditorAllowedTags[tag] {
				return fmt.Errorf("正文包含不支持的安全风险标签 <%s>，请清理后再保存或发布", tag)
			}
			for hasAttr {
				rawKey, rawVal, more := tok.TagAttr()
				hasAttr = more
				key := strings.ToLower(strings.TrimSpace(string(rawKey)))
				val := strings.TrimSpace(string(rawVal))
				if strings.HasPrefix(key, "on") || key == "srcdoc" || key == "formaction" || key == "xlink:href" || key == "background" || key == "dynsrc" || key == "lowsrc" {
					return fmt.Errorf("正文标签 <%s> 包含不安全属性 %s，请清理后再保存或发布", tag, key)
				}
				switch key {
				case "href", "src", "poster", "cite":
					if err := validateEditorSafeURL(tag, key, val); err != nil {
						return err
					}
				case "srcset":
					for _, part := range strings.Split(val, ",") {
						fields := strings.Fields(strings.TrimSpace(part))
						if len(fields) > 0 {
							if err := validateEditorSafeURL(tag, key, fields[0]); err != nil {
								return err
							}
						}
					}
				case "style":
					cleanCSS := cssCommentRe.ReplaceAllString(val, "")
					if cssDangerRe.MatchString(cleanCSS) {
						return fmt.Errorf("正文标签 <%s> 包含不安全的内联样式，请清理后再保存或发布", tag)
					}
				}
			}
		}
	}
}

func validateEditorSafeURL(tag, attr, raw string) error {
	s := strings.TrimSpace(raw)
	if s == "" || strings.HasPrefix(s, "#") {
		return nil
	}
	if strings.HasPrefix(s, "/") && !strings.HasPrefix(s, "//") {
		return nil
	}
	// 去除控制字符再判定协议，防 "java\tscript:" 绕过。
	cleaned := strings.Map(func(r rune) rune {
		if r <= 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
	lower := strings.ToLower(cleaned)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		return nil
	}
	if attr == "href" && strings.HasPrefix(lower, "mailto:") {
		return nil
	}
	if tag == "img" && attr == "src" && strings.HasPrefix(lower, "data:image/") && !strings.HasPrefix(lower, "data:image/svg") {
		return nil
	}
	return fmt.Errorf("正文标签 <%s> 的 %s 使用了不安全链接协议，请清理后再保存或发布", tag, attr)
}

func reprintCandidateImages(job publishJob, contentHTML, coverURL string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, 12)
	add := func(raw string) {
		raw = strings.TrimSpace(raw)
		if raw == "" || strings.HasPrefix(raw, "data:") || seen[raw] {
			return
		}
		seen[raw] = true
		out = append(out, raw)
	}
	add(coverURL)
	add(job.CoverURL)
	add(job.SourceCoverURL)
	for _, u := range enrichCandidateImages(job) {
		add(u)
	}
	body, _ := splitSiteBodyAndFooter(contentHTML)
	for _, u := range extractImgSrcs(body) {
		add(u)
	}
	return out
}

// ---- 自动转载编辑器响应与请求模型 ----

type reprintEditorResponse struct {
	JobID                int64                   `json:"job_id"`
	Stage                string                  `json:"stage"`
	ReviewVersion        string                  `json:"review_version"`
	LifecycleVersion     string                  `json:"lifecycle_version"`
	CanEdit              bool                    `json:"can_edit"`
	CanPublish           bool                    `json:"can_publish"`
	CanReject            bool                    `json:"can_reject"`
	CanUnpublish         bool                    `json:"can_unpublish"`
	UnpublishWindowUntil string                  `json:"unpublish_window_until,omitempty"`
	ArticleURL           string                  `json:"article_url,omitempty"`
	FoodTalksNewsID      int64                   `json:"foodtalks_news_id,omitempty"`
	PublishedAt          string                  `json:"published_at,omitempty"`
	SourceURL            string                  `json:"source_url"`
	Title                string                  `json:"title"`
	Summary              string                  `json:"summary"`
	CoverURL             string                  `json:"cover_url"`
	Tags                 []string                `json:"tags"`
	Author               string                  `json:"author"`
	SourceName           string                  `json:"source_name"`
	SourceType           int                     `json:"source_type"`
	CategoryKey          string                  `json:"category_key"`
	ContentHTML          string                  `json:"content_html"`
	Blocks               []Block                 `json:"blocks,omitempty"`
	Provenance           *articleProvenance      `json:"provenance,omitempty"`
	OriginalSourceURL    string                  `json:"original_source_url,omitempty"`
	OriginalTitle        string                  `json:"original_title,omitempty"`
	SourceDigest         string                  `json:"source_digest,omitempty"`
	CandidateImages      []string                `json:"candidate_images"`
	RiskLevel            string                  `json:"risk_level"`
	RiskHeadline         string                  `json:"risk_headline,omitempty"`
	RiskNotes            string                  `json:"risk_notes,omitempty"`
	ArticleCheck         articleCheckView        `json:"article_check"`
	MachineReview        string                  `json:"machine_review,omitempty"`
	MachineReviewReason  string                  `json:"machine_review_reason,omitempty"`
	ReprintReviewReason  string                  `json:"reprint_review_reason,omitempty"`
	CrossDuplicate       *siteMatch              `json:"cross_duplicate,omitempty"`
	HasBasis             bool                    `json:"has_basis"`
	EditedBy             string                  `json:"edited_by,omitempty"`
	EditedByName         string                  `json:"edited_by_name,omitempty"`
	EditFields           []string                `json:"edit_fields,omitempty"`
	EditSummary          *publishEditSummary     `json:"edit_summary,omitempty"`
	ReviewedBy           string                  `json:"reviewed_by,omitempty"`
	ReviewedByName       string                  `json:"reviewed_by_name,omitempty"`
	ReviewedAt           string                  `json:"reviewed_at,omitempty"`
	RejectReason         string                  `json:"reject_reason,omitempty"`
	RejectNote           string                  `json:"reject_note,omitempty"`
	Error                string                  `json:"error,omitempty"`
	Publisher            siteEditorPublisherInfo `json:"publisher"`
}

func reprintEditorBlocks(job publishJob) []Block {
	raw := strings.TrimSpace(job.BlocksJSON)
	if raw == "" {
		return nil
	}
	var blocks []Block
	if err := json.Unmarshal([]byte(raw), &blocks); err != nil || len(blocks) == 0 {
		return nil
	}
	var imageMap map[string]string
	if imgRaw := strings.TrimSpace(job.ImageMap); imgRaw != "" {
		_ = json.Unmarshal([]byte(imgRaw), &imageMap)
	}
	if len(imageMap) == 0 {
		return blocks
	}
	isWechatHost := func(rawURL string) bool {
		u, err := url.Parse(strings.TrimSpace(rawURL))
		if err != nil {
			return false
		}
		return isLayoutWechatImageHost(strings.ToLower(strings.TrimSpace(u.Hostname())))
	}
	for i := range blocks {
		if blocks[i].K == "img" && blocks[i].Src != "" && !isWechatHost(blocks[i].Src) {
			if mapped := strings.TrimSpace(imageMap[blocks[i].Src]); mapped != "" {
				blocks[i].Src = mapped
			}
		}
	}
	return blocks
}

func (p *publishPipeline) buildReprintEditorResponse(job publishJob, user authUser) reprintEditorResponse {
	now := pipelineNow(p)
	title := strings.TrimSpace(job.Title)
	summary := strings.TrimSpace(job.Summary)
	coverURL := strings.TrimSpace(job.CoverURL)
	author := strings.TrimSpace(job.Author)
	sourceName := strings.TrimSpace(job.SourceName)
	sourceType := 1
	tags := newsTagNames(nil, job.Tags)
	contentHTML := stripReprintEditorLine(job.previewContent())
	catKey := ""
	if job.ReprintNews != nil {
		n := job.ReprintNews
		if t := strings.TrimSpace(n.Title); t != "" {
			title = t
		}
		summary = strings.TrimSpace(n.Summary)
		if c := strings.TrimSpace(n.CoverImg); c != "" {
			coverURL = c
		}
		author = strings.TrimSpace(n.Author)
		if s := strings.TrimSpace(n.SourceName); s != "" {
			sourceName = s
		}
		sourceType = n.SourceType
		if len(n.NewsTags) > 0 {
			tags = newsTagNames(n.NewsTags, job.Tags)
		}
		catKey = siteCategoryKey(n.CategoryIDs)
	}
	if catKey == "" {
		if _, ids, err := siteCategoryIDsFor(sourceType); err == nil {
			catKey = siteCategoryKey(ids)
		}
	}
	if tags == nil {
		tags = []string{}
	}
	canEdit := job.Stage == publishStageAwaitingReview && !job.retiredOps()
	canPublish := canEdit && riskcheck.AllowsManualApprove(job.RiskLevel) && job.RiskLevel != riskcheck.LevelBlock
	articleURL := strings.TrimSpace(job.ArticleURL)
	if articleURL == "" && job.Stage == publishStagePublished && job.FoodTalksNewsID > 0 {
		articleURL = publishJobFrontURL(job) + "/news/" + strconv.FormatInt(job.FoodTalksNewsID, 10)
	}
	blocks := reprintEditorBlocks(job)
	var provenance *articleProvenance
	if len(blocks) > 0 || sourceName != "" {
		prov := articleProvenanceFor(job)
		provenance = &prov
	}
	sourceDigest := strings.TrimSpace(job.SourceDigest)
	if sourceDigest == "" {
		sourceDigest = summary
	}
	return reprintEditorResponse{
		JobID:                job.ID,
		Stage:                job.Stage,
		ReviewVersion:        publishReviewCardVersion(job),
		LifecycleVersion:     publishLifecycleCardVersion(job),
		CanEdit:              canEdit,
		CanPublish:           canPublish,
		CanReject:            canEdit,
		CanUnpublish:         publishUnpublishAvailable(job, now),
		UnpublishWindowUntil: job.UnpublishWindowUntil,
		ArticleURL:           articleURL,
		FoodTalksNewsID:      job.FoodTalksNewsID,
		PublishedAt:          job.PublishedAt,
		SourceURL:            job.SourceURL,
		Title:                title,
		Summary:              summary,
		CoverURL:             coverURL,
		Tags:                 tags,
		Author:               author,
		SourceName:           sourceName,
		SourceType:           sourceType,
		CategoryKey:          catKey,
		ContentHTML:          contentHTML,
		Blocks:               blocks,
		Provenance:           provenance,
		OriginalSourceURL:    strings.TrimSpace(job.OriginalSourceURL),
		OriginalTitle:        publishOriginalTitleForRender(job),
		SourceDigest:         sourceDigest,
		CandidateImages:      reprintCandidateImages(job, contentHTML, coverURL),
		RiskLevel:            job.RiskLevel,
		RiskHeadline:         job.RiskHeadline,
		RiskNotes:            job.RiskNotes,
		ArticleCheck:         articleCheckViewFromJob(job),
		MachineReview:        job.MachineReview,
		MachineReviewReason:  job.MachineReviewReason,
		ReprintReviewReason:  job.ReprintReviewReason,
		CrossDuplicate:       job.CrossDuplicate,
		HasBasis:             reprintFeedbackVersion(job) != "",
		EditedBy:             job.EditedBy,
		EditedByName:         job.EditedByName,
		EditFields:           normalizePublishEditFields(job.EditFields),
		EditSummary:          job.EditSummary,
		ReviewedBy:           job.ReviewedBy,
		ReviewedByName:       job.ReviewedByName,
		ReviewedAt:           job.ReviewedAt,
		RejectReason:         job.RejectReason,
		RejectNote:           job.RejectNote,
		Error:                job.Error,
		Publisher:            siteEditorPublisher(user),
	}
}

type siteEditorDraftPayload struct {
	ReviewVersion    string   `json:"review_version,omitempty"`
	Title            string   `json:"title"`
	Summary          string   `json:"summary"`
	CoverURL         string   `json:"cover_url"`
	Tags             []string `json:"tags"`
	Author           string   `json:"author"`
	SourceName       string   `json:"source_name"`
	SourceType       int      `json:"source_type"`
	SourceURL        string   `json:"source_url,omitempty"`
	CategoryKey      string   `json:"category_key"`
	ContentHTML      string   `json:"content_html"`
	ProofreadApplied int      `json:"proofread_applied,omitempty"`
	BlocksRemoved    int      `json:"blocks_removed,omitempty"`
	Confirmed        bool     `json:"confirmed,omitempty"`
}

type siteEditorPrecheckResponse struct {
	CanPublish          bool                    `json:"can_publish"`
	Blockers            []string                `json:"blockers"`
	Warnings            []string                `json:"warnings"`
	RiskLevel           string                  `json:"risk_level"`
	ArticleCheck        articleCheckView        `json:"article_check"`
	ResolvedTags        []string                `json:"resolved_tags"`
	UnresolvedProofread int                     `json:"unresolved_proofread"`
	Publisher           siteEditorPublisherInfo `json:"publisher"`
	CategoryLabel       string                  `json:"category_label"`
}

// ---- 路由注册 ----

func registerSiteEditorPublishRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	if p == nil {
		return
	}
	mux.HandleFunc("GET /api/foodtalks/publish/meta", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		user, _ := auth.currentUser(r)
		cats, origKey, repostKey := siteEditorCategories()
		writeJSON(w, http.StatusOK, map[string]any{
			"categories":                cats,
			"default_original_category": origKey,
			"default_repost_category":   repostKey,
			"reject_reasons":            siteEditorRejectReasons(),
			"publisher":                 siteEditorPublisher(user),
			"target":                    currentFoodTalksTarget(),
		})
	})))

	mux.HandleFunc("GET /api/foodtalks/reprints/{id}", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, false, "自动转载任务")
		if !ok {
			return
		}
		job, err := p.store.ByID(id)
		if err != nil || !reprintOpsLine.owns(job) || job.retiredOps() {
			writeError(w, http.StatusNotFound, "找不到这篇自动转载任务")
			return
		}
		user, _ := auth.currentUser(r)
		writeJSON(w, http.StatusOK, p.buildReprintEditorResponse(job, user))
	})))

	mux.HandleFunc("GET /api/foodtalks/reprints/{id}/basis", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, false, "自动转载任务")
		if !ok {
			return
		}
		job, err := p.store.ByID(id)
		if err != nil || !reprintOpsLine.owns(job) || job.retiredOps() {
			writeError(w, http.StatusNotFound, "找不到这篇自动转载任务")
			return
		}
		version := reprintFeedbackVersion(job)
		if version == "" {
			writeJSON(w, http.StatusOK, map[string]any{"basis": "", "unavailable": true, "message": "这篇稿件暂无入选依据"})
			return
		}
		actor := requestActor(r, auth)
		ctx, cancel := context.WithTimeout(r.Context(), siteFeedbackBudget)
		defer cancel()
		req := siteFeedbackRequest{
			Action:     siteFeedbackActionBasis,
			Site:       foodTalksMain.name,
			Line:       opsReprint,
			JobID:      job.ID,
			Version:    version,
			Actor:      actor.openIDOr(actor.id()),
			OccurredAt: pipelineNow(p).Format(time.RFC3339Nano),
		}
		msgID := fmt.Sprintf("editor-basis-%d-%d", job.ID, pipelineNow(p).UnixNano())
		outcome := sendSiteFeedback(ctx, req, msgID)
		if outcome.toastType == "error" {
			writeJSON(w, http.StatusOK, map[string]any{"basis": "", "unavailable": true, "message": outcome.toastContent})
			return
		}
		basis := strings.TrimPrefix(outcome.toastContent, "入选依据：")
		writeJSON(w, http.StatusOK, map[string]any{"basis": basis, "unavailable": false})
	})))

	mux.HandleFunc("PUT /api/foodtalks/reprints/{id}", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "自动转载任务")
		if !ok {
			return
		}
		var req siteEditorDraftPayload
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求内容格式不对")
			return
		}
		user, _ := auth.currentUser(r)
		actor := requestActor(r, auth)
		updated, status, err := p.saveReprintEditorDraft(r.Context(), id, req, actor, user)
		if err != nil {
			if status == http.StatusConflict {
				writeJSON(w, http.StatusConflict, map[string]any{
					"error": err.Error(),
					"job":   p.buildReprintEditorResponse(updated, user),
				})
				return
			}
			writeError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, p.buildReprintEditorResponse(updated, user))
	})))

	mux.HandleFunc("POST /api/foodtalks/reprints/{id}/precheck", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, false, "自动转载任务")
		if !ok {
			return
		}
		var req siteEditorDraftPayload
		if r.Body != nil {
			_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req)
		}
		user, _ := auth.currentUser(r)
		resp, status, err := p.precheckReprintEditor(r.Context(), id, req, user)
		if err != nil {
			writeError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, resp)
	})))

	mux.HandleFunc("POST /api/foodtalks/reprints/{id}/publish", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "自动转载任务")
		if !ok {
			return
		}
		var req siteEditorDraftPayload
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求内容格式不对")
			return
		}
		if !req.Confirmed {
			writeError(w, http.StatusBadRequest, "请先在发布确认弹窗核对信息后再确认发布")
			return
		}
		user, _ := auth.currentUser(r)
		actor := requestActor(r, auth)
		job, status, err := p.publishReprintFromEditor(r.Context(), id, req, actor, user)
		if err != nil {
			payload := map[string]any{"error": err.Error()}
			if job.ID > 0 {
				payload["job"] = p.buildReprintEditorResponse(job, user)
			}
			writeJSON(w, status, payload)
			return
		}
		writeJSON(w, http.StatusOK, p.buildReprintEditorResponse(job, user))
	})))

	mux.HandleFunc("POST /api/foodtalks/reprints/{id}/reject", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "自动转载任务")
		if !ok {
			return
		}
		var req struct {
			ReviewVersion string `json:"review_version"`
			Reason        string `json:"reason"`
			RejectNote    string `json:"reject_note"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求内容格式不对")
			return
		}
		refusal := reviewRefusal{code: strings.TrimSpace(req.Reason), note: strings.Join(strings.Fields(req.RejectNote), " ")}
		if !refusal.validNote() {
			writeError(w, http.StatusBadRequest, errReprintNote.Error())
			return
		}
		user, _ := auth.currentUser(r)
		actor := requestActor(r, auth)
		job, err := p.rejectReprintFromEditor(r.Context(), id, req.ReviewVersion, actor.openIDOr(actor.id()), strings.TrimSpace(user.Name), refusal)
		if err != nil {
			status := http.StatusConflict
			if strings.Contains(err.Error(), "不存在") || strings.Contains(err.Error(), "找不到") {
				status = http.StatusNotFound
			}
			payload := map[string]any{"error": err.Error()}
			if job.ID > 0 {
				payload["job"] = p.buildReprintEditorResponse(job, user)
			}
			writeJSON(w, status, payload)
			return
		}
		writeJSON(w, http.StatusOK, p.buildReprintEditorResponse(job, user))
	})))

	mux.HandleFunc("POST /api/foodtalks/reprints/{id}/unpublish", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "自动转载任务")
		if !ok {
			return
		}
		var req struct {
			LifecycleVersion string `json:"lifecycle_version"`
			Reason           string `json:"reason"`
		}
		if r.Body != nil {
			_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req)
		}
		user, _ := auth.currentUser(r)
		actor := requestActor(r, auth)
		job, status, err := p.unpublishFromEditor(r.Context(), id, true, actor.openIDOr(actor.id()), req.LifecycleVersion, req.Reason)
		if err != nil {
			payload := map[string]any{"error": err.Error()}
			if job.ID > 0 {
				payload["job"] = p.buildReprintEditorResponse(job, user)
			}
			writeJSON(w, status, payload)
			return
		}
		writeJSON(w, http.StatusOK, p.buildReprintEditorResponse(job, user))
	})))

	mux.HandleFunc("POST /api/foodtalks/manual/enrich", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Title           string   `json:"title"`
			SourceName      string   `json:"source_name"`
			SourceURL       string   `json:"source_url"`
			SourceCoverURL  string   `json:"source_cover_url"`
			SourceDigest    string   `json:"source_digest"`
			Author          string   `json:"author"`
			ContentHTML     string   `json:"content_html"`
			CandidateImages []string `json:"candidate_images"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求内容格式不对")
			return
		}
		resp := p.enrichManualArticle(r.Context(), req.Title, req.SourceName, req.SourceURL, req.SourceCoverURL, req.SourceDigest, req.Author, req.ContentHTML, req.CandidateImages)
		writeJSON(w, http.StatusOK, resp)
	})))

	mux.HandleFunc("POST /api/foodtalks/manual/precheck", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		var req siteEditorDraftPayload
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求内容格式不对")
			return
		}
		user, _ := auth.currentUser(r)
		resp, status, err := p.precheckManualPublish(r.Context(), req, user)
		if err != nil {
			writeError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, resp)
	})))

	mux.HandleFunc("POST /api/foodtalks/manual/publish", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		var req siteEditorDraftPayload
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, siteEditorMaxBodyBytes)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "请求内容格式不对")
			return
		}
		if !req.Confirmed {
			writeError(w, http.StatusBadRequest, "请先在发布确认弹窗核对信息后再确认发布")
			return
		}
		user, _ := auth.currentUser(r)
		actor := requestActor(r, auth)
		job, status, err := p.publishManualFromEditor(r.Context(), req, actor, user)
		if err != nil {
			payload := map[string]any{"error": err.Error()}
			if job.ID > 0 {
				payload["job_id"] = job.ID
				payload["stage"] = job.Stage
				payload["foodtalks_news_id"] = job.FoodTalksNewsID
			}
			writeJSON(w, status, payload)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"job_id":                 job.ID,
			"stage":                  job.Stage,
			"foodtalks_news_id":      job.FoodTalksNewsID,
			"article_url":            job.ArticleURL,
			"published_at":           job.PublishedAt,
			"unpublish_window_until": job.UnpublishWindowUntil,
			"can_unpublish":          publishUnpublishAvailable(job, pipelineNow(p)),
			"lifecycle_version":      publishLifecycleCardVersion(job),
		})
	})))

	mux.HandleFunc("POST /api/foodtalks/manual/{id}/unpublish", noStoreHandler(withFoodTalksPublisher(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := adminPathID(w, r, true, "手动发布任务")
		if !ok {
			return
		}
		var req struct {
			LifecycleVersion string `json:"lifecycle_version"`
			Reason           string `json:"reason"`
		}
		if r.Body != nil {
			_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req)
		}
		actor := requestActor(r, auth)
		job, status, err := p.unpublishFromEditor(r.Context(), id, false, actor.openIDOr(actor.id()), req.LifecycleVersion, req.Reason)
		if err != nil {
			writeError(w, status, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"job_id":            job.ID,
			"stage":             job.Stage,
			"unpublished_at":    job.UnpublishedAt,
			"can_unpublish":     false,
			"lifecycle_version": publishLifecycleCardVersion(job),
		})
	})))
}

// ---- 自动转载保存、预检、发布、不发 ----

func (p *publishPipeline) saveReprintEditorDraft(
	ctx context.Context,
	id int64,
	req siteEditorDraftPayload,
	actor authActor,
	user authUser,
) (publishJob, int, error) {
	current, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(current) || current.retiredOps() {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	if current.Stage != publishStageAwaitingReview {
		return current, http.StatusConflict, fmt.Errorf("这篇稿件当前已进入「%s」状态，不能再修改", current.Stage)
	}
	if strings.TrimSpace(req.ReviewVersion) == "" || !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(current)) {
		return current, http.StatusConflict, errors.New("稿件状态已在飞书审核卡或其他页面更新，请刷新后核对最新版本")
	}
	cat, err := resolveSiteEditorCategory(req.CategoryKey, req.SourceType)
	if err != nil {
		return current, http.StatusBadRequest, err
	}
	coverURL, contentHTML, err := p.mirrorSiteEditorMedia(ctx, req.CoverURL, req.ContentHTML)
	if err != nil {
		return current, http.StatusBadRequest, err
	}
	news, cleanTags, err := p.assembleSiteEditorNews(ctx, current, req.Title, req.Summary, coverURL, req.Author, req.SourceName, req.SourceType, cat, req.Tags, contentHTML)
	if err != nil {
		return current, http.StatusBadRequest, err
	}

	// 正文纯文本有变化时重新做风险复核（避免编辑删改后漏掉新风险或留着已改掉的阻断态）。
	oldBodyText := normalizedPlainText(stripReprintEditorLine(current.previewContent()))
	newBodyText := normalizedPlainText(news.Content)
	bodyTextChanged := oldBodyText != newBodyText || strings.TrimSpace(req.Title) != strings.TrimSpace(current.Title)
	var newRisk *riskcheck.Assessment
	var newProofread *publishProofreadReminder
	if bodyTextChanged {
		tmp := current
		tmp.Title = news.Title
		tmp.ContentHTML = news.Content
		if assessed, hasAssess := p.assessEditorRisk(ctx, tmp); hasAssess {
			newRisk = &assessed
			tmp.RiskLevel, tmp.RiskHeadline, tmp.RiskItems, tmp.RiskNotes, tmp.RiskRaw =
				assessed.Level, assessed.Headline, assessed.Items, assessed.Notes, assessed.Raw
			if want := publishProofreadWant(tmp); want != "" {
				if findings, pfErr := p.verifyProofread(ctx, tmp); pfErr == nil {
					newProofread = &publishProofreadReminder{Want: want, Checked: want, Findings: findings}
				}
			} else {
				newProofread = &publishProofreadReminder{}
			}
		}
	}

	actorID := actor.openIDOr(actor.id())
	actorName := strings.TrimSpace(user.Name)
	versionMismatch := false
	updated, swapped, err := p.store.UpdateIf(id, func(cur publishJob) bool {
		if cur.Stage != publishStageAwaitingReview || cur.retiredOps() {
			return false
		}
		if !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(cur)) {
			versionMismatch = true
			return false
		}
		return true
	}, func(j *publishJob) {
		if j.ReprintBaseline == nil {
			base := buildReprintBaseline(*j)
			j.ReprintBaseline = &base
		}
		newsCopy := news
		j.ReprintNews = &newsCopy
		j.Title = news.Title
		j.Summary = news.Summary
		j.CoverURL = news.CoverImg
		j.Tags = cleanTags
		j.Author = news.Author
		j.ContentHTML = news.Content
		j.ContentVersion++
		j.ContentFrozenVersion = j.ContentVersion
		j.ContentHash = publishRenderOutputHash(news.Content)
		if newRisk != nil {
			j.RiskLevel = newRisk.Level
			j.RiskHeadline = newRisk.Headline
			j.RiskItems = newRisk.Items
			j.RiskNotes = newRisk.Notes
			j.RiskRaw = newRisk.Raw
		}
		if newProofread != nil {
			j.ProofreadReminder = *newProofread
		}
		prevProofread := 0
		prevRemoved := 0
		if j.EditSummary != nil {
			prevProofread = j.EditSummary.ProofreadApplied
			prevRemoved = j.EditSummary.BlocksRemoved
		}
		proofreadTotal := max(prevProofread, req.ProofreadApplied)
		removedTotal := max(prevRemoved, req.BlocksRemoved)
		fields, summary := computeReprintEditDiff(*j.ReprintBaseline, news, cleanTags, proofreadTotal, removedTotal)
		j.EditFields = fields
		j.EditSummary = summary
		if len(fields) > 0 || summary != nil {
			j.EditedBy = actorID
			j.EditedByName = actorName
		} else {
			j.EditedBy = ""
			j.EditedByName = ""
		}
	})
	if err != nil {
		return current, http.StatusInternalServerError, err
	}
	if !swapped {
		if versionMismatch {
			return updated, http.StatusConflict, errors.New("稿件在保存期间被飞书或其他页面更新，请刷新后重试")
		}
		return updated, http.StatusConflict, fmt.Errorf("稿件当前已进入「%s」状态，不能再修改", updated.Stage)
	}
	if updated.ReviewCardMsgID != "" {
		p.scheduleReviewBatchCardRefresh(updated.ID)
	}
	return updated, http.StatusOK, nil
}

func (p *publishPipeline) assessEditorRisk(ctx context.Context, job publishJob) (riskcheck.Assessment, bool) {
	plain := plaintext.HTMLToPlain(job.ContentHTML)
	if view, ok := p.articleChecker.cachedDone(job.Title, plain); ok {
		level := riskcheck.LevelPass
		items := make([]riskcheck.Item, 0, len(view.Issues)+len(view.Notes))
		for _, it := range view.Issues {
			lvl := it.Level
			if lvl == riskcheck.LevelBlock {
				level = riskcheck.LevelBlock
			} else if level == riskcheck.LevelPass {
				level = riskcheck.LevelWarning
			}
			items = append(items, riskcheck.Item{
				Category:  it.Label,
				Level:     lvl,
				Certainty: "confirmed",
				Evidence:  it.Evidence,
				Reason:    it.Reason,
			})
		}
		for _, it := range view.Notes {
			if level == riskcheck.LevelPass {
				level = riskcheck.LevelWarning
			}
			items = append(items, riskcheck.Item{
				Category:  it.Label,
				Level:     it.Level,
				Certainty: "needs_verify",
				Evidence:  it.Evidence,
				Reason:    it.Reason,
			})
		}
		if len(view.Fixes) > 0 && level == riskcheck.LevelPass {
			level = riskcheck.LevelWarning
		}
		return riskcheck.Assessment{Level: level, Items: items}, true
	}
	if p == nil || p.assessRisk == nil {
		return riskcheck.Assessment{}, false
	}
	assessed, err := p.assessRisk(ctx, job)
	if err != nil {
		log.Printf("site-editor: 风险复核失败（%s）：%v", plaintext.TruncateRunes(job.Title, 40), err)
		return riskcheck.Assessment{
			Level:    riskcheck.LevelWarning,
			Headline: "本次正文风险复核未完成，请人工核对后再发布",
			Notes:    err.Error(),
		}, true
	}
	return assessed, true
}

func (p *publishPipeline) precheckReprintEditor(ctx context.Context, id int64, req siteEditorDraftPayload, user authUser) (siteEditorPrecheckResponse, int, error) {
	job, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(job) || job.retiredOps() {
		return siteEditorPrecheckResponse{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	resp := siteEditorPrecheckResponse{
		CanPublish:   true,
		Blockers:     []string{},
		Warnings:     []string{},
		RiskLevel:    job.RiskLevel,
		ArticleCheck: articleCheckViewFromJob(job),
		ResolvedTags: []string{},
		Publisher:    siteEditorPublisher(user),
	}
	if !resp.Publisher.HasRealName {
		resp.Blockers = append(resp.Blockers, "当前登录账号缺少真实姓名，无法填写责任编辑，请联系管理员补全飞书姓名")
	}
	if job.Stage != publishStageAwaitingReview {
		resp.Blockers = append(resp.Blockers, fmt.Sprintf("稿件当前处于「%s」状态，无法再次发布", job.Stage))
	} else if req.ReviewVersion != "" && !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(job)) {
		resp.Blockers = append(resp.Blockers, "稿件在飞书审核卡或其他页面已有更新，请刷新页面核对最新版本")
	}

	candidate := job
	catKey := req.CategoryKey
	sourceType := req.SourceType
	if strings.TrimSpace(req.Title) != "" {
		candidate.Title = strings.TrimSpace(req.Title)
	}
	if strings.TrimSpace(req.CoverURL) != "" {
		candidate.CoverURL = strings.TrimSpace(req.CoverURL)
	}
	if strings.TrimSpace(req.ContentHTML) != "" {
		candidate.ContentHTML = stripReprintEditorLine(req.ContentHTML)
	} else {
		candidate.ContentHTML = stripReprintEditorLine(job.previewContent())
	}
	if strings.TrimSpace(req.SourceName) != "" {
		candidate.SourceName = strings.TrimSpace(req.SourceName)
	}
	if len(req.Tags) > 0 {
		candidate.Tags = sanitizeEditorTags(req.Tags)
	}
	if catKey == "" && job.ReprintNews != nil {
		catKey = siteCategoryKey(job.ReprintNews.CategoryIDs)
		sourceType = job.ReprintNews.SourceType
	}
	cat, catErr := resolveSiteEditorCategory(catKey, sourceType)
	if catErr != nil {
		resp.Blockers = append(resp.Blockers, catErr.Error())
	} else {
		resp.CategoryLabel = cat.Label
	}
	if strings.TrimSpace(candidate.Title) == "" {
		resp.Blockers = append(resp.Blockers, "文章标题不能为空")
	}
	if strings.TrimSpace(candidate.CoverURL) == "" {
		resp.Blockers = append(resp.Blockers, "请先选择或上传文章封面图")
	}
	if normalizedPlainText(candidate.ContentHTML) == "" {
		resp.Blockers = append(resp.Blockers, "文章正文不能为空")
	}
	if leak := publishHTMLWechatTrailerLeak(candidate.ContentHTML); leak != "" {
		resp.Blockers = append(resp.Blockers, fmt.Sprintf("正文仍含公众号导流尾（%s），请删除后再发布", leak))
	}
	if sourceType == 1 && strings.TrimSpace(candidate.SourceName) == "" {
		resp.Blockers = append(resp.Blockers, "转载文章必须填写来源出处")
	}

	// 正文有未保存改动时先跑一次只读风险检查。
	if normalizedPlainText(candidate.ContentHTML) != normalizedPlainText(stripReprintEditorLine(job.previewContent())) {
		if assessed, ok := p.assessEditorRisk(ctx, candidate); ok {
			candidate.RiskLevel, candidate.RiskHeadline, candidate.RiskItems, candidate.RiskNotes =
				assessed.Level, assessed.Headline, assessed.Items, assessed.Notes
			resp.RiskLevel = assessed.Level
			resp.ArticleCheck = articleCheckViewFromJob(candidate)
		}
	}
	if resp.RiskLevel == riskcheck.LevelBlock || articleCheckHasBlock(resp.ArticleCheck) {
		resp.Blockers = append(resp.Blockers, "存在阻断级风险项，请先修改正文消除风险后再发布")
	}
	resp.UnresolvedProofread = len(resp.ArticleCheck.Fixes)

	// 查重 + 授权/禁转核对（fresh=true，只读、不写站）。
	if p.hasSiteAPI(candidate) {
		if ft, ftErr := p.siteAPI(candidate); ftErr != nil {
			resp.Blockers = append(resp.Blockers, "FoodTalks 正式站暂不可用："+ftErr.Error())
		} else {
			ev := p.reprintEvidence(ctx, candidate, ft, true)
			if ev.prohibited != "" {
				resp.Blockers = append(resp.Blockers, ev.prohibited)
			}
			if ev.unavailable != "" {
				resp.Blockers = append(resp.Blockers, ev.unavailable)
			}
			if ev.lookupErr != nil {
				resp.Blockers = append(resp.Blockers, "官网已发布稿查重未完成，暂不可发布")
			}
			if ev.duplicate.found() {
				if !ev.duplicate.Kind.needsReview() {
					resp.Blockers = append(resp.Blockers, ev.duplicate.reason())
				} else {
					resp.Warnings = append(resp.Warnings, ev.duplicate.reason())
				}
			}
			if ev.manual != "" {
				resp.Warnings = append(resp.Warnings, ev.manual)
			}
			for _, nt := range p.siteNewsTagsFor(ctx, candidate) {
				if name := strings.TrimSpace(nt.TagName); name != "" {
					resp.ResolvedTags = append(resp.ResolvedTags, name)
				}
			}
		}
	} else {
		resp.Blockers = append(resp.Blockers, "FoodTalks 正式站发布接口未配置")
	}

	resp.CanPublish = len(resp.Blockers) == 0
	return resp, http.StatusOK, nil
}

func (p *publishPipeline) publishReprintFromEditor(
	ctx context.Context,
	id int64,
	req siteEditorDraftPayload,
	actor authActor,
	user authUser,
) (publishJob, int, error) {
	realName := strings.TrimSpace(user.Name)
	if realName == "" {
		return publishJob{}, http.StatusBadRequest, errors.New("当前登录账号缺少真实姓名，无法署责任编辑，暂不可发布")
	}
	current, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(current) || current.retiredOps() {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	if current.Stage != publishStageAwaitingReview {
		return current, http.StatusConflict, fmt.Errorf("这篇稿件当前已进入「%s」状态，不能重复发布", current.Stage)
	}
	if strings.TrimSpace(req.ReviewVersion) == "" || !feishucard.TokenMatches(req.ReviewVersion, publishReviewCardVersion(current)) {
		return current, http.StatusConflict, errors.New("稿件状态已在飞书审核卡或其他页面更新，请刷新后核对最新版本")
	}

	// 若请求携带了与当前定稿不同的改动，先经同一保存逻辑落盘并校验风险；未改动时保持原样，不误记 edited_by。
	if strings.TrimSpace(req.ContentHTML) != "" && strings.TrimSpace(req.Title) != "" && reprintDraftDiffersFromJob(current, req) {
		saved, status, saveErr := p.saveReprintEditorDraft(ctx, id, req, actor, user)
		if saveErr != nil {
			return saved, status, saveErr
		}
		current = saved
	}
	if current.RiskLevel == riskcheck.LevelBlock {
		return current, http.StatusUnprocessableEntity, errors.New("存在阻断级风险项，请先修改消除风险后再发布")
	}
	if strings.TrimSpace(current.CoverURL) == "" && (current.ReprintNews == nil || strings.TrimSpace(current.ReprintNews.CoverImg) == "") {
		return current, http.StatusBadRequest, errors.New("请先选择或上传文章封面图后再发布")
	}

	actorOpenID := actor.openIDOr(actor.id())
	expectedVersion := publishReviewCardVersion(current)
	reviewedAt := pipelineNow(p).Format(time.RFC3339)
	versionMismatch := false
	approved, swapped, err := p.store.UpdateIf(id, func(cur publishJob) bool {
		if !feishucard.TokenMatches(expectedVersion, publishReviewCardVersion(cur)) {
			versionMismatch = true
			return false
		}
		return cur.Stage == publishStageAwaitingReview && cur.ReprintNews != nil &&
			cur.flow().mayReview(p, cur, actorOpenID, expectedVersion) &&
			riskcheck.AllowsManualApprove(cur.RiskLevel) && cur.RiskLevel != riskcheck.LevelBlock &&
			publishStagingTargetMismatch(cur) == nil &&
			publishContentVersionReadyForReview(cur)
	}, func(j *publishJob) {
		j.Stage = publishStagePublicizing
		j.FailedStage = ""
		j.Error = ""
		j.ReviewedBy = actorOpenID
		j.ReviewedAt = reviewedAt
		j.ReviewAction = publishReviewApprove
		j.flow().onApprove(j, actorOpenID, reviewedAt)
		// 与飞书卡审批唯一差异：编辑器已持有登录编辑真名，直接写入 ReviewedByName，避免公开前再查群成员。
		j.ReviewedByName = realName
		j.ReviewForced = false
		j.ApprovedRiskVersion = publishReviewCardVersion(*j)
		j.PublicizeIntentKey = ""
		j.PublicizeIntentAt = ""
		cancelPublishNotification(j)
	})
	if err != nil {
		return current, http.StatusInternalServerError, err
	}
	if !swapped {
		if versionMismatch {
			return approved, http.StatusConflict, errors.New("稿件刚刚已被飞书或其他页面操作，请刷新核对最新状态")
		}
		return approved, http.StatusConflict, fmt.Errorf("稿件当前阶段（%s）不允许发布", approved.Stage)
	}

	// 同步执行建隐藏稿 + 翻公开 + 原位刷新飞书卡，让浏览器立即拿到确切结果。
	p.runJob(id)
	latest, loadErr := p.store.ByID(id)
	if loadErr != nil {
		return approved, http.StatusInternalServerError, loadErr
	}
	switch latest.Stage {
	case publishStagePublished:
		return latest, http.StatusOK, nil
	case publishStageAwaitingReview:
		reason := plaintext.FirstNonEmpty(latest.MachineReviewReason, latest.Error, "发布前复核未通过，已退回待审")
		return latest, http.StatusUnprocessableEntity, errors.New(reason)
	case publishStagePublicizeReconciliationRequired, publishStageReconciliationRequired:
		return latest, http.StatusConflict, errors.New(plaintext.FirstNonEmpty(latest.Error, "官网发布结果不确定，请前往 FoodTalks 后台核对"))
	default:
		return latest, http.StatusBadGateway, errors.New(plaintext.FirstNonEmpty(latest.Error, "发布未完成，请稍后核对"))
	}
}

func (p *publishPipeline) rejectReprintFromEditor(
	_ context.Context,
	id int64,
	expectedVersion, actorOpenID, actorName string,
	refusal reviewRefusal,
) (publishJob, error) {
	current, err := p.store.ByID(id)
	if err != nil || !reprintOpsLine.owns(current) || current.retiredOps() {
		return publishJob{}, errors.New("找不到这篇自动转载任务")
	}
	expectedVersion = strings.TrimSpace(expectedVersion)
	if expectedVersion == "" || !feishucard.TokenMatches(expectedVersion, publishReviewCardVersion(current)) {
		return current, errors.New("稿件状态已在飞书审核卡或其他页面更新，请刷新后核对最新版本")
	}
	return p.rejectWithRiskVersion(id, actorOpenID, actorName, expectedVersion, refusal)
}

func (p *publishPipeline) unpublishFromEditor(
	ctx context.Context,
	id int64,
	expectReprint bool,
	actorOpenID, expectedVersion, reason string,
) (publishJob, int, error) {
	current, err := p.store.ByID(id)
	if err != nil {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇发布任务")
	}
	if expectReprint && !reprintOpsLine.owns(current) {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇自动转载任务")
	}
	if !expectReprint && current.Flow != publishFlowManualEditor {
		return publishJob{}, http.StatusNotFound, errors.New("找不到这篇手动发布任务")
	}
	now := pipelineNow(p)
	versionMismatch := false
	busy := false
	claimed, swapped, err := p.store.UpdateIf(id, func(cur publishJob) bool {
		if cur.AutoPublished && optionalReason([]string{reason}) == "" {
			return false
		}
		busy = p.editingNews(cur)
		return !busy && publishUnpublishRequestEligible(cur, expectedVersion, now, &versionMismatch)
	}, func(cur *publishJob) {
		cur.flow().onUnpublishRequest(cur, []string{reason})
		cur.Stage = publishStageUnpublishing
		cur.FailedStage = ""
		cur.Error = ""
		cur.UnpublishIntentKey = ""
		cur.UnpublishIntentAt = ""
		cur.PublicationAction = publishPublicationActionUnpublish
		cur.PublicationActor = strings.TrimSpace(actorOpenID)
		cur.PublicationActionAt = now.Format(time.RFC3339)
		cancelPublishNotification(cur)
	})
	if err != nil {
		return current, http.StatusInternalServerError, err
	}
	if !swapped {
		if claimed.AutoPublished && optionalReason([]string{reason}) == "" {
			return claimed, http.StatusBadRequest, errors.New("请选择下线原因")
		}
		if busy {
			return claimed, http.StatusConflict, errLiveNewsBusy
		}
		return claimed, http.StatusConflict, publishUnpublishRequestError(claimed, now, versionMismatch)
	}
	if err := p.stageUnpublish(ctx, claimed); err != nil {
		latest, _ := p.store.ByID(id)
		return latest, http.StatusBadGateway, err
	}
	latest, loadErr := p.store.ByID(id)
	if loadErr != nil {
		return claimed, http.StatusInternalServerError, loadErr
	}
	if !expectReprint {
		p.syncLinkedReprintsOnManualUnpublish(latest, actorOpenID)
	}
	return latest, http.StatusOK, nil
}

// ---- 人工贴链接直发：AI 预填、发布前闸门、安全直发与回执 ----

func (p *publishPipeline) enrichManualArticle(
	ctx context.Context,
	title, sourceName, sourceURL, sourceCoverURL, sourceDigest, author, contentHTML string,
	candidateImages []string,
) map[string]any {
	tmp := publishJob{
		Title:          strings.TrimSpace(title),
		SourceName:     strings.TrimSpace(sourceName),
		SourceURL:      strings.TrimSpace(sourceURL),
		SourceCoverURL: strings.TrimSpace(sourceCoverURL),
		SourceDigest:   strings.TrimSpace(sourceDigest),
		Author:         strings.TrimSpace(author),
		ContentHTML:    contentHTML,
	}
	var enriched publishEnrichment
	if p != nil && p.enrich != nil {
		var err error
		enriched, err = p.enrich(ctx, tmp)
		if err != nil {
			enriched = fallbackEnrichment(tmp, err)
		}
	} else {
		enriched = fallbackEnrichment(tmp, errors.New("AI 预填未配置"))
	}

	// 封面与摘要优先保留公众号原值（红线：公众号原封面/摘要优先，AI 仅兜底）。
	cover := strings.TrimSpace(sourceCoverURL)
	if cover == "" {
		cover = strings.TrimSpace(enriched.CoverURL)
	}
	if cover == "" && len(candidateImages) > 0 {
		for _, u := range candidateImages {
			if u = strings.TrimSpace(u); u != "" && !strings.HasPrefix(u, "data:") {
				cover = u
				break
			}
		}
	}
	summary := strings.TrimSpace(sourceDigest)
	if summary == "" {
		summary = strings.TrimSpace(enriched.Summary)
	}
	resolvedAuthor := strings.TrimSpace(author)
	if resolvedAuthor == "" {
		resolvedAuthor = strings.TrimSpace(enriched.Author)
	}

	tmp.AISource = strings.TrimSpace(enriched.SourceName)
	original, resolvedSource, _ := publishArticleProvenance(tmp)
	sourceType := 1
	if original {
		sourceType = 0
	}
	if resolvedSource == "" {
		resolvedSource = plaintext.FirstNonEmpty(tmp.AISource, tmp.SourceName)
	}
	_, origKey, repostKey := siteEditorCategories()
	catKey := repostKey
	if sourceType == 0 {
		catKey = origKey
	}
	tags := sanitizeEditorTags(enriched.Tags)
	if tags == nil {
		tags = []string{}
	}
	return map[string]any{
		"cover_url":    cover,
		"summary":      summary,
		"tags":         tags,
		"author":       resolvedAuthor,
		"source_name":  resolvedSource,
		"source_type":  sourceType,
		"category_key": catKey,
		"notes":        enriched.Notes,
	}
}

func (p *publishPipeline) precheckManualPublish(ctx context.Context, req siteEditorDraftPayload, user authUser) (siteEditorPrecheckResponse, int, error) {
	resp := siteEditorPrecheckResponse{
		CanPublish:   true,
		Blockers:     []string{},
		Warnings:     []string{},
		RiskLevel:    riskcheck.LevelPass,
		ArticleCheck: articleCheckView{Status: articleCheckOff, Fixes: []publishProofreadFinding{}, Issues: []articleCheckItem{}, Notes: []articleCheckItem{}},
		ResolvedTags: []string{},
		Publisher:    siteEditorPublisher(user),
	}
	if !resp.Publisher.HasRealName {
		resp.Blockers = append(resp.Blockers, "当前登录账号缺少真实姓名，无法填写责任编辑，请联系管理员补全飞书姓名")
	}
	cat, catErr := resolveSiteEditorCategory(req.CategoryKey, req.SourceType)
	if catErr != nil {
		resp.Blockers = append(resp.Blockers, catErr.Error())
	} else {
		resp.CategoryLabel = cat.Label
	}
	title := strings.TrimSpace(req.Title)
	coverURL := strings.TrimSpace(req.CoverURL)
	contentHTML := stripReprintEditorLine(strings.TrimSpace(req.ContentHTML))
	sourceName := strings.TrimSpace(req.SourceName)

	if title == "" {
		resp.Blockers = append(resp.Blockers, "文章标题不能为空")
	}
	if coverURL == "" {
		resp.Blockers = append(resp.Blockers, "请先选择或上传文章封面图")
	}
	if normalizedPlainText(contentHTML) == "" {
		resp.Blockers = append(resp.Blockers, "文章正文不能为空")
	}
	if leak := publishHTMLWechatTrailerLeak(contentHTML); leak != "" {
		resp.Blockers = append(resp.Blockers, fmt.Sprintf("正文仍含公众号导流尾（%s），请删除后再发布", leak))
	}
	if req.SourceType != 0 && req.SourceType != 1 {
		resp.Blockers = append(resp.Blockers, "文章来源类型只能是原创或转载")
	}
	if req.SourceType == 1 && sourceName == "" {
		resp.Blockers = append(resp.Blockers, "转载文章必须填写来源出处")
	}

	tmpJob := publishJob{
		Flow:          publishFlowManualEditor,
		FoodTalksSite: foodTalksSiteMain,
		Title:         title,
		Summary:       strings.TrimSpace(req.Summary),
		CoverURL:      coverURL,
		Author:        strings.TrimSpace(req.Author),
		SourceName:    sourceName,
		SourceURL:     strings.TrimSpace(req.SourceURL),
		Tags:          sanitizeEditorTags(req.Tags),
		ContentHTML:   contentHTML,
	}

	// 1. 风险检查（优先复用网页 CheckCard 缓存；否则现跑风险核查）。
	if title != "" && normalizedPlainText(contentHTML) != "" {
		if view, ok := p.articleChecker.cachedDone(title, plaintext.HTMLToPlain(contentHTML)); ok {
			resp.ArticleCheck = view
			resp.UnresolvedProofread = len(view.Fixes)
			if articleCheckHasBlock(view) {
				resp.RiskLevel = riskcheck.LevelBlock
				resp.Blockers = append(resp.Blockers, "存在阻断级风险项，请先修改正文消除风险后再发布")
			} else if len(view.Issues) > 0 || len(view.Fixes) > 0 || len(view.Notes) > 0 {
				resp.RiskLevel = riskcheck.LevelWarning
			}
		} else if assessed, ok := p.assessEditorRisk(ctx, tmpJob); ok {
			tmpJob.RiskLevel, tmpJob.RiskHeadline, tmpJob.RiskItems, tmpJob.RiskNotes =
				assessed.Level, assessed.Headline, assessed.Items, assessed.Notes
			resp.RiskLevel = assessed.Level
			resp.ArticleCheck = articleCheckViewFromJob(tmpJob)
			if assessed.Level == riskcheck.LevelBlock {
				resp.Blockers = append(resp.Blockers, "存在阻断级风险项，请先修改正文消除风险后再发布")
			} else if assessed.Headline != "" && assessed.Level == riskcheck.LevelWarning {
				resp.Warnings = append(resp.Warnings, assessed.Headline)
			}
		}
	}

	// 2. 30 天 + 标题查重 + 跨线查重（只读）。
	if p.hasSiteAPI(tmpJob) {
		if ft, ftErr := p.siteAPI(tmpJob); ftErr != nil {
			resp.Blockers = append(resp.Blockers, "FoodTalks 正式站暂不可用："+ftErr.Error())
		} else {
			if dup, found, dupErr := p.findPublishedSiteDuplicate(ctx, tmpJob); dupErr != nil {
				resp.Blockers = append(resp.Blockers, "同题防重检查失败，暂不可发布："+dupErr.Error())
			} else if found {
				resp.Blockers = append(resp.Blockers, fmt.Sprintf("FoodTalks 已有同名已发布文章（news/%d），避免重复发布", dup.ID))
			}
			if p.catalog != nil {
				match, matchErr := p.catalog.lookup(ctx, tmpJob.FoodTalksSite, ft, newsCandidate(tmpJob), pipelineNow(p))
				if matchErr != nil {
					resp.Blockers = append(resp.Blockers, "官网近 30 天查重未完成，暂不可发布")
				} else if match.found() {
					if !match.Kind.needsReview() {
						resp.Blockers = append(resp.Blockers, match.reason())
					} else {
						resp.Warnings = append(resp.Warnings, match.reason())
					}
				}
			}
			for _, nt := range p.siteNewsTagsFor(ctx, tmpJob) {
				if name := strings.TrimSpace(nt.TagName); name != "" {
					resp.ResolvedTags = append(resp.ResolvedTags, name)
				}
			}
		}
	} else {
		resp.Blockers = append(resp.Blockers, "FoodTalks 正式站发布接口未配置")
	}

	// 3. 转载授权/禁转核对（fresh=true）。
	if req.SourceType == 1 && sourceName != "" {
		check := p.checkReprint
		if check == nil {
			check = fetchReprintPermission
		}
		perm, permErr := check(ctx, reprintPolicyRequest{
			Account: sourceName,
			Origin:  sourceName,
			URL:     strings.TrimSpace(req.SourceURL),
			Fresh:   true,
		})
		if permErr != nil || perm.Reason == "" || (perm.Action != "allow" && perm.Action != "review" && perm.Action != "block") {
			resp.Blockers = append(resp.Blockers, "转载名单或授权状态核对未完成，暂不可发布")
		} else if perm.Action == "block" {
			resp.Blockers = append(resp.Blockers, perm.Reason)
		} else if perm.Action == "review" {
			resp.Warnings = append(resp.Warnings, perm.Reason)
		}
	}

	resp.CanPublish = len(resp.Blockers) == 0
	return resp, http.StatusOK, nil
}

func (p *publishPipeline) publishManualFromEditor(
	ctx context.Context,
	req siteEditorDraftPayload,
	actor authActor,
	user authUser,
) (publishJob, int, error) {
	realName := strings.TrimSpace(user.Name)
	if realName == "" {
		return publishJob{}, http.StatusBadRequest, errors.New("当前登录账号缺少真实姓名，无法署责任编辑，暂不可发布")
	}
	cat, err := resolveSiteEditorCategory(req.CategoryKey, req.SourceType)
	if err != nil {
		return publishJob{}, http.StatusBadRequest, err
	}
	coverURL, contentHTML, err := p.mirrorSiteEditorMedia(ctx, req.CoverURL, req.ContentHTML)
	if err != nil {
		return publishJob{}, http.StatusBadRequest, err
	}
	if strings.TrimSpace(coverURL) == "" {
		return publishJob{}, http.StatusBadRequest, errors.New("请先选择或上传文章封面图")
	}

	baseJob := publishJob{
		Flow:          publishFlowManualEditor,
		FoodTalksSite: foodTalksSiteMain,
		SourceURL:     strings.TrimSpace(req.SourceURL),
		SourceName:    strings.TrimSpace(req.SourceName),
		Title:         strings.TrimSpace(req.Title),
		Summary:       strings.TrimSpace(req.Summary),
		CoverURL:      coverURL,
		Author:        strings.TrimSpace(req.Author),
		Tags:          sanitizeEditorTags(req.Tags),
		ContentHTML:   contentHTML,
	}
	newsForStore, cleanTags, err := p.assembleSiteEditorNews(ctx, baseJob, req.Title, req.Summary, coverURL, req.Author, req.SourceName, req.SourceType, cat, req.Tags, contentHTML)
	if err != nil {
		return publishJob{}, http.StatusBadRequest, err
	}
	baseJob.Title = newsForStore.Title
	baseJob.Summary = newsForStore.Summary
	baseJob.CoverURL = newsForStore.CoverImg
	baseJob.Tags = cleanTags
	baseJob.Author = newsForStore.Author
	baseJob.ContentHTML = newsForStore.Content

	// 1. 风险硬闸（阻断级严禁发布）。
	assessed, hasAssess := p.assessEditorRisk(ctx, baseJob)
	if !hasAssess {
		assessed = riskcheck.Assessment{Level: riskcheck.LevelWarning, Headline: "未配置风险复核模型，人工确认发布"}
	}
	if assessed.Level == riskcheck.LevelBlock {
		return publishJob{}, http.StatusUnprocessableEntity, errors.New("存在阻断级风险项，已禁止发布，请先修改正文消除风险")
	}
	baseJob.RiskLevel, baseJob.RiskHeadline, baseJob.RiskItems, baseJob.RiskNotes, baseJob.RiskRaw =
		assessed.Level, assessed.Headline, assessed.Items, assessed.Notes, assessed.Raw

	// 2. 取正式站 API 并加同站写锁，串行执行查重、授权核对、建隐藏稿、翻公开、读回确认。
	ft, err := p.siteAPI(baseJob)
	if err != nil {
		return publishJob{}, http.StatusServiceUnavailable, errors.New("FoodTalks 正式站发布接口暂不可用：" + err.Error())
	}
	unlock := foodTalksMain.lockWrite()
	defer unlock()

	if err := p.sitePublishDuplicateGate(ctx, baseJob); err != nil {
		return publishJob{}, http.StatusConflict, err
	}
	if p.catalog != nil {
		match, matchErr := p.catalog.lookup(ctx, baseJob.FoodTalksSite, ft, newsCandidate(baseJob), pipelineNow(p))
		if matchErr != nil {
			return publishJob{}, http.StatusServiceUnavailable, errors.New("官网近 30 天查重未完成，暂不发布")
		}
		if match.found() && !match.Kind.needsReview() {
			return publishJob{}, http.StatusConflict, errors.New(match.reason())
		}
	}
	if req.SourceType == 1 {
		check := p.checkReprint
		if check == nil {
			check = fetchReprintPermission
		}
		perm, permErr := check(ctx, reprintPolicyRequest{
			Account: newsForStore.SourceName,
			Origin:  newsForStore.SourceName,
			URL:     baseJob.SourceURL,
			Fresh:   true,
		})
		if permErr != nil || perm.Reason == "" || (perm.Action != "allow" && perm.Action != "review" && perm.Action != "block") {
			return publishJob{}, http.StatusServiceUnavailable, errors.New("转载名单或授权状态核对未完成，暂不发布")
		}
		if perm.Action == "block" {
			return publishJob{}, http.StatusUnprocessableEntity, errors.New(perm.Reason)
		}
	}

	// 解析来源 ID（转载必成，原创尽量匹配）。
	if newsForStore.SourceName != "" {
		if req.SourceType == 1 {
			sourceID, srcErr := reprintSourceID(ctx, ft, newsForStore.SourceName)
			if srcErr != nil {
				return publishJob{}, http.StatusBadGateway, srcErr
			}
			newsForStore.SourceID = sourceID
		} else {
			newsForStore.SourceID = p.articleSourceID(ctx, baseJob, newsForStore.SourceName)
		}
	}

	// 3. 落任务与建隐藏稿意图（staging_creating），防结果不确定时重复 CreateNews。
	now := pipelineNow(p)
	nowStr := now.Format(time.RFC3339)
	actorOpenID := actor.openIDOr(actor.id())
	sourceKey := fmt.Sprintf("manual:%d:%s", now.UnixNano(), hashShort(newsForStore.Title+"\x00"+baseJob.SourceURL))
	newsForStoreCopy := newsForStore
	job, _, err := p.store.createSeeded(sourceKey, baseJob.SourceURL, func(j *publishJob) {
		j.Flow = publishFlowManualEditor
		j.FoodTalksSite = foodTalksSiteMain
		j.RulePackID = sitePublishRulePackID
		j.Title = newsForStore.Title
		j.Summary = newsForStore.Summary
		j.CoverURL = newsForStore.CoverImg
		j.Author = newsForStore.Author
		j.SourceName = newsForStore.SourceName
		j.Tags = cleanTags
		j.ContentSource = "manual_editor"
		j.ContentHTML = newsForStore.Content
		j.ContentHash = publishRenderOutputHash(newsForStore.Content)
		j.ContentVersion = 1
		j.ContentFrozenVersion = 1
		j.ContentFrozenAt = nowStr
		j.ReprintNews = &newsForStoreCopy
		j.ReprintSourceID = newsForStore.SourceID
		j.RiskLevel = assessed.Level
		j.RiskHeadline = assessed.Headline
		j.RiskItems = assessed.Items
		j.RiskNotes = assessed.Notes
		j.RiskRaw = assessed.Raw
		j.ReviewedBy = actorOpenID
		j.ReviewedByName = realName
		j.ReviewedAt = nowStr
		j.ReviewAction = publishReviewApprove
		j.ApprovedRiskVersion = publishReviewCardVersion(*j)
		j.Stage = publishStageStagingCreating
		j.StagingIntentKey = fmt.Sprintf("foodtalks-manual-create:%s", sourceKey)
		j.StagingIntentAt = nowStr
	})
	if err != nil {
		return publishJob{}, http.StatusInternalServerError, fmt.Errorf("保存发布任务失败：%w", err)
	}

	// 4. 第一步写站：CreateNews(0) 建隐藏稿。
	hiddenNews := newsForStore
	hiddenNews.Content = withReprintEditorLine(newsForStore.Content, realName)
	hiddenNews.PublishStatus = foodtalks.PublishStatusDraft
	newsID, createErr := ft.CreateNews(ctx, hiddenNews)
	if createErr != nil || newsID <= 0 {
		errMsg := "创建官网隐藏稿结果不确定，请前往 FoodTalks 后台按标题核对后再处理"
		if createErr != nil {
			errMsg += "：" + createErr.Error()
		}
		updated, _ := p.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStageReconciliationRequired
			j.Error = errMsg
		})
		return updated, http.StatusBadGateway, errors.New(errMsg)
	}

	// 5. 落盘 newsID 与公开意图（publicizing_updating），再执行 UpdateNews(1)。
	publicizeIntentKey := fmt.Sprintf("foodtalks-manual-publicize:job-%d", job.ID)
	createdTarget := foodTalksSiteTarget(job.FoodTalksSite)
	job, err = p.store.Update(job.ID, func(j *publishJob) {
		j.FoodTalksNewsID = newsID
		j.StagingTarget = createdTarget
		j.DraftContentHash = publishRenderOutputHash(hiddenNews.Content)
		j.Stage = publishStagePublicizingUpdating
		j.PublicizeIntentKey = publicizeIntentKey
		j.PublicizeIntentAt = pipelineNow(p).Format(time.RFC3339)
		j.UnpublishWindowHours = defaultPublishUnpublishWindowHours
		j.UnpublishPolicySet = true
		j.PublicationAction = publishPublicationActionPublish
		j.PublicationActor = actorOpenID
		j.PublicationActionAt = nowStr
	})
	if err != nil {
		return job, http.StatusInternalServerError, fmt.Errorf("官网隐藏稿已创建（news/%d），但本地记录写入失败：%w", newsID, err)
	}

	publicNews := hiddenNews
	publicNews.ID = newsID
	publicNews.PublishStatus = foodtalks.PublishStatusPublished
	if pubErr := ft.UpdateNews(ctx, publicNews); pubErr != nil {
		errMsg := fmt.Sprintf("翻公开请求结果不确定（news/%d），请在 FoodTalks 后台核对文章是否已公开：%v", newsID, pubErr)
		updated, _ := p.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStagePublicizeReconciliationRequired
			j.Error = errMsg
		})
		return updated, http.StatusBadGateway, errors.New(errMsg)
	}

	// 6. GetNews 读回确认已公开后，才落终态并异步发送 publish.manual.published 回执。
	detail, getErr := ft.GetNews(ctx, newsID)
	if getErr != nil || detail.PublishStatus != foodtalks.PublishStatusPublished {
		errMsg := fmt.Sprintf("文章已提交公开（news/%d），但读回核对未确认公开状态，请前往 FoodTalks 后台核实", newsID)
		if getErr != nil {
			errMsg += "：" + getErr.Error()
		}
		updated, _ := p.store.Update(job.ID, func(j *publishJob) {
			j.Stage = publishStagePublicizeReconciliationRequired
			j.Error = errMsg
		})
		return updated, http.StatusConflict, errors.New(errMsg)
	}

	publishedAt := pipelineNow(p)
	publishedAtStr := publishedAt.Format(time.RFC3339)
	articleURL := publishJobFrontURL(job) + "/news/" + strconv.FormatInt(newsID, 10)
	var wakeManualCallback bool
	finalJob, err := p.store.Update(job.ID, func(j *publishJob) {
		j.Stage = publishStagePublished
		j.FailedStage = ""
		j.Error = ""
		j.ArticleURL = articleURL
		j.SiteContentHash = publishRenderOutputHash(publicNews.Content)
		j.PublishedAt = publishedAtStr
		j.UnpublishWindowUntil = publishWindowUntil(publishedAt, j.UnpublishWindowHours)
		wakeManualCallback = stampManualPublishCallback(j, publishedAtStr)
	})
	if err != nil {
		return job, http.StatusInternalServerError, fmt.Errorf("文章已在官网公开（%s），但本地终态保存失败：%w", articleURL, err)
	}
	if wakeManualCallback {
		p.enqueueManualPublishCallback(finalJob)
	}
	p.syncAwaitingReprintsOnManualPublish(finalJob, newsForStore, actorOpenID, realName)
	return finalJob, http.StatusOK, nil
}

func awaitingReprintMatchesManualPublish(other, manual publishJob, manualSourceKey, manualRawURL, manualTitle string, now time.Time) bool {
	if other.ID == manual.ID || !reprintOpsLine.owns(other) || other.FoodTalksNewsID != 0 ||
		!cmsSyncEligible(other, now) {
		return false
	}
	if manualSourceKey != "" && publishJobHasSourceKey(other, foodTalksSiteMain, manualSourceKey) {
		return true
	}
	if manualRawURL != "" {
		if strings.TrimSpace(other.SourceURL) == manualRawURL || strings.TrimSpace(other.OriginalSourceURL) == manualRawURL {
			return true
		}
	}
	if manualTitle != "" {
		if normalizeSiteTitle(other.Title) == manualTitle {
			return true
		}
		if other.ReprintNews != nil && normalizeSiteTitle(other.ReprintNews.Title) == manualTitle {
			return true
		}
	}
	return false
}

// syncAwaitingReprintsOnManualPublish 编辑另开排版工具贴链接或粘贴正文直发 FoodTalks 正式站成功后，
// 若任务库中已有同源或同题、且在群里未过期的待审自动转载单，同步置为已发布并原位更新原群卡片。
func (p *publishPipeline) syncAwaitingReprintsOnManualPublish(finalJob publishJob, publishedNews foodtalks.News, actorOpenID, realName string) {
	if p == nil || p.store == nil || finalJob.Stage != publishStagePublished || finalJob.FoodTalksNewsID <= 0 {
		return
	}
	jobs, err := p.store.All()
	if err != nil {
		log.Printf("site-editor: 手动直发 #%d 后查找关联待审转载失败：%v", finalJob.ID, err)
		return
	}
	manualRawURL := strings.TrimSpace(finalJob.SourceURL)
	manualSourceKey := ""
	if manualRawURL != "" {
		if key, keyErr := normalizeSiteSourceKey(manualRawURL); keyErr == nil {
			manualSourceKey = key
		}
	}
	manualTitle := normalizeSiteTitle(finalJob.Title)
	if manualSourceKey == "" && manualRawURL == "" && manualTitle == "" {
		return
	}
	now := pipelineNow(p)
	for _, other := range jobs {
		if !awaitingReprintMatchesManualPublish(other, finalJob, manualSourceKey, manualRawURL, manualTitle, now) {
			continue
		}
		newsCopy := publishedNews
		newsCopy.ID = 0
		updated, swapped, updErr := p.store.UpdateIf(other.ID, func(cur publishJob) bool {
			return awaitingReprintMatchesManualPublish(cur, finalJob, manualSourceKey, manualRawURL, manualTitle, now)
		}, func(j *publishJob) {
			j.Stage = publishStagePublished
			j.FailedStage = ""
			j.Error = ""
			j.FoodTalksNewsID = finalJob.FoodTalksNewsID
			j.StagingTarget = foodTalksSiteTarget(j.FoodTalksSite)
			j.ArticleURL = finalJob.ArticleURL
			j.PublishedAt = finalJob.PublishedAt
			j.SiteContentHash = finalJob.SiteContentHash
			j.ReprintNews = &newsCopy
			j.ReviewedBy = actorOpenID
			j.ReviewedByName = realName
			j.ReviewedAt = finalJob.PublishedAt
			j.ReviewAction = publishReviewApprove
			j.PublicationAction = publishPublicationActionPublish
			j.PublicationActor = actorOpenID
			j.PublicationActionAt = finalJob.PublishedAt
			// 下线权保留在发起直发的 manual_editor 单上，避免两条记录同时对同一官网文章下线。
			j.UnpublishWindowHours = 0
			j.UnpublishPolicySet = true
			j.UnpublishWindowUntil = ""
			enqueuePublishNotification(j, publishNotificationPublished)
		})
		if updErr != nil {
			log.Printf("site-editor: 手动直发 #%d 同步关联转载 #%d 失败：%v", finalJob.ID, other.ID, updErr)
			continue
		}
		if swapped {
			p.schedulePublishNotification(updated.ID)
		}
	}
}

// syncLinkedReprintsOnManualUnpublish 手动直发单下线后，联动把指向同一官网资讯的自动转载卡更新为已下线。
func (p *publishPipeline) syncLinkedReprintsOnManualUnpublish(manualJob publishJob, actorOpenID string) {
	if p == nil || p.store == nil || manualJob.Stage != publishStageOffline || manualJob.FoodTalksNewsID <= 0 {
		return
	}
	jobs, err := p.store.All()
	if err != nil {
		log.Printf("site-editor: 手动直发 #%d 下线后查找关联转载失败：%v", manualJob.ID, err)
		return
	}
	unpublishedAt := strings.TrimSpace(manualJob.UnpublishedAt)
	if unpublishedAt == "" {
		unpublishedAt = pipelineNow(p).Format(time.RFC3339)
	}
	for _, other := range jobs {
		if other.ID == manualJob.ID || !reprintOpsLine.owns(other) || other.retiredOps() ||
			other.Stage != publishStagePublished || other.FoodTalksNewsID != manualJob.FoodTalksNewsID {
			continue
		}
		updated, swapped, updErr := p.store.UpdateIf(other.ID, func(cur publishJob) bool {
			return reprintOpsLine.owns(cur) && !cur.retiredOps() &&
				cur.Stage == publishStagePublished && cur.FoodTalksNewsID == manualJob.FoodTalksNewsID
		}, func(j *publishJob) {
			j.Stage = publishStageOffline
			j.FailedStage = ""
			j.Error = ""
			j.UnpublishedAt = unpublishedAt
			j.PublicationAction = publishPublicationActionUnpublish
			j.PublicationActor = strings.TrimSpace(actorOpenID)
			j.PublicationActionAt = unpublishedAt
			if manualJob.UnpublishReason != "" {
				j.UnpublishReason = manualJob.UnpublishReason
			}
			enqueuePublishNotification(j, publishNotificationOffline)
		})
		if updErr != nil {
			log.Printf("site-editor: 手动直发 #%d 下线同步关联转载 #%d 失败：%v", manualJob.ID, other.ID, updErr)
			continue
		}
		if swapped {
			p.schedulePublishNotification(updated.ID)
		}
	}
}
