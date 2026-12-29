package main

// publish_provenance.go — 一篇是不是 FBIF 原创、转载自谁、凭什么（红线 37「原创只认明说」、红线 40 出处顺序
// 转载原号 > AI > 声明兜底）。网站来源类型、排版开头署名与文末声明、审核卡上的原创/转载、外发第三方平台都只问这里。
// 网页那半边（rule-behavior-foodtalks.js 的 isOwnAccountName、REPOST_DISCLOSURE_RE）与这里的差别记在
// testdata/twin-exams/provenance.json。

import (
	"encoding/json"
	"regexp"
	"strings"
)

// siteOwnAccounts 自家公众号名单：中台 SITE_OWN_ACCOUNTS（逗号分隔），没配用 defaultSiteOwnAccounts。
func siteOwnAccounts() map[string]bool {
	own := map[string]bool{}
	raw := siteOwnAccountsSetting()
	if raw == "" {
		raw = defaultSiteOwnAccounts
	}
	for _, name := range strings.Split(raw, ",") {
		if name = strings.TrimSpace(name); name != "" {
			own[name] = true
		}
	}
	return own
}

var explicitSiteRepostDisclosure = regexp.MustCompile(`^本文为转载文章(?:[，,：:].*)?[。.!！]?$`)

// 确定性出处声明模式（2026-08-17 运营反馈：任务 #101 天下网商转载稿 AI 漏抽出处、
// 被误判原创进独家专栏）。自家公众号转发他人文章时，正文头部/尾部惯例带这三类声明，
// 用代码直取兜底，不再全靠模型（规范 §1：能用代码就不用模型）：
//
//	「来源：天下网商（ID：xxx）」「本文来自微信公众号：小食代」「本文为新零售原创，作者：…」
type declaredSourcePattern struct {
	re        *regexp.Regexp
	ambiguous bool // 仅「来源/出处」行可能是数据引用，需过滤书名号与报告/数据等关键词；明确转载声明绝不过滤。
}

var publishDeclaredSourcePatterns = []declaredSourcePattern{
	// 仅「来源/出处」本身可能指图表/报告数据引用或章节标题（如「来源：《年鉴》」「H2 来源／产地与品质」），标记为 ambiguous。
	// 「文章来源/本文来源/本文来自/转载自/转自/本文经…授权转载」均属于明确文章级转载声明，不因标题块、书名号或含「数据」二字被过滤。
	{re: regexp.MustCompile(`^(?:(?:来源|出处)\s*[：:｜|丨]\s*(.+)|(?:来源|出处)\s*[/／]\s*([^。！？!?，,；;（(]{1,30}(?:\s*[（(]\s*(?i:ID)[：:][^）)。！？!?，,；;]{1,40}[）)])?)(?:[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|出品|编译|翻译)\s*[：:｜|丨/／].*)?)$`), ambiguous: true},
	{re: regexp.MustCompile(`^(?:(?:文章来源|本文来源)\s*[：:｜|丨]\s*(.+)|(?:文章来源|本文来源)\s*[/／]\s*([^。！？!?，,；;（(]{1,30}(?:\s*[（(]\s*(?i:ID)[：:][^）)。！？!?，,；;]{1,40}[）)])?)(?:[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|出品|编译|翻译)\s*[：:｜|丨/／].*)?)$`)},
	{re: regexp.MustCompile(`本文(?:来自|转自|转载自|经授权转载自|首发于)\s*(?:微信)?(?:公众号)?\s*[：:「"“]?\s*([^\s，。、；：:（()）「」"”]{2,30})`)},
	{re: regexp.MustCompile(`^本文(?:系|为)\s*([^\s，。、；：:（()）「」"”]{2,30}?)\s*(?:原创|首发|授权)`)},
	{re: regexp.MustCompile(`^(?:(?:转载自|转自)\s*[：:｜|丨]\s*(.+)|(?:转载自|转自)\s*[/／]\s*([^。！？!?，,；;（(]{1,30}(?:\s*[（(]\s*(?i:ID)[：:][^）)。！？!?，,；;]{1,40}[）)])?)(?:[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|出品|编译|翻译)\s*[：:｜|丨/／].*)?)$`)},
	{re: regexp.MustCompile(`^本文(?:经|获)\s*(?:微信)?(?:公众号)?\s*[「"“]?\s*([^\s，。、；：:（()）「」"”]{2,30}?)\s*[」"”]?\s*授权转载`)},
}

var publishDeclaredSourceIDSuffixRe = regexp.MustCompile(`[（(]\s*(?i:ID)[：:][^）)]*[）)]?\s*$`)

// articleTextBlock 出处声明、署名行、系列声明只看文字块：图、图注、视频、表格里的字不算。
func articleTextBlock(block Block) bool {
	switch block.K {
	case "img", "cap", "video", "table":
		return false
	}
	return true
}

// articleBlockLine 一个块的字连成一行：图和换行不算，空白收成一个空格。出处声明、署名行按它整行比。
func articleBlockLine(block Block) string {
	if len(block.Runs) == 0 {
		return strings.Join(strings.Fields(block.Text), " ")
	}
	var value strings.Builder
	for _, run := range block.Runs {
		if run.Type != "img" && run.Type != "br" {
			value.WriteString(run.Text)
		}
	}
	return strings.Join(strings.Fields(value.String()), " ")
}

// originalDeclarationLine 「本文为<谁>原创」那一行（publishArticleProvenance 只认<谁>是自家的）。
var originalDeclarationLine = regexp.MustCompile(`(?i)^本文为(.{1,80}?)原创(?:[《，,。.!！]|$)`)

// cleanDeclaredSource 声明里的<谁>截到第一个分隔符，去掉两边的括号书名号。
func cleanDeclaredSource(value string) string {
	value = strings.TrimSpace(value)
	if cut := strings.IndexAny(value, "，,。；;|｜\n\r"); cut >= 0 {
		value = value[:cut]
	}
	return strings.Trim(strings.TrimSpace(value), "《》【】()（）:：")
}

// sourceIsOwnAccount 名字和自家号近似（去掉空白和标点后互相包含，至少 4 个字）。
func sourceIsOwnAccount(value string, own map[string]bool) bool {
	normalize := func(raw string) string {
		return strings.ToLower(strings.Map(func(r rune) rune {
			switch r {
			case ' ', '\t', '\r', '\n', '（', '）', '(', ')', '：', ':', '，', ',', '。', '《', '》':
				return -1
			default:
				return r
			}
		}, raw))
	}
	want := normalize(value)
	if len([]rune(want)) < 4 {
		return false
	}
	for candidate := range own {
		got := normalize(candidate)
		if want == got || strings.Contains(want, got) || strings.Contains(got, want) {
			return true
		}
	}
	return false
}

// publishDeclaredSource 从正文块里确定性抽取出处声明的机构名；抽不到返回空串。
func publishDeclaredSource(blocksJSON string) string {
	var blocks []Block
	if err := json.Unmarshal([]byte(blocksJSON), &blocks); err != nil {
		return ""
	}
	return declaredSourceIn(blocks)
}

func isDataCitationSource(name string) bool {
	if len([]rune(name)) > 30 || strings.ContainsAny(name, "《》") {
		return true
	}
	for _, kw := range []string{"报告", "数据", "图表", "调研", "统计"} {
		if strings.Contains(name, kw) {
			return true
		}
	}
	return false
}

// declaredSourceIn 只扫头部前 12 个文本块与尾部 35% 区域——转载声明的惯例位置；不扫正文中段，
// 避免把「来源：某数据库」之类的行内说明误当出处；跳过章节标题块 h 与数据引用（《》/报告/数据/图表/调研/统计）。
func declaredSourceIn(blocks []Block) string {
	tailFrom := int(float64(len(blocks)) * 0.65)
	textSeen := 0
	for i, block := range blocks {
		if !articleTextBlock(block) {
			continue
		}
		textSeen++
		if textSeen > 12 && i < tailFrom {
			continue
		}
		line := strings.TrimSpace(articleBlockLine(block))
		if line == "" || len([]rune(line)) > 80 {
			continue
		}
		for _, pat := range publishDeclaredSourcePatterns {
			// 仅含义模糊的「来源/出处」行跳过标题块 h（防「H2 来源／产地与品质」覆盖来源）；
			// 明确转载声明（如「H2 本文转载自微信公众号：飞瓜数据」）照常生效，绝不误判为原创。
			if pat.ambiguous && block.K == "h" {
				continue
			}
			m := pat.re.FindStringSubmatch(line)
			if m == nil {
				continue
			}
			raw := ""
			for _, g := range m[1:] {
				if g != "" {
					raw = g
					break
				}
			}
			// 与网页 parseRepostSourceName 同顺序：先截断「，作者：…」等后续段，再去（ID：…）尾注。
			// 仅对含义模糊的「来源/出处」行过滤数据引用（书名号/报告/数据等）；明确转载声明（「转载自：《中国企业家》」「本文转载自微信公众号：飞瓜数据」）绝不误判为原创。
			name := strings.TrimSpace(raw)
			if idx := strings.IndexAny(name, "，,。；;"); idx >= 0 {
				name = name[:idx]
			}
			name = strings.TrimSpace(publishDeclaredSourceIDSuffixRe.ReplaceAllString(name, ""))
			if idx := strings.Index(name, "："); idx >= 0 {
				name = strings.TrimSpace(name[:idx])
			}
			if pat.ambiguous {
				if isDataCitationSource(name) {
					continue
				}
				name = strings.TrimSpace(strings.Trim(name, `「」"“”`))
				if isDataCitationSource(name) {
					continue
				}
			} else {
				name = strings.TrimSpace(strings.Trim(name, `「」"“”《》`))
			}
			if n := len([]rune(name)); n >= 2 && n <= 30 {
				return name
			}
		}
	}
	return ""
}

// siteRepostDisclosure 这一行就是「本文为转载文章」声明（去掉星号和空白后整行比）。
func siteRepostDisclosure(text string) bool {
	text = strings.Map(func(r rune) rune {
		if r == '*' || r == '＊' || r == ' ' || r == '\t' || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, text)
	return explicitSiteRepostDisclosure.MatchString(text)
}

// publishArticleProvenance 所有渠道共用的「是不是 FBIF 原创、转载自谁、凭什么」（2026-11-03 用户：「为什么我们的原创文章
// 你标注成了转载？然后我们的转载你标注为原创？」）。
//
// 先看转载：明写「本文为转载文章」的、别家公众号的、出处是别家的（公众号「转载」功能记的原号 SourceRepostedFrom、
// AI 读出的，或头尾声明「来源：X」「转载自：X」「本文经X授权转载」，publishDeclaredSource），压过原创声明。再看原创要有明说：自家公众号上标了「原创」
// （SourceDeclaredOriginal），或正文里有一行「本文为<自家>原创」。自家号发了却什么都没声明的也是转载（#340 是读者投稿）——
// 判成转载只是不外发，判成原创会把别人的稿子当 FBIF 原创发到第三方平台。
// 只认整行的声明，不在正文里搜「转载」二字：#338 参考文献里一条「经济日报（人民政协网转载）」曾让原创判成转载、没外发。
func publishArticleProvenance(job publishJob) (original bool, source, evidence string) {
	var blocks []Block
	parsed := json.Unmarshal([]byte(job.BlocksJSON), &blocks) == nil
	return articleProvenanceOf(job, blocks, parsed)
}

// articleProvenanceOf 同 publishArticleProvenance，正文块已经读好；块没读全（parsed=false）时不找头尾出处声明。
func articleProvenanceOf(job publishJob, blocks []Block, parsed bool) (original bool, source, evidence string) {
	declared := ""
	if parsed {
		declared = declaredSourceIn(blocks)
	}
	own := siteOwnAccounts()
	isOwn := func(name string) bool { return own[name] || sourceIsOwnAccount(name, own) }
	name := strings.TrimSpace(job.SourceName)
	aiSource := strings.TrimSpace(job.AISource)
	// 转载自谁：AI 读出的出处、头尾声明的出处，先取别家的那个；都没有就是发这篇的公众号。
	// 公众号「转载」功能转来的，页面自己记着原号，比正文里的说法准，排第一。
	repostSource := name
	for _, candidate := range []string{job.SourceRepostedFrom, aiSource, declared} {
		if candidate != "" && !isOwn(candidate) {
			repostSource = candidate
			break
		}
	}
	var ownOriginal string
	for _, block := range blocks {
		if !articleTextBlock(block) {
			continue
		}
		line := strings.TrimSpace(strings.Trim(articleBlockLine(block), "*＊ "))
		if siteRepostDisclosure(line) {
			return false, repostSource, "正文写着「" + line + "」"
		}
		if m := originalDeclarationLine.FindStringSubmatch(line); len(m) > 1 && ownOriginal == "" && isOwn(cleanDeclaredSource(m[1])) {
			ownOriginal = line
		}
	}
	switch {
	case job.flow().notOriginal() != "":
		return false, repostSource, job.flow().notOriginal()
	case !isOwn(name):
		if name == "" {
			return false, repostSource, "不知道是哪个公众号发的"
		}
		return false, repostSource, "公众号「" + name + "」不是自家的"
	case repostSource != name:
		return false, repostSource, "出处是「" + repostSource + "」"
	case job.SourceDeclaredOriginal:
		return true, name, "公众号上标了原创"
	case ownOriginal != "":
		return true, name, "正文写着「" + ownOriginal + "」"
	}
	return false, name, "自家公众号发的，但公众号没标原创、正文也没写「本文为…原创」"
}

// articleProvenanceFor 交给排版的原创/转载判定；来源是自家号时不给来源。
func articleProvenanceFor(job publishJob) articleProvenance {
	return renderProvenance(publishArticleProvenance(job))
}

func renderProvenance(original bool, source, _ string) articleProvenance {
	if original || sourceIsOwnAccount(source, siteOwnAccounts()) {
		source = ""
	}
	return articleProvenance{Original: original, Source: source}
}

// articleBlocksProvenance 抓到的文章（网页导入、排版接口）用发布流程同一个判定；没有块不判。
// declaredOriginal 是公众号上标了「原创」。
func articleBlocksProvenance(sourceName string, blocks []Block, declaredOriginal bool, repostedFrom string) *articleProvenance {
	if len(blocks) == 0 {
		return nil
	}
	provenance := renderProvenance(articleProvenanceOf(publishJob{SourceName: sourceName, SourceDeclaredOriginal: declaredOriginal,
		SourceRepostedFrom: repostedFrom}, blocks, true))
	return &provenance
}

// siteSourceFor FoodTalks 的 sourceType 与来源名：0=原创/自有、1=转载（mc-fb 库近一月 163 篇实测分布，规范 §1）。
func siteSourceFor(job publishJob) (int, string) {
	original, source, _ := publishArticleProvenance(job)
	if !original {
		return 1, source
	}
	return 0, source
}
