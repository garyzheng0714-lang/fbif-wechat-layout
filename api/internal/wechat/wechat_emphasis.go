package wechat

import (
	"strconv"
	"strings"
	"unicode/utf8"
)

// wechat_emphasis.go — 跟整篇正文一样的字色、字号不算强调，丢掉；不一样的留下。

// emphasizeAgainstBody 丢掉跟整篇正文一样的字色和字号。
// 公众号编辑器给每一片都写上正文色和正文字号。这些如果都留着，网站会把每一段都套上字色，盖住网站自己的正文色。
// 只有跟正文不一样的颜色和字号才留下来。原文没写颜色或字号时，写了的那一片就是强调，整篇留着。
func emphasizeAgainstBody(blocks []Block) {
	colorVotes := map[string]int{}
	sizeVotes := map[int]int{}
	plainColor, plainSize := 0, 0
	tally := func(runs []Run) {
		for _, r := range runs {
			n := utf8.RuneCountInString(strings.TrimSpace(r.Text))
			if n == 0 {
				continue
			}
			if r.Color == "" {
				plainColor += n
			} else {
				colorVotes[r.Color] += n
			}
			if r.FontSize == 0 {
				plainSize += n
			} else {
				sizeVotes[r.FontSize] += n
			}
		}
	}
	for i := range blocks {
		tally(blocks[i].Runs)
		for _, row := range blocks[i].Rows {
			for _, cell := range row {
				tally(cell.Runs)
			}
		}
	}
	colorTotal := plainColor
	for _, n := range colorVotes {
		colorTotal += n
	}
	bodyColor := ""
	if colorTotal > 0 {
		candidate := majorityString(colorVotes)
		// 占全文过半的颜色是正文色。没写颜色的片段（含丢掉的白字）不因此把正文色留在每一段上。
		if colorVotes[candidate]*2 > colorTotal {
			bodyColor = candidate
		}
	}
	sizeTotal := plainSize
	for _, n := range sizeVotes {
		sizeTotal += n
	}
	bodySize := 0
	if sizeTotal > 0 {
		candidate := majorityInt(sizeVotes)
		if sizeVotes[candidate]*2 > sizeTotal {
			bodySize = candidate
		}
	}
	strip := func(runs []Run) {
		for i := range runs {
			if bodyColor != "" && runs[i].Color == bodyColor {
				runs[i].Color = ""
			}
			if bodySize > 0 && runs[i].FontSize == bodySize {
				runs[i].FontSize = 0
			}
		}
	}
	for i := range blocks {
		strip(blocks[i].Runs)
		for ri := range blocks[i].Rows {
			for ci := range blocks[i].Rows[ri] {
				strip(blocks[i].Rows[ri][ci].Runs)
			}
		}
	}
}

func majorityString(votes map[string]int) string {
	best, n := "", 0
	for k, v := range votes {
		if v > n || (v == n && (best == "" || k < best)) {
			best, n = k, v
		}
	}
	return best
}

// emphasisColor 丢掉贴在白底上读不清的浅色。公众号常用白字叠在色块上做装饰，
// 色块本身不会进正文，白字若留下来，在网站和公众号复制层都会消失。
func emphasisColor(hex string) string {
	if len(hex) != 6 {
		return ""
	}
	channels := [3]int64{}
	for i := 0; i < 3; i++ {
		n, err := strconv.ParseInt(hex[i*2:i*2+2], 16, 0)
		if err != nil {
			return ""
		}
		channels[i] = n
	}
	for _, n := range channels {
		if n < 230 {
			return hex
		}
	}
	return ""
}

func majorityInt(votes map[int]int) int {
	best, n := 0, 0
	for k, v := range votes {
		if v > n || (v == n && (best == 0 || k < best)) {
			best, n = k, v
		}
	}
	return best
}
