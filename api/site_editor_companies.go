package main

import (
	"context"
	"errors"
	"log"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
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
	inTitle bool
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

func companyCandidates(title, text string, subjects, mentions []string) []companyMention {
	titleLower := strings.ToLower(strings.TrimSpace(title))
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
			inTitle := titleLower != "" && companyOccurrences(titleLower, word) > 0
			candidates = append(candidates, companyMention{word, count, primary, inTitle})
		}
	}
	for _, word := range subjects {
		add(word, true)
	}
	for _, word := range mentions {
		add(word, false)
	}
	// 从标题与正文共现短语补齐不在静态词表里的品牌（如李锦记、伊藤洋华堂），最终仍由公司库精确核实。
	for _, word := range titleBodyCandidates(title, text) {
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
		if a.inTitle != b.inTitle {
			if a.inTitle {
				return -1
			}
			return 1
		}
		return b.count - a.count
	})
	return candidates
}

// titleBodyStopEdge 过滤明显不是品牌起止字的虚词/量词，减少无效检索。
const titleBodyStopEdge = "的了是在为与和将把被给让向从对到出进入于中年月日新大小多超破万亿家店区市省第一二三四五六七八九十个位名这那谁何么呢吗吧啊都也还就又很更最但而或及等不没无非未已正要能可会想看做说称据"

func isTitleBodyStopEdge(r rune) bool {
	return strings.ContainsRune(titleBodyStopEdge, r)
}

func isCJKUnified(r rune) bool {
	return unicode.In(r, unicode.Han)
}

func isASCIIBrandChar(r rune) bool {
	return r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '&' || r == '\'' || r == '-' || r == '.'
}

// titleBodyCandidates 从标题切出在正文中重复出现（>=2 次）的极大短语，补齐静态词表外的新/老公司名。
func titleBodyCandidates(title, lowerBody string) []string {
	title = strings.TrimSpace(title)
	if title == "" || lowerBody == "" {
		return nil
	}
	type scored struct {
		word  string
		count int
		runes int
	}
	best := map[string]scored{}
	record := func(word string, count, nRunes int) {
		key := strings.ToLower(word)
		if cur, ok := best[key]; !ok || count > cur.count {
			best[key] = scored{word: word, count: count, runes: nRunes}
		}
	}

	runes := []rune(title)
	for i := 0; i < len(runes); {
		switch {
		case isCJKUnified(runes[i]):
			j := i + 1
			for j < len(runes) && isCJKUnified(runes[j]) {
				j++
			}
			span := runes[i:j]
			i = j
			local := map[string]int{}
			for start := 0; start < len(span); start++ {
				if isTitleBodyStopEdge(span[start]) {
					continue
				}
				maxL := min(10, len(span)-start)
				for l := 2; l <= maxL; l++ {
					if isTitleBodyStopEdge(span[start+l-1]) {
						continue
					}
					sub := string(span[start : start+l])
					if publishSiteTagBlocked(sub) {
						continue
					}
					if cnt := companyOccurrences(lowerBody, sub); cnt >= 2 {
						local[sub] = cnt
					}
				}
			}
			for sub, cnt := range local {
				redundant := false
				subLen := utf8.RuneCountInString(sub)
				subHasConn := hasInternalTitleCoMentionConnector(sub)
				for other, ocnt := range local {
					if utf8.RuneCountInString(other) > subLen && strings.Contains(other, sub) && ocnt == cnt {
						// 「娃哈哈与李锦记」这类跨并列连接词的长串不能吞掉拆开的单个品牌候选。
						if !subHasConn && hasInternalTitleCoMentionConnector(other) {
							continue
						}
						redundant = true
						break
					}
				}
				if !redundant {
					record(sub, cnt, subLen)
				}
			}
		case runes[i] >= 'A' && runes[i] <= 'Z' || runes[i] >= 'a' && runes[i] <= 'z':
			j := i + 1
			for j < len(runes) && isASCIIBrandChar(runes[j]) {
				j++
			}
			word := strings.Trim(string(runes[i:j]), ".-'")
			i = j
			if n := utf8.RuneCountInString(word); n >= 2 && !publishSiteTagBlocked(word) {
				if cnt := companyOccurrences(lowerBody, word); cnt >= 2 {
					record(word, cnt, n)
				}
			}
		default:
			i++
		}
	}
	list := make([]scored, 0, len(best))
	for _, s := range best {
		list = append(list, s)
	}
	slices.SortStableFunc(list, func(a, b scored) int {
		if a.count != b.count {
			return b.count - a.count
		}
		if a.runes != b.runes {
			return b.runes - a.runes
		}
		return strings.Compare(a.word, b.word)
	})
	limit := min(8, len(list))
	out := make([]string, limit)
	for i := 0; i < limit; i++ {
		out[i] = list[i].word
	}
	return out
}

func isTitleExampleMention(titleLower, word string) bool {
	w := strings.ToLower(strings.TrimSpace(word))
	if w == "" || titleLower == "" {
		return false
	}
	for _, pat := range []string{"以" + w + "为例", "像" + w + "一样", "如" + w + "等", "拿" + w + "来说", "拿" + w + "举例", "怎么看" + w, "如何看" + w} {
		if strings.Contains(titleLower, pat) {
			return true
		}
	}
	return false
}

// 只在预填失败且无公司库接口时使用（纯规则兜底）。先看标题是否以唯一候选开头，再核对正文次数。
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
	if subject == "" || isTitleExampleMention(title, subject) || companyOccurrences(companyArticleText(job.ContentHTML), subject) < 2 {
		return nil
	}
	return []string{subject}
}

func (p *publishPipeline) findCompanyOptions(ctx context.Context, job publishJob, subjects, mentions []string) []siteCompanyOption {
	return p.findCompanyOptionsWithFallback(ctx, job, subjects, mentions, false)
}

func (p *publishPipeline) findCompanyOptionsWithFallback(ctx context.Context, job publishJob, subjects, mentions []string, fallback bool) []siteCompanyOption {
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
	if subjects == nil && !fallback {
		subjects = job.Tags
	}
	// AI 预填失败兜底时，不提前将静态词表候选标为 Primary，待全部标题候选经公司库核实后再统一判断是否唯一主体。
	searchSubjects := subjects
	searchMentions := mentions
	if fallback && len(subjects) > 0 {
		searchMentions = append(append([]string{}, subjects...), mentions...)
		searchSubjects = nil
	}
	words := companyCandidates(job.Title, text, searchSubjects, searchMentions)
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
	titleLower := strings.ToLower(strings.TrimSpace(job.Title))
	titleLookupIncomplete := false
	limit := min(20, len(words))
	for _, m := range words[limit:] {
		if titleLower != "" && companyOccurrences(titleLower, m.word) > 0 {
			titleLookupIncomplete = true
			break
		}
	}
	seen := map[int64]bool{}
	for i, m := range words[:limit] {
		if ctx.Err() != nil {
			for _, rem := range words[i:limit] {
				if titleLower != "" && companyOccurrences(titleLower, rem.word) > 0 {
					titleLookupIncomplete = true
					break
				}
			}
			break
		}
		records, err := ft.SearchCompanies(ctx, m.word)
		if err != nil {
			log.Printf("publish: 任务 #%d 公司库检索失败：%v", job.ID, err)
			if titleLower != "" && companyOccurrences(titleLower, m.word) > 0 {
				titleLookupIncomplete = true
			}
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
	if fallback && !titleLookupIncomplete {
		options = promoteFallbackTitleSubject(ctx, ft, job.Title, options)
	}
	slices.SortStableFunc(options, func(a, b siteCompanyOption) int {
		if a.Primary != b.Primary {
			if a.Primary {
				return -1
			}
			return 1
		}
		if a.Primary {
			return 0
		}
		return b.Count - a.Count
	})
	return options
}

// promoteFallbackTitleSubject AI 预填失败时，若标题经公司库核实只明确出现唯一一家公司（正文出现 >=2 次且非举例口径），
// 则将其标为主体。标题中若另有其他经公司库核实的公司（即使正文只提一次），则视作并列报道不强选。
func promoteFallbackTitleSubject(ctx context.Context, ft foodTalksAPI, rawTitle string, options []siteCompanyOption) []siteCompanyOption {
	titleLower := strings.ToLower(strings.TrimSpace(rawTitle))
	if titleLower == "" || len(options) == 0 {
		return options
	}
	for _, o := range options {
		if o.Primary {
			return options
		}
	}
	hitIdx := -1
	for i, o := range options {
		if o.Count >= 2 && companyOccurrences(titleLower, o.Word) > 0 {
			if hitIdx >= 0 {
				return options // 标题出现两家及以上已核实公司
			}
			hitIdx = i
		}
	}
	if hitIdx < 0 || isTitleExampleMention(titleLower, options[hitIdx].Word) {
		return options
	}
	chosen := options[hitIdx]
	chosenLower := strings.ToLower(chosen.Word)
	// 再查标题里是否还出现其他在公司库有精确归属的词（既查静态词表，也查紧邻并列连接词的词表外品牌，
	// 防止「娃哈哈与李锦记」里另一家不在词表或正文只提一次被漏掉）。
	// 若检索出错或超时，按 fail closed 处理，不冒险强选第一家。
	editorialOnce.Do(editorialInit)
	peerQueue := make([]string, 0, 8)
	peerSeen := map[string]bool{chosenLower: true}
	addPeer := func(word string) {
		word = strings.TrimSpace(word)
		if !validCompanyWord(word) || publishSiteTagBlocked(word) {
			return
		}
		wl := strings.ToLower(word)
		if peerSeen[wl] || strings.Contains(chosenLower, wl) || strings.Contains(wl, chosenLower) {
			return
		}
		peerSeen[wl] = true
		peerQueue = append(peerQueue, word)
	}
	for _, peer := range titlePeerCandidates(rawTitle, chosen.Word) {
		addPeer(peer)
	}
	for _, tag := range editorialTags {
		word := strings.TrimSpace(tag.TagName)
		if word != "" && companyOccurrences(titleLower, word) > 0 {
			addPeer(word)
		}
	}
	checked := 0
	for _, word := range peerQueue {
		if ctx.Err() != nil {
			return options
		}
		if checked >= 8 {
			return options
		}
		checked++
		records, err := ft.SearchCompanies(ctx, word)
		if err != nil {
			return options
		}
		if other := matchFoodTalksCompany(records, word); other != nil && other.ID != chosen.ID {
			return options
		}
	}
	options[hitIdx].Primary = true
	return options
}

var titleCoMentionConnectors = []string{"联手", "携手", "牵手", "合作", "起诉", "收购", "并购", "对决", "对比", "与", "和", "及", "跟"}

func hasInternalTitleCoMentionConnector(s string) bool {
	runes := []rune(s)
	if len(runes) < 3 {
		return false
	}
	inner := string(runes[1 : len(runes)-1])
	for _, conn := range titleCoMentionConnectors {
		if strings.Contains(inner, conn) {
			return true
		}
	}
	return false
}

var titlePeerConnectors = []string{
	"联手", "携手", "牵手", "合作", "起诉", "收购", "并购", "对决", "对比",
	"vs", "pk", "与", "和", "、", "及", "跟", "/", "／", "+", "&", "·",
}

// titlePeerCandidates 从并列标题中提取紧邻已知品牌另一侧的潜在第二家公司词，
// 即使它不在静态词表且正文仅出现一次，也送公司库核验。
func titlePeerCandidates(rawTitle, chosenWord string) []string {
	titleLower := strings.ToLower(strings.TrimSpace(rawTitle))
	chosenLower := strings.ToLower(strings.TrimSpace(chosenWord))
	if titleLower == "" || chosenLower == "" {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	emit := func(s string) {
		s = strings.Trim(strings.TrimSpace(s), "“”\"'‘’《》【】（）()「」『』 ")
		n := utf8.RuneCountInString(s)
		if n < 2 || n > 12 || seen[s] {
			return
		}
		seen[s] = true
		out = append(out, s)
	}
	cutAfterPeer := func(s string) string {
		s = strings.TrimLeft(s, " \t“”\"'‘’《》【】（）()「」『』")
		for _, sep := range []string{
			"，", "。", "！", "？", "：", "；", "、", ",", ".", "!", "?", ":", ";", "（", "(", "”", "\"", "」",
			"合作", "联手", "携手", "牵手", "签约", "结盟", "并购", "收购", "起诉", "对决", "对比", "竞争",
			"共同", "一起", "相继", "分别", "官宣", "打响", "推出", "发布", "宣布", "回应", "达成", "展开", "开启", "启动", "陷入", "联名",
			"与", "和", "的", "在", "将", "被", "等", "都", "已", "正", "向", "对", "为", "从", "把", "让", "给", "之",
		} {
			if idx := strings.Index(s, sep); idx > 0 {
				s = s[:idx]
			}
		}
		return strings.TrimSpace(s)
	}
	cutBeforePeer := func(s string) string {
		s = strings.TrimRight(s, " \t“”\"'‘’《》【】（）()「」『』")
		for _, sep := range []string{"，", "。", "！", "？", "：", "；", "、", ",", ".", "!", "?", ":", ";", "）", ")", "“", "\"", "「", "与", "和", "的", "在", "将", "被", "让", "给", "向", "对", "连"} {
			if idx := strings.LastIndex(s, sep); idx >= 0 {
				s = s[idx+len(sep):]
			}
		}
		return strings.TrimSpace(s)
	}
	emitAfterPeer := func(cand string) {
		emit(cand)
		// 遇到未列出的标题谓语（如「李锦记抢占下沉市场」）时，额外探测 4/3/2 字纯中文品牌前缀。
		runes := []rune(cand)
		if len(runes) >= 5 && len(runes) <= 12 && isAllCJKUnified(runes) {
			for _, l := range []int{4, 3, 2} {
				emit(string(runes[:l]))
			}
		}
	}

	offset := 0
	for {
		pos := strings.Index(titleLower[offset:], chosenLower)
		if pos < 0 {
			break
		}
		pos += offset
		left := strings.TrimSpace(titleLower[:pos])
		right := strings.TrimSpace(titleLower[pos+len(chosenLower):])
		for _, conn := range titlePeerConnectors {
			if strings.HasPrefix(right, conn) {
				rest := strings.TrimSpace(right[len(conn):])
				if cand := cutAfterPeer(rest); cand != "" {
					emitAfterPeer(cand)
				}
			}
			if strings.HasSuffix(left, conn) {
				rest := strings.TrimSpace(left[:len(left)-len(conn)])
				if cand := cutBeforePeer(rest); cand != "" {
					emit(cand)
				}
			}
		}
		offset = pos + len(chosenLower)
	}
	return out
}

func isAllCJKUnified(runes []rune) bool {
	for _, r := range runes {
		if !isCJKUnified(r) {
			return false
		}
	}
	return len(runes) > 0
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
