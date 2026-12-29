package wechat

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/blocks"
)

const (
	defaultImageCaptionMaxChars       = blocks.DefaultImageCaptionMaxChars
	defaultImageCaptionCenterMaxChars = blocks.DefaultImageCaptionCenterMaxChars
	// 小字号/灰色的图注允许使用更高的最终字数上限。
	defaultImageCaptionStrongMaxChars = blocks.DefaultImageCaptionStrongMaxChars
)

type articleBlockOptions struct {
	CaptionMaxChars       int
	CaptionCenterMaxChars int
	CaptionStrongMaxChars int
}

func defaultArticleBlockOptions() articleBlockOptions {
	return articleBlockOptions{
		CaptionMaxChars:       defaultImageCaptionMaxChars,
		CaptionCenterMaxChars: defaultImageCaptionCenterMaxChars,
		CaptionStrongMaxChars: defaultImageCaptionStrongMaxChars,
	}
}

func normalizeArticleBlockOptions(opts articleBlockOptions) articleBlockOptions {
	defaults := defaultArticleBlockOptions()
	if opts.CaptionMaxChars <= 0 || opts.CaptionMaxChars > 500 {
		opts.CaptionMaxChars = defaults.CaptionMaxChars
	}
	if opts.CaptionCenterMaxChars <= 0 || opts.CaptionCenterMaxChars > opts.CaptionMaxChars {
		opts.CaptionCenterMaxChars = defaults.CaptionCenterMaxChars
	}
	if opts.CaptionStrongMaxChars <= 0 || opts.CaptionStrongMaxChars > 1000 {
		opts.CaptionStrongMaxChars = defaults.CaptionStrongMaxChars
	}
	// 小字/灰色图注的放宽上限不应比基础上限还严。
	if opts.CaptionStrongMaxChars < opts.CaptionMaxChars {
		opts.CaptionStrongMaxChars = opts.CaptionMaxChars
	}
	return opts
}

// extractArticleBlocks walks WeChat article HTML into a sequence of Blocks
// (article_blocks.go). It reads the visual signals (font-size, color, align,
// bold) to tell heading, pullquote, caption and body apart, which Markdown
// cannot represent.
func extractArticleBlocks(rawHTML string) (title string, blocks []Block, author string) {
	return extractArticleBlocksWithOptions(rawHTML, defaultArticleBlockOptions())
}

// extractArticleBlocksWithOptions 第三个返回值 author 永远是空串：转换器从不认作者（署名在 wechatPage.Byline）。
// 留着它是因为调用方按三个返回值写。
func extractArticleBlocksWithOptions(rawHTML string, opts articleBlockOptions) (title string, blocks []Block, author string) {
	return readPageMetaTags(rawHTML).converterTitle(), articleBlocks(rawHTML, opts), ""
}

func articleBlocks(rawHTML string, opts articleBlockOptions) []Block {
	return blocksFromRoleDecisions(articleRoleDecisions(rawHTML, opts))
}

func articleRoleDecisions(rawHTML string, opts articleBlockOptions) []RoleDecision {
	opts = normalizeArticleBlockOptions(opts)
	observed := observeArticleHTML(rawHTML)
	profile := buildArticleProfile(observed)
	explicitBindings := proveCaptionBindings(projectCaptionStructure(observed))
	bindings := inferCompatibleCaptionBindings(observed, profile, explicitBindings, opts)
	bindings = applyCaptionLengthLimits(observed, bindHeadImageCredit(observed, bindings), opts)
	return placeHeadImageCredit(resolveRoleDecisions(observed, profile, bindings), observed)
}

// 居中短标题的共同条件。调用方另验字号：独立大标题至少 18px，
// 同篇反复出现的整行粗体则须大于该篇正文。
//
// 历史教训：早期版本额外要求「文本含冒号」或「run 全在 <b> 下」，这两条都是某一篇
// 样例文章的巧合属性（作者恰好那样写），换一篇没冒号、没加粗的真标题就漏判——
// 「四大品牌差异化竞争策略拆解」正是被那条冒号闸门挡在门外。根因与防再犯协议见
// openspec/specs/wechat-heading-detection/spec.md。
func isCenteredLargeHeadingObservation(obs ObservedBlock) bool {
	if obs.TextLen == 0 || obs.TextLen > 40 {
		return false
	}
	// 章节标题是「短语标签」，不是完整句子：以句号/逗号/分号收尾的是居中金句/导语/强调整句，
	// 不升级为标题（与 DOCX 侧 isBoldHeading 判据一致）。问号/感叹号放行——疑问/感叹式章节
	// 标题真实存在（如「毕业20年的老粉凭什么"回坑"？」）。
	if sentenceEndsLikeBody(obs.Text) {
		return false
	}
	if obs.ImageSourceLine || obs.ReferenceHead || obs.MutedOrSmallStyle {
		return false
	}
	return obs.Centered
}

// sentenceEndsLikeBody 报告文本是否以「正文句子」的收尾标点结束（句号/逗号/顿号/分号）。
// 标题不这样收尾；居中金句、导语、强调整句会。放行 ？！——疑问/感叹标题真实存在。
func sentenceEndsLikeBody(trimmed string) bool {
	return sentenceEndRe.MatchString(trimmed)
}

var sentenceEndRe = regexp.MustCompile(`[。.．，,、；;]["'”’）)】]*$`)

// sentenceEndsLikeProse is deliberately broader than sentenceEndsLikeBody for
// article-local body-flow profiling. Question/exclamation marks remain valid
// section-title endings, so the heading-specific predicate stays narrower.
func sentenceEndsLikeProse(trimmed string) bool {
	return proseSentenceEndRe.MatchString(strings.TrimSpace(trimmed))
}

var proseSentenceEndRe = regexp.MustCompile(`[。.．，,、；;？！!?]["'”’）)】]*$`)

type articleProfile struct {
	bodyFlow       map[int]bool
	refFlow        map[int]bool
	sectionMarkers map[markerSize]bool
	bodyVisuals    map[textVisualSignature]bool
}

// textVisualSignature captures the article-local body typography that matters
// to caption compatibility. Caption-looking values such as 14px or #555 are
// not treated as special when the article uses the same values for its body.
type textVisualSignature struct {
	FontSize float64
	Color    string
	Align    string
}

// roleGroup 一段归进哪类，roleReason 为什么这么认；只给测试和排查看，不进成品。
type roleGroup string

const (
	roleGroupMedia             roleGroup = "Media"
	roleGroupMediaCaption      roleGroup = "MediaGroup"
	roleGroupRef               roleGroup = "RefGroup"
	roleGroupSectionNumber     roleGroup = "SectionNumber"
	roleGroupSectionHeader     roleGroup = "SectionHeaderGroup"
	roleGroupMetadataPreface   roleGroup = "MetadataPreface"
	roleGroupStandaloneHeading roleGroup = "StandaloneHeading"
	roleGroupRepeatedHeading   roleGroup = "RepeatedHeading"
	roleGroupBodyFlow          roleGroup = "BodyFlow"
	roleGroupUnknown           roleGroup = "Unknown"
)

type roleReason string

const (
	roleReasonDefaultText        roleReason = "default-text"
	roleReasonRefSection         roleReason = "ref-section"
	roleReasonSectionNumber      roleReason = "section-number"
	roleReasonMarkerTitleBody    roleReason = "marker-title-body"
	roleReasonPrefaceMetadata    roleReason = "preface-metadata"
	roleReasonHeadingTag         roleReason = "heading-tag"
	roleReasonHeadingClass       roleReason = "heading-class"
	roleReasonVisualHeading      roleReason = "visual-heading"
	roleReasonVisualHeadingLines roleReason = "visual-heading-lines"
	roleReasonBodyFlow           roleReason = "body-flow"
	// 图注一组的理由，见 wechat_captions.go。
	roleReasonMediaCaption             roleReason = "media-caption"
	roleReasonMediaCaptionContinuation roleReason = "media-caption-continuation"
	roleReasonSourceAfterContentImage  roleReason = "source-prefix-after-content-image"
	roleReasonHeadImageCredit          roleReason = "head-image-credit"
	roleReasonFigcaption               roleReason = "figcaption"
	roleReasonAriaDescribedBy          roleReason = "aria-describedby"
)

type RoleDecision struct {
	Index        int
	Role         string
	Group        roleGroup
	Reason       roleReason
	MediaID      int
	CaptionScope int
	CaptionProof CaptionProof
	Block        Block
}

func standaloneHeadingReason(obs ObservedBlock) (roleReason, bool) {
	// 公众号有时把完整的报告段落也套进 h2。只有超过视觉标题上限且包含多句陈述才纠正。
	if obs.TextLen > 80 && obs.BodyLikeEnding && strings.Count(obs.Text, "。") >= 2 {
		return "", false
	}
	if isHeadingTag(obs.Tag) {
		return roleReasonHeadingTag, true
	}
	for _, className := range obs.Classes {
		lc := strings.ToLower(className)
		if lc == "rich_media_title" || lc == "js_article_title" {
			return roleReasonHeadingClass, true
		}
	}
	if !obs.HeadingFontSize || obs.TextLen == 0 || obs.TextLen > 80 {
		return "", false
	}
	if obs.AllBold || obs.AllUnderBoldTag || isCenteredLargeHeadingObservation(obs) {
		return roleReasonVisualHeading, true
	}
	return "", false
}

func isStandaloneHeadingObservation(obs ObservedBlock) bool {
	_, ok := standaloneHeadingReason(obs)
	return ok
}

func buildArticleProfile(observed []ObservedBlock) articleProfile {
	profile := articleProfile{
		bodyFlow: map[int]bool{},
		refFlow:  map[int]bool{},

		bodyVisuals: map[textVisualSignature]bool{},
	}
	inRefSection := false
	for _, obs := range observed {
		if obs.RawKind != "text" {
			continue
		}
		if obs.ReferenceHead {
			inRefSection = true
			profile.refFlow[obs.Index] = true
			continue
		}
		if inRefSection {
			if obs.ReferenceItem || obs.ReferenceContinue {
				profile.refFlow[obs.Index] = true
				continue
			}
			inRefSection = false
		}
		if isBodyFlowObservation(obs) {
			profile.bodyFlow[obs.Index] = true
		}
	}
	for i, obs := range observed {
		if !profile.bodyFlow[obs.Index] || obs.CaptionProof != CaptionProofNone ||
			!sentenceEndsLikeProse(obs.Text) {
			continue
		}
		// A long, styled caption can itself look like prose. Do not let the
		// first text immediately following a media item define the body style;
		// learn it from the surrounding article instead.
		if previous := previousMeaningfulIndex(observed, i); previous >= 0 && observed[previous].RawKind == "media" {
			continue
		}
		// Neither may the rest of a centered, muted run hanging off a media
		// item (#280: three caption-styled lines translating a screenshot ended
		// in "！" and taught the caption style as body, so every later caption
		// became body text).
		if inCaptionStyledRunAfterMedia(observed, i) {
			continue
		}
		profile.bodyVisuals[visualSignatureForObservation(obs)] = true
	}
	// 先只从结构明确的「装饰图、标题、正文」学习尺寸，避免相邻短图注互相证明。
	markers := make(map[markerSize]bool)
	for i, obs := range observed {
		if obs.ImageRatio > 0 && obs.BaseBlock.DataW != "" && isConfirmedSectionMarkerMedia(observed, profile, i) {
			markers[markerSize{obs.BaseBlock.DataW, obs.ImageRatio}] = true
		}
	}
	profile.sectionMarkers = markers
	return profile
}

func visualSignatureForObservation(obs ObservedBlock) textVisualSignature {
	style := obs.Style
	for _, textStyle := range obs.TextStyles {
		if textStyle.FontSizeSet {
			style.FontSize = textStyle.FontSize
			style.FontSizeSet = true
		}
		if textStyle.ColorSet {
			style.Color = textStyle.Color
			style.ColorSet = true
		}
		if textStyle.Align != "" {
			style.Align = textStyle.Align
		}
	}
	align := strings.ToLower(strings.TrimSpace(style.Align))
	if align == "" || align == "start" {
		align = "left"
	}
	return textVisualSignature{
		FontSize: style.FontSize,
		Color:    strings.ToLower(strings.TrimSpace(style.Color)),
		Align:    align,
	}
}

func matchesArticleBodyVisual(obs ObservedBlock, profile articleProfile) bool {
	return profile.bodyVisuals[visualSignatureForObservation(obs)]
}

// 只用同篇长正文段中占多数的显式字号作比较。混排段不取其中某一片的字号。
func uniformTextSize(obs ObservedBlock) int {
	size := 0
	for _, run := range obs.BaseBlock.Runs {
		if strings.TrimSpace(run.Text) == "" {
			continue
		}
		if run.FontSize == 0 || (size != 0 && size != run.FontSize) {
			return 0
		}
		size = run.FontSize
	}
	return size
}

// 访谈问答和整行引语也常用相同的居中粗体。保留不带问答标记的疑问式标题。
var interviewOrQuoteLineRe = regexp.MustCompile(`(?i)^(?:[qa问答]\s*[:：]|“[^”]+”$|"[^"]+"$|「[^」]+」$)`)

// 微信正文可能本身就有 17px。小于 18px 的居中粗体只有在不同正文段前
// 反复用作同款标题时才认。折成几行只算一次，图注和后面没接正文的行不参与。
func repeatedHeadingLines(observed []ObservedBlock, profile articleProfile, captions map[int]CaptionBinding) map[int]bool {
	isBody := func(i int) bool {
		obs := observed[i]
		_, caption := captions[i]
		return profile.bodyFlow[i] && !profile.refFlow[i] && !caption && !obs.Centered && !obs.AllBold
	}
	sizes := map[int]int{}
	total := 0
	for i, obs := range observed {
		if isBody(i) && obs.TextLen > 40 {
			sizes[uniformTextSize(obs)]++
			total++
		}
	}
	bodySize := majorityInt(sizes)
	if bodySize == 0 || sizes[bodySize] < 2 || sizes[bodySize]*2 <= total {
		return nil
	}

	counts := map[textVisualSignature]int{}
	candidates := map[int]textVisualSignature{}
	for i := 1; i < len(observed); i++ {
		if !isBody(i) {
			continue
		}
		// 从正文往前找相邻的一组标题行，沿用原稿显式折行的边界。
		style := visualSignatureForObservation(observed[i-1])
		for j := i - 1; j >= 0; j-- {
			obs := observed[j]
			if j < i-1 && (!obs.ContinuesVisualHeading || observed[j+1].BaseBlock.BlankBefore ||
				visualSignatureForObservation(obs) != style) {
				break
			}
			_, caption := captions[j]
			if caption || obs.CaptionProof != CaptionProofNone || profile.refFlow[j] ||
				obs.BaseBlock.K != "txt" || !obs.AllBold || obs.HeadingFontSize ||
				!isCenteredLargeHeadingObservation(obs) || obs.ReferenceItem || obs.ReferenceContinue ||
				isPrefaceMetadataLine(obs.Text) || interviewOrQuoteLineRe.MatchString(obs.Text) ||
				uniformTextSize(obs) <= bodySize {
				break
			}
			if j == i-1 {
				counts[style]++
			}
			candidates[j] = style
		}
	}
	lines := map[int]bool{}
	for i, style := range candidates {
		lines[i] = counts[style] >= 2
	}
	return lines
}

func resolveRoleDecisions(observed []ObservedBlock, profile articleProfile, captions map[int]CaptionBinding) []RoleDecision {
	sectionTitles := map[int]bool{}
	sectionNumbers := map[int]bool{}
	for i, obs := range observed {
		if title := sectionNumberTitle(observed, i); title >= 0 {
			sectionNumbers[i] = true
			sectionTitles[title] = true
			continue
		}
		if obs.RawKind != "media" || !isDecorativeMarkerCandidate(obs) {
			continue
		}
		for _, idx := range collectSectionHeaderGroup(observed, profile, i) {
			sectionTitles[idx] = true
		}
	}

	repeated := repeatedHeadingLines(observed, profile, captions)
	decisions := make([]RoleDecision, 0, len(observed))
	firstBody := firstBodyFlowIndex(profile)
	for _, obs := range observed {
		if obs.RawKind != "text" {
			decisions = append(decisions, RoleDecision{
				Index:  obs.Index,
				Role:   obs.BaseBlock.K,
				Group:  roleGroupMedia,
				Reason: roleReason(obs.RawKind), // media 或 table
				Block:  obs.BaseBlock,
			})
			continue
		}

		role := obs.BaseBlock.K
		reason := roleReasonDefaultText
		group := roleGroupUnknown
		binding, isCaption := captions[obs.Index]
		if isCaption {
			role = "cap"
			group = roleGroupMediaCaption
			reason = binding.Reason
			if reason == "" {
				reason = captionProofReason(binding.Proof)
			}
		} else if profile.refFlow[obs.Index] {
			role = "txt"
			group = roleGroupRef
			reason = roleReasonRefSection
		} else if sectionNumbers[obs.Index] {
			role = "h"
			group = roleGroupSectionNumber
			reason = roleReasonSectionNumber
		} else if sectionTitles[obs.Index] {
			role = "h"
			group = roleGroupSectionHeader
			reason = roleReasonMarkerTitleBody
		} else if isPrefaceMetadataLine(obs.Text) && (firstBody == -1 || obs.Index < firstBody) {
			role = "txt"
			group = roleGroupMetadataPreface
			reason = roleReasonPrefaceMetadata
		} else if headingReason, ok := standaloneHeadingReason(obs); ok {
			role = "h"
			group = roleGroupStandaloneHeading
			reason = headingReason
		} else if repeated[obs.Index] {
			role = "h"
			group = roleGroupRepeatedHeading
			reason = roleReasonVisualHeading
		} else if profile.bodyFlow[obs.Index] {
			role = "txt"
			group = roleGroupBodyFlow
			reason = roleReasonBodyFlow
		}

		decisions = append(decisions, RoleDecision{
			Index:        obs.Index,
			Role:         role,
			Group:        group,
			Reason:       reason,
			MediaID:      binding.MediaID,
			CaptionScope: binding.ScopeID,
			CaptionProof: binding.Proof,
			Block:        blockFromRoleDecision(obs, role),
		})
	}
	return mergeVisualHeadingContinuations(decisions, observed)
}

func mergeVisualHeadingContinuations(decisions []RoleDecision, observed []ObservedBlock) []RoleDecision {
	if len(decisions) < 2 {
		return decisions
	}
	out := make([]RoleDecision, 0, len(decisions))
	for i := 0; i < len(decisions); i++ {
		merged := decisions[i]
		lines := []string{merged.Block.Text}
		last := i
		for last+1 < len(decisions) &&
			canMergeVisualHeadingContinuation(merged, decisions[last+1], observed, decisions[last].Index) {
			lines = append(lines, decisions[last+1].Block.Text)
			last++
		}
		if len(lines) > 1 {
			merged.Block.Text = joinVisualHeadingLines(lines)
			merged.Block.Runs = nil
			merged.Reason = roleReasonVisualHeadingLines
		}
		out = append(out, merged)
		i = last
	}
	return out
}

func canMergeVisualHeadingContinuation(current, next RoleDecision, observed []ObservedBlock, currentObservedIndex int) bool {
	if current.Role != "h" || next.Role != "h" ||
		current.Group != next.Group ||
		!mergeableVisualHeadingDecision(current) || !mergeableVisualHeadingDecision(next) ||
		currentObservedIndex < 0 || currentObservedIndex >= len(observed) ||
		next.Index != currentObservedIndex+1 || next.Block.BlankBefore {
		return false
	}
	curObs := observed[currentObservedIndex]
	nextObs := observed[next.Index]
	// 左对齐的两行标题同样会拆成两个 section（#128「嘴上要健康，/手却伸向全糖」、
	// #146、#169，编辑都手工合成一行）；只要求两行对齐方式一致。
	if !curObs.ContinuesVisualHeading || curObs.Centered != nextObs.Centered ||
		(current.Group != roleGroupRepeatedHeading && (!curObs.HeadingFontSize || !nextObs.HeadingFontSize)) ||
		!curObs.AllBold || !nextObs.AllBold {
		return false
	}
	return utf8.RuneCountInString(strings.TrimSpace(current.Block.Text)+strings.TrimSpace(next.Block.Text)) <= 80
}

func mergeableVisualHeadingDecision(decision RoleDecision) bool {
	if decision.Group == roleGroupSectionHeader &&
		(decision.Reason == roleReasonMarkerTitleBody || decision.Reason == roleReasonVisualHeadingLines) {
		return true
	}
	return (decision.Group == roleGroupStandaloneHeading || decision.Group == roleGroupRepeatedHeading) &&
		(decision.Reason == roleReasonVisualHeading || decision.Reason == roleReasonVisualHeadingLines)
}

// joinVisualHeadingLines 把一个标题的几行接回一行。两行时多是两个短语，补逗号
// （「六线并进，一个标准仓的收支账」「进入中国近30年，从合资扩张到股权变局」）；作者
// 已在行尾写了标点（#169「AI先改写的不是效率，」）、第一行以「的」收尾（#128「逃不出的
// “周末限定款”？」）、第二行以「与/和/都」接续（「一切业务都在向合伙人收敛」）的直接接上。
// 三行及以上是按宽度折的行，整句直接接上（#146「品牌资产：用口号背书、故事和视觉建立
// 高端化认知」）。编辑手工合并过的 #128、#146、#169 除「找到榴芒一刻真正的价值」外都是这个口径。
func joinVisualHeadingLines(lines []string) string {
	parts := make([]string, 0, len(lines))
	for _, line := range lines {
		if line = strings.TrimSpace(line); line != "" {
			parts = append(parts, line)
		}
	}
	if len(parts) != 2 {
		return strings.Join(parts, "")
	}
	first, second := parts[0], parts[1]
	// “从…到”在介词后折行，下一行是终点。“没想到”等普通句尾仍按两句处理。
	if hasHeadingJoinPunctuation(first) || strings.HasSuffix(first, "的") || strings.HasSuffix(first, "之") ||
		(strings.HasPrefix(first, "从") && strings.HasSuffix(first, "到")) {
		return first + second
	}
	for _, prefix := range []string{"与", "和", "及", "暨", "以及", "或", "都"} {
		if strings.HasPrefix(second, prefix) {
			return first + second
		}
	}
	return first + "，" + second
}

func hasHeadingJoinPunctuation(text string) bool {
	for _, suffix := range []string{"，", ",", "、", "：", ":", "；", ";", "—", "-"} {
		if strings.HasSuffix(text, suffix) {
			return true
		}
	}
	return false
}

func blocksFromRoleDecisions(decisions []RoleDecision) []Block {
	keepSourceTightness(decisions)
	out := make([]Block, 0, len(decisions))
	for _, d := range decisions {
		out = append(out, d.Block)
	}
	emphasizeAgainstBody(out)
	return out
}

func firstBodyFlowIndex(profile articleProfile) int {
	first := -1
	for idx := range profile.bodyFlow {
		if first == -1 || idx < first {
			first = idx
		}
	}
	return first
}

func isBodyFlowObservation(obs ObservedBlock) bool {
	if obs.RawKind != "text" || obs.TextLen == 0 || obs.CaptionProof != CaptionProofNone ||
		obs.ImageSourceLine || obs.ReferenceHead {
		return false
	}
	if obs.BaseBlock.K == "bq" || obs.BaseBlock.K == "li" || isStandaloneHeadingObservation(obs) {
		return false
	}
	if obs.TextLen > 40 || sentenceEndsLikeProse(obs.Text) {
		return true
	}
	return obs.BaseBlock.K == "txt" && !obs.Centered && !obs.MutedOrSmallStyle && obs.TextLen >= 18
}

type markerSize struct {
	width string
	ratio float64
}

// 问句通常算正文。只有同篇出现过同尺寸的章节图，且居中短问句后紧跟正文，才按标题排。
func isQuestionUnderSectionMarker(marker, title ObservedBlock, profile articleProfile) bool {
	return profile.sectionMarkers[markerSize{marker.BaseBlock.DataW, marker.ImageRatio}] &&
		title.Centered && !title.MutedOrSmallStyle && title.TextLen <= 30 && isSectionHeaderCandidate(title) &&
		title.CaptionProof == CaptionProofNone && !classListSignalsCaption(title.Classes) && !blocksCaptionAssociationAsArticleCredit(title.Text) &&
		(strings.HasSuffix(title.Text, "？") || strings.HasSuffix(title.Text, "?"))
}

func collectSectionHeaderGroup(observed []ObservedBlock, profile articleProfile, markerIdx int) []int {
	var titles []int
	next := nextMeaningfulIndex(observed, markerIdx)
	for next >= 0 && len(titles) < 2 {
		obs := observed[next]
		if obs.RawKind != "text" {
			return nil
		}
		if profile.bodyFlow[obs.Index] {
			if len(titles) == 0 && isQuestionUnderSectionMarker(observed[markerIdx], obs, profile) {
				if after := nextMeaningfulIndex(observed, next); after >= 0 && profile.bodyFlow[observed[after].Index] {
					return []int{obs.Index}
				}
			}
			if len(titles) > 0 {
				if sectionHeaderGroupHasEvidence(observed[markerIdx], observed, titles) {
					return titles
				}
			}
			return nil
		}
		if !isSectionHeaderCandidate(obs) {
			return nil
		}
		titles = append(titles, obs.Index)
		following := nextMeaningfulIndex(observed, next)
		if following < 0 {
			return nil
		}
		if observed[following].RawKind == "text" && profile.bodyFlow[observed[following].Index] {
			if sectionHeaderGroupHasEvidence(observed[markerIdx], observed, titles) {
				return titles
			}
			return nil
		}
		next = following
	}
	return nil
}

// 标题模板常把章节号单独排一行、下一行才是标题：135 编辑器把 14px 白字「01」叠在小底图上、
// 标题 17px 加粗（零售圈《山姆悄悄布局了四家"县级"店》），灵兽是大字「1」接加粗标题。
// 两行都认成小标题、各占一块（章节号块只有号）：FBIF 照原样排成紧挨的两行，
// FoodTalks、第三方平台去掉号，FoodTalks食品资讯换成饼干序号图（isSectionNumberHeading）。
var sectionNumberLineRe = regexp.MustCompile(`(?i)^(?:part\s*\.?\s*)?(?:0?\d{1,2}|[一二三四五六七八九十]{1,3})$`)

func sectionNumberTitle(observed []ObservedBlock, i int) int {
	if observed[i].RawKind != "text" || !sectionNumberLineRe.MatchString(observed[i].Text) {
		return -1
	}
	next := nextMeaningfulIndex(observed, i)
	if next < 0 || !isSectionHeaderCandidate(observed[next]) || !hasSectionHeaderSignal(observed[next]) ||
		sectionNumberLineRe.MatchString(observed[next].Text) {
		return -1
	}
	return next
}

func isSectionHeaderCandidate(obs ObservedBlock) bool {
	if obs.RawKind != "text" || obs.TextLen == 0 || obs.TextLen > 40 {
		return false
	}
	if obs.ImageSourceLine || obs.ReferenceHead || obs.ReferenceItem || obs.ReferenceContinue ||
		isPrefaceMetadataLine(obs.Text) || blocksCaptionAssociationAsArticleCredit(obs.Text) {
		return false
	}
	if obs.BodyLikeEnding {
		return false
	}
	return true
}

func sectionHeaderGroupHasEvidence(marker ObservedBlock, observed []ObservedBlock, titles []int) bool {
	if isFlatSectionMarkerCandidate(marker) && len(titles) > 0 &&
		titles[0] >= 0 && titles[0] < len(observed) &&
		!observed[titles[0]].MutedOrSmallStyle {
		return true
	}
	for _, idx := range titles {
		if idx >= 0 && idx < len(observed) && hasSectionHeaderSignal(observed[idx]) {
			return true
		}
	}
	return false
}

func isDecorativeMarkerCandidate(obs ObservedBlock) bool {
	if obs.RawKind != "media" {
		return false
	}
	return obs.ImageRatio == 0 || obs.ImageRatio <= 0.33
}

func isFlatSectionMarkerCandidate(obs ObservedBlock) bool {
	return obs.ImageRatio > 0 && isDecorativeMarkerCandidate(obs) && obs.ImageRatio <= 0.13
}

func isConfirmedSectionMarkerMedia(observed []ObservedBlock, profile articleProfile, markerIdx int) bool {
	return markerIdx >= 0 && markerIdx < len(observed) &&
		isDecorativeMarkerCandidate(observed[markerIdx]) &&
		len(collectSectionHeaderGroup(observed, profile, markerIdx)) > 0
}

func hasSectionHeaderSignal(obs ObservedBlock) bool {
	if obs.HeadingFontSize {
		return true
	}
	for _, s := range obs.TextStyles {
		if s.ColorSet && !isGreyHex(s.Color) {
			return true
		}
		if s.FontWeightBold || s.BoldTag {
			return true
		}
	}
	if obs.Style.ColorSet && !isGreyHex(obs.Style.Color) {
		return true
	}
	return obs.Style.FontWeightBold || obs.Style.BoldTag
}

func previousMeaningfulIndex(observed []ObservedBlock, i int) int {
	for j := i - 1; j >= 0; j-- {
		if observed[j].RawKind != "" {
			return j
		}
	}
	return -1
}

func nextMeaningfulIndex(observed []ObservedBlock, i int) int {
	for j := i + 1; j < len(observed); j++ {
		if observed[j].RawKind != "" {
			return j
		}
	}
	return -1
}

func blockFromRoleDecision(obs ObservedBlock, role string) Block {
	b := obs.BaseBlock
	switch role {
	case "h":
		b.K = "h"
		b.Level = headingLevelFromTag(obs.Tag)
		if isSiteSecondaryHeadingText(obs.Text) {
			// 网站二级标题（（一）/ 1、2、3）固定 level=3。公众号渲染器不读 Level，
			// 网站按 h3 输出（第三方平台按加粗段），避免被收成一级目录。
			b.Level = 3
		}
		b.Text = obs.Text
		b.Runs = nil
	case "cap":
		b.K = "cap"
		b.Text = obs.Text
		b.Runs = nil
	case "txt":
		b.K = "txt"
		b.Text = ""
		if len(b.Runs) == 0 && obs.Text != "" {
			b.Runs = []Run{{Type: "txt", Text: obs.Text}}
		}
	}
	return b
}

// headingLevelFromTag preserves explicit source semantics for the website
// renderer. Heuristically detected visual headings intentionally return zero
// so existing account renderers can keep applying their own default level.
func headingLevelFromTag(tag string) int {
	switch strings.ToLower(strings.TrimSpace(tag)) {
	case "h1", "h2":
		return 2
	case "h3":
		return 3
	case "h4", "h5", "h6":
		return 4
	default:
		return 0
	}
}

// isSiteSecondaryHeadingText 判定网站二级标题：括号序号「（一）」或阿拉伯数字
// 「1、」「2.」「1）」后跟正文。一级是「一、二、三」或无序号章节句，不在此列。
// 「.」后紧挨数字是小数点（「1.8万家店」「3.9元」，#199、#218），隔了空格就是序号
// （「3. 108种茶」，#292）。与 public/js/heading-detect.js 同一口径。
var siteParenHeadingRe = regexp.MustCompile(`^[（(]\s*(?:[一二三四五六七八九十]+|[0-9]+)\s*[)）]`)

var siteArabicHeadingRe = regexp.MustCompile(`^\d+\s*[、.．)）]\s*\S`)

var siteDecimalRe = regexp.MustCompile(`^\d+\s*[.．]\d`)

func isSiteSecondaryHeadingText(text string) bool {
	t := strings.TrimSpace(text)
	if t == "" {
		return false
	}
	return siteParenHeadingRe.MatchString(t) ||
		siteArabicHeadingRe.MatchString(t) && !siteDecimalRe.MatchString(t)
}

// 参考来源识别：头部「参考来源：/参考资料：」、条目「[n]」、说明延续行「— – ─ -」开头。
var refSectionHeadRe = regexp.MustCompile(`^参考(?:来源|资料)[：:]?\s*$`)

var refItemRe = regexp.MustCompile(`^\[\d+\]`)

var refContinuationRe = regexp.MustCompile(`^[—–─-]`)
