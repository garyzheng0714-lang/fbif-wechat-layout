package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
	xhtml "golang.org/x/net/html"
)

// 只跟踪编辑器能改的段落层级、行内格式及其文字位置。DOM 属性顺序、目录锚点、
// 公司链接的变化不算排版编辑，风险检查仍独立比较可见文字和外链。
func editorFormatHash(body string) string {
	z := xhtml.NewTokenizer(strings.NewReader(body))
	var b strings.Builder
	offset := 0
	for {
		switch z.Next() {
		case xhtml.ErrorToken:
			return hashShort(b.String())
		case xhtml.TextToken:
			offset += len(strings.TrimSpace(string(z.Text())))
		case xhtml.StartTagToken, xhtml.EndTagToken:
			token := z.Token()
			tag := token.Data
			switch tag {
			case "b":
				tag = "strong"
			case "h2", "h3", "h4", "p", "strong", "sup", "sub", "figcaption":
			default:
				continue
			}
			if token.Type == xhtml.EndTagToken {
				b.WriteByte('/')
			}
			b.WriteString(tag)
			b.WriteByte(':')
			b.WriteString(strconv.Itoa(offset))
			b.WriteByte(';')
		}
	}
}

func (p *publishPipeline) assembleSiteEditorNews(
	ctx context.Context,
	baseJob publishJob,
	req siteEditorDraftPayload,
	coverURL string,
	cat siteEditorCategoryOption,
	contentHTML string,
) (foodtalks.News, []string, error) {
	title := strings.TrimSpace(req.Title)
	summary := strings.TrimSpace(req.Summary)
	coverURL = strings.TrimSpace(coverURL)
	author := strings.TrimSpace(req.Author)
	sourceName := strings.TrimSpace(req.SourceName)
	sourceType := req.SourceType
	tags := sanitizeEditorTags(req.Tags)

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

	_, matches, err := p.editorCompanies(ctx, tmpJob, req)
	if err != nil {
		return foodtalks.News{}, nil, err
	}
	enriched := injectCompanyLinks(cleanContent, publishJobFrontURL(tmpJob), matches)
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
	news.RelatedCompanyIDs = companyMatchIDs(matches)
	news.PrimaryCategoryID = cat.PrimaryID
	news.CategoryIDs = append([]int64(nil), cat.IDs...)
	// 预检或保存草稿时还没确认发布。保留旧稿原值，首次写站再取后台时间。
	if baseJob.ReprintNews != nil {
		news.PublishTime = baseJob.ReprintNews.PublishTime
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
	RetryRisk        bool     `json:"retry_risk,omitempty"`
	CompanyIDs       []int64  `json:"company_ids"`
	CompanySubjects  []string `json:"company_subjects"`
	CompanyMentions  []string `json:"company_mentions"`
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
	CompanyOptions      []siteCompanyOption     `json:"company_options"`
	CompanyIDs          []int64                 `json:"company_ids"`
	CanPublish          bool                    `json:"can_publish"`
	Blockers            []string                `json:"blockers"`
	Warnings            []string                `json:"warnings"`
	RiskLevel           string                  `json:"risk_level"`
	ArticleCheck        articleCheckView        `json:"article_check"`
	ResolvedTags        []string                `json:"resolved_tags"`
	LockedTags          []string                `json:"locked_tags,omitempty"`
	UnresolvedProofread int                     `json:"unresolved_proofread"`
	Publisher           siteEditorPublisherInfo `json:"publisher"`
	CategoryLabel       string                  `json:"category_label"`
}

// ---- 路由注册 ----
