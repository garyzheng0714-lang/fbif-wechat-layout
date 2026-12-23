package riskcheck

import (
	"fmt"
	"strings"
	"unicode"
)

// maxMechanicalCandidates 单篇最多补充给复核模型的机械疑似叠字候选数，避免极端文本刷屏。
const maxMechanicalCandidates = 8

// mechanicalDoubleChars 天然不该连写两次的高频中文虚词/结构字。
// 命中后不直接入风险结论，只送第二轮 MiMo Pro 结合上下文复核，合法词（「美的的空调」「商业目的的宣传」）由模型静默否掉。
var mechanicalDoubleChars = map[rune]bool{
	'的': true, '地': true, '得': true, '了': true,
	'在': true, '是': true, '和': true, '与': true,
	'被': true, '将': true, '并': true, '或': true,
	'也': true, '都': true, '就': true, '还': true,
	'又': true, '却': true, '而': true, '但': true,
	'及': true, '于': true, '之': true, '该': true,
	'这': true, '那': true, '为': true, '以': true,
	'向': true,
}

// mechanicalSafeIdioms 固定成语/常用词里的天然同字相邻，跳过以减少无谓复核调用。
var mechanicalSafeIdioms = []string{
	"的的确确", "不了了之", "草草了了", "小时了了",
	"和和美美", "和和气气", "是是非非",
	"哔哩哔哩", "叮咚叮咚", "咕噜咕噜", "咔嚓咔嚓", "哗啦哗啦", "滴答滴答",
}

type coveredEvidenceSpan struct {
	start, end int
	norm       string
	reasonNorm string
}

// MechanicalCandidates 从标题和正文中扫描高概率机械叠字/双字词误叠（如「之间的的差距」「重回重回」），
// 补给第二轮校对复核。按归一化原文位置判断已有候选是否已覆盖当前命中，避免部分重叠重复送审，
// 同句出现多处相同叠字时各自截取局部上下文；复核判 false 时直接丢弃，不进风险结论。
func MechanicalCandidates(title, bodyText string, existing []Item) []Item {
	fullRunes := []rune(title + "\n" + bodyText)
	if len(fullRunes) < 2 {
		return nil
	}
	normFull, startByte, endByte := normalizeRunesWithOffsets(fullRunes)
	covered := findCoveredSpans(normFull, existing)

	var out []Item
	addHit := func(start, end int) bool {
		hitStart, hitEnd := startByte[start], endByte[end-1]
		if hitStart >= hitEnd {
			return false
		}
		matched := string(fullRunes[start:end])
		matchedNorm := normFull[hitStart:hitEnd]
		anchor := mechanicalAnchor(fullRunes, start, end)
		if hitCoveredByExisting(covered, hitStart, hitEnd, matchedNorm) {
			return false
		}
		evidence := mechanicalEvidenceAround(fullRunes, start, end, matched)
		if evidence == "" {
			return false
		}
		out = append(out, Item{
			Category:  CategoryIntegrity,
			Level:     LevelWarning,
			Certainty: CertaintyConfirmed,
			Evidence:  evidence,
			Reason:    fmt.Sprintf("疑似多字/叠字「%s」（位于「%s」），请结合上下文复核是否为录入错误。", matched, anchor),
		})
		return len(out) >= maxMechanicalCandidates
	}

	for i := 0; i < len(fullRunes)-1; {
		if fullRunes[i] == '\n' {
			i++
			continue
		}
		// 1. 高频虚词/结构字连写（如「的的」「了了」「在在」）。
		if mechanicalDoubleChars[fullRunes[i]] && fullRunes[i+1] == fullRunes[i] {
			end := i + 2
			for end < len(fullRunes) && fullRunes[end] == fullRunes[i] {
				end++
			}
			if end-i <= 30 && !inMechanicalSafeIdiom(fullRunes, i, end) {
				if addHit(i, end) {
					return out
				}
			}
			i = end
			continue
		}
		// 2. 双汉字词直接重复（如「重回重回」「烤肉烤肉」）；排除「一X一X」量词叠用与 AAAA。
		if i+3 < len(fullRunes) &&
			isHan(fullRunes[i]) && isHan(fullRunes[i+1]) &&
			fullRunes[i] != fullRunes[i+1] && fullRunes[i] != '一' &&
			fullRunes[i+2] == fullRunes[i] && fullRunes[i+3] == fullRunes[i+1] {
			if !inMechanicalSafeIdiom(fullRunes, i, i+4) {
				if addHit(i, i+4) {
					return out
				}
			}
			i += 4
			continue
		}
		i++
	}
	return out
}

func normalizeRunesWithOffsets(runes []rune) (string, []int, []int) {
	var b strings.Builder
	b.Grow(len(runes) * 2)
	starts := make([]int, len(runes))
	ends := make([]int, len(runes))
	for i, r := range runes {
		starts[i] = b.Len()
		if piece := EvidenceNormalize(string(r)); piece != "" {
			b.WriteString(piece)
		}
		ends[i] = b.Len()
	}
	return b.String(), starts, ends
}

func findCoveredSpans(normFull string, existing []Item) []coveredEvidenceSpan {
	if normFull == "" || len(existing) == 0 {
		return nil
	}
	var spans []coveredEvidenceSpan
	for _, item := range existing {
		prior := EvidenceNormalize(item.Evidence)
		if prior == "" {
			continue
		}
		reasonNorm := EvidenceNormalize(item.Reason)
		for offset := 0; offset <= len(normFull)-len(prior); {
			at := strings.Index(normFull[offset:], prior)
			if at < 0 {
				break
			}
			start := offset + at
			spans = append(spans, coveredEvidenceSpan{
				start:      start,
				end:        start + len(prior),
				norm:       prior,
				reasonNorm: reasonNorm,
			})
			offset = start + 1
		}
	}
	return spans
}

func hitCoveredByExisting(covered []coveredEvidenceSpan, hitStart, hitEnd int, matchedNorm string) bool {
	for _, cov := range covered {
		if cov.start > hitStart || hitEnd > cov.end {
			continue
		}
		if strings.Count(cov.norm, matchedNorm) <= 1 {
			return true
		}
		// 同一初检原句里包含多处相同叠字：按 reason 与各命中周围最长匹配上下文认领对应那一处，避免吞掉另一处。
		bestStart := bestHitInNormalizedSpan(cov.norm, matchedNorm, cov.reasonNorm)
		if bestStart >= 0 && cov.start+bestStart == hitStart {
			return true
		}
	}
	return false
}

// bestHitInNormalizedSpan 当一段归一化证据里多次出现 needle 时，找出在 reasonNorm 里上下文重合最长的那一处起始字节偏移；
// 无法区分时回退到第一处。
func bestHitInNormalizedSpan(evNorm, needleNorm, reasonNorm string) int {
	if needleNorm == "" {
		return -1
	}
	var hits []int
	for off := 0; off <= len(evNorm)-len(needleNorm); {
		at := strings.Index(evNorm[off:], needleNorm)
		if at < 0 {
			break
		}
		hits = append(hits, off+at)
		off += at + 1
	}
	if len(hits) == 0 {
		return -1
	}
	if len(hits) == 1 || reasonNorm == "" {
		return hits[0]
	}
	bestIdx, bestScore, tied := 0, -1, false
	for i, pos := range hits {
		score := contextMatchLen(evNorm, pos, pos+len(needleNorm), reasonNorm)
		if score > bestScore {
			bestIdx, bestScore, tied = i, score, false
		} else if score == bestScore {
			tied = true
		}
	}
	if bestScore <= 0 || tied {
		return hits[0]
	}
	return hits[bestIdx]
}

// contextMatchLen 计算包含 [start, end) 的最长子串在 reasonNorm 中的字符匹配长度。
func contextMatchLen(evNorm string, start, end int, reasonNorm string) int {
	needle := evNorm[start:end]
	if !strings.Contains(reasonNorm, needle) {
		return 0
	}
	s, e := start, end
	// 先向左扩、再向右扩，尽量拉出最长的共有上下文（如「昨天的的销量」6 字 > 「天的的销量」5 字）。
	for s > 0 {
		prev := s - 1
		for prev > 0 && (evNorm[prev]&0xC0) == 0x80 {
			prev--
		}
		if strings.Contains(reasonNorm, evNorm[prev:e]) {
			s = prev
			continue
		}
		break
	}
	for e < len(evNorm) {
		next := e + 1
		for next < len(evNorm) && (evNorm[next]&0xC0) == 0x80 {
			next++
		}
		if strings.Contains(reasonNorm, evNorm[s:next]) {
			e = next
			continue
		}
		break
	}
	return len([]rune(evNorm[s:e]))
}

// NarrowEvidenceForWrong 当初检原句里出现多处相同的 wrong 时，按 reason 指定的上下文收紧到只含那一处的局部窗口，
// 保证服务端位置去重和前端替换都能准确命中对应一处。
func NarrowEvidenceForWrong(evidence, reason, wrong string) string {
	if wrong == "" || strings.Count(evidence, wrong) <= 1 {
		return evidence
	}
	runes := []rune(evidence)
	wrongRunes := []rune(wrong)
	evNorm, starts, ends := normalizeRunesWithOffsets(runes)
	wrongNorm := EvidenceNormalize(wrong)
	bestByte := bestHitInNormalizedSpan(evNorm, wrongNorm, EvidenceNormalize(reason))
	if bestByte < 0 {
		return evidence
	}
	for i := 0; i <= len(runes)-len(wrongRunes); i++ {
		if equalRunes(runes[i:i+len(wrongRunes)], wrongRunes) && starts[i] == bestByte && ends[i+len(wrongRunes)-1] == bestByte+len(wrongNorm) {
			return mechanicalEvidenceAround(runes, i, i+len(wrongRunes), wrong)
		}
	}
	return evidence
}

func isHan(r rune) bool {
	return unicode.Is(unicode.Han, r)
}

func mechanicalAnchor(runes []rune, start, end int) string {
	s, e := start, end
	for steps := 0; steps < 2 && s > 0 && runes[s-1] != '\n'; steps++ {
		s--
	}
	for steps := 0; steps < 2 && e < len(runes) && runes[e] != '\n'; steps++ {
		e++
	}
	return string(runes[s:e])
}

func inMechanicalSafeIdiom(line []rune, start, end int) bool {
	s, e := start, end
	for steps := 0; steps < 3 && s > 0 && line[s-1] != '\n'; steps++ {
		s--
	}
	for steps := 0; steps < 3 && e < len(line) && line[e] != '\n'; steps++ {
		e++
	}
	win := string(line[s:e])
	for _, idiom := range mechanicalSafeIdioms {
		if strings.Contains(win, idiom) {
			return true
		}
	}
	return false
}

// mechanicalEvidenceAround 从同行内截取包含 [start, end) 的原文分句（严格原样切片，长度不超过 60 字）。
// 若同一分句里出现多处相同的 matched，收紧到只含当前命中的局部窗口，让复核与前端替换能分别定位每一处。
func mechanicalEvidenceAround(runes []rune, start, end int, matched string) string {
	s, e := start, end
	for s > 0 && start-s < 60 && !isSentenceBreak(runes[s-1]) {
		s--
	}
	for e < len(runes) && e-end < 60 && !isSentenceBreak(runes[e]) {
		e++
	}
	if e < len(runes) && isSentenceBreak(runes[e]) && runes[e] != '\n' {
		e++
	}
	matchedRunes := []rune(matched)
	if len(matchedRunes) > 0 && strings.Count(string(runes[s:e]), matched) > 1 {
		// 收紧到前后最近一次同类命中之间，保证窗口内只包含当前这一处叠字。
		lo, hi := s, e
		if prev := lastRuneIndex(runes[s:start], matchedRunes); prev >= 0 {
			lo = s + prev + len(matchedRunes)
		}
		if next := firstRuneIndex(runes[end:e], matchedRunes); next >= 0 {
			hi = end + next
		}
		s = max(lo, start-10)
		e = min(hi, end+10, s+60)
	}
	if e-s > 60 {
		// 长句退到就近逗号/冒号分句，仍超长则按匹配居中截窗。
		cs, ce := start, end
		for cs > s && !isClauseBreak(runes[cs-1]) {
			cs--
		}
		for ce < e && !isClauseBreak(runes[ce]) {
			ce++
		}
		if ce-cs <= 60 {
			s, e = cs, ce
		} else {
			s = max(s, start-24)
			e = min(e, end+24, s+60)
		}
	}
	return strings.TrimSpace(string(runes[s:e]))
}

func firstRuneIndex(haystack, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(haystack) {
		return -1
	}
	for i := 0; i <= len(haystack)-len(needle); i++ {
		if equalRunes(haystack[i:i+len(needle)], needle) {
			return i
		}
	}
	return -1
}

func lastRuneIndex(haystack, needle []rune) int {
	if len(needle) == 0 || len(needle) > len(haystack) {
		return -1
	}
	for i := len(haystack) - len(needle); i >= 0; i-- {
		if equalRunes(haystack[i:i+len(needle)], needle) {
			return i
		}
	}
	return -1
}

func equalRunes(a, b []rune) bool {
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func isSentenceBreak(r rune) bool {
	switch r {
	case '\n', '。', '！', '？', '；', '!', '?', ';':
		return true
	}
	return false
}

func isClauseBreak(r rune) bool {
	switch r {
	case '，', ',', '：', ':':
		return true
	}
	return false
}
