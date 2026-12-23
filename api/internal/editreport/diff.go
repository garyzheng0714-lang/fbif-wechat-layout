package editreport

import (
	"fmt"
	"sort"
	"strings"
)

func compareEditReport(ours, live string) []editReportChange {
	a, b := editReportBlocks(ours), editReportBlocks(live)
	keysA, keysB := editReportAlignKeys(a), editReportAlignKeys(b)
	matches := editReportLCS(keysA, keysB)
	region := newEditReportRegion(a)
	var changes []editReportChange
	add := func(category, detail string) {
		changes = append(changes, editReportChange{Category: category, Detail: editReportClip(detail, 160)})
	}
	var images editReportImageCounts
	covered := 2 * len(matches) // 对上的段（原样或改了字、合并拆开）占两边总段数的比例
	i, j := 0, 0
	for _, m := range append(matches, [2]int{len(a), len(b)}) {
		if m[0] > i || m[1] > j {
			covered += editReportClassifyGap(a[i:m[0]], b[j:m[1]], i, region, &images, add)
		}
		if m[0] < len(a) && m[1] < len(b) {
			editReportStructureChange(a[m[0]], b[m[1]], add)
			editReportBoldChange(a[m[0]], b[m[1]], add)
		}
		i, j = m[0]+1, m[1]+1
	}
	// 配完对还有一半以上的段对不上，算编辑整篇重新排过，不再逐处列。
	if len(a)+len(b) > 0 && float64(covered)/float64(len(a)+len(b)) < publishEditReportRewriteRatio {
		return []editReportChange{{Category: editReportRewritten, Detail: fmt.Sprintf("原来 %d 段，现在 %d 段，对得上的不到一半", len(a), len(b))}}
	}
	// 一篇里的图片改动合成一条：换/删/加了几张。
	if images.replaced > 0 {
		add(editReportImageReplaced, fmt.Sprintf("换了 %d 张图", images.replaced))
	}
	if images.removed > 0 {
		add(editReportImageRemoved, fmt.Sprintf("删了 %d 张图", images.removed))
	}
	if images.added > 0 {
		add(editReportImageAdded, fmt.Sprintf("加了 %d 张图", images.added))
	}
	return changes
}

// editReportImageCounts 一篇里换、删、加的图片张数。
type editReportImageCounts struct {
	replaced, removed, added int
}

func editReportAlignKeys(blocks []editReportBlock) []string {
	keys := make([]string, len(blocks))
	for i, b := range blocks {
		if b.image() {
			keys[i] = "i:" + b.Key
		} else {
			keys[i] = "t:" + b.Key
		}
	}
	return keys
}

// editReportLCS 两串段落的最长公共子序列（下标对）。
func editReportLCS(a, b []string) [][2]int {
	n, m := len(a), len(b)
	if n == 0 || m == 0 {
		return nil
	}
	if n*m > 4_000_000 {
		// 超长稿不建整张表（避免一篇占几十兆内存），改按「下一次出现」贪心对齐，中间对得上的照样对上。
		return editReportGreedyMatches(a, b)
	}
	w := m + 1
	dp := make([]uint16, (n+1)*w)
	for x := n - 1; x >= 0; x-- {
		for y := m - 1; y >= 0; y-- {
			if a[x] == b[y] {
				dp[x*w+y] = dp[(x+1)*w+y+1] + 1
			} else if dp[(x+1)*w+y] >= dp[x*w+y+1] {
				dp[x*w+y] = dp[(x+1)*w+y]
			} else {
				dp[x*w+y] = dp[x*w+y+1]
			}
		}
	}
	var out [][2]int
	x, y := 0, 0
	for x < n && y < m {
		switch {
		case a[x] == b[y]:
			out = append(out, [2]int{x, y})
			x++
			y++
		case dp[(x+1)*w+y] >= dp[x*w+y+1]:
			x++
		default:
			y++
		}
	}
	return out
}

// editReportGreedyMatches 内存与段数成正比的对齐：两边当前段不同时，跳到离得更近的那一处再次出现。
func editReportGreedyMatches(a, b []string) [][2]int {
	positions := func(keys []string) map[string][]int {
		out := map[string][]int{}
		for i, k := range keys {
			out[k] = append(out[k], i)
		}
		return out
	}
	inA, inB := positions(a), positions(b)
	next := func(list []int, from int) int {
		k := sort.SearchInts(list, from)
		if k < len(list) {
			return list[k]
		}
		return -1
	}
	var out [][2]int
	x, y := 0, 0
	for x < len(a) && y < len(b) {
		if a[x] == b[y] {
			out = append(out, [2]int{x, y})
			x, y = x+1, y+1
			continue
		}
		nb, na := next(inB[a[x]], y), next(inA[b[y]], x)
		switch {
		case nb < 0 && na < 0:
			x, y = x+1, y+1
		case nb < 0:
			x++
		case na < 0:
			y++
		case nb-y <= na-x:
			y = nb
		default:
			x = na
		}
	}
	return out
}

// editReportStructureChange 同一段换了种类：小标题/正文/图注/灰色小字（文字改没改都看）。
func editReportStructureChange(a, b editReportBlock, add func(string, string)) {
	if a.image() || b.image() {
		return
	}
	quote := "「" + editReportClip(b.Text, 40) + "」"
	switch {
	case a.heading() && b.heading():
		if a.Kind != b.Kind {
			add(editReportHeadingLevel, fmt.Sprintf("%s从%s改成%s", quote, editReportHeadingName(a.Kind), editReportHeadingName(b.Kind)))
		}
	case a.heading():
		add(editReportHeadingDemote, quote+"从小标题改成正文")
	case b.heading():
		add(editReportHeadingAdd, quote+"从正文改成小标题")
	case a.Kind == "cap" && b.Kind != "cap":
		add(editReportCaptionSwap, quote+"从图注改成正文")
	case a.Kind != "cap" && b.Kind == "cap":
		add(editReportCaptionSwap, quote+"从正文改成图注")
	case a.Kind == "note" && b.Kind != "note":
		add(editReportNoteSwap, quote+"从灰色小字改成正文")
	case a.Kind != "note" && b.Kind == "note":
		add(editReportNoteSwap, quote+"从正文改成灰色小字")
	}
}

// editReportBoldChange 文字一样的两段逐字比加粗；小标题本身就是粗体，不比。
func editReportBoldChange(a, b editReportBlock, add func(string, string)) {
	if a.image() || b.image() || a.heading() || b.heading() || a.BoldMask == b.BoldMask {
		return
	}
	runes := []rune(b.Key)
	if len(a.BoldMask) != len(runes) || len(b.BoldMask) != len(runes) {
		return
	}
	span := func(want, other string) string {
		from := strings.IndexFunc(want, func(r rune) bool { return r == '1' })
		for from >= 0 && from < len(runes) {
			if want[from] == '1' && other[from] == '0' {
				to := from
				for to < len(runes) && want[to] == '1' && other[to] == '0' {
					to++
				}
				return string(runes[from:to])
			}
			from++
		}
		return ""
	}
	if added := span(b.BoldMask, a.BoldMask); added != "" {
		add(editReportBold, "「"+editReportClip(added, 30)+"」加了粗")
		return
	}
	if removed := span(a.BoldMask, b.BoldMask); removed != "" {
		add(editReportBold, "「"+editReportClip(removed, 30)+"」去掉了加粗")
	}
}

// editReportHeadingName FoodTalks 后台的叫法：h2=标题1，h3=标题2……
func editReportHeadingName(kind string) string {
	if len(kind) == 2 && kind[1] >= '2' && kind[1] <= '6' {
		return fmt.Sprintf("标题%d", kind[1]-'1')
	}
	return "大标题"
}

// editReportIndexed 一段与它在我们正文里的下标（判断在开头、中间还是文末）。
type editReportIndexed struct {
	block editReportBlock
	pos   int
}

// editReportClassifyGap 对不上的一段：先数图片，再把文字段配成合并/拆开/改字/删/加。
// 返回这一段里配上对的块数（两边合计：改字 2、合并拆开 k+1、换图 2），算整篇重排用。
func editReportClassifyGap(gapA, gapB []editReportBlock, offsetA int, region editReportRegion, images *editReportImageCounts, add func(string, string)) int {
	var textA []editReportIndexed
	var textB []editReportBlock
	imagesA, imagesB := 0, 0
	for k, block := range gapA {
		if block.image() {
			imagesA++
			continue
		}
		textA = append(textA, editReportIndexed{block, offsetA + k})
	}
	for _, block := range gapB {
		if block.image() {
			imagesB++
			continue
		}
		textB = append(textB, block)
	}
	covered := 2 * min(imagesA, imagesB)
	images.replaced += min(imagesA, imagesB)
	images.removed += max(0, imagesA-imagesB)
	images.added += max(0, imagesB-imagesA)
	// 新增段落的位置按这段对不上之前的那段算。
	insertRegion := region.at(offsetA)
	if offsetA > 0 && insertRegion != editReportRegionHead {
		insertRegion = region.at(offsetA - 1)
	}
	deleted := func(x editReportIndexed) {
		quote := "删了「" + editReportClip(x.block.Text, 50) + "」"
		if x.block.heading() {
			quote = "删了小标题「" + editReportClip(x.block.Text, 50) + "」"
		}
		where := region.at(x.pos)
		switch {
		case editReportRepostNoticeLine(x.block.Text):
			add(editReportRepostNotice, quote)
		case where == editReportRegionHead && (editReportBylineLine(x.block.Text) || x.block.Kind == "note"):
			add(editReportByline, quote)
		case where == editReportRegionHead:
			add(editReportHeadDeleted, quote)
		case where == editReportRegionTail:
			add(editReportTailDeleted, quote)
		default:
			add(editReportBodyDeleted, quote)
		}
	}
	inserted := func(b editReportBlock) {
		quote := "加了「" + editReportClip(b.Text, 50) + "」"
		switch {
		case editReportRepostNoticeLine(b.Text):
			add(editReportRepostNotice, quote)
		case insertRegion == editReportRegionHead && editReportBylineLine(b.Text):
			add(editReportByline, quote)
		case b.heading():
			add(editReportHeadingAdd, "加了小标题「"+editReportClip(b.Text, 50)+"」")
		default:
			add(editReportAdded, quote)
		}
	}
	x, y := 0, 0
	for x < len(textA) && y < len(textB) {
		if k := editReportMergeSpan(textA[x:], textB[y]); k > 1 {
			parts := make([]editReportBlock, k)
			for n := 0; n < k; n++ {
				parts[n] = textA[x+n].block
			}
			editReportMergeChange(parts, []editReportBlock{textB[y]}, region.at(textA[x].pos), add)
			covered += k + 1
			x, y = x+k, y+1
			continue
		}
		if k := editReportSplitSpan(textA[x].block, textB[y:]); k > 1 {
			editReportMergeChange([]editReportBlock{textA[x].block}, textB[y:y+k], region.at(textA[x].pos), add)
			covered += 1 + k
			x, y = x+1, y+k
			continue
		}
		// 同一位置上小标题换了一句话，也算小标题改字。
		if editReportSimilar(textA[x].block.Key, textB[y].Key) || (textA[x].block.heading() && textB[y].heading()) {
			editReportEditChange(textA[x].block, textB[y], region.at(textA[x].pos), add)
			covered += 2
			x, y = x+1, y+1
			continue
		}
		if y+1 < len(textB) && editReportSimilar(textA[x].block.Key, textB[y+1].Key) {
			inserted(textB[y])
			y++
			continue
		}
		deleted(textA[x])
		x++
	}
	for ; x < len(textA); x++ {
		deleted(textA[x])
	}
	for ; y < len(textB); y++ {
		inserted(textB[y])
	}
	return covered
}

// editReportMergeSpan 从 parts 开头起几段（≥2）连起来正好是 whole；不是返回 0。
func editReportMergeSpan(parts []editReportIndexed, whole editReportBlock) int {
	blocks := make([]editReportBlock, 0, min(len(parts), 6))
	for k := 0; k < len(parts) && k < 6; k++ {
		blocks = append(blocks, parts[k].block)
	}
	return editReportSplitSpan(whole, blocks)
}

// editReportSplitSpan parts 开头起几段（≥2）连起来（不计标点）正好是 whole；不是返回 0。
func editReportSplitSpan(whole editReportBlock, parts []editReportBlock) int {
	target := editReportLoose(whole.Key)
	if target == "" {
		return 0
	}
	joined := ""
	for k := 0; k < len(parts) && k < 6; k++ {
		joined += editReportLoose(parts[k].Key)
		if joined == target {
			return k + 1
		}
		if !strings.HasPrefix(target, joined) {
			return 0
		}
	}
	return 0
}

func editReportMergeChange(from, to []editReportBlock, where string, add func(string, string)) {
	quote := func(blocks []editReportBlock) string {
		parts := make([]string, len(blocks))
		for i, b := range blocks {
			parts[i] = "「" + editReportClip(b.Text, 30) + "」"
		}
		return strings.Join(parts, "")
	}
	verb := "合成"
	if len(from) == 1 {
		verb = "拆成"
	}
	detail := quote(from) + verb + quote(to)
	heading := false
	for _, b := range append(append([]editReportBlock{}, from...), to...) {
		heading = heading || b.heading()
	}
	switch {
	case heading:
		add(editReportHeadingMerge, detail)
	case where == editReportRegionHead && (editReportBylineLine(from[0].Text) || from[0].Kind == "note"):
		add(editReportByline, detail)
	default:
		add(editReportMerged, detail)
	}
}

func editReportEditChange(a, b editReportBlock, where string, add func(string, string)) {
	before, after := editReportSnippet(a.Text, b.Text)
	detail := "「" + before + "」改成「" + after + "」"
	switch {
	case editReportRepostNoticeLine(a.Text) || editReportRepostNoticeLine(b.Text):
		add(editReportRepostNotice, detail)
		return
	case where == editReportRegionHead && (editReportBylineLine(a.Text) || editReportBylineLine(b.Text) || a.Kind == "note"):
		// 署名改写常连带换成灰色小字，算在署名里，不另记一类。
		add(editReportByline, detail)
		return
	case a.heading() && b.heading():
		add(editReportHeadingText, detail)
	case a.heading() || b.heading():
		// 改了字又换了种类（如小标题改回正文并补了句号）：种类变化另记一类。
	case a.Kind == "cap" && b.Kind == "cap":
		add(editReportCaptionText, detail)
	case a.Kind == "cap" || b.Kind == "cap":
	default:
		add(editReportTextEdit, detail)
	}
	editReportStructureChange(a, b, add)
}

// editReportSimilar 两段是不是同一段改了字：字符级最长公共子序列占两段总长的一半以上，
// 或者短的那段几乎原样留在长的那段里。
func editReportSimilar(a, b string) bool {
	ra, rb := []rune(a), []rune(b)
	if len(ra) == 0 || len(rb) == 0 {
		return false
	}
	if len(ra) > 400 || len(rb) > 400 {
		// 长段只看首尾相同的部分，够判断是不是同一段。
		p := 0
		for p < len(ra) && p < len(rb) && ra[p] == rb[p] {
			p++
		}
		s := 0
		for s < len(ra)-p && s < len(rb)-p && ra[len(ra)-1-s] == rb[len(rb)-1-s] {
			s++
		}
		return float64(2*(p+s))/float64(len(ra)+len(rb)) >= 0.5
	}
	prev := make([]int, len(rb)+1)
	cur := make([]int, len(rb)+1)
	for x := 1; x <= len(ra); x++ {
		for y := 1; y <= len(rb); y++ {
			if ra[x-1] == rb[y-1] {
				cur[y] = prev[y-1] + 1
			} else {
				cur[y] = max(prev[y], cur[y-1])
			}
		}
		prev, cur = cur, prev
	}
	common := prev[len(rb)]
	// 「作者：X」扩写成「本文为…原创，作者：X，转载请联系出处。」也算同一段：短的那段八成以上都还在。
	return float64(2*common)/float64(len(ra)+len(rb)) >= 0.5 ||
		(common >= 4 && common*5 >= min(len(ra), len(rb))*4)
}

// editReportSnippet 只截改动的那一处，前后各留几个字；短段整段给出。
func editReportSnippet(a, b string) (string, string) {
	ra, rb := []rune(a), []rune(b)
	if len(ra) <= 60 && len(rb) <= 60 {
		return a, b
	}
	p := 0
	for p < len(ra) && p < len(rb) && ra[p] == rb[p] {
		p++
	}
	s := 0
	for s < len(ra)-p && s < len(rb)-p && ra[len(ra)-1-s] == rb[len(rb)-1-s] {
		s++
	}
	cut := func(r []rune) string {
		from := max(0, p-10)
		to := min(len(r), len(r)-s+10)
		if to-from > 60 {
			to = from + 60
		}
		out := string(r[from:to])
		if from > 0 {
			out = "…" + out
		}
		if to < len(r) {
			out += "…"
		}
		return out
	}
	return cut(ra), cut(rb)
}

// splitEditReportFixed 把一篇的手改分成「现在的规则还排不出来的」和「规则后来改好了的」。
// fresh 是用现在的规则重排这篇、再和 FoodTalks 现稿比出的差异：某一类在 fresh 里已经没有，
// 说明现在自动排出来就是编辑改的样子，这类手改不再列（2026-10-19：10/12 那周的开头署名 3 篇
// 都是 10/14 改规则前发的）。例子仍用当初的手改（那才是编辑真改过的），不用 fresh 的。
// 重排结果整篇对不上（fresh 只有「整篇重新排过」而当初没有）多半是重排本身出了问题，全部照列。
