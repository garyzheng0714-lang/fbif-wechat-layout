package main

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// publishHTMLWechatTrailerLeak 发布前最后一道切尾闸门。编辑器预览、自动发布和
// 第三方平台外发一旦再分叉，含这些公众号导流标记的 HTML 不得出门。不用「加入微信群 /
// 关注公众号 / 点击获取更多」——那些是网站页脚合法文案。
var publishWechatTrailerLeakPatterns = []*regexp.Regexp{
	regexp.MustCompile(`欢迎转发朋友圈`),
	regexp.MustCompile(`预览时标签不可点`),
	regexp.MustCompile(`/\s*更多文章\s*/`),
	regexp.MustCompile(`/\s*1000\s*个食品创新案例\s*/`),
	regexp.MustCompile(`后台回复.{0,8}转载`),
	regexp.MustCompile(`后台回复.{0,8}商务合作`),
	regexp.MustCompile(`(?i)fbifmedia`),
}

func publishHTMLWechatTrailerLeak(html string) string {
	for _, re := range publishWechatTrailerLeakPatterns {
		if re.MatchString(html) {
			return re.String()
		}
	}
	return ""
}

// Go 侧切尾与 public/js/rule-behavior-foodtalks.js 的 stripWechatTrailer 对齐：
// 命中最早导流标记即切掉其后全部块。外发从 BlocksJSON 直渲，不走网站渲染器，
// 必须在这里切，不能再靠 isRepost。
var (
	wechatTrailerTipLineRe = regexp.MustCompile(`^\s*提示[：:]\s*$`)
	wechatTrailerRefHeadRe = regexp.MustCompile(`(?i)^\s*(?:[（(]?[一二三四五六七八九十百千0-9]+[)）、.．]?)?\s*参考(?:来源|资料)[：:]?\s*$`)
	siteBusinessLine       = regexp.MustCompile(`资讯投稿\s*欢迎点击提交，商务合作请查看`)
	wechatTrailerTipSigs   = []*regexp.Regexp{
		siteBusinessLine,
		regexp.MustCompile(`欢迎转发朋友圈`),
		regexp.MustCompile(`后台回复.{0,4}转载`),
		regexp.MustCompile(`投稿与商务合作`),
		regexp.MustCompile(`(?i)fbifmedia`),
		regexp.MustCompile(`微信[：:]\s*FBIF_`),
	}
	wechatTrailerMarkers = []*regexp.Regexp{
		siteBusinessLine,
		regexp.MustCompile(`/\s*更多文章\s*/`),
		regexp.MustCompile(`/\s*1000\s*个食品创新案例\s*/`),
		regexp.MustCompile(`预览时标签不可点`),
		regexp.MustCompile(`加入微信群`),
		regexp.MustCompile(`关注公众号`),
		regexp.MustCompile(`点击获取更多`),
		regexp.MustCompile(`长按.{0,4}识别.{0,2}二维码`),
		regexp.MustCompile(`扫码.{0,4}(?:加群|关注|进群)`),
	}
	wechatExternalTrailerMarkers = []*regexp.Regexp{
		regexp.MustCompile(`^\s*延伸阅读\s*$`),
		regexp.MustCompile(`(?i)^\s*END\s*$`),
		regexp.MustCompile(`^\s*版权声明[：:]?\s*$`),
		regexp.MustCompile(`红餐网已同步入驻`),
		regexp.MustCompile(`内容交流\s*[\/／]\s*采访\s*[\/／]\s*转载`),
		regexp.MustCompile(`品牌几何资讯矩阵`),
		regexp.MustCompile(`商务合作\s*[|｜]\s*(?:电话|微信)`),
		// 来源号文末关注引导，其后是账号口号（#128 Vista看天下）。
		regexp.MustCompile(`(?:点击|点)(?:下方|上方|蓝字|名片|卡片)[^，。！!]{0,12}关注`),
		// 「喜欢文章点击"在看、点赞、分享"」「点个在看」「分享、点赞、在看」（灵兽）。
		regexp.MustCompile(`(?:点击|点个|点亮|点一下)[^，。！!]{0,6}在看|(?:点赞|分享)[、，\s]*在看|在看[、，\s]*(?:点赞|分享)`),
	}
	wechatExternalTailConfirmRe = regexp.MustCompile(`(?:来源[：:]|作者[：:]|版权声明|红餐网已同步入驻|内容交流\s*[\/／]\s*采访\s*[\/／]\s*转载|品牌几何资讯矩阵|商务合作\s*[|｜]\s*(?:电话|微信))`)
	wechatExternalEndRe         = regexp.MustCompile(`(?i)^\s*END\s*$`)
)

func wechatTrailerIsTextKind(k string) bool {
	switch canonicalBlockKind(k) {
	case "txt", "h", "cap":
		return true
	default:
		return false
	}
}

func wechatTrailerCollectFollowing(blocks []Block, i int) string {
	var b strings.Builder
	b.WriteString(strings.TrimSpace(blocks[i].PlainText()))
	for j := i + 1; j < len(blocks) && j < i+5; j++ {
		if !wechatTrailerIsTextKind(blocks[j].K) {
			continue
		}
		b.WriteByte('\n')
		b.WriteString(strings.TrimSpace(blocks[j].PlainText()))
	}
	return b.String()
}

// wechatTrailerRepostTipFollows「提示：」后几行里有一整行「本文为转载文章…」：FBIF 转载稿的公众号页脚。
// 只认联系 Bobo 那行认不全，#294 重新同步时重抓回来这行没了（2026-10-30）。
func wechatTrailerRepostTipFollows(blocks []Block, i int) bool {
	for j := i + 1; j < len(blocks) && j < i+5; j++ {
		if wechatTrailerIsTextKind(blocks[j].K) && siteRepostDisclosure(strings.TrimSpace(blocks[j].PlainText())) {
			return true
		}
	}
	return false
}

func wechatTrailerHasRefAfter(blocks []Block, i int) bool {
	for j := i + 1; j < len(blocks); j++ {
		k := canonicalBlockKind(blocks[j].K)
		if k != "txt" && k != "h" {
			continue
		}
		if wechatTrailerRefHeadRe.MatchString(strings.TrimSpace(blocks[j].PlainText())) {
			return true
		}
	}
	return false
}

func wechatTrailerIsNearTail(n, i int) bool {
	if n <= 0 {
		return false
	}
	if n <= 8 {
		min := n - 3
		if min < 1 {
			min = 1
		}
		return i >= min
	}
	return i >= n*65/100
}

func anyWechatTrailerRegexp(text string, patterns []*regexp.Regexp) bool {
	for _, re := range patterns {
		if re.MatchString(text) {
			return true
		}
	}
	return false
}

func wechatTrailerIsExternalMedia(blocks []Block, i int, text string) bool {
	if text == "" || !wechatTrailerIsNearTail(len(blocks), i) {
		return false
	}
	if !anyWechatTrailerRegexp(text, wechatExternalTrailerMarkers) {
		return false
	}
	if wechatExternalEndRe.MatchString(text) {
		return wechatExternalTailConfirmRe.MatchString(wechatTrailerCollectFollowing(blocks, i))
	}
	return true
}

var (
	projectFooterLogo = regexp.MustCompile(`(?i)foodtalks.?logo|ft_footer_logo|e155b7852c10a72f7b73157fdf9c4bf0`)
	projectFooterQR   = regexp.MustCompile(`(?i)(?:^|/)fbif-(?:expo|mp)-qr\.jpg(?:$|[?#])`)
	projectFooterLink = regexp.MustCompile(`^点击获取更多全球食品资讯[。！!]?$`)
)

func projectHeading(block Block) bool {
	if !wechatTrailerIsTextKind(block.K) {
		return false
	}
	title := strings.Join(strings.Fields(block.PlainText()), "")
	return strings.EqualFold(title, projectExpoHeading) || strings.EqualFold(title, projectMPHeading)
}

// 与 site-article-tail.js 同一结构。只从末尾的标志或链接倒推，不靠图片宽高比猜二维码。
// 说明可能被抽成图注或普通段落；每组都必须紧邻完整的关注标题、配图。
func projectFooterStart(blocks []Block) int {
	before := func(end int) int {
		for i := end - 1; i >= 0; i-- {
			if canonicalBlockKind(blocks[i].K) != "txt" || strings.TrimSpace(blocks[i].PlainText()) != "" {
				return i
			}
		}
		return -1
	}
	groupBefore := func(end int) int {
		i := before(end)
		if i >= 0 && !projectHeading(blocks[i]) {
			switch canonicalBlockKind(blocks[i].K) {
			case "txt", "cap":
				i = before(i)
			}
		}
		if i < 0 || canonicalBlockKind(blocks[i].K) != "img" {
			return -1
		}
		i = before(i)
		if i < 0 || !projectHeading(blocks[i]) {
			return -1
		}
		return i
	}
	end := len(blocks)
	last := before(end)
	linked := last >= 0 && projectFooterLink.MatchString(strings.Join(strings.Fields(blocks[last].PlainText()), ""))
	if linked {
		end = last
	}
	i := before(end)
	image := i >= 0 && canonicalBlockKind(blocks[i].K) == "img"
	logo := image && projectFooterLogo.MatchString(blocks[i].Src)
	if !linked && !logo {
		return len(blocks)
	}
	if logo {
		end = i
	}
	start := groupBefore(end)
	if start < 0 && image && !logo {
		// 末行有链接，标志被换成了其他图片。
		start = groupBefore(i)
	}
	if start < 0 {
		return len(blocks)
	}
	if earlier := groupBefore(start); earlier >= 0 {
		return earlier
	}
	return start
}

// FoodTalks 允许自己的拖尾。只有交给第三方平台的最终正文再检查残留的引导和二维码。
func distributionTrailerLeak(blocks []Block) string {
	for _, b := range blocks {
		if projectHeading(b) || projectFooterQR.MatchString(b.Src) {
			return "项目推文拖尾"
		}
	}
	return publishHTMLWechatTrailerLeak(distributionBlocksText(blocks))
}

func stripWechatTrailerBlocks(blocks []Block) []Block {
	blocks = blocks[:projectFooterStart(blocks)]
	for i, block := range blocks {
		if !wechatTrailerIsTextKind(block.K) {
			continue
		}
		text := strings.TrimSpace(block.PlainText())
		if wechatTrailerTipLineRe.MatchString(text) &&
			(anyWechatTrailerRegexp(wechatTrailerCollectFollowing(blocks, i), wechatTrailerTipSigs) || wechatTrailerRepostTipFollows(blocks, i)) {
			if wechatTrailerHasRefAfter(blocks, i) {
				continue
			}
			return append([]Block(nil), blocks[:i]...)
		}
		if text != "" && anyWechatTrailerRegexp(text, wechatTrailerMarkers) {
			if wechatTrailerHasRefAfter(blocks, i) {
				continue
			}
			return append([]Block(nil), blocks[:i]...)
		}
		if wechatTrailerIsExternalMedia(blocks, i, text) {
			if wechatTrailerHasRefAfter(blocks, i) {
				continue
			}
			return append([]Block(nil), blocks[:i]...)
		}
	}
	return blocks
}

func stripWechatTrailerBlocksJSON(blocksJSON string) (string, error) {
	rawJSON := strings.TrimSpace(blocksJSON)
	if rawJSON == "" {
		return "", fmt.Errorf("缺少可切尾的正文块")
	}
	var raw []json.RawMessage
	if err := json.Unmarshal([]byte(rawJSON), &raw); err != nil {
		return "", fmt.Errorf("正文块 JSON 无效：%w", err)
	}
	if len(raw) == 0 {
		return "", fmt.Errorf("正文块为空")
	}
	blocks := make([]Block, len(raw))
	for i, item := range raw {
		if err := json.Unmarshal(item, &blocks[i]); err != nil {
			return "", fmt.Errorf("正文块 JSON 无效：%w", err)
		}
	}
	cut := len(stripWechatTrailerBlocks(blocks))
	if cut == 0 {
		return "", fmt.Errorf("切掉公众号导流尾后正文为空")
	}
	if cut == len(raw) {
		return blocksJSON, nil
	}
	out, err := json.Marshal(raw[:cut])
	if err != nil {
		return "", err
	}
	return string(out), nil
}
