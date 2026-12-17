package main

// publish_series_tag_repair.go — 已发布网站稿补链接（2026-10-08 用户反馈 63149）。按资讯 id
// 直接改网站现稿，流水线稿和编辑手工稿都适用，只动下面几处，其余正文与字段按 CMS 现稿原样写回：
//   - 系列声明段的系列名 → 同名标签页（publishSiteLinkSeriesTags）；
//   - Mote 文章里的公众号文章链 → 已发布的站内 /news/{id}，找不到保留原链（rewriteMoteSeriesLinks）；
//   - 流水线转载稿的转载声明《本稿标题》→ 链到核验过的原文、换成原文真标题（repairRepostNoticeTitle，2026-10-14）；
//   - 旧排版改成「。」的英文缩写点（`Salt Co。和`）改回半角（repairAbbreviationPeriods，2026-10-23）；
//   - 流水线转载稿文末写成了「本文为FBIF…原创」→ 照发布流程的判定改成原作者或「本文为转载文章」
//    （repairRepostNoticeSource，2026-10-30 #309：编辑在网站上改过错字，整篇重新同步会被拦）；网站上标的还是原创的，
//    来源类型、来源、分类也照发布流程改成转载（2026-11-03 #340：读者投稿被当原创，网站标着原创、挂在原创栏目）；
//    反过来明说了 FBIF 原创、网站却标着转载的，来源类型、来源、分类改回原创（2026-11-03 #76/#89/#155）。

import (
	"context"
	"fmt"
	"html"
	"net/http"
	"regexp"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
)

type newsLinkRepairResult struct {
	FoodTalksNewsID   int64  `json:"foodtalks_news_id"`
	Mote              bool   `json:"mote"`
	Changed           bool   `json:"changed"`
	DryRun            bool   `json:"dry_run"`
	RepostNoticeTitle string `json:"repost_notice_title,omitempty"`
	// RepostNoticeSource 文末声明改成的开头（「*本文为新周刊原创」）。
	RepostNoticeSource string `json:"repost_notice_source,omitempty"`
	// SourceTypeRepost 网站上标的原创改成了转载（来源类型、来源、分类照发布流程的判定）。
	SourceTypeRepost bool `json:"source_type_repost,omitempty"`
	// SourceTypeOriginal 反过来：明说了 FBIF 原创、网站却标着转载的，改回原创。
	SourceTypeOriginal bool `json:"source_type_original,omitempty"`
	// AbbreviationPeriods 改回半角的英文缩写点数。
	AbbreviationPeriods int `json:"abbreviation_periods,omitempty"`
}

// siteAbbreviationWords 与 public/js/punctuation.js 规则 2d 同一张表（TestSiteAbbreviationWordsMatchRenderer 核对）。
var siteAbbreviationWords = []string{"Co", "Corp", "Inc", "Ltd", "Ltda", "Bros", "Mfg", "Intl", "Pty",
	"Mr", "Mrs", "Ms", "Dr", "Prof", "Jr", "Sr", "St", "Mt", "vs", "etc", "approx"}

var siteAbbreviationPeriodRe = regexp.MustCompile(`(?i)(^|[^A-Za-z0-9.])((?:` + strings.Join(siteAbbreviationWords, "|") +
	`)|(?:[A-Za-z]\.)+[A-Za-z])。`)

// repairAbbreviationPeriods 2026-10-23 前的排版把英文缩写后的点当句末改成了「。」，改回半角。
func repairAbbreviationPeriods(content string) (string, int) {
	n := len(siteAbbreviationPeriodRe.FindAllStringIndex(content, -1))
	if n == 0 {
		return content, 0
	}
	return siteAbbreviationPeriodRe.ReplaceAllString(content, "${1}${2}."), n
}

func (p *publishPipeline) repairNewsLinks(ctx context.Context, newsID int64, dryRun bool) (newsLinkRepairResult, error) {
	res := newsLinkRepairResult{FoodTalksNewsID: newsID, DryRun: dryRun}
	if publishWorkersPaused() {
		return res, errPublishWorkersPaused
	}
	if newsID <= 0 {
		return res, fmt.Errorf("资讯 id 无效：%d", newsID)
	}
	ft, err := p.mainSiteAPI()
	if err != nil {
		return res, err
	}
	job, err := p.newsLinkRepairJob(newsID)
	if err != nil {
		return res, err
	}
	_, _, err = p.editLiveNews(ctx, ft, job, liveNewsEdit{
		readFailed: "读取网站现稿失败",
		dryRun:     dryRun,
		edit: func(news *foodtalks.News, live foodtalks.NewsDetail) (bool, error) {
			// 存量稿只链到已有标签，不新建、不改文章标签。
			content := publishSiteLinkSeriesTags(live.Content, siteFrontURL(), newSiteSeriesTags(ctx, ft, live.NewsTags, false).id)
			if job.ID == 0 {
				job.Author = live.Author
			}
			if res.Mote = publishSiteIsMoteArticle(job); res.Mote {
				content = p.rewriteMoteSeriesLinks(ctx, job, content)
			}
			content, res.RepostNoticeSource = repairRepostNoticeSource(job, content)
			res.SourceTypeRepost = res.RepostNoticeSource != "" && live.SourceType == 0
			res.SourceTypeOriginal = siteMarkedRepostButDeclaredOriginal(job, live)
			content, res.RepostNoticeTitle = p.repairRepostNoticeTitle(ctx, job, content, dryRun)
			content, res.AbbreviationPeriods = repairAbbreviationPeriods(content)
			if content == live.Content && !res.SourceTypeOriginal {
				return false, nil
			}
			res.Changed = true
			if dryRun {
				return false, nil
			}
			news.Content = content
			if res.SourceTypeRepost || res.SourceTypeOriginal {
				src, err := siteSourceFields(job)
				if err != nil {
					return false, err
				}
				news.SourceType = src.sourceType
				if src.sourceName != "" && foodtalks.NormalizeSourceName(src.sourceName) != foodtalks.NormalizeSourceName(live.SourceName) {
					news.SourceName, news.SourceID = src.sourceName, p.articleSourceID(ctx, job, src.sourceName)
				}
				news.PrimaryCategoryID, news.CategoryIDs = src.primary, src.categoryIDs
			}
			return true, nil
		},
	})
	return res, err
}

// siteMarkedRepostButDeclaredOriginal 流水线稿判定是 FBIF 原创（公众号标了原创，或正文明写「本文为FBIF原创」），
// 网站却标着转载（2026-11-03 #76/#89/#155：旧判定不认「本文为FBIF原创」里的「FBIF」是自家，来源类型写成了转载）。
// 编辑手工稿没有任务库记录，不判。
func siteMarkedRepostButDeclaredOriginal(job publishJob, live foodtalks.NewsDetail) bool {
	if job.ID <= 0 || live.SourceType == 0 {
		return false
	}
	original, _, _ := publishArticleProvenance(job)
	return original
}

// newsLinkRepairJob 流水线发过的稿用任务库里那单（作者、正文块、公众号身份都在）；编辑手工稿
// 只有网站作者，Mote 判定靠它（流水线稿网站作者常是「FBIF」，所以先查任务库）。
func (p *publishPipeline) newsLinkRepairJob(newsID int64) (publishJob, error) {
	job := publishJob{FoodTalksNewsID: newsID}
	if p.store != nil {
		jobs, err := p.store.All()
		if err != nil {
			return publishJob{}, err
		}
		for _, j := range jobs {
			if j.FoodTalksNewsID == newsID && publishJobOnMainSite(j) {
				if reprintOpsLine.owns(j) {
					return publishJob{}, fmt.Errorf("自动转载不参加系列标签修复")
				}
				job = j
				if j.Stage == publishStagePublished {
					break
				}
			}
		}
	}
	return job, nil
}

// repairRepostNoticeSource 流水线稿按发布流程的判定（articleProvenanceFor）是转载、文末却写成 FBIF 原创时，
// 只换这句的开头；判定是原创、编辑手工稿、声明不止一处都不动。
func repairRepostNoticeSource(job publishJob, content string) (string, string) {
	if job.ID <= 0 {
		return content, ""
	}
	provenance := articleProvenanceFor(job)
	m := ownRepostNoticeRe.FindAllStringIndex(content, -1)
	if provenance.Original || len(m) != 1 {
		return content, ""
	}
	prefix := siteTipRepostPrefix
	if provenance.Source != "" {
		prefix = siteTipSourcePrefix(html.EscapeString(provenance.Source))
	}
	return content[:m[0][0]] + prefix + content[m[0][0]+len(siteTipOwnPrefix):], prefix
}

// repairRepostNoticeTitle 流水线转载稿的转载声明还是本稿（FBIF 改过的）标题时，换成核验过的原文真标题
// 并链到原文；编辑已改过这句、找不到原文、自家原创都不动。dry_run 只查不记。
func (p *publishPipeline) repairRepostNoticeTitle(ctx context.Context, job publishJob, content string, dryRun bool) (string, string) {
	if job.ID <= 0 {
		return content, "" // 编辑手工稿没有任务库记录，不知道本稿标题与正文
	}
	if dryRun {
		job, _ = repostOriginalFor(ctx, job)
	} else {
		p.ensureRepostOriginalURL(ctx, &job)
	}
	title := publishOriginalTitleForRender(job)
	m := repostNoticeTitleRe.FindStringSubmatchIndex(content)
	if title == "" || m == nil || sourceIsOwnAccount(html.UnescapeString(content[m[4]:m[5]]), siteOwnAccounts()) {
		return content, ""
	}
	if normalizeOriginalTitle(html.UnescapeString(content[m[6]:m[7]])) != normalizeOriginalTitle(job.Title) {
		return content, ""
	}
	notice := content[m[2]:m[3]] + `<a href="` + html.EscapeString(job.OriginalSourceURL) + `" target="_blank" rel="noopener">《` +
		html.EscapeString(title) + `》</a>`
	return content[:m[0]] + notice + content[m[1]:], title
}

func registerRepairLinksRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	// 网站稿（按资讯 id，流水线稿与编辑手工稿都行）补链接：系列声明段→同名标签页，Mote 的公众号文章链→站内稿；?dry_run=1 只报告。
	mux.HandleFunc("POST /api/publish/news/{id}/repair-links", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		// dry run 也要读网站现稿，暂停时一样不做（repairNewsLinks 自己也这样查）。
		id, ok := adminPathID(w, r, true, "资讯")
		if !ok {
			return
		}
		res, err := p.repairNewsLinks(r.Context(), id, adminDryRun(r))
		if err != nil {
			writeAdminRefused(w, http.StatusConflict, err, "result", res)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"result": res})
	}))
}
