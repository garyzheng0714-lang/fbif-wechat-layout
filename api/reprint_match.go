package main

import (
	"regexp"
	"sort"
	"strings"
	"unicode"
)

const (
	siteMatchSuspect    siteMatchKind = "正文相似，须人工复核"
	siteMatchSupplement siteMatchKind = "同事件，须人工核实是否有实质增量"
)

func (k siteMatchKind) needsReview() bool { return k == siteMatchSuspect || k == siteMatchSupplement }

type reprintMatcher struct {
	analysis                   bool
	prepared                   bool
	titleKey, eventFingerprint string
	replace                    *strings.Replacer
	entities                   []string
}

var titleNumbers = regexp.MustCompile(`[0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?`)

func reprintText(s string) string {
	s = strings.Map(func(r rune) rune {
		if r >= 0xff01 && r <= 0xff5e {
			r -= 0xfee0
		}
		if unicode.IsSpace(r) {
			return -1
		}
		return unicode.ToLower(r)
	}, s)
	s = titleNumbers.ReplaceAllStringFunc(s, func(n string) string {
		n = strings.ReplaceAll(n, ",", "")
		whole, frac, _ := strings.Cut(n, ".")
		whole = strings.TrimLeft(whole, "0")
		if whole == "" {
			whole = "0"
		}
		if frac = strings.TrimRight(frac, "0"); frac != "" {
			return whole + "点" + frac
		}
		return whole
	})
	return normalizeOriginalTitle(s)
}

func newReprintMatcher(aliases map[string]string) *reprintMatcher {
	byKey := map[string]string{}
	var keys []string
	for alias, brand := range aliases {
		key, value := reprintText(alias), reprintText(brand)
		if len([]rune(key)) < 2 || value == "" {
			continue
		}
		if old, exists := byKey[key]; exists {
			if old != value {
				byKey[key] = ""
			}
			continue
		}
		keys = append(keys, key)
		byKey[key] = value
	}
	sort.Slice(keys, func(i, j int) bool {
		if len(keys[i]) == len(keys[j]) {
			return keys[i] < keys[j]
		}
		return len(keys[i]) > len(keys[j])
	})
	var pairs, entities []string
	for _, key := range keys {
		if byKey[key] != "" {
			pairs = append(pairs, key, byKey[key])
			if byKey[key] == key {
				entities = append(entities, key)
			}
		}
	}
	return &reprintMatcher{replace: strings.NewReplacer(pairs...), entities: entities}
}

func (m *reprintMatcher) title(s string) string { return m.replace.Replace(reprintText(s)) }

// 连续四字片段的多重集 Dice 系数。用整数判边界，重复片段只能一一配对。
func bodyOverlap(a, b string) siteMatchKind {
	if a == "" || b == "" {
		return ""
	}
	if a == b {
		return siteMatchSameBody
	}
	x, y := []rune(a), []rune(b)
	if len(x) > len(y) {
		x, y = y, x
	}
	n, total := len(x)-3, len(x)+len(y)-6
	if n < 1 || 200*n < 70*total {
		return ""
	}
	counts := make(map[[4]rune]int, n)
	for i := 0; i < n; i++ {
		counts[[4]rune(x[i:])]++
	}
	matches := 0
	for i := 0; i+4 <= len(y); i++ {
		k := [4]rune(y[i:])
		if counts[k] > 0 {
			matches++
			counts[k]--
		}
	}
	switch {
	case 200*matches >= 85*total:
		return siteMatchSameBody
	case 200*matches >= 70*total:
		return siteMatchSuspect
	}
	return ""
}

var officialResponse = regexp.MustCompile(`官方回应|官方声明|回应|澄清|辟谣|发布声明|通报回应`)
var eventDate = regexp.MustCompile(`(?:[0-9]{4}年)?[0-9]{1,2}月[0-9]{1,2}[日号]`)
var eventAction = regexp.MustCompile(`正式推出|上市发售|发布新品|推出新品|推出|发布|上新|发售|联名|完成融资|融资|收购|并购|涨价|关店|开店|开出|建厂|业绩公告|战略调整|回应|澄清|辟谣`)
var eventObject = regexp.MustCompile(`^(?:了|一款|全新|新品|新款|旗下|首款|这款)+`)
var analysisTerms = regexp.MustCompile(`深度|解析|分析|复盘|专访|调查|解读|观察|研究报告`)

func (m *reprintMatcher) eventKey(q siteCandidate) string {
	// 保留句界，不能把别的段落中的时间、主体和对象拼成同一个事件。
	for _, sentence := range strings.FieldsFunc(q.title+"\n"+q.lead, func(r rune) bool { return strings.ContainsRune("。！？；\n", r) }) {
		text := m.title(sentence)
		date := eventDate.FindString(text)
		loc := eventAction.FindStringIndex(text)
		if date == "" || loc == nil {
			continue
		}
		subject := ""
		for _, name := range m.entities {
			if strings.Contains(text[:loc[0]], name) {
				subject = name
				break
			}
		}
		if subject == "" {
			continue
		}
		action := text[loc[0]:loc[1]]
		switch action {
		case "正式推出", "上市发售", "发布新品", "推出新品", "推出", "发布", "上新", "发售":
			action = "推出"
		case "完成融资":
			action = "融资"
		case "并购":
			action = "收购"
		case "开出":
			action = "开店"
		}
		obj := eventObject.ReplaceAllString(text[loc[1]:], "")
		if len([]rune(obj)) < 2 {
			continue
		}
		return strings.TrimRight(date, "日号") + "|" + subject + "|" + action + "|" + obj
	}
	return ""
}

func (m *reprintMatcher) prepare(q siteCandidate) {
	m.titleKey = m.title(q.title)
	m.eventFingerprint = m.eventKey(q)
	m.prepared = true
}

func (q siteCandidate) strictMatch(other siteCandidate, sameEvent bool) siteMatchKind {
	m := q.strict
	title, key := m.titleKey, m.eventFingerprint
	if !m.prepared {
		title, key = m.title(q.title), m.eventKey(q)
	}
	if title != "" && title == m.title(other.title) {
		return siteMatchSameTitle
	}
	overlap := bodyOverlap(q.body, other.body)
	if overlap == siteMatchSameBody {
		return overlap
	}
	if q.followup && !other.followup {
		sameEvent = false
	}
	if !sameEvent {
		if key != "" && key == m.eventKey(other) {
			sameEvent = true
		}
	}
	if sameEvent {
		if m.analysis || analysisTerms.MatchString(q.title) {
			return siteMatchSupplement
		}
		return siteMatchSameEvent
	}
	return overlap
}
