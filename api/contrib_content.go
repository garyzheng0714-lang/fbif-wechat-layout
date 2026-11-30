package main

// contrib_content.go — 客户投稿的稿件内容（2026-11-30 用户定：投稿开一个只给投稿系统用的入口，直接收结构化正文块，
// 框架方案 docs/adr/2026-11-29-客户投稿-框架方案.md 9.2 节的甲）。
//
// 格式是投稿系统（FoodTalks-客户投稿 仓库 internal/blocks）定的 L 正文块子集，约定在它的 docs/接口.md：
// 只有 txt（片段只许 txt、link，只许 text、bold、href）、h（level 2、3）、img（src 只许 contrib-image:<编号>）、
// cap（紧跟图片或图注）、table（1 至 100 行、每行 1 至 20 格、各行格数一样，格子只有 runs、header，
// runs 和段落一样、空格子可以没有）。这里照样严格查一遍：多一个字段、多一种块整次拒收。
// 内容哈希 = 规范 JSON（键按字节序排、无多余空白、不转义 HTML 字符）的 sha256，两边对同一份算；
// 两边算法一致由 testdata/contrib-hash.json 里投稿系统算出来的样例守着。

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	contribImagePrefix      = "contrib-image:"               // 正文块和封面引用投稿图的写法
	contribImagePlaceholder = "https://contrib.invalid/img/" // 排出来的 HTML 里图先写成这个，用到时再换成真地址
	contribTitleMaxRunes    = 64
	contribTableMaxRows     = 100
	contribTableMaxCols     = 20
)

var contribSubtypes = map[string]bool{"industry_trend": true, "exclusive": true, "hot_take": true, "deep_dive": true, "other": true}

var contribImageIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// contribContent 一篇投稿的全部内容；字段、JSON 名、哪些省掉和投稿系统 blocks.Content 一字不差（算哈希要一样）。
type contribContent struct {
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
	Text      string          `json:"text,omitempty"`
	Level     int             `json:"level,omitempty"`
	Src       string          `json:"src,omitempty"`
	DataW     string          `json:"dataW,omitempty"`
	DataH     string          `json:"dataH,omitempty"`
	DataRatio string          `json:"dataRatio,omitempty"`
}

// contribCell 表格的一格；header 为假和 bold 一样省掉。
type contribCell struct {
	Runs   []contribRun `json:"runs,omitempty"`
	Header bool         `json:"header,omitempty"`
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

var errContribContent = errors.New("invalid_content")

// contribImageRef 图怎么引用：交稿是 contrib-image:<编号>，排版预览是占位地址。
type contribImageRef int

const (
	contribRefStored      contribImageRef = iota // 交稿：contrib-image:<编号>
	contribRefPlaceholder                        // 排版预览：https://contrib.invalid/img/<编号>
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
	if c.Blocks == nil {
		c.Blocks = []contribBlock{}
	}
	bad := func(path, msg string) (contribContent, error) {
		return contribContent{}, fmt.Errorf("%w：%s %s", errContribContent, path, msg)
	}
	for _, s := range []string{c.Title, c.Subtype, c.Summary, c.SourceName, c.Author, c.CoverImageID} {
		if !utf8.ValidString(s) || strings.ContainsRune(s, 0) {
			return bad("", "有不能用的字符")
		}
	}
	if c.Subtype != "" && !contribSubtypes[c.Subtype] {
		return bad("subtype", "没有这个子类型")
	}
	if c.CoverImageID != "" && !contribImageIDRe.MatchString(c.CoverImageID) {
		return bad("coverImageId", "图片编号不对")
	}
	for i, b := range c.Blocks {
		path := "blocks[" + strconv.Itoa(i) + "]"
		hasData := b.DataW != "" || b.DataH != "" || b.DataRatio != ""
		if b.K != "table" && len(b.Rows) > 0 {
			return bad(path, "只有表格有 rows")
		}
		switch b.K {
		case "txt":
			if len(b.Runs) == 0 || b.Text != "" || b.Level != 0 || b.Src != "" || hasData {
				return bad(path, "段落只有 runs")
			}
			if rp, msg := contribBadRun(path, b.Runs); msg != "" {
				return bad(rp, msg)
			}
		case "table":
			if len(b.Runs) > 0 || b.Text != "" || b.Level != 0 || b.Src != "" || hasData {
				return bad(path, "表格只有 rows")
			}
			if len(b.Rows) == 0 || len(b.Rows) > contribTableMaxRows {
				return bad(path+".rows", "表格 1 至 100 行")
			}
			for ri, row := range b.Rows {
				rowPath := path + ".rows[" + strconv.Itoa(ri) + "]"
				if len(row) == 0 || len(row) > contribTableMaxCols || len(row) != len(b.Rows[0]) {
					return bad(rowPath, "每行 1 至 20 格，各行格数一样")
				}
				for ci, cell := range row {
					if rp, msg := contribBadRun(rowPath+"["+strconv.Itoa(ci)+"]", cell.Runs); msg != "" {
						return bad(rp, msg)
					}
				}
			}
		case "h":
			if b.Text == "" || (b.Level != 2 && b.Level != 3) || len(b.Runs) > 0 || b.Src != "" || hasData {
				return bad(path, "小标题只有 text 和 2、3 两级")
			}
		case "cap":
			if b.Text == "" || len(b.Runs) > 0 || b.Level != 0 || b.Src != "" || hasData {
				return bad(path, "图注只有 text")
			}
			if i == 0 || (c.Blocks[i-1].K != "img" && c.Blocks[i-1].K != "cap") {
				return bad(path, "图注前面要紧跟图片或图注")
			}
		case "img":
			if len(b.Runs) > 0 || b.Text != "" || b.Level != 0 {
				return bad(path, "图片只有 src 和尺寸")
			}
			if _, ok := contribImageID(b.Src, ref); !ok {
				return bad(path+".src", "图片只许引用投稿系统的图")
			}
		default:
			return bad(path+".k", "不收这种块")
		}
		if !utf8.ValidString(b.Text) || strings.ContainsRune(b.Text, 0) {
			return bad(path, "有不能用的字符")
		}
	}
	return c, nil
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

// imageIDs 用到的图：封面在前，按出现顺序，不重复（交稿时的 contrib-image: 写法）。
func (c contribContent) imageIDs() []string {
	seen := map[string]bool{}
	var ids []string
	add := func(id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	add(c.CoverImageID)
	for _, b := range c.Blocks {
		if b.K == "img" {
			id, _ := contribImageID(b.Src, contribRefStored)
			add(id)
		}
	}
	return ids
}

// missing 交稿时还缺什么（投稿系统提交前已经查过，这里再挡一道）。
func (c contribContent) missing() string {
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

// layoutBlocks 交给渲染器的正文块：图一律写成占位地址，尺寸照内容里写的；表格逐格带上片段和表头标记。
func (c contribContent) layoutBlocks(ref contribImageRef) []Block {
	out := make([]Block, 0, len(c.Blocks))
	for _, b := range c.Blocks {
		lb := Block{K: b.K, Text: b.Text, Level: b.Level, DataW: b.DataW, DataH: b.DataH, DataRatio: b.DataRatio, Runs: contribLayoutRuns(b.Runs)}
		for _, row := range b.Rows {
			cells := make([]TableCell, len(row))
			for i, cell := range row {
				cells[i] = TableCell{Runs: contribLayoutRuns(cell.Runs), Header: cell.Header}
			}
			lb.Rows = append(lb.Rows, cells)
		}
		if b.K == "img" {
			id, _ := contribImageID(b.Src, ref)
			lb.Src = contribImagePlaceholder + id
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

// plainText 送风险检查的全文（红线 35：正文全文送模型）；表格一行一行，格子之间用竖线隔开。
func (c contribContent) plainText() string {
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
		case "txt":
			lines = append(lines, runsText(b.Runs))
		case "h", "cap":
			lines = append(lines, b.Text)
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

var contribPlaceholderRe = regexp.MustCompile(regexp.QuoteMeta(contribImagePlaceholder) + `([A-Za-z0-9_-]{1,64})`)

// withContribImageURLs 把 HTML 里的占位地址换成真地址；有一张换不了就报错，不留占位地址进 FoodTalks。
func withContribImageURLs(html string, urls map[string]string) (string, error) {
	var missing []string
	out := contribPlaceholderRe.ReplaceAllStringFunc(html, func(m string) string {
		id := strings.TrimPrefix(m, contribImagePlaceholder)
		u, ok := urls[id]
		if !ok || u == "" {
			missing = append(missing, id)
			return m
		}
		return strings.ReplaceAll(u, "&", "&amp;")
	})
	if len(missing) > 0 {
		return "", fmt.Errorf("这几张图没有地址：%s", strings.Join(missing, "、"))
	}
	return out, nil
}
