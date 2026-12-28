package main

import (
	"context"
	"errors"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
)

// 公司名、链接与编号只取自这篇文章所在站的公司库。编辑只能交回选中的编号。
type siteCompanyOption struct {
	ID      int64  `json:"id"`
	Name    string `json:"name"`
	Word    string `json:"word"`
	Count   int    `json:"count"`
	Primary bool   `json:"primary"`
	Code    string `json:"code"`
}

type companyMention struct {
	word    string
	count   int
	primary bool
}

var companyCaptionRE = regexp.MustCompile(`(?is)<figcaption\b[^>]*>.*?</figcaption\s*>`)

func companyArticleText(raw string) string {
	body, _ := splitReprintTransferBodyAndFooter(stripReprintEditorLine(raw))
	return strings.ToLower(plaintext.HTMLToPlain(companyCaptionRE.ReplaceAllString(body, " ")))
}

// 英文品牌大小写不敏感，短品牌不能从另一个英文单词中间截取。
func companyWordPositions(text string, pattern *regexp.Regexp, visit func(start, end int) bool) {
	isASCIIWord := func(c byte) bool {
		return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_'
	}
	for offset := 0; offset < len(text); {
		pos := pattern.FindStringIndex(text[offset:])
		if pos == nil || pos[1] == 0 {
			break
		}
		start, end := offset+pos[0], offset+pos[1]
		offset = end
		if start > 0 && isASCIIWord(text[start-1]) && isASCIIWord(text[start]) ||
			end < len(text) && isASCIIWord(text[end-1]) && isASCIIWord(text[end]) {
			continue
		}
		if !visit(start, end) {
			return
		}
	}
}

func companyWordPattern(word string) *regexp.Regexp {
	return regexp.MustCompile("(?i)" + regexp.QuoteMeta(word))
}

func companyOccurrences(lowerText, word string) int {
	if !strings.Contains(lowerText, strings.ToLower(word)) {
		return 0
	}
	count := 0
	companyWordPositions(lowerText, companyWordPattern(word), func(_, _ int) bool { count++; return true })
	return count
}

func validCompanyWord(word string) bool {
	return len(word) <= 200 && utf8.RuneCountInString(word) >= 2 && !strings.ContainsAny(word, "<>\n\r\t/")
}

func companyCandidates(text string, subjects, mentions []string) []companyMention {
	var candidates []companyMention
	seen := make(map[string]bool)
	add := func(raw string, primary bool) {
		word := strings.TrimSpace(raw)
		if !validCompanyWord(word) {
			return
		}
		key := strings.ToLower(word)
		if seen[key] || !strings.Contains(text, key) || publishSiteTagBlocked(word) {
			return
		}
		seen[key] = true
		count := companyOccurrences(text, word)
		if count >= 2 || primary && count == 1 {
			candidates = append(candidates, companyMention{word, count, primary})
		}
	}
	for _, word := range subjects {
		add(word, true)
	}
	for _, word := range mentions {
		add(word, false)
	}
	// 补齐模型漏掉和旧稿没记的品牌。词表只供发现候选，公司归属由公司库核实。
	editorialOnce.Do(editorialInit)
	for _, tag := range editorialTags {
		add(tag.TagName, false)
	}
	slices.SortStableFunc(candidates, func(a, b companyMention) int {
		if a.primary != b.primary {
			if a.primary {
				return -1
			}
			return 1
		}
		if a.primary {
			return 0
		}
		return b.count - a.count
	})
	return candidates
}

// 只在预填失败时使用。先看标题是否以唯一候选开头，再核对正文次数。
// 顺序不能反过来，否则并列标题里只在正文出现一次的另一家会被提前过滤。
func fallbackCompanySubjects(job publishJob) []string {
	title := strings.ToLower(strings.TrimSpace(job.Title))
	if title == "" {
		return nil
	}
	editorialOnce.Do(editorialInit)
	var subject string
	for _, tag := range editorialTags {
		word := strings.TrimSpace(tag.TagName)
		if !validCompanyWord(word) || companyOccurrences(title, word) == 0 || publishSiteTagBlocked(word) || strings.EqualFold(subject, word) {
			continue
		}
		if subject != "" || !strings.HasPrefix(title, strings.ToLower(word)) {
			return nil
		}
		subject = word
	}
	if subject == "" || companyOccurrences(companyArticleText(job.ContentHTML), subject) < 2 {
		return nil
	}
	return []string{subject}
}

func (p *publishPipeline) findCompanyOptions(ctx context.Context, job publishJob, subjects, mentions []string) []siteCompanyOption {
	text := companyArticleText(job.ContentHTML)
	options := make([]siteCompanyOption, 0)
	if job.CompanyOptions != nil {
		for _, option := range job.CompanyOptions {
			option.Count = companyOccurrences(text, option.Word)
			if option.Count >= 2 || option.Primary && option.Count == 1 {
				options = append(options, option)
			}
		}
		return options
	}
	if !p.hasSiteAPI(job) {
		return options
	}
	// 旧稿只有标签。新稿明确返回空数组表示没有报道主体，不能拿高频词补选。
	if subjects == nil {
		subjects = job.Tags
	}
	words := companyCandidates(text, subjects, mentions)
	if len(words) == 0 {
		return options
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		log.Printf("publish: 任务 #%d 公司库不可用：%v", job.ID, err)
		return options
	}
	// 公司库不可用不能拖住发卡，限制单稿的总耗时与检索次数。
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	seen := map[int64]bool{}
	for _, m := range words[:min(20, len(words))] {
		if ctx.Err() != nil {
			break
		}
		records, err := ft.SearchCompanies(ctx, m.word)
		if err != nil {
			log.Printf("publish: 任务 #%d 公司库检索失败：%v", job.ID, err)
			continue
		}
		hit := matchFoodTalksCompany(records, m.word)
		if hit == nil || seen[hit.ID] {
			continue
		}
		seen[hit.ID] = true
		name := plaintext.FirstNonEmpty(hit.CnName, hit.EnName, m.word)
		options = append(options, siteCompanyOption{ID: hit.ID, Name: name, Word: m.word, Count: m.count, Primary: m.primary, Code: hit.URLCode})
	}
	return options
}

// nil 按主角预选，非 nil（包括空数组）完全以编辑选择为准。
func selectedCompanyMatches(options []siteCompanyOption, ids []int64) []siteCompanyMatch {
	var out []siteCompanyMatch
	for _, o := range options {
		if ids == nil && !o.Primary || ids != nil && !slices.Contains(ids, o.ID) {
			continue
		}
		out = append(out, siteCompanyMatch{Company: foodtalks.Company{ID: o.ID, CnName: o.Name, URLCode: o.Code}, Anchor: o.Word})
		if len(out) == publishSiteMaxCompanyLinks {
			break
		}
	}
	return out
}

func companyMatchIDs(matches []siteCompanyMatch) []int64 {
	ids := make([]int64, 0, len(matches))
	for _, m := range matches {
		ids = append(ids, m.Company.ID)
	}
	return ids
}

func (p *publishPipeline) editorCompanies(ctx context.Context, job publishJob, req siteEditorDraftPayload) ([]siteCompanyOption, []siteCompanyMatch, error) {
	var subjects, mentions []string
	if job.Flow == publishFlowManualEditor {
		subjects, mentions = req.CompanySubjects, req.CompanyMentions
	}
	if len(req.CompanyIDs) > publishSiteMaxCompanyLinks {
		return nil, nil, errors.New("每篇文章最多关联 3 家公司")
	}
	options := p.findCompanyOptions(ctx, job, subjects, mentions)
	ids := req.CompanyIDs
	if ids == nil && job.ReprintNews != nil {
		ids = append([]int64{}, job.ReprintNews.RelatedCompanyIDs...)
	}
	selected := selectedCompanyMatches(options, ids)
	if req.CompanyIDs != nil && len(req.CompanyIDs) != len(selected) {
		return options, nil, errors.New("所选公司与正文或公司库不一致，请重新检查关联公司")
	}
	return options, selected, nil
}
