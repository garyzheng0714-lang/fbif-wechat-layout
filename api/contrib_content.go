package main

// contrib_content.go — 客户投稿的稿件内容（2026-11-30 用户定：投稿开一个只给投稿系统用的入口，直接收结构化正文块，
// 框架方案 docs/adr/2026-11-29-客户投稿-框架方案.md 9.2 节的甲）。
//
// 格式是投稿系统（FoodTalks-客户投稿 仓库 internal/blocks）定的 L 正文块子集，约定在它的 docs/接口.md：
// 只有 txt（片段只许 txt、link，只许 text、bold、href）、li（片段同段落，ordered 为真是有序列表）、h（level 2、3、4）、
// img（src 只许 contrib-image:<编号>）、video（src 只许 contrib-video:<编号>，poster 可省、只许 contrib-image:<编号>）、
// cap（紧跟图片、视频或图注）、table（1 至 1000 行、表宽 1 至 20 格，格子只有 runs、header、colspan、rowspan，
// 合并按 HTML 表格的意思，见 contribTableShape）。这里照样严格查一遍：多一个字段、多一种块整次拒收；
// 投稿系统会把 ordered:false、colspan:1、rowspan:1 规范成不写，这里也一样。
// 内容哈希 = 规范 JSON（键按字节序排、无多余空白、不转义 HTML 字符）的 sha256，两边对同一份算；
// 两边算法一致由 testdata/contrib-hash.json 里投稿系统算出来的样例守着。
//
// 2026-12-14 起分资讯和客户快讯（框架方案 9.6 节，约定在投稿系统 docs/接口.md「稿件内容」2026-12-14 那段）：
// kind 写 flash 是快讯，不写或写 news 是资讯；资讯的规范 JSON 不带 kind（老稿哈希不变），快讯一定带。
// 子类型各有各的、不跨类；快讯不带封面；快讯标题 30 字、正文 500 字只在交稿时拦。

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	contribImagePrefix      = "contrib-image:"                 // 正文块和封面引用投稿图的写法
	contribVideoPrefix      = "contrib-video:"                 // 正文块引用投稿视频的写法
	contribImagePlaceholder = "https://contrib.invalid/img/"   // 排出来的 HTML 里图先写成这个，用到时再换成真地址
	contribVideoPlaceholder = "https://contrib.invalid/video/" // 视频同理
	contribTitleMaxRunes    = 64
	contribFlashTitleMax    = 30  // 快讯标题，交稿时拦
	contribFlashBodyMax     = 500 // 快讯正文，交稿时拦（计法见 flashBodyRunes）
	contribKindFlash        = "flash"
	contribKindNews         = "news" // 交来时可以明写，存和算哈希时规范成不写
	contribTableMaxRows     = 1000
	contribTableMaxCols     = 20
)

var contribImageIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// contribContent 一篇投稿的全部内容；字段、JSON 名、哪些省掉和投稿系统 blocks.Content 一字不差（算哈希要一样）。
type contribContent struct {
	Kind         string         `json:"kind,omitempty"` // 空是资讯，flash 是客户快讯
	Title        string         `json:"title"`
	Subtype      string         `json:"subtype"`
	Summary      string         `json:"summary"`
	SourceName   string         `json:"sourceName"`
	Author       string         `json:"author"`
	CoverImageID string         `json:"coverImageId"`
	Blocks       []contribBlock `json:"blocks"`
}

type contribBlock struct {
	K         string          `json:"k"`
	Rows      [][]contribCell `json:"rows,omitempty"`
	Runs      []contribRun    `json:"runs,omitempty"`
	Ordered   bool            `json:"ordered,omitempty"`
	Text      string          `json:"text,omitempty"`
	Level     int             `json:"level,omitempty"`
	Src       string          `json:"src,omitempty"`
	Poster    string          `json:"poster,omitempty"`
	DataW     string          `json:"dataW,omitempty"`
	DataH     string          `json:"dataH,omitempty"`
	DataRatio string          `json:"dataRatio,omitempty"`
}

// contribCell 表格的一格；header 为假和 bold 一样省掉，合并格数 1 也省掉。
type contribCell struct {
	Runs    []contribRun `json:"runs,omitempty"`
	Header  bool         `json:"header,omitempty"`
	Colspan contribSpan  `json:"colspan,omitempty"`
	Rowspan contribSpan  `json:"rowspan,omitempty"`
}

type contribRun struct {
	Type string `json:"type"`
	Text string `json:"text"`
	Bold bool   `json:"bold,omitempty"`
	Href string `json:"href,omitempty"`
}

// contribMember 投稿人：登录中心的人员编号、名字、公司（公司就是来源）。
type contribMember struct {
	Issuer  string `json:"issuer"`
	ID      string `json:"id"`
	Name    string `json:"name"`
	Company string `json:"company"`
}

// contribImage 一张投稿图：投稿系统的审稿图地址（带签名）和文件字节的 sha256。
type contribImage struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// contribVideo 一段投稿视频（H.264 的 mp4，200 兆以内，投稿系统校验过）：审稿地址、文件字节的 sha256 和大小。
type contribVideo struct {
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

var errContribContent = errors.New("invalid_content")

// contribImageRef 图和视频怎么引用：交稿是 contrib-image:<编号>、contrib-video:<编号>，排版预览是占位地址。
type contribImageRef int

const (
	contribRefStored      contribImageRef = iota // 交稿：contrib-image:<编号>、contrib-video:<编号>
	contribRefPlaceholder                        // 排版预览：https://contrib.invalid/img/<编号>、…/video/<编号>
)

// parseContribContent 严格读一份内容：多字段、多一种块、写法不对都拒。
func parseContribContent(raw json.RawMessage, ref contribImageRef) (contribContent, error) {
	var c contribContent
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&c); err != nil {
		return contribContent{}, fmt.Errorf("%w：%v", errContribContent, err)
	}
	if dec.More() {
		return contribContent{}, fmt.Errorf("%w：内容后面还有多余的字", errContribContent)
	}
	return validateContribContent(c, ref)
}

func validateContribContent(c contribContent, ref contribImageRef) (contribContent, error) {
	if c.Blocks == nil {
		c.Blocks = []contribBlock{}
	}
	if err := validateContribHeader(&c); err != nil {
		return contribContent{}, err
	}
	for i := range c.Blocks {
		prevKind := ""
		if i > 0 {
			prevKind = c.Blocks[i-1].K
		}
		if err := validateContribBlock(&c.Blocks[i], i, prevKind, ref); err != nil {
			return contribContent{}, err
		}
	}
	return c, nil
}

func contribBad(path, msg string) error {
	return fmt.Errorf("%w：%s %s", errContribContent, path, msg)
}

func contribValidText(s string) bool {
	return utf8.ValidString(s) && !strings.ContainsRune(s, 0)
}

func validateContribHeader(c *contribContent) error {
	for _, s := range []string{c.Kind, c.Title, c.Subtype, c.Summary, c.SourceName, c.Author, c.CoverImageID} {
		if !contribValidText(s) {
			return contribBad("", "有不能用的字符")
		}
	}
	switch c.Kind {
	case "", contribKindNews:
		c.Kind = ""
	case contribKindFlash:
		if c.CoverImageID != "" {
			return contribBad("coverImageId", "快讯不带封面")
		}
	default:
		return contribBad("kind", "没有这种稿件类型")
	}
	if _, ok := c.subtypes()[c.Subtype]; c.Subtype != "" && !ok {
		return contribBad("subtype", "没有这个子类型（资讯、快讯的子类型不能混用）")
	}
	if c.CoverImageID != "" && !contribImageIDRe.MatchString(c.CoverImageID) {
		return contribBad("coverImageId", "图片编号不对")
	}
	return nil
}

func validateContribBlock(b *contribBlock, idx int, prevKind string, ref contribImageRef) error {
	path := "blocks[" + strconv.Itoa(idx) + "]"
	hasData := b.DataW != "" || b.DataH != "" || b.DataRatio != ""
	if b.K != "table" && len(b.Rows) > 0 {
		return contribBad(path, "只有表格有 rows")
	}
	if b.K != "li" && b.Ordered {
		return contribBad(path, "只有列表项有 ordered")
	}
	if b.K != "video" && b.Poster != "" {
		return contribBad(path, "只有视频有 poster")
	}
	if err := validateContribBlockByKind(b, path, prevKind, hasData, ref); err != nil {
		return err
	}
	if !contribValidText(b.Text) {
		return contribBad(path, "有不能用的字符")
	}
	return nil
}

func validateContribBlockByKind(b *contribBlock, path, prevKind string, hasData bool, ref contribImageRef) error {
	switch b.K {
	case "txt", "li":
		if b.Text != "" || b.Level != 0 || b.Src != "" || hasData {
			return contribBad(path, "段落、列表项只有 runs")
		}
		if rp, msg := contribBadRun(path, b.Runs); msg != "" {
			return contribBad(rp, msg)
		}
	case "table":
		if len(b.Runs) > 0 || b.Text != "" || b.Level != 0 || b.Src != "" || hasData {
			return contribBad(path, "表格只有 rows")
		}
		if rp, msg := contribTableShape(path+".rows", b.Rows); msg != "" {
			return contribBad(rp, msg)
		}
		for ri, row := range b.Rows {
			for ci, cell := range row {
				if rp, msg := contribBadRun(path+".rows["+strconv.Itoa(ri)+"]["+strconv.Itoa(ci)+"]", cell.Runs); msg != "" {
					return contribBad(rp, msg)
				}
			}
		}
		b.Rows = contribNormalizeSpans(b.Rows)
	case "h":
		if b.Text == "" || b.Level < 2 || b.Level > 4 || len(b.Runs) > 0 || b.Src != "" || hasData {
			return contribBad(path, "小标题只有 text 和 2、3、4 三级")
		}
	case "cap":
		if b.Text == "" || len(b.Runs) > 0 || b.Level != 0 || b.Src != "" || hasData {
			return contribBad(path, "图注只有 text")
		}
		if prevKind == "" || !contribCaptionFollows(prevKind) {
			return contribBad(path, "图注前面要紧跟图片、视频或图注")
		}
	case "img":
		if len(b.Runs) > 0 || b.Text != "" || b.Level != 0 {
			return contribBad(path, "图片只有 src 和尺寸")
		}
		if _, ok := contribImageID(b.Src, ref); !ok {
			return contribBad(path+".src", "图片只许引用投稿系统的图")
		}
	case "video":
		if len(b.Runs) > 0 || b.Text != "" || b.Level != 0 || hasData {
			return contribBad(path, "视频只有 src 和 poster")
		}
		if _, ok := contribVideoID(b.Src, ref); !ok {
			return contribBad(path+".src", "视频只许引用投稿系统的视频")
		}
		if _, ok := contribImageID(b.Poster, ref); b.Poster != "" && !ok {
			return contribBad(path+".poster", "视频封面只许引用投稿系统的图")
		}
	default:
		return contribBad(path+".k", "不收这种块")
	}
	return nil
}

func contribCaptionFollows(k string) bool { return k == "img" || k == "video" || k == "cap" }

// contribTableShape 按 HTML 表格的意思核对形状（和投稿系统 internal/blocks parseRows 同一个算法）：每行只列从这一行开始的格子，
// 每格放进这一行最左边的空位；算上上面伸下来的格子以后每行一样宽（第一行定宽）；合并不能重叠、不能伸出表外；
// 被上面整行盖住的行是空数组。1 至 1000 行，表宽 1 至 20 格。
func contribTableShape(path string, rows [][]contribCell) (string, string) {
	if len(rows) == 0 || len(rows) > contribTableMaxRows {
		return path, "表格 1 至 1000 行"
	}
	var below [contribTableMaxCols]int // 每一列还要往下盖住几行
	width := 0
	for ri, row := range rows {
		rowPath := path + "[" + strconv.Itoa(ri) + "]"
		var taken [contribTableMaxCols]bool
		for col := range below {
			if below[col] > 0 {
				taken[col] = true
				below[col]--
			}
		}
		for ci, cell := range row {
			cellPath := rowPath + "[" + strconv.Itoa(ci) + "]"
			if cell.Colspan > contribTableMaxCols || cell.Rowspan > contribTableMaxRows {
				return cellPath, "合并格数不对"
			}
			start := 0
			for start < contribTableMaxCols && taken[start] {
				start++
			}
			span := max(int(cell.Colspan), 1)
			if start+span > contribTableMaxCols {
				return cellPath, "表格最多 20 列"
			}
			for col := start; col < start+span; col++ {
				if taken[col] {
					return cellPath, "合并的格子和上面伸下来的格子重叠了"
				}
				taken[col] = true
				below[col] = max(int(cell.Rowspan), 1) - 1
			}
		}
		filled := 0
		for filled < contribTableMaxCols && taken[filled] {
			filled++
		}
		if ri == 0 {
			if filled == 0 {
				return rowPath, "第一行至少一格"
			}
			width = filled
		}
		if filled != width || slices.Contains(taken[filled:], true) {
			return rowPath, "算上上面伸下来的格子，每行要和第一行一样宽"
		}
	}
	if slices.ContainsFunc(below[:], func(n int) bool { return n > 0 }) {
		return path, "合并的格子伸出了表格最后一行"
	}
	return "", ""
}

// contribSpan 合并格数：写了就得是 1 起的整数（0、小数、null 都拒，和投稿系统 optionalSpan 一样），上限在 contribTableShape 查。
type contribSpan int

func (s *contribSpan) UnmarshalJSON(b []byte) error {
	n, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || n < 1 {
		return errors.New("合并格数要是 1 起的整数")
	}
	*s = contribSpan(n)
	return nil
}

// contribNormalizeSpans 合并格数 1 规范成不写（投稿系统同样规范，哈希才对得上）。
func contribNormalizeSpans(rows [][]contribCell) [][]contribCell {
	for _, row := range rows {
		for i := range row {
			if row[i].Colspan == 1 {
				row[i].Colspan = 0
			}
			if row[i].Rowspan == 1 {
				row[i].Rowspan = 0
			}
		}
	}
	return rows
}

// contribBadRun 段落和格子共用的片段规矩；有不对的返回哪一片、哪里不对。
func contribBadRun(path string, runs []contribRun) (string, string) {
	for j, r := range runs {
		rp := path + ".runs[" + strconv.Itoa(j) + "]"
		switch {
		case r.Type != "txt" && r.Type != "link":
			return rp, "片段只有 txt、link 两种"
		case r.Type == "link" && !contribHTTPURL(r.Href):
			return rp, "链接只许 http、https"
		case r.Type == "txt" && r.Href != "":
			return rp, "普通文字不带链接"
		case !utf8.ValidString(r.Text) || strings.ContainsRune(r.Text, 0):
			return rp, "有不能用的字符"
		}
	}
	return "", ""
}

func contribImageID(src string, ref contribImageRef) (string, bool) {
	prefix := contribImagePrefix
	if ref == contribRefPlaceholder {
		prefix = contribImagePlaceholder
	}
	id, ok := strings.CutPrefix(src, prefix)
	return id, ok && contribImageIDRe.MatchString(id)
}

func contribVideoID(src string, ref contribImageRef) (string, bool) {
	prefix := contribVideoPrefix
	if ref == contribRefPlaceholder {
		prefix = contribVideoPlaceholder
	}
	id, ok := strings.CutPrefix(src, prefix)
	return id, ok && contribImageIDRe.MatchString(id)
}

func contribHTTPURL(s string) bool {
	u, err := url.Parse(s)
	if err != nil || u.Host == "" || u.User != nil {
		return false
	}
	return (u.Scheme == "http" || u.Scheme == "https") && s == strings.TrimSpace(s)
}

// canonical 规范 JSON：先按结构体序列化（省掉没用到的字段），再按键的字节序重排、不转义 HTML 字符。
func (c contribContent) canonical() []byte {
	if c.Blocks == nil {
		c.Blocks = []contribBlock{}
	}
	raw, err := json.Marshal(c)
	if err != nil {
		panic(err) // 只有字符串、整数、布尔
	}
	var tree any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if err := dec.Decode(&tree); err != nil {
		panic(err)
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(tree); err != nil {
		panic(err)
	}
	return bytes.TrimRight(buf.Bytes(), "\n")
}

func (c contribContent) hash() string {
	sum := sha256.Sum256(c.canonical())
	return "sha256:" + hex.EncodeToString(sum[:])
}

// imageIDs 用到的图：封面在前，再按出现顺序排正文图和视频封面图，不重复（交稿时的写法；同投稿系统 ImageIDs）。
func (c contribContent) imageIDs() []string {
	images, _ := c.mediaIDs()
	return images
}

// videoIDs 正文里的视频，按出现顺序、不重复（同投稿系统 VideoIDs）。
func (c contribContent) videoIDs() []string {
	_, videos := c.mediaIDs()
	return videos
}

func (c contribContent) mediaIDs() (images, videos []string) {
	seen := map[string]bool{}
	add := func(list *[]string, id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			*list = append(*list, id)
		}
	}
	add(&images, c.CoverImageID)
	for _, b := range c.Blocks {
		switch b.K {
		case "img":
			id, _ := contribImageID(b.Src, contribRefStored)
			add(&images, id)
		case "video":
			id, _ := contribVideoID(b.Src, contribRefStored)
			add(&videos, id)
			poster, _ := contribImageID(b.Poster, contribRefStored)
			add(&images, poster)
		}
	}
	return images, videos
}

func (c contribContent) flash() bool { return c.Kind == contribKindFlash }

// subtypes 这一类稿件能选的子类型。
func (c contribContent) subtypes() map[string]contribSubtype {
	if c.flash() {
		return contribFlashSubtypes
	}
	return contribSubtypes
}

// missing 交稿时还缺什么（投稿系统提交前已经查过，这里再挡一道）。
func (c contribContent) missing() string {
	if c.flash() {
		return c.flashMissing()
	}
	title := strings.TrimSpace(c.Title)
	switch {
	case title == "":
		return "没写标题"
	case utf8.RuneCountInString(title) > contribTitleMaxRunes:
		return "标题超过 64 字"
	case c.Subtype == "":
		return "没选子类型"
	case c.CoverImageID == "":
		return "没传封面"
	case strings.TrimSpace(c.plainText()) == "":
		return "正文没有字"
	}
	return ""
}

// flashMissing 快讯交稿时还缺什么、超了什么（和投稿系统同一个计法：标题、正文都去掉空白和不可见的格式字符，
// 按 Unicode 码位数；只有标题、图注没有段落、列表、表格的字算缺正文）。不截断，超了就不收。
func (c contribContent) flashMissing() string {
	title := contribVisibleText(c.Title)
	switch {
	case title == "":
		return "没写标题"
	case utf8.RuneCountInString(title) > contribFlashTitleMax:
		return "快讯标题超过 30 字"
	case c.Subtype == "":
		return "没选子类型"
	case !slices.ContainsFunc(c.Blocks, contribBlockHasBodyText):
		return "正文没有字"
	case c.flashBodyRunes() > contribFlashBodyMax:
		return "快讯正文超过 500 字"
	}
	return ""
}

// flashBodyRunes 快讯正文字数：段落、列表、小标题、表格每格、图注里的字，去掉空白和不可见的格式字符，按 Unicode 码位数，标点算字。
func (c contribContent) flashBodyRunes() int {
	n := 0
	count := func(s string) {
		for _, r := range s {
			if !unicode.IsSpace(r) && !contribInvisible(r) {
				n++
			}
		}
	}
	countRuns := func(runs []contribRun) {
		for _, r := range runs {
			count(r.Text)
		}
	}
	for _, b := range c.Blocks {
		switch b.K {
		case "txt", "li":
			countRuns(b.Runs)
		case "h", "cap":
			count(b.Text)
		case "table":
			for _, row := range b.Rows {
				for _, cell := range row {
					countRuns(cell.Runs)
				}
			}
		}
	}
	return n
}

// contribInvisible 没有字形的格式字符（和投稿系统 internal/blocks visibleText 同一张单子）。
func contribInvisible(r rune) bool {
	return unicode.Is(unicode.Cf, r) || r == '\u034f' || (r >= '\ufe00' && r <= '\ufe0f') || (r >= '\U000e0100' && r <= '\U000e01ef')
}

// contribVisibleText 去掉格式字符和首尾空白，只用来判断和计数，存下的文字不动。
func contribVisibleText(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if contribInvisible(r) {
			return -1
		}
		return r
	}, s))
}

// contribBlockHasBodyText 段落、列表项、表格里有看得见的字才算正文（同投稿系统 hasBodyText）。
func contribBlockHasBodyText(b contribBlock) bool {
	has := func(runs []contribRun) bool {
		return slices.ContainsFunc(runs, func(r contribRun) bool { return contribVisibleText(r.Text) != "" })
	}
	if has(b.Runs) {
		return true
	}
	for _, row := range b.Rows {
		for _, cell := range row {
			if has(cell.Runs) {
				return true
			}
		}
	}
	return false
}

// layoutBlocks 交给渲染器的正文块：图、视频一律写成占位地址，尺寸照内容里写的；表格逐格带上片段、表头标记和合并格数。
func (c contribContent) layoutBlocks(ref contribImageRef) []Block {
	out := make([]Block, 0, len(c.Blocks))
	for _, b := range c.Blocks {
		lb := Block{K: b.K, Text: b.Text, Level: b.Level, Ordered: b.Ordered, DataW: b.DataW, DataH: b.DataH, DataRatio: b.DataRatio, Runs: contribLayoutRuns(b.Runs)}
		for _, row := range b.Rows {
			cells := make([]TableCell, len(row))
			for i, cell := range row {
				cells[i] = TableCell{Runs: contribLayoutRuns(cell.Runs), Header: cell.Header, Colspan: int(cell.Colspan), Rowspan: int(cell.Rowspan)}
			}
			lb.Rows = append(lb.Rows, cells)
		}
		switch b.K {
		case "img":
			id, _ := contribImageID(b.Src, ref)
			lb.Src = contribImagePlaceholder + id
		case "video":
			id, _ := contribVideoID(b.Src, ref)
			lb.Src = contribVideoPlaceholder + id
			if poster, ok := contribImageID(b.Poster, ref); ok {
				lb.Poster = contribImagePlaceholder + poster
			}
		}
		out = append(out, lb)
	}
	return out
}

func contribLayoutRuns(runs []contribRun) []Run {
	var out []Run
	for _, r := range runs {
		out = append(out, Run{Type: r.Type, Text: r.Text, Bold: r.Bold, Href: r.Href})
	}
	return out
}

// plainText 正文的纯文字，只给缺稿判断和摘要兜底用；表格一行一行，格子之间用竖线隔开。
// 送风险检查的不是它，是排好的成品经 riskcheck.BodyText 摊开的字（合并格子、链接网址都在）。
func (c contribContent) plainText() string { return c.text(true) }

// summaryText 自动摘要取字的来源：和 plainText 一样，只是跳过图片、视频下面的说明（cap 块），
// 免得 FoodTalks 文章页标题下面的摘要里夹着“图片来源：某某”。
func (c contribContent) summaryText() string { return c.text(false) }

func (c contribContent) text(withCaptions bool) string {
	runsText := func(runs []contribRun) string {
		var sb strings.Builder
		for _, r := range runs {
			sb.WriteString(r.Text)
		}
		return sb.String()
	}
	var lines []string
	for _, b := range c.Blocks {
		switch b.K {
		case "txt", "li":
			lines = append(lines, runsText(b.Runs))
		case "h":
			lines = append(lines, b.Text)
		case "cap":
			if withCaptions {
				lines = append(lines, b.Text)
			}
		case "table":
			for _, row := range b.Rows {
				cells := make([]string, len(row))
				for i, cell := range row {
					cells[i] = strings.Join(strings.Fields(runsText(cell.Runs)), " ")
				}
				lines = append(lines, strings.Join(cells, " | "))
			}
		}
	}
	return strings.Join(lines, "\n")
}

var contribPlaceholderRe = regexp.MustCompile(`(` + regexp.QuoteMeta(contribImagePlaceholder) + `|` + regexp.QuoteMeta(contribVideoPlaceholder) + `)([A-Za-z0-9_-]{1,64})`)

// contribMediaURLs 这一次图和视频各用什么地址（草稿用审稿地址，公开用转存后的地址）。
type contribMediaURLs struct {
	images map[string]string
	videos map[string]string
}

// withContribMediaURLs 把 HTML 里图和视频的占位地址换成真地址；有一处换不了就报错，不留占位地址进 FoodTalks。
func withContribMediaURLs(html string, urls contribMediaURLs) (string, error) {
	var missing []string
	out := contribPlaceholderRe.ReplaceAllStringFunc(html, func(m string) string {
		sub := contribPlaceholderRe.FindStringSubmatch(m)
		table, what := urls.images, "图"
		if sub[1] == contribVideoPlaceholder {
			table, what = urls.videos, "视频"
		}
		u := table[sub[2]]
		if u == "" {
			missing = append(missing, what+" "+sub[2])
			return m
		}
		return strings.ReplaceAll(u, "&", "&amp;")
	})
	if len(missing) > 0 {
		return "", fmt.Errorf("这几处没有地址：%s", strings.Join(missing, "、"))
	}
	return out, nil
}
