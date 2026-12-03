package main

// riskBodyText 交给风险检查模型的正文：从排好的成品 HTML 照读者看到的样子摊成纯文字。
// 文章线、投稿线都只用它（红线 35「正文全文送模型」；evidence 溯源也拿它比，见 groundPublishRiskEvidence）。
//
//   - 段落、标题、列表项、引用、图注各占一行，空行去掉。
//   - 表格一行一行，格子之间用「 | 」隔开（原先按标签删字，同一行的格子挤成「北美10010」）。
//     往下合并的格子在下面几行照填，模型不会把往下合并的地区名当成缺了（2026-12-03 投稿测试线 19 号，
//     第一列 rowspan 被报「缺少地区名」）；往右合并的只写一次、注「（跨 N 列）」，被盖住的位置不写——
//     同日实测照填成「2024 年 | 2024 年」被报表头重名，右边写「（同左）」被当成排版占位。
//   - 外站链接写成「字（网址）」，字就是网址的只写一次（同日实测只给链接上的字，「原文链接」被报没有地址）；
//     FoodTalks 站内的不写网址（riskLinkShown）。
//   - 图、视频、脚本、样式不出字。

import (
	"net/url"
	"strconv"
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

var riskTextBlocks = map[atom.Atom]bool{
	atom.P: true, atom.Div: true, atom.Section: true, atom.Article: true, atom.Header: true, atom.Footer: true,
	atom.Aside: true, atom.Nav: true, atom.H1: true, atom.H2: true, atom.H3: true, atom.H4: true, atom.H5: true,
	atom.H6: true, atom.Ul: true, atom.Ol: true, atom.Li: true, atom.Dl: true, atom.Dt: true, atom.Dd: true,
	atom.Blockquote: true, atom.Figure: true, atom.Figcaption: true, atom.Pre: true, atom.Hr: true,
	atom.Table: true, atom.Caption: true,
}

func riskBodyText(rawHTML string) string {
	doc, err := html.Parse(strings.NewReader(rawHTML))
	if err != nil { // x/net/html 只在读不了输入时报错，字符串不会
		return htmlToPlainText(rawHTML)
	}
	var sb strings.Builder
	riskTextWalk(&sb, doc)
	var lines []string
	for _, line := range strings.Split(sb.String(), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "\n")
}

func riskTextWalk(sb *strings.Builder, n *html.Node) {
	switch n.Type {
	case html.TextNode:
		sb.WriteString(n.Data)
		return
	case html.ElementNode:
		switch n.DataAtom {
		case atom.Script, atom.Style, atom.Template, atom.Noscript, atom.Img, atom.Video, atom.Audio, atom.Iframe, atom.Svg:
			return
		case atom.Br:
			sb.WriteString("\n")
			return
		case atom.Table:
			sb.WriteString("\n")
			for _, line := range riskTableLines(n) {
				sb.WriteString(line + "\n")
			}
			return
		case atom.A:
			var inner strings.Builder
			for c := n.FirstChild; c != nil; c = c.NextSibling {
				riskTextWalk(&inner, c)
			}
			text := inner.String()
			sb.WriteString(text)
			if href := strings.TrimSpace(htmlAttr(n, "href")); riskLinkShown(href) && strings.TrimSpace(text) != "" && strings.TrimSpace(text) != href {
				sb.WriteString("（" + href + "）")
			}
			return
		}
	}
	block := n.Type == html.ElementNode && riskTextBlocks[n.DataAtom]
	if block {
		sb.WriteString("\n")
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		riskTextWalk(sb, c)
	}
	if block {
		sb.WriteString("\n")
	}
}

// riskLinkShown 外站链接才写网址：FoodTalks 自己站内的（页脚、公司库、站内文章）是系统加的，
// 线上 422 篇每篇都有，写进去只多噪音（2026-12-03 实测平均每篇多 537 字，一半是它们）。
func riskLinkShown(href string) bool {
	u, err := url.Parse(href)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host != "foodtalks.cn" && !strings.HasSuffix(host, ".foodtalks.cn")
}

func htmlAttr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

// riskTableLines 一张表摊成几行字（合并格子的写法见文件开头）。嵌在格子里的表按格子里的字算。
func riskTableLines(table *html.Node) []string {
	type cell struct {
		text             string
		colspan, rowspan int
	}
	var rows [][]cell
	var collect func(n *html.Node)
	collect = func(n *html.Node) {
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			if c.Type != html.ElementNode {
				continue
			}
			switch c.DataAtom {
			case atom.Tr:
				var row []cell
				for td := c.FirstChild; td != nil; td = td.NextSibling {
					if td.Type != html.ElementNode || (td.DataAtom != atom.Td && td.DataAtom != atom.Th) {
						continue
					}
					var inner strings.Builder
					for x := td.FirstChild; x != nil; x = x.NextSibling {
						riskTextWalk(&inner, x)
					}
					row = append(row, cell{
						text:    strings.Join(strings.Fields(inner.String()), " "),
						colspan: riskSpan(htmlAttr(td, "colspan")),
						rowspan: riskSpan(htmlAttr(td, "rowspan")),
					})
				}
				rows = append(rows, row)
			case atom.Thead, atom.Tbody, atom.Tfoot:
				collect(c)
			}
		}
	}
	collect(table)

	const covered = "\x00" // 被往右合并盖住的位置，出字时跳过
	const empty = "\x01"   // 空格子也占住位置，出字时写空
	grid := make([][]string, len(rows))
	for ri, row := range rows {
		col := 0
		for _, c := range row {
			for col < len(grid[ri]) && grid[ri][col] != "" {
				col++
			}
			s := c.text
			if c.colspan > 1 && s != "" {
				s += "（跨 " + strconv.Itoa(c.colspan) + " 列）"
			}
			if s == "" {
				s = empty
			}
			for r := ri; r < min(ri+c.rowspan, len(rows)); r++ {
				for len(grid[r]) < col+c.colspan {
					grid[r] = append(grid[r], "")
				}
				grid[r][col] = s
				for k := col + 1; k < col+c.colspan; k++ {
					grid[r][k] = covered
				}
			}
			col += c.colspan
		}
	}
	lines := make([]string, 0, len(grid))
	for _, cells := range grid {
		var out []string
		for _, c := range cells {
			switch c {
			case covered:
			case empty, "": // "" 是表格不齐时空出来的位置
				out = append(out, "")
			default:
				out = append(out, c)
			}
		}
		lines = append(lines, strings.Join(out, " | "))
	}
	return lines
}

// riskSpan 合并格数：没写、写错、小于 1 都算 1；和浏览器一样封顶（colspan 1000、rowspan 65534）。
func riskSpan(v string) int {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	switch {
	case err != nil || n < 1:
		return 1
	case n > 1000:
		return 1000
	}
	return n
}
