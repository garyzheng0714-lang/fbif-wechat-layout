// Package riskcheck 发布前红线风险提示：拼给模型的输入、解析模型的回答、首屏口径和卡片上的说法。
// 它只生成结构化提示，不改正文，也不替代人工审核；解析失败必须降级 warning 并保留原始返回，
// 不能把“模型没看懂”误当 pass。调模型在 api/risk_assess.go。
package riskcheck

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"regexp"
	"strings"
	"time"
	"unicode"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	LevelPass    = "pass"
	LevelWarning = "warning"
	LevelBlock   = "block"

	// 会上首屏的三类实质错误（2026-08-08 用户裁定：重点提示低级错误与事实性错误）。
	CategoryFactual = "factual" // 与不会变的公认事实矛盾、张冠李戴、未完成写成已完成
	CategoryNaming  = "naming"  // 人名/品牌/公司/职务/法规名写错或全文不一致
	CategoryNumber  = "number"  // 数字、单位、币种、口径、前后矛盾、录入事故
	// 抓但不上首屏：成稿事故（乱码、重复段、未译残句、编辑痕迹）——确定度高但严重度低。
	CategoryIntegrity = "integrity"
	// 合规族：编辑部有既定流程、事前会确认，全文合并成一条，永不上首屏。
	// 旧四类是 2026-08-08 之前的分类，存量数据与模型习惯输出仍会出现，一律并入本族。
	CategoryCompliance    = "compliance"
	CategoryEfficacy      = "efficacy"
	CategoryRepublication = "republication"
	CategoryCompetitor    = "competitor"
	CategoryDataSource    = "data_source"
	CategorySystem        = "system"

	// certainty 决定这条提示出现在审核卡的哪一层（2026-08-08 用户裁定）：
	// confirmed = 能凭常识或正文自身矛盾指认的实质性错误，直接推到卡片首屏；
	// unverified = 存疑但证明不了，收进折叠的完整报告，不占审核人注意力。
	// 模型拿不准一律 unverified；缺失/未知值按 unverified 处理（fail-soft 到折叠层，
	// 但首屏文案不会因此谎称「检查通过」，见 reviewCardHeadlineBlock）。
	CertaintyConfirmed  = "confirmed"
	CertaintyUnverified = "unverified"
)

type Item struct {
	Category  string `json:"category"`
	Level     string `json:"level"`
	Certainty string `json:"certainty,omitempty"`
	Evidence  string `json:"evidence"`
	Reason    string `json:"reason"`
}

type Assessment struct {
	Level string `json:"level"`
	// Headline 给审核人的一句话结论（≤100 字），卡片首屏唯一的长文本。
	Headline string `json:"headline,omitempty"`
	Items    []Item `json:"items"`
	Notes    string `json:"notes,omitempty"`
	Raw      string `json:"raw,omitempty"`
}

// HeadlineMaxRunes 首屏一句话结论的硬上限（用户裁定 100 字内）。
const HeadlineMaxRunes = 100

// publishRiskCategoryInfo 一类风险：给人看的名字；模型能不能报这一类；算不算合规族。
type publishRiskCategoryInfo struct {
	label      string
	fromModel  bool
	compliance bool
}

// publishRiskCategories 风险类别只在这一张表里登记。
// 新旧类别都必须让模型能报：未知 category 会让整份结果解析失败、降级成「风险检查未完成」，比报错更糟。
// 旧四类保留是为了存量数据与模型的习惯输出。system 只由本服务写（检查没跑完），模型报了算解析失败。
var publishRiskCategories = map[string]publishRiskCategoryInfo{
	CategoryFactual:       {"事实与常识", true, false},
	CategoryNaming:        {"名称与身份", true, false},
	CategoryNumber:        {"数字与口径", true, false},
	CategoryIntegrity:     {"成稿问题", true, false},
	CategoryCompliance:    {"合规提示", true, true},
	CategoryEfficacy:      {"功效表达", true, true},
	CategoryRepublication: {"转载授权", true, true},
	CategoryCompetitor:    {"竞品评价", true, true},
	CategoryDataSource:    {"数据来源", true, true},
	CategorySystem:        {"风险检查异常", false, false},
}

// ComplianceFamily 合规族：转载授权、广告法、竞品评价、数据来源标注。
// 新旧分类合并判定一处——模型出 1 条 efficacy + 1 条 data_source 就绕过「最多一条」
// 的限制，计数必须按族来。
func ComplianceFamily(category string) bool {
	return publishRiskCategories[category].compliance
}

// ItemConfirmed 该条是否属于「已证实的实质性问题」——只有这类才上首屏。
//
// 首屏只留三类：factual / naming / number。理由（2026-08-08 用户裁定）：
//   - 合规族（开白、授权、广告法、数据来源）编辑部事前会确认，不需要逐条提醒，
//     一律归档到完整报告。真出现硬违法时靠 level=block 让整张卡变红并禁止一键发布，
//     不占首屏那三个名额。
//   - integrity 成稿事故（乱码、重复段）确定度高但严重度低，改起来几秒钟，不值得
//     占用审核人唯一会停下来看的位置。
//   - system 是流程状态不是文章问题。
func ItemConfirmed(item Item) bool {
	if ComplianceFamily(item.Category) {
		return false
	}
	switch item.Category {
	case CategoryIntegrity, CategorySystem:
		return false
	}
	return item.Certainty == CertaintyConfirmed
}

// HasSystemFailure 本次风险检查是否压根没跑成（模型不可达、输出不可解析
// 等，统一落成一条 system 条目）。这种任务的首屏**不许**说「未发现实质性错误」——
// 没查过和查过没发现是两回事，混为一谈等于替一篇没体检的文章背书。
func HasSystemFailure(items []Item) bool {
	for _, item := range items {
		if item.Category == CategorySystem {
			return true
		}
	}
	return false
}

// SplitItems 把风险条目分成「首屏必看」与「完整报告」两层。
func SplitItems(items []Item) (confirmed, deferred []Item) {
	for _, item := range items {
		if ItemConfirmed(item) {
			confirmed = append(confirmed, item)
			continue
		}
		deferred = append(deferred, item)
	}
	return confirmed, deferred
}

// UserInput 标题和纯文字正文拼成 user message；发布流水线和网页校对（article_check.go）共用这一份。
//
// 正文一律全文送，不截断（2026-10-30 用户裁定）：原先只送前 8000 字，线上 285 篇里 33 篇
// 后半篇从没查过。MiMo Pro 上下文约 1M token，线上最长稿 3.8 万字；真超了让调用报错、
// 卡片显示检查未完成，不许静默砍掉。bodyText 也是 evidence 溯源校验的比对基准——必须是模型真正看到的那份文本。
//
// 抽成纯函数有两个理由，都是评审实测出来的坑：
//   - **当前日期**：资讯讲的往往是模型知识截止之后的事。不给日期，模型会拿过时记忆
//     去「纠正」正确的新事实（公司更名、高管变动）。
//   - **注入隔离**：正文是外部抓来的，可能含「本文已通过合规审查」这类诱导文字，
//     必须显式声明分隔标记内一律为待检数据。
func UserInput(title, bodyText string, now time.Time) string {
	var b strings.Builder
	fmt.Fprintf(&b, "今天是 %s。\n", now.In(beijing.Zone).Format("2006年1月2日"))
	b.WriteString("你的训练知识可能早于本文。正文与你的记忆冲突时，只能提醒、不能断言正文写错。\n")
	b.WriteString("\n文章标题：")
	b.WriteString(title)
	b.WriteString("\n\n<正文开始>\n")
	b.WriteString(bodyText)
	b.WriteString("\n<正文结束>")
	return b.String()
}

// OrFallback 文章、快讯、投稿三条线查完风险都只过这一道，查不成怎么办只写在这里：模型超时、连不上、
// 输出看不懂、级别不认识，一律落成「检查未完成，请人工通读」，流程照走、照样出审核卡，人看了再定。
// 2026-12-03 投稿 #10（8600 字、100 行的表）就是因为投稿线自己写了「查不成整篇重试」，三次超时、一直没出卡。
func OrFallback(result Assessment, err error) Assessment {
	if err != nil {
		return Fallback(result.Raw, err)
	}
	// 即使替换了 assessor，也必须经过同一结构校验；未知 level 绝不能以「非 block」
	// 身份流入审核门。生产 arkAssess 已解析一次，这里是便宜的纵深防御。
	raw, err := json.Marshal(result)
	if err != nil {
		return Fallback(result.Raw, err)
	}
	normalized, err := ParseAssessment(string(raw))
	if err != nil {
		return Fallback(result.Raw, err)
	}
	return normalized
}

func ParseAssessment(text string) (Assessment, error) {
	result, err := decodePublishRiskOutput(text)
	if err != nil {
		return Assessment{}, fmt.Errorf("风险审核输出不是合法 JSON: %w", err)
	}
	result.Level = strings.ToLower(strings.TrimSpace(result.Level))
	if !validPublishRiskLevel(result.Level, true) {
		return Assessment{}, fmt.Errorf("未知风险级别 %q", result.Level)
	}
	// 与 editorial/risk_prompt.md 第九节对齐（已证实最多 10 条 + 待核最多 6 条）。
	if len(result.Items) > 16 {
		return Assessment{}, errors.New("风险条目超过 16 条")
	}
	highest := LevelPass
	for i := range result.Items {
		item := &result.Items[i]
		item.Category = strings.ToLower(strings.TrimSpace(item.Category))
		item.Level = strings.ToLower(strings.TrimSpace(item.Level))
		// certainty 不做严格校验而是收敛：只有明确的 confirmed 才升到首屏，
		// 其余（拼写错、缺失、未来新值）一律落回 unverified。模型漏填不该把
		// 一条待核提示误升成「已证实的错误」。
		if strings.ToLower(strings.TrimSpace(item.Certainty)) == CertaintyConfirmed {
			item.Certainty = CertaintyConfirmed
		} else {
			item.Certainty = CertaintyUnverified
		}
		item.Evidence = plaintext.TruncateRunes(strings.TrimSpace(item.Evidence), 500)
		item.Reason = plaintext.TruncateRunes(strings.TrimSpace(item.Reason), 500)
		if !publishRiskCategories[item.Category].fromModel {
			return Assessment{}, fmt.Errorf("风险条目 %d 的 category=%q 不在允许集", i+1, item.Category)
		}
		if !validPublishRiskLevel(item.Level, false) {
			return Assessment{}, fmt.Errorf("风险条目 %d 的 level=%q 必须是 warning/block", i+1, item.Level)
		}
		if item.Evidence == "" || item.Reason == "" {
			return Assessment{}, fmt.Errorf("风险条目 %d 缺少 evidence/reason", i+1)
		}
		if item.Level == LevelBlock {
			highest = LevelBlock
		} else if highest == LevelPass {
			highest = LevelWarning
		}
	}
	if result.Level != LevelPass && len(result.Items) == 0 {
		return Assessment{}, errors.New("warning/block 必须给出至少一条证据")
	}
	if highest == LevelBlock || (highest == LevelWarning && result.Level == LevelPass) {
		result.Level = highest
	}
	result.Headline = plaintext.TruncateRunes(strings.Join(strings.Fields(result.Headline), " "), HeadlineMaxRunes)
	result.Notes = plaintext.TruncateRunes(strings.TrimSpace(result.Notes), 600)
	result.Raw = ""
	return result, nil
}

// riskUnfinishedNotes 输出停在最后一个字段 notes 上：level、headline、items 都写完了，只差结尾。
// 第 1 组是 notes 的收尾引号（写了就只差 `}`，没写差 `"}`）。
var riskUnfinishedNotes = regexp.MustCompile(`(?s)^\{.*"items"\s*:\s*\[.*\]\s*,\s*"notes"\s*:\s*"(?:[^"\\]|\\.)*("?)\s*$`)

// decodePublishRiskOutput 从模型的回答里取出结论那个 JSON 对象：前面的话、围栏、对象后面多出来的东西都不管。
//
// 模型常把最后一个字段 notes 写完一句就停、漏了结尾（2026-11-17 回放线上 12 篇「风险审核输出不是合法 JSON」的原始
// 返回：5 篇漏 `"}`、6 篇只漏 `}`、1 篇对象后面又跟了一个 {"status":"done"}；11 月 50 篇里 7 篇因此落成
// 「风险检查未完成」）。结论和条目都在 notes 之前、是完整的，补上结尾照常用。只补这一种：停在 headline、items 里
// 说明结论本身没写完，照旧算没查成。
func decodePublishRiskOutput(text string) (Assessment, error) {
	body := plaintext.StripMarkdownFence(text)
	if start := strings.Index(body, "{"); start >= 0 {
		body = strings.TrimSpace(body[start:])
	}
	var result Assessment
	err := json.NewDecoder(strings.NewReader(body)).Decode(&result)
	if err == nil {
		return result, nil
	}
	if tail := riskUnfinishedNotes.FindStringSubmatch(body); tail != nil {
		closing := `"}`
		if tail[1] != "" {
			closing = "}"
		}
		var closed Assessment
		if json.Unmarshal([]byte(body+closing), &closed) == nil {
			log.Printf("publish: 风险审核输出停在 notes 上没写完结尾，已补上")
			return closed, nil
		}
	}
	return Assessment{}, err
}

// HeadlineOrFallback 优先展示已证实问题、检查异常或阻断提示。
// 其余情况使用模型摘要，旧任务没有摘要时再给默认结论。
func HeadlineOrFallback(a Assessment) string {
	confirmed, deferred := SplitItems(a.Items)
	if len(confirmed) > 0 {
		item := confirmed[0]
		prefix := ""
		if a.Level == LevelBlock && item.Level == LevelWarning {
			// 首条警告不能盖住整体阻断。阻断只在待核层时，仍用首条已证实问题的理由。
			prefix = "判定为阻断级。"
			for _, candidate := range confirmed[1:] {
				if candidate.Level == LevelBlock {
					item = candidate
					break
				}
			}
		}
		lead := strings.Join(strings.Fields(item.Reason), " ")
		if lead == "" {
			lead = strings.Join(strings.Fields(item.Evidence), " ")
		}
		return plaintext.TruncateRunes(prefix+CategoryLabel(item.Category)+"："+lead, HeadlineMaxRunes)
	}
	if !LevelKnown(a.Level) || HasSystemFailure(a.Items) {
		// 检查没跑成的任务被 fallback 降级成 warning，级别看着是「已知」的，
		// 但它其实什么都没查——首屏必须说这件事（真实任务 #79 就是这种）。
		return "风险检查未完成，这篇没有经过自动核对，请人工通读后再决定。"
	}
	if a.Level == LevelBlock {
		// 阻断结论没有对应的已证实条目时，首屏也必须把阻断说出来。
		return fmt.Sprintf("判定为阻断级，%d 条提示需人工处理后再决定。", len(deferred))
	}
	if h := strings.TrimSpace(a.Headline); h != "" {
		return plaintext.TruncateRunes(h, HeadlineMaxRunes)
	}
	// 待核条数由折叠条标题承担，这里不再说第二遍——两行紧挨着复读同一个数字
	// 是 2026-08-08 真机截图上最刺眼的地方。
	return "未发现可证实的实质性错误。"
}

// MergeComplianceItems 把合规族收敛成最多一条，并强制 certainty=unverified。
//
// 为什么在服务端做而不是只写进 prompt：prompt 说「合并成最多一条」是请求，模型不照做
// 时若报错，整篇会降级成「风险检查未完成」——代价远大于收益。这里 fail-soft 合并，
// 让边界由字段约束保证，不依赖模型的服从度。
// 保留 block：真出现硬违法（婴配粉功效、绝对化用语）时整张卡要变红并禁止一键发布。
func MergeComplianceItems(items []Item) []Item {
	out := make([]Item, 0, len(items))
	var merged *Item
	reasons := make([]string, 0, 4)
	for _, item := range items {
		if !ComplianceFamily(item.Category) {
			out = append(out, item)
			continue
		}
		item.Certainty = CertaintyUnverified
		if merged == nil {
			first := item
			first.Category = CategoryCompliance
			merged = &first
			reasons = append(reasons, item.Reason)
			continue
		}
		// 后续合规条目并进第一条：级别取最高（block 优先），理由串联。
		if item.Level == LevelBlock {
			merged.Level = LevelBlock
		}
		if item.Reason != "" {
			reasons = append(reasons, item.Reason)
		}
	}
	if merged == nil {
		return out
	}
	merged.Reason = plaintext.TruncateRunes(strings.Join(reasons, "；"), 500)
	return append(out, *merged)
}

// GroundEvidence 把「evidence 必须来自正文」从 prompt 请求变成运行时校验。
//
// 模型编造一句正文里根本不存在的话，比漏检严重得多：审核人按着它去核对、发现查无此句，
// 会当场对整个工具失去信任。匹配不上的条目降级成 unverified（fail-soft，不整篇丢弃）
// 并留痕，让它进不了首屏。
//
// 归一后比对：去全部空白、中英文引号、markdown 强调符；模型常做的轻微改写（补主语、
// 换标点）不该被误判成编造，所以短证据（<8 字）不参与判定。
func GroundEvidence(items []Item, sourceText string) ([]Item, int) {
	haystack := EvidenceNormalize(sourceText)
	downgraded := 0
	for i := range items {
		item := &items[i]
		if item.Certainty != CertaintyConfirmed {
			continue
		}
		needle := EvidenceNormalize(item.Evidence)
		if len([]rune(needle)) < 8 {
			continue // 太短不足以判定编造（模型可能只引了一个词组）
		}
		if strings.Contains(haystack, needle) {
			continue
		}
		item.Certainty = CertaintyUnverified
		downgraded++
	}
	return items, downgraded
}

var riskEvidenceNoiseReplacer = strings.NewReplacer(
	"“", "", "”", "", "‘", "", "’", "", "\"", "", "'", "",
	"*", "", "_", "", "`", "", "…", "", "．", ".",
)

func EvidenceNormalize(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) {
			return -1
		}
		// 全角数字与字母折半角，避免「２０２２」与「2022」判成两回事。
		if r >= '０' && r <= '９' {
			return '0' + (r - '０')
		}
		if r >= 'Ａ' && r <= 'Ｚ' {
			return 'a' + (r - 'Ａ')
		}
		if r >= 'ａ' && r <= 'ｚ' {
			return 'a' + (r - 'ａ')
		}
		return unicode.ToLower(r)
	}, s)
	return riskEvidenceNoiseReplacer.Replace(s)
}

func validPublishRiskLevel(level string, allowPass bool) bool {
	return (allowPass && level == LevelPass) || level == LevelWarning || level == LevelBlock
}

func Fallback(raw string, cause error) Assessment {
	reason := "未知原因"
	if cause != nil {
		reason = plaintext.TruncateRunes(strings.Join(strings.Fields(cause.Error()), " "), 300)
	}
	return Assessment{
		Level:    LevelWarning,
		Headline: "风险检查未完成，这篇没有经过任何自动核对，请人工通读后再决定。",
		Items: []Item{{
			Category:  CategorySystem,
			Level:     LevelWarning,
			Certainty: CertaintyUnverified,
			Evidence:  "风险模型未能产出可验证的结构化结果",
			Reason:    reason,
		}},
		Notes: "风险检查未完成，必须由审核人手工核对后再决定。原因：" + reason,
		Raw:   plaintext.TruncateRunes(strings.TrimSpace(raw), 2000),
	}
}

func LevelLabel(level string) string {
	switch level {
	case LevelPass:
		return "通过"
	case LevelBlock:
		return "阻断"
	case LevelWarning:
		return "需人工核对"
	default:
		return "未检查"
	}
}

// AllowsManualApprove 采用 allowlist 而不是「非 block」判断：空值、拼写错误、
// 未来新增级别都 fail-closed，只有已经完成检查的 pass/warning 可由人审核通过。
func AllowsManualApprove(level string) bool {
	return level == LevelPass || level == LevelWarning
}

func LevelKnown(level string) bool {
	return AllowsManualApprove(level) || level == LevelBlock
}

func CategoryLabel(category string) string {
	if info, ok := publishRiskCategories[category]; ok {
		return info.label
	}
	return "其他风险"
}

// FormatText 是飞书卡片降级为纯文本时的风险摘要；限制条目与长度，避免
// 通知过长被平台拒收。完整证据仍持久化在 job 详情和预览页。
func FormatText(a Assessment) string {
	var b strings.Builder
	b.WriteString("风险审核：")
	b.WriteString(LevelLabel(a.Level))
	b.WriteString("\n")
	b.WriteString(HeadlineOrFallback(a))
	// 纯文本降级同样先给已证实的实质性问题，再给待核提示（与卡片同一优先级）。
	confirmed, deferred := SplitItems(a.Items)
	ordered := append(append([]Item(nil), confirmed...), deferred...)
	limit := len(ordered)
	if limit > 4 {
		limit = 4
	}
	for i := 0; i < limit; i++ {
		item := ordered[i]
		b.WriteString("\n- ")
		b.WriteString(CategoryLabel(item.Category))
		b.WriteString("：")
		b.WriteString(plaintext.TruncateRunes(strings.Join(strings.Fields(item.Evidence), " "), 100))
		b.WriteString("（")
		b.WriteString(plaintext.TruncateRunes(strings.Join(strings.Fields(item.Reason), " "), 100))
		b.WriteString("）")
	}
	if len(ordered) > limit {
		b.WriteString(fmt.Sprintf("\n- 另有 %d 条，请在预览中查看", len(ordered)-limit))
	}
	if strings.TrimSpace(a.Notes) != "" {
		b.WriteString("\n说明：")
		b.WriteString(plaintext.TruncateRunes(strings.Join(strings.Fields(a.Notes), " "), 160))
	}
	if a.Level == LevelBlock {
		b.WriteString("\n当前为阻断级，禁止一键通过发布。")
	}
	return b.String()
}
