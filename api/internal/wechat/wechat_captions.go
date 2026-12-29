package wechat

// wechat_captions.go — 哪段字是哪张图的图注、图片来源、题图署名（红线 16：图片→图注→图片来源连续归图注）。

import (
	"regexp"
	"strings"

	"golang.org/x/net/html"

	"fbif-wechat-layout/api/internal/plaintext"
)

type CaptionProof uint8

const (
	CaptionProofNone CaptionProof = iota
	CaptionProofFigcaption
	CaptionProofAriaDescribedBy
	CaptionProofLegacyAssociation
)

type captionDOMIndex struct {
	nodeIDs          map[*html.Node]int
	mediaIDs         map[*html.Node]int
	figureMediaIDs   map[*html.Node][]int
	describedByMedia map[string][]int
	elementIDCounts  map[string]int
}

func buildCaptionDOMIndex(root *html.Node) *captionDOMIndex {
	idx := &captionDOMIndex{
		nodeIDs:          map[*html.Node]int{},
		mediaIDs:         map[*html.Node]int{},
		figureMediaIDs:   map[*html.Node][]int{},
		describedByMedia: map[string][]int{},
		elementIDCounts:  map[string]int{},
	}
	nextNodeID := 1
	nextMediaID := 1
	var indexNodes func(*html.Node, *html.Node)
	indexNodes = func(n *html.Node, figure *html.Node) {
		if n.Type == html.ElementNode {
			idx.nodeIDs[n] = nextNodeID
			nextNodeID++
			if elementID := strings.TrimSpace(plaintext.Attr(n, "id")); elementID != "" {
				idx.elementIDCounts[elementID]++
			}
			if strings.EqualFold(n.Data, "figure") {
				figure = n
			}
			if _, src := mediaSourceForNode(n); src != "" {
				idx.mediaIDs[n] = nextMediaID
				if figure != nil {
					idx.figureMediaIDs[figure] = append(idx.figureMediaIDs[figure], nextMediaID)
				}
				nextMediaID++
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			indexNodes(c, figure)
		}
	}
	indexNodes(root, nil)

	for node, mediaID := range idx.mediaIDs {
		for _, targetID := range strings.Fields(plaintext.Attr(node, "aria-describedby")) {
			idx.describedByMedia[targetID] = appendUniqueInt(idx.describedByMedia[targetID], mediaID)
		}
	}
	return idx
}

func singleMediaID(ids []int) (int, bool) {
	if len(ids) != 1 || ids[0] <= 0 {
		return 0, false
	}
	return ids[0], true
}

func (idx *captionDOMIndex) captionEvidenceForNode(n *html.Node) (proof CaptionProof, scopeID, mediaID int) {
	if idx == nil || n == nil {
		return CaptionProofNone, 0, 0
	}
	if figcaption := nearestElement(n, "figcaption"); figcaption != nil {
		if figure := nearestElement(figcaption.Parent, "figure"); figure != nil {
			if boundMediaID, ok := singleMediaID(idx.figureMediaIDs[figure]); ok {
				return CaptionProofFigcaption, idx.nodeIDs[figcaption], boundMediaID
			}
		}
	}
	for cur := n; cur != nil; cur = cur.Parent {
		if cur.Type != html.ElementNode {
			continue
		}
		targetID := strings.TrimSpace(plaintext.Attr(cur, "id"))
		if targetID == "" || idx.elementIDCounts[targetID] != 1 {
			continue
		}
		if boundMediaID, ok := singleMediaID(idx.describedByMedia[targetID]); ok {
			return CaptionProofAriaDescribedBy, idx.nodeIDs[cur], boundMediaID
		}
	}
	return CaptionProofNone, 0, 0
}

type CaptionBinding struct {
	TextIndex int
	MediaID   int
	ScopeID   int
	Proof     CaptionProof
	Reason    roleReason
}

// captionStructureObservation is a deliberate type barrier: the proof stage
// cannot access text, classes, color, font size, alignment or adjacency.
type captionStructureObservation struct {
	TextIndex int
	MediaID   int
	ScopeID   int
	Proof     CaptionProof
}

// inCaptionStyledRunAfterMedia: observed[i] and every text between it and the
// media item before it are centered and muted/small, i.e. a caption block.
func inCaptionStyledRunAfterMedia(observed []ObservedBlock, i int) bool {
	for k := i; k >= 0; k = previousMeaningfulIndex(observed, k) {
		obs := observed[k]
		if obs.RawKind == "media" {
			return k != i
		}
		if obs.RawKind != "text" || !obs.Centered || !obs.MutedOrSmallStyle {
			return false
		}
	}
	return false
}

func projectCaptionStructure(observed []ObservedBlock) []captionStructureObservation {
	structure := make([]captionStructureObservation, 0, len(observed))
	for _, obs := range observed {
		if obs.RawKind != "text" {
			continue
		}
		structure = append(structure, captionStructureObservation{
			TextIndex: obs.Index,
			MediaID:   obs.MediaID,
			ScopeID:   obs.CaptionScopeID,
			Proof:     obs.CaptionProof,
		})
	}
	return structure
}

// proveCaptionBindings is intentionally restricted by its input type to DOM
// relationships. Visual style, text content, adjacency and class names cannot
// be consulted here and therefore cannot create cap.
func proveCaptionBindings(structure []captionStructureObservation) map[int]CaptionBinding {
	bindings := map[int]CaptionBinding{}
	for _, obs := range structure {
		if obs.Proof == CaptionProofNone || obs.ScopeID <= 0 || obs.MediaID <= 0 {
			continue
		}
		bindings[obs.TextIndex] = CaptionBinding{
			TextIndex: obs.TextIndex,
			MediaID:   obs.MediaID,
			ScopeID:   obs.ScopeID,
			Proof:     obs.Proof,
			Reason:    captionProofReason(obs.Proof),
		}
	}
	return bindings
}

// inferCompatibleCaptionBindings preserves the caption forms supported before
// explicit DOM bindings were introduced. Unlike the old global caption flag,
// every inferred group is attached to one concrete media block, is stopped by
// article-local body typography, and cannot cross another media boundary.
func inferCompatibleCaptionBindings(
	observed []ObservedBlock,
	profile articleProfile,
	explicit map[int]CaptionBinding,
	opts articleBlockOptions,
) map[int]CaptionBinding {
	bindings := make(map[int]CaptionBinding, len(explicit))
	explicitMedia := map[int]bool{}
	for index, binding := range explicit {
		bindings[index] = binding
		explicitMedia[binding.MediaID] = true
	}

	for mediaIndex, media := range observed {
		if media.RawKind != "media" || media.MediaID <= 0 || explicitMedia[media.MediaID] ||
			isConfirmedSectionMarkerMedia(observed, profile, mediaIndex) {
			continue
		}
		textIndex := nextMeaningfulIndex(observed, mediaIndex)
		if textIndex < 0 {
			continue
		}
		if _, alreadyBound := bindings[textIndex]; alreadyBound {
			continue
		}
		if observed[textIndex].RawKind != "text" ||
			isSlashSourceBeforeArticleCredit(observed, textIndex) ||
			!isCompatibleCaptionFirstLine(media, observed[textIndex], profile, opts) {
			continue
		}

		scopeID := media.NodeID
		if scopeID <= 0 {
			scopeID = media.Index + 1
		}
		first := observed[textIndex]
		bindings[textIndex] = CaptionBinding{
			TextIndex: textIndex,
			MediaID:   media.MediaID,
			ScopeID:   scopeID,
			Proof:     CaptionProofLegacyAssociation,
			Reason:    compatibleCaptionReason(first, false),
		}
		// A source line is a natural terminal for a caption group. This keeps
		// the following body from inheriting caption state.
		if endsCaptionGroup(first) {
			continue
		}

		for next := nextMeaningfulIndex(observed, textIndex); next >= 0; next = nextMeaningfulIndex(observed, next) {
			if _, alreadyBound := bindings[next]; alreadyBound {
				break
			}
			candidate := observed[next]
			if candidate.RawKind != "text" ||
				isSlashSourceBeforeArticleCredit(observed, next) ||
				!isCompatibleCaptionContinuation(candidate, profile, opts) {
				break
			}
			bindings[next] = CaptionBinding{
				TextIndex: next,
				MediaID:   media.MediaID,
				ScopeID:   scopeID,
				Proof:     CaptionProofLegacyAssociation,
				Reason:    compatibleCaptionReason(candidate, true),
			}
			if endsCaptionGroup(candidate) {
				break
			}
		}
	}
	return bindings
}

// endsCaptionGroup: a source line closes the caption group. 「图为…」 is a
// description that also signals a caption, but the source line may still
// follow it (#178: 图为…效果图 → 图片来源：…).
func endsCaptionGroup(obs ObservedBlock) bool {
	return obs.ImageSourceLine && !strings.HasPrefix(trimCreditLead(obs.Text), "图为")
}

func isCompatibleCaptionTextCandidate(obs ObservedBlock, profile articleProfile) bool {
	return obs.RawKind == "text" && obs.TextLen > 0 && !profile.refFlow[obs.Index] &&
		!blocksCaptionAssociationAsArticleCredit(obs.Text) && !isStandaloneHeadingObservation(obs)
}

func isCompatibleCaptionFirstLine(media ObservedBlock, obs ObservedBlock, profile articleProfile, opts articleBlockOptions) bool {
	if !isCompatibleCaptionTextCandidate(obs, profile) {
		return false
	}
	if obs.ImageSourceLine || classListSignalsCaption(obs.Classes) {
		return true
	}
	if matchesArticleBodyVisual(obs, profile) {
		return false
	}
	if obs.MutedOrSmallStyle {
		return obs.TextLen <= opts.CaptionStrongMaxChars
	}
	if obs.BodyLikeEnding {
		return false
	}
	if obs.HeadingFontSize || media.ImageRatio <= 0 || !obs.Centered {
		return false
	}
	return obs.TextLen <= min(opts.CaptionMaxChars, opts.CaptionCenterMaxChars)
}

func isCompatibleCaptionContinuation(obs ObservedBlock, profile articleProfile, opts articleBlockOptions) bool {
	if !isCompatibleCaptionTextCandidate(obs, profile) {
		return false
	}
	if obs.ImageSourceLine || classListSignalsCaption(obs.Classes) {
		return true
	}
	if matchesArticleBodyVisual(obs, profile) {
		return false
	}
	return obs.MutedOrSmallStyle && obs.TextLen <= opts.CaptionStrongMaxChars
}

func compatibleCaptionReason(obs ObservedBlock, continuation bool) roleReason {
	if continuation {
		return roleReasonMediaCaptionContinuation
	}
	if obs.ImageSourceLine {
		return roleReasonSourceAfterContentImage
	}
	return roleReasonMediaCaption
}

// 「题图｜视觉中国」说的是文章第一张图（题图、头图），原文常把它和作者、编辑排在开头那组署名里，
// 不挨着图（#418 图、出品、作者、编辑、题图；#427 图、导语、作者、编辑、题图）。认成第一张图的图片来源
// （红线 16），排的时候挪到那张图下面（placeHeadImageCredit），原文写明同属这张图的前后几行、紧跟着的
// 「图片来源：X」一起挪。
// 只认：第一个媒体是图片且在它前面、中间没有第二个媒体；原文写明它是这张图的说明，或它在开头署名组里
// （inHeadCreditGroup）。正文里的「封面图：…」小标题不算，前面没图的（说的是只当封面那张）照旧不动。
// 和这张图原有的图注算一组，字数照普通图注的上限（先绑再限）。
func bindHeadImageCredit(observed []ObservedBlock, bindings map[int]CaptionBinding) map[int]CaptionBinding {
	first := -1
	for i, obs := range observed {
		switch obs.RawKind {
		case "media":
			if first >= 0 || obs.MediaID <= 0 || obs.BaseBlock.K != "img" {
				return bindings
			}
			first = i
		case "text":
			if first < 0 {
				continue
			}
			bound, ok := bindings[i]
			// 已被图注规则直接挂在图下的「图片来源：X」保留原 Reason；只补捞被开头署名组隔开、尚未绑定图片的「图片来源：X」。
			isHeadImgCredit := isHeadImageCreditLine(obs.Text) ||
				(!ok && imageSourceCreditRE.MatchString(trimCreditLead(obs.Text)) && inHeadCreditGroup(observed, bindings, i, first))
			if !isHeadImgCredit {
				continue
			}
			media := observed[first]
			switch {
			case ok && bound.MediaID != media.MediaID:
				return bindings // 原文挂在别的图上的不动
			case !ok && !inHeadCreditGroup(observed, bindings, i, first):
				continue
			case !ok:
				bound = CaptionBinding{TextIndex: i, MediaID: media.MediaID, ScopeID: captionScopeFor(media, bindings),
					Proof: CaptionProofLegacyAssociation}
			}
			if bindings == nil {
				bindings = map[int]CaptionBinding{}
			}
			bound.Reason = roleReasonHeadImageCredit
			bindings[i] = bound
			for j := previousMeaningfulIndex(observed, i); j > first && observed[j].RawKind == "text"; j = previousMeaningfulIndex(observed, j) {
				prev, ok := bindings[j]
				if !ok || prev.MediaID != media.MediaID {
					break
				}
				prev.Reason = roleReasonHeadImageCredit
				bindings[j] = prev
			}
			for j := nextMeaningfulIndex(observed, i); j >= 0 && observed[j].RawKind == "text"; j = nextMeaningfulIndex(observed, j) {
				next, ok := bindings[j]
				if ok && next.MediaID != media.MediaID {
					break
				}
				if !ok {
					if !imageSourceCreditRE.MatchString(trimCreditLead(observed[j].Text)) {
						break
					}
					next = CaptionBinding{TextIndex: j, MediaID: media.MediaID, ScopeID: bound.ScopeID, Proof: CaptionProofLegacyAssociation}
				}
				next.Reason = roleReasonHeadImageCredit
				bindings[j] = next
			}
			return bindings
		}
	}
	return bindings
}

// captionScopeFor 这张图的图注组：已有图注就跟它们算一组（字数一起算），没有就按图自己的节点。
func captionScopeFor(media ObservedBlock, bindings map[int]CaptionBinding) int {
	at := -1
	for i, b := range bindings {
		if b.MediaID == media.MediaID && (at < 0 || i < at) {
			at = i
		}
	}
	if at >= 0 {
		return bindings[at].ScopeID
	}
	if media.NodeID > 0 {
		return media.NodeID
	}
	return media.Index + 1
}

// placeHeadImageCredit 把认成题图来源的那几行（照原来的先后）挪到第一张图和它原有图注的后面。
func placeHeadImageCredit(decisions []RoleDecision, observed []ObservedBlock) []RoleDecision {
	var credits []RoleDecision
	rest := make([]RoleDecision, 0, len(decisions))
	for _, d := range decisions {
		if d.Role == "cap" && d.Reason == roleReasonHeadImageCredit {
			credits = append(credits, d)
			continue
		}
		rest = append(rest, d)
	}
	if len(credits) == 0 {
		return decisions
	}
	mediaID := credits[0].MediaID
	to := -1
	for i, d := range rest {
		if d.Index < len(observed) && observed[d.Index].RawKind == "media" && observed[d.Index].MediaID == mediaID {
			to = i + 1
			break
		}
	}
	if to < 0 {
		return decisions
	}
	for to < len(rest) && rest[to].Role == "cap" && rest[to].MediaID == mediaID && rest[to].Index < credits[0].Index {
		to++
	}
	out := make([]RoleDecision, 0, len(decisions))
	out = append(out, rest[:to]...)
	out = append(out, credits...)
	return append(out, rest[to:]...)
}

// headImageCreditLabel 题图来源的开头；外发缩写图注时也靠它认出来源、原样保留（publish_external_captions.go）。
const headImageCreditLabel = `(?:题图|头图|封面图)\s*[：:｜|丨/／]`

var headImageCreditRE = regexp.MustCompile(`^` + headImageCreditLabel + `\s*\S`)

func isHeadImageCreditLine(text string) bool {
	return headImageCreditRE.MatchString(trimCreditLead(text))
}

// headCreditScanBlocks 开头署名组只看前 5 段文字（图注不算），和网站认开头署名一样
// （public/js/rule-behavior-foodtalks.js HEAD_CREDIT_SCAN）。
const headCreditScanBlocks = 5

var (
	headCreditLineRE = regexp.MustCompile(tailCreditRegexDefault)
	// 题图行后面一起挪的图片来源要带冒号竖线（「图片来源：品牌档案馆」），「图片来源是否合法…」这类正文不算。
	imageSourceCreditRE = regexp.MustCompile(`^(?:图片来源|图源)\s*[：:｜|丨/／]`)
	// 署名与声明行绝不当作图片说明：冒号/竖线认全部职务，斜杠只认明确作者/编辑词且无句末标点（兼容「撰文/赵辉，编辑/蔡建桢」合行）。
	// 不含「来源/出处」和单独的「出品/…」，以免拆掉图表来源图注或误伤「出品/品控流程标准化」等标题。
	articleCreditBlockCaptionRE = regexp.MustCompile(`^(?:(?:作者|撰文|撰稿|文|编辑|编审|责编|责任编辑|主编|总编辑|美编|出品|策划|监制|统筹|审校|校对|翻译|编译|采访|声明)\s*[：:｜|丨]\s*\S|(?:作者|撰文|撰稿|文|编辑|编审|责编|主编)\s*[/／]\s*[^。！？!?，,；;]{1,24}(?:[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校)\s*[：:｜|丨/／]\s*[^。！？!?，,；;]{1,24})*$)`)
	// 开头署名与出处元数据行：既不归图注，也不升章节标题。
	prefaceMetadataLineRE = regexp.MustCompile(`^(?:(?:来源|出处|作者|撰文|撰稿|文|编辑|编审|责编|责任编辑|主编|总编辑|美编|出品|策划|监制|统筹|审校|校对|翻译|编译|采访)\s*[：:｜|丨]\s*\S|(?:作者|撰文|撰稿|文|编辑|编审|责编|主编)\s*[/／]\s*[^。！？!?，,；;]{1,24}(?:[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校)\s*[：:｜|丨/／]\s*[^。！？!?，,；;]{1,24})*$)`)
	// 斜线出品/来源行仅在紧邻后续明确作者/编辑署名行时（如「出品/联商专栏 → 撰文/林尚」）不当作图片说明。
	slashSourceLineRE = regexp.MustCompile(`^(?:出品|来源|出处)\s*[/／]\s*[^。！？!?，,；;]{1,24}$`)
)

func isSlashSourceBeforeArticleCredit(observed []ObservedBlock, i int) bool {
	if i < 0 || i >= len(observed) || !slashSourceLineRE.MatchString(trimCreditLead(observed[i].Text)) {
		return false
	}
	next := nextMeaningfulIndex(observed, i)
	return next >= 0 && observed[next].RawKind == "text" && blocksCaptionAssociationAsArticleCredit(observed[next].Text)
}

func isHeadCreditLine(text string) bool {
	return headCreditLineRE.MatchString(trimCreditLead(text))
}

func isHeadCreditGroupLine(text string) bool {
	return isHeadCreditLine(text) || blocksCaptionAssociationAsArticleCredit(text)
}

// inHeadCreditGroup 题图行在开头署名那组里：前面的正文（署名行、图注不算）不到 5 段，紧跟第一张图（或它的图注），
// 或前后挨着一行署名（作者、编辑、责编、出品、合行斜线署名…，冒号竖线斜杠都认）。
func inHeadCreditGroup(observed []ObservedBlock, bindings map[int]CaptionBinding, i, first int) bool {
	texts := 0
	for j := 0; j < i; j++ {
		if _, isCap := bindings[j]; !isCap && observed[j].RawKind == "text" && strings.TrimSpace(observed[j].Text) != "" &&
			!isHeadCreditGroupLine(observed[j].Text) {
			texts++
		}
	}
	if texts >= headCreditScanBlocks {
		return false
	}
	prev := previousMeaningfulIndex(observed, i)
	if b, ok := bindings[prev]; prev == first || (ok && b.MediaID == observed[first].MediaID) {
		return true
	}
	for _, j := range []int{prev, nextMeaningfulIndex(observed, i)} {
		if j >= 0 && observed[j].RawKind == "text" && isHeadCreditGroupLine(observed[j].Text) {
			return true
		}
	}
	return false
}

func blocksCaptionAssociationAsArticleCredit(text string) bool {
	return articleCreditBlockCaptionRE.MatchString(trimCreditLead(text))
}

type captionGroupKey struct {
	MediaID int
	ScopeID int
}

type captionLimitState struct {
	Started bool
	Closed  bool
	Chars   int
	Limit   int
}

// applyCaptionLengthLimits runs after a caption has been attached to one media
// item. Once that scope exceeds either its per-block or cumulative limit, the
// rest of the scope stays txt.
func applyCaptionLengthLimits(observed []ObservedBlock, proven map[int]CaptionBinding, opts articleBlockOptions) map[int]CaptionBinding {
	bounded := map[int]CaptionBinding{}
	states := map[captionGroupKey]captionLimitState{}
	for _, obs := range observed {
		binding, ok := proven[obs.Index]
		if !ok {
			continue
		}
		key := captionGroupKey{MediaID: binding.MediaID, ScopeID: binding.ScopeID}
		state := states[key]
		if state.Closed {
			continue
		}
		blockLimit := captionTextCharLimit(obs, opts)
		if !state.Started {
			state.Started = true
			state.Limit = blockLimit
		}
		if obs.TextLen == 0 || obs.TextLen > blockLimit || state.Chars+obs.TextLen > state.Limit {
			state.Closed = true
			states[key] = state
			continue
		}
		bounded[obs.Index] = binding
		state.Chars += obs.TextLen
		states[key] = state
	}
	return bounded
}

func captionProofReason(proof CaptionProof) roleReason {
	switch proof {
	case CaptionProofFigcaption:
		return roleReasonFigcaption
	case CaptionProofAriaDescribedBy:
		return roleReasonAriaDescribedBy
	case CaptionProofLegacyAssociation:
		return roleReasonMediaCaption
	default:
		return ""
	}
}

// captionTextCharLimit applies only after a caption has been attached to one
// media item. Muted/small visual styling selects the documented relaxed ceiling.
func captionTextCharLimit(obs ObservedBlock, opts articleBlockOptions) int {
	if obs.MutedOrSmallStyle {
		return opts.CaptionStrongMaxChars
	}
	return opts.CaptionMaxChars
}

func isPrefaceMetadataLine(text string) bool {
	return prefaceMetadataLineRE.MatchString(trimCreditLead(text))
}

func isImageSourceLine(text string) bool {
	t := trimCreditLead(strings.ToLower(text))
	return strings.HasPrefix(t, "图片来源") ||
		strings.HasPrefix(t, "图源") ||
		strings.HasPrefix(t, "图为") ||
		strings.HasPrefix(t, "图片源") ||
		strings.HasPrefix(t, "image source") ||
		strings.HasPrefix(t, "photo source") ||
		strings.HasPrefix(t, "source:")
}

func classListSignalsCaption(classes []string) bool {
	for _, className := range classes {
		if classSignalsCaption(className) {
			return true
		}
	}
	return false
}

func classSignalsCaption(className string) bool {
	lower := strings.ToLower(className)
	return strings.Contains(lower, "caption") ||
		strings.Contains(lower, "img_des") ||
		strings.Contains(lower, "imgdesc")
}

// trimCreditLead 去掉首尾空白和行首的括号：署名、图片来源、图注常写成「（图片来源：X）」「【作者】」。
func trimCreditLead(text string) string {
	return strings.TrimLeft(strings.TrimSpace(text), "（([【 ")
}
