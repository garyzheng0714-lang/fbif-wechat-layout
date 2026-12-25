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
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	siteEditorMaxBodyBytes   = 4 << 20
	siteEditorTagSearchLimit = 20
)

type siteEditorTagOption struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

// searchSiteNewsTags 只读检索 FoodTalks 新闻标签库（tag_type_id=6）：复用栏目/活动过滤，绝不新建标签。
func (p *publishPipeline) searchSiteNewsTags(ctx context.Context, query string) ([]siteEditorTagOption, error) {
	probe := publishJob{
		Flow:          publishFlowManualEditor,
		FoodTalksSite: foodTalksSiteMain,
	}
	if p == nil || !p.hasSiteAPI(probe) {
		return nil, errors.New("FoodTalks 标签库暂不可用，请稍后重试")
	}
	ft, err := p.siteAPI(probe)
	if err != nil {
		return nil, errors.New("FoodTalks 标签库暂不可用，请稍后重试")
	}
	q := strings.TrimSpace(query)
	raw, err := ft.ListTagsByType(ctx, foodTalksTagTypeNews, q)
	if err != nil {
		return nil, errors.New("查询 FoodTalks 标签库失败，请稍后重试")
	}
	qNorm := foodtalks.NormalizeSourceName(q)
	seenID := map[int64]bool{}
	seenNorm := map[string]bool{}
	var exact, prefix, contains []siteEditorTagOption
	for _, t := range raw {
		name := strings.TrimSpace(t.Name)
		if t.ID <= 0 || name == "" || publishSiteTagBlocked(name) {
			continue
		}
		norm := foodtalks.NormalizeSourceName(name)
		if norm == "" || seenID[t.ID] || seenNorm[norm] {
			continue
		}
		if qNorm != "" && !strings.Contains(norm, qNorm) {
			continue
		}
		seenID[t.ID] = true
		seenNorm[norm] = true
		opt := siteEditorTagOption{ID: t.ID, Name: name}
		switch {
		case qNorm == "" || norm == qNorm:
			exact = append(exact, opt)
		case strings.HasPrefix(norm, qNorm):
			prefix = append(prefix, opt)
		default:
			contains = append(contains, opt)
		}
	}
	out := make([]siteEditorTagOption, 0, siteEditorTagSearchLimit)
	for _, bucket := range [][]siteEditorTagOption{exact, prefix, contains} {
		for _, opt := range bucket {
			out = append(out, opt)
			if len(out) >= siteEditorTagSearchLimit {
				return out, nil
			}
		}
	}
	return out, nil
}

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
	siteEditorLineRe   = regexp.MustCompile(`(?is)<p\b[^>]*>\s*(?:<(?:span|strong|em|b)\b[^>]*>\s*)*责任编辑\s*[：:]\s*(?:</(?:span|strong|em|b)>\s*)*(?:<(?:span|strong|em|b)\b[^>]*>\s*)*[^<]*(?:</(?:span|strong|em|b)>\s*)*</p>\s*$`)
	siteFooterMarkerRe = regexp.MustCompile(`(?is)<(?:div|section)[^>]*data-block-id=`)
)

func stripSiteTocAnchors(contentHTML string) string {
	return siteHeadingTocIDRe.ReplaceAllString(contentHTML, "<$1$2$3>")
}

func stripReprintEditorLine(contentHTML string) string {
	contentHTML = strings.TrimSpace(contentHTML)
	if !strings.Contains(contentHTML, "责任编辑") {
		return contentHTML
	}
	// 只去文末单独的一行。文章中引用的对话、来源和作者署名保持原样。
	body, footer := splitReprintTransferBodyAndFooter(contentHTML)
	return siteEditorLineRe.ReplaceAllString(body, "") + footer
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
	var companyIDs []int64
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
		companyIDs = slices.Clone(n.RelatedCompanyIDs)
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
		FormatHash:  editorFormatHash(body),
		CompanyIDs:  companyIDs,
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
	if req.CompanyIDs != nil && !slices.Equal(req.CompanyIDs, base.CompanyIDs) {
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
	if reprintRiskInputChanged(job, req.Title, stripReprintEditorLine(req.ContentHTML)) ||
		normalizedPlainText(body) != base.BodyText ||
		editorFormatHash(body) != base.FormatHash ||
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
	view := articleCheckView{
		Status: articleCheckDone,
		Fixes:  fixes,
		Issues: issues,
		Notes:  notes,
	}
	// 流水线将未完成的检查记为 warning 以便人工审核，不能据此认定校对已完成。
	if riskcheck.HasSystemFailure(job.RiskItems) {
		view.Status = articleCheckFailed
		view.Error = "AI 校对未完成，请人工核对全文后再决定是否发布。"
	} else if reprintProofIncomplete(job) {
		view.Status = articleCheckFailed
		view.Error = "已检查正文风险，校对复核未完成。请核对下列提示并人工通读全文。"
	} else if !riskcheck.LevelKnown(job.RiskLevel) && len(fixes) == 0 && len(issues) == 0 && len(notes) == 0 {
		view.Status = articleCheckOff
	}
	return view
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
// （公司库链接、合法标签映射、mctoc 目录均幂等重算；不把审核人写进正文）。
