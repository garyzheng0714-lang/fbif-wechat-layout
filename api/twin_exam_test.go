package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/plaintext"
)

// Go/网页各写一份的判定，两边读同一份考卷 testdata/twin-exams/*.json（网页那一半见 tests/twin-exam.test.mjs、
// frontend/tests/char-count-exam.test.ts）。每行 in 是输入，out 按实现列出今天的结果；两边不一样的照实记
// （2026-12 用户定「先不统一」），成对的两列不一样时那行要写 drift 说明；谁再变，考卷就红。

type twinExam struct {
	Note  string            `json:"_说明"`
	Impls map[string]string `json:"impls"`
	Pairs [][2]string       `json:"pairs"`
	Cases []twinExamCase    `json:"cases"`
}

type twinExamCase struct {
	In    json.RawMessage            `json:"in"`
	Out   map[string]json.RawMessage `json:"out"`
	Drift string                     `json:"drift"`
}

type twinExamImpl func(t *testing.T, in json.RawMessage) any

func twinString(t *testing.T, in json.RawMessage) string {
	t.Helper()
	var s string
	if err := json.Unmarshal(in, &s); err != nil {
		t.Fatalf("考卷输入应是字符串: %s", in)
	}
	return s
}

func twinStrings(t *testing.T, in json.RawMessage) []string {
	t.Helper()
	var list []string
	if err := json.Unmarshal(in, &list); err != nil {
		t.Fatalf("考卷输入应是字符串数组: %s", in)
	}
	return list
}

func twinTextBlocks(lines []string) []Block {
	blocks := make([]Block, len(lines))
	for i, line := range lines {
		blocks[i] = Block{K: "txt", Runs: []Run{{Type: "txt", Text: line}}}
	}
	return blocks
}

func twinStringImpl(fn func(string) any) twinExamImpl {
	return func(t *testing.T, in json.RawMessage) any { return fn(twinString(t, in)) }
}

func twinRegexImpl(re interface{ MatchString(string) bool }) twinExamImpl {
	return twinStringImpl(func(s string) any { return re.MatchString(s) })
}

var goTwinImpls = map[string]map[string]twinExamImpl{
	"regex-safety": {
		// 规则 params/lists 的上限是 300 字（与网页一样）；顶层键 Go 另限 200 字。
		"go.validateBrowserSafeRegex": twinStringImpl(func(s string) any { return validateBrowserSafeRegex("behavior.exam", s, 300) == nil }),
		"go.isRuleBehaviorRegexKey":   twinStringImpl(func(s string) any { return isRuleBehaviorRegexKey(s) }),
	},
	"credit-line": {
		"go.isHeadCreditLine":     twinStringImpl(func(s string) any { return isHeadCreditLine(s) }),
		"go.headCreditScanBlocks": func(*testing.T, json.RawMessage) any { return headCreditScanBlocks },
	},
	"wechat-trailer": {
		"go.stripWechatTrailerBlocks": func(t *testing.T, in json.RawMessage) any {
			return len(stripWechatTrailerBlocks(twinTextBlocks(twinStrings(t, in))))
		},
		"go.publishHTMLWechatTrailerLeak": func(t *testing.T, in json.RawMessage) any {
			return publishHTMLWechatTrailerLeak(strings.Join(twinStrings(t, in), "\n")) != ""
		},
	},
	"heading-numbers": {
		"go.sectionNumberLine":          twinRegexImpl(sectionNumberLineRe),
		"go.isSiteSecondaryHeadingText": twinStringImpl(func(s string) any { return isSiteSecondaryHeadingText(s) }),
		"go.numberedHeading":            twinRegexImpl(numberedHeadingRe),
		"go.isTopHeading": func(t *testing.T, in json.RawMessage) any {
			texts := twinStrings(t, in)
			top := make([]bool, len(texts))
			for i, text := range texts {
				top[i] = blockFromRoleDecision(ObservedBlock{Text: text, Tag: "p"}, "h").Level != 3
			}
			return top
		},
	},
	"heading-sentence-end": {
		"go.isCenteredLargeHeadingObservation": twinStringImpl(func(s string) any {
			return isCenteredLargeHeadingObservation(ObservedBlock{Text: s, TextLen: utf8.RuneCountInString(s), Centered: true})
		}),
	},
	"paragraph-breaks": {
		"go.keepSourceTightness": func(t *testing.T, in json.RawMessage) any {
			var paras []struct {
				Text  string `json:"text"`
				Tight bool   `json:"tight"`
				Kind  string `json:"kind"`
			}
			if err := json.Unmarshal(in, &paras); err != nil {
				t.Fatalf("段落考卷输入: %v", err)
			}
			decisions := make([]RoleDecision, len(paras))
			for i, p := range paras {
				block := Block{K: "txt", Runs: []Run{{Type: "txt", Text: p.Text}}, TightBefore: p.Tight}
				if p.Kind == "h" {
					block = Block{K: "h", Text: p.Text, TightBefore: p.Tight}
				}
				decisions[i] = RoleDecision{Index: i, Block: block}
			}
			keepSourceTightness(decisions)
			for _, d := range decisions {
				if d.Block.TightBefore {
					return true
				}
			}
			return false
		},
	},
	"footer-html": {
		"go.validateFooterHTML": twinStringImpl(func(s string) any { return validateFooterHTML(s) == nil }),
	},
	"ref-header": {
		"go.converterRefHead":    twinRegexImpl(refSectionHeadRe),
		"go.trailerRefHead":      twinRegexImpl(wechatTrailerRefHeadRe),
		"go.distributionRefHead": twinRegexImpl(referenceHeaderRe),
	},
	"caption-credit": {
		"go.isPrefaceMetadataLine":                   twinStringImpl(func(s string) any { return isPrefaceMetadataLine(s) }),
		"go.blocksCaptionAssociationAsArticleCredit": twinStringImpl(func(s string) any { return blocksCaptionAssociationAsArticleCredit(s) }),
		"go.isImageSourceLine":                       twinStringImpl(func(s string) any { return isImageSourceLine(s) }),
		"go.imageSourceCredit": twinStringImpl(func(s string) any {
			return imageSourceCreditRE.MatchString(strings.TrimLeft(strings.TrimSpace(s), "（([【 "))
		}),
		"go.captionSourcePattern": twinRegexImpl(captionSourcePattern),
	},
	"provenance": {
		"go.ownAccount": twinStringImpl(func(s string) any {
			own := siteOwnAccounts()
			return own[s] || sourceIsOwnAccount(s, own)
		}),
		"go.ownAccountExact":      twinStringImpl(func(s string) any { return siteOwnAccounts()[s] }),
		"go.siteRepostDisclosure": twinStringImpl(func(s string) any { return siteRepostDisclosure(s) }),
		"go.publishDeclaredSource": func(t *testing.T, in json.RawMessage) any {
			blocks, err := json.Marshal(twinTextBlocks(twinStrings(t, in)))
			if err != nil {
				t.Fatal(err)
			}
			return publishDeclaredSource(string(blocks))
		},
	},
	"char-count": {
		"go.titleLength": func(t *testing.T, in json.RawMessage) any {
			var c struct {
				Text string `json:"text"`
				Half bool   `json:"half"`
			}
			if err := json.Unmarshal(in, &c); err != nil {
				t.Fatalf("字数考卷输入: %v", err)
			}
			return distributionPlatform{TitleHalfWidthASCII: c.Half}.titleLength(plaintext.CompactSpaces(c.Text))
		},
	},
}

func loadTwinExams(t *testing.T) map[string]twinExam {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join("testdata", "twin-exams", "*.json"))
	if err != nil || len(paths) == 0 {
		t.Fatalf("读不到双份判定考卷: %v", err)
	}
	exams := make(map[string]twinExam, len(paths))
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var exam twinExam
		if err := json.Unmarshal(raw, &exam); err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		exams[strings.TrimSuffix(filepath.Base(path), ".json")] = exam
	}
	return exams
}

func sortedKeys[V any](m map[string]V, prefix string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		if strings.HasPrefix(k, prefix) {
			keys = append(keys, k)
		}
	}
	sort.Strings(keys)
	return keys
}

// 考卷本身的规矩：每行两边都有人考；成对的两列结果不一样就写 drift，一样就不写（谁改齐了，说明跟着删）。
func TestTwinExamFilesWellFormed(t *testing.T) {
	exams := loadTwinExams(t)
	if got, want := sortedKeys(exams, ""), sortedKeys(goTwinImpls, ""); !reflect.DeepEqual(got, want) {
		t.Fatalf("考卷 %v 与 Go 接的实现 %v 不一致", got, want)
	}
	for name, exam := range exams {
		if strings.TrimSpace(exam.Note) == "" || len(exam.Cases) == 0 {
			t.Errorf("%s: 缺 _说明或没有考题", name)
		}
		for _, pair := range exam.Pairs {
			for _, impl := range pair {
				if _, ok := exam.Impls[impl]; !ok {
					t.Errorf("%s: pairs 里的 %s 没在 impls 里登记", name, impl)
				}
			}
		}
		for i, row := range exam.Cases {
			goSide, jsSide := false, false
			for impl := range row.Out {
				if _, ok := exam.Impls[impl]; !ok {
					t.Errorf("%s 第 %d 行: %s 没在 impls 里登记", name, i+1, impl)
				}
				goSide = goSide || strings.HasPrefix(impl, "go.")
				jsSide = jsSide || strings.HasPrefix(impl, "js.")
			}
			if !goSide || !jsSide {
				t.Errorf("%s 第 %d 行: Go、网页两边都要有结果", name, i+1)
			}
			differs := false
			for _, pair := range exam.Pairs {
				a, okA := row.Out[pair[0]]
				b, okB := row.Out[pair[1]]
				if okA && okB && string(a) != string(b) {
					differs = true
				}
			}
			if differs != (strings.TrimSpace(row.Drift) != "") {
				t.Errorf("%s 第 %d 行 %s: 成对的结果不一样要写 drift，一样就不写（differs=%v）", name, i+1, row.In, differs)
			}
		}
	}
}

func TestTwinExamsGoSide(t *testing.T) {
	for name, exam := range loadTwinExams(t) {
		impls := goTwinImpls[name]
		if got, want := sortedKeys(impls, "go."), sortedKeys(exam.Impls, "go."); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: 考卷列的 Go 实现 %v 与这里接的 %v 不一致", name, want, got)
			continue
		}
		for i, row := range exam.Cases {
			for impl, wantRaw := range row.Out {
				if !strings.HasPrefix(impl, "go.") {
					continue
				}
				got, err := json.Marshal(impls[impl](t, row.In))
				if err != nil {
					t.Fatal(err)
				}
				var want, have any
				_ = json.Unmarshal(wantRaw, &want)
				_ = json.Unmarshal(got, &have)
				if !reflect.DeepEqual(have, want) {
					t.Errorf("%s 第 %d 行 %s(%.80s) = %s，考卷记的是 %s", name, i+1, impl, row.In, got, wantRaw)
				}
			}
		}
	}
}
