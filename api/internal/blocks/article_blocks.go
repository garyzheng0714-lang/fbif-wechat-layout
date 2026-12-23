// Package blocks 定义公众号、FoodTalks、第三方平台共用的中立正文块 IR、行内样式解析与图片地址重写工具。
package blocks

import "strings"

const (
	DefaultImageCaptionMaxChars       = 80
	DefaultImageCaptionCenterMaxChars = 40
	DefaultImageCaptionStrongMaxChars = 200
)

type Block struct {
	K           string        `json:"k" doc:"块的种类，见「块的种类」"`
	Level       int           `json:"level,omitempty" doc:"小标题级别。2 是标题1（一级），3 是标题2（二级，含「（一）」「1、」这类序号句），4 是更低一级；0 是原文没写标题标签、按字号颜色认出来的，由各渠道按一级处理或自己定级"`
	Text        string        `json:"text,omitempty" doc:"纯文字。小标题、图注只用它；段落一般用 runs，没有 runs 时才看它"`
	Runs        []Run         `json:"runs,omitempty" doc:"行内片段，按顺序拼起来就是这一段；加粗、斜体、字色、字号、链接和段内换行都在片段上"`
	Ordered     bool          `json:"ordered,omitempty" doc:"列表项在有序列表（1、2、3）里才写 true，每个列表从 1 数起；不写是无序列表（圆点）"`
	Src         string        `json:"src,omitempty" doc:"图片或视频的原地址（公众号图床等），排版时换成转存后的地址"`
	DataW       string        `json:"dataW,omitempty" doc:"图片原始宽度（像素，字符串），原文写了才有"`
	DataH       string        `json:"dataH,omitempty" doc:"图片原始高度（像素，字符串），原文写了才有"`
	DataRatio   string        `json:"dataRatio,omitempty" doc:"图片高宽比（字符串），原文写了才有"`
	Swipe       int           `json:"swipe,omitempty" doc:"只在抓公众号原文时出现：这张图在原文一组左右滑着看的图（滑动图）里，同一组的图写同一个号，一篇里从 1 数起。公众号排成滑动图，FoodTalks、头条号、百家号不管，照旧一张张竖着排"`
	Rows        [][]TableCell `json:"rows,omitempty" doc:"表格的行，每行是一串单元格"`
	Poster      string        `json:"poster,omitempty" doc:"视频封面图地址"`
	BlankBefore bool          `json:"blankBefore,omitempty" doc:"原文在这块前面有一个空段。公众号据此留出段距，FoodTalks 写成空段，头条号、百家号不管"`
	Compact     bool          `json:"compact,omitempty" doc:"只在浏览器粘贴纯文本时出现：每行一段，段间不留公众号段距（除非 blankBefore）；整篇长段之间基本不空行（飞书、Word 复制）时每段都不排紧"`
	TightBefore bool          `json:"tightBefore,omitempty" doc:"只在抓网页原文（公众号、FoodTalks 已发布稿）时出现：这段和上一段都是文字，原文上紧挨着（上一段段后距、这段段前距写明是 0，中间没空段），像一列短句。FoodTalks 两段之间不垫空段，公众号、头条号、百家号不管"`
}

// TableCell 表格的一格。合并格子按 HTML 表格的意思：每行只列从这一行开始的格子，上面伸下来的格子占着的位置不列。
type TableCell struct {
	Runs    []Run `json:"runs,omitempty" doc:"单元格里的文字片段"`
	Header  bool  `json:"header,omitempty" doc:"表头格（原文 th 或表头行）"`
	Colspan int   `json:"colspan,omitempty" doc:"往右合并几格（2 起），不合并不写"`
	Rowspan int   `json:"rowspan,omitempty" doc:"往下合并几行（2 起），不合并不写；被它盖住的格子在下面几行里不列"`
}

type Run struct {
	Type     string `json:"type" doc:"txt 是普通文字，link 是链接"`
	Text     string `json:"text,omitempty" doc:"这一片的文字。单独一个换行是原文的段内换行，不另起一段"`
	Bold     bool   `json:"bold,omitempty" doc:"加粗。一段里所有有字的片段都加粗，这段就是「整段加粗」"`
	Italic   bool   `json:"italic,omitempty" doc:"斜体。作者把这一片设成斜体才有"`
	Color    string `json:"color,omitempty" doc:"字色，6 位十六进制、不带 #。跟整篇正文一样，或原文没另设颜色时不写"`
	FontSize int    `json:"fontSize,omitempty" doc:"字号，单位像素。跟整篇正文一样，或原文没另设字号时不写"`
	Sup      bool   `json:"sup,omitempty" doc:"上标（原文 sup 或 vertical-align: super），如 10⁷ 中的 7"`
	Sub      bool   `json:"sub,omitempty" doc:"下标（原文 sub 或 vertical-align: sub），如 CO₂ 中的 2"`
	Href     string `json:"href,omitempty" doc:"链接地址，只有 link 才有"`
}

var RunTypes = []string{"txt", "link"}

// Response 抓取接口 POST /api/fetch-article 抓到正文时的返回：块和块外面的几样。
type Response struct {
	Title             string      `json:"title" doc:"文章标题"`
	Blocks            []Block     `json:"blocks" doc:"正文块，从上到下就是读者看到的顺序"`
	Source            string      `json:"source" doc:"抓取的网址"`
	SourceName        string      `json:"source_name" doc:"来源公众号或网站的名字"`
	Byline            string      `json:"byline" doc:"页面上写的作者（公众号作者栏）。只作参考，不补成正文署名"`
	OriginalSourceURL string      `json:"original_source_url" doc:"公众号「阅读原文」的地址；转载稿的转载声明优先链到它"`
	CoverURL          string      `json:"cover_url,omitempty" doc:"原文封面图地址（公众号 msg_cdn_url / og:image）"`
	Digest            string      `json:"digest,omitempty" doc:"原文摘要（公众号 msg_desc）"`
	Provenance        *Provenance `json:"provenance,omitempty" doc:"原创还是转载、转载自谁：和发布流程定 FoodTalks 来源类型同一个判定，网站开头署名和文末声明照它写"`
}

// Provenance 文章是谁的：和 CMS 原创/转载、审核卡、外发同一个判定。
type Provenance struct {
	Original bool   `json:"original" doc:"是不是自家原创"`
	Source   string `json:"source,omitempty" doc:"转载自谁；原创或说不出原作者时不给"`
}

type Kind struct {
	K       string
	Name    string
	Meaning string
	Fields  []string
}

var Kinds = []Kind{
	{K: "txt", Name: "段落", Fields: []string{"runs", "text", "blankBefore", "compact", "tightBefore"},
		Meaning: "正文段落。所有字都加粗的段落是「整段加粗」，各渠道按加粗段写，不当小标题"},
	{K: "h", Name: "小标题", Fields: []string{"text", "level", "blankBefore"},
		Meaning: "文中的小标题，级别看 level。文章标题不在块里，在块外面的 title"},
	{K: "img", Name: "图片", Fields: []string{"src", "dataW", "dataH", "dataRatio", "swipe", "blankBefore"},
		Meaning: "一张图。紧跟在它后面的 cap 是这张图的说明；连着几张 swipe 号相同的图是原文一组滑动图，紧跟在最后一张后面的 cap 是这一组的说明"},
	{K: "cap", Name: "图注", Fields: []string{"text", "blankBefore"},
		Meaning: "图片下面的说明文字，或「图片来源：」「图源：」这类出处行，紧跟在 img 后面，可以连着好几条。两种不另设字段，靠文字开头区分。前面没有图时按普通段落"},
	{K: "bq", Name: "引用", Fields: []string{"runs", "blankBefore", "tightBefore"},
		Meaning: "原文的引用块（blockquote）"},
	{K: "li", Name: "列表项", Fields: []string{"runs", "ordered", "blankBefore", "tightBefore"},
		Meaning: "列表里的一项。连着的几项、ordered 相同的是同一个列表；ordered 为 true 是有序列表，不写是无序。不嵌套"},
	{K: "table", Name: "表格", Fields: []string{"rows", "blankBefore"},
		Meaning: "一张表格，保留行列、表头格和合并格子（格子上的 colspan、rowspan）"},
	{K: "video", Name: "视频", Fields: []string{"src", "poster", "blankBefore"},
		Meaning: "一段视频。拿不到视频地址时各渠道用封面图代替"},
}

// LegacyKinds 2026-07 以前的稿子里块种类的旧写法，读的时候换成现在的，新代码不许再产出。
var LegacyKinds = map[string]string{"p": "txt", "image": "img", "blockquote": "bq"}

// CanonicalKind 块种类的现在写法（大小写、旧写法都归一）。
func CanonicalKind(k string) string {
	k = strings.ToLower(strings.TrimSpace(k))
	if current, ok := LegacyKinds[k]; ok {
		return current
	}
	return k
}

// PlainText 这一块的字：有 runs 就把各片的字接起来，没有就是 Text。
func (b Block) PlainText() string {
	if len(b.Runs) == 0 {
		return b.Text
	}
	var out strings.Builder
	for _, run := range b.Runs {
		out.WriteString(run.Text)
	}
	return out.String()
}
