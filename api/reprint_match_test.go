package main

import (
	"strings"
	"testing"
)

func TestReprintArticleIdentity(t *testing.T) {
	a := newsCandidate(publishJob{SourceURL: "https://example.org/a", OriginalSourceURL: "https://www.example.org/"})
	b := newsCandidate(publishJob{SourceURL: "https://example.org/b", OriginalSourceURL: "http://www.example.org/?utm_source=app"})
	if a.match(b) != "" {
		t.Error("不同文章的阅读原文都指向媒体首页，不应判重")
	}
	b.addSource("http://example.org/a?utm_campaign=beta#details")
	if a.match(b) != siteMatchSameSource {
		t.Error("同文跟踪参数不影响判重")
	}
	if siteSourceID("https://example.org/?id=123") == "" {
		t.Error("保留文章编号")
	}
}
func TestReprintStrictFingerprint(t *testing.T) {
	policy := newReprintMatcher(map[string]string{"Acme": "示例食品", "示例食品": "示例食品"})
	q := siteCandidate{title: "ACME 今年销售额 １，２００.０ 万！", body: "甲乙丙丁", strict: policy}
	if q.match(siteCandidate{title: "示例食品今年销售额1200万"}) != siteMatchSameTitle {
		t.Error("别名、标点和数字")
	}
	if q.match(siteCandidate{title: "示例食品今年销售额12000万"}) != "" {
		t.Error("小数点不能消失")
	}
	for _, tc := range []struct {
		n    int
		want siteMatchKind
	}{{85, siteMatchSameBody}, {84, siteMatchSuspect}, {70, siteMatchSuspect}, {69, ""}} {
		var b strings.Builder
		for i := 0; i < 103; i++ {
			b.WriteRune(rune(0x4e00 + i))
		}
		q.body = b.String()
		other := siteCandidate{body: string([]rune(q.body)[:tc.n+3]) + strings.Repeat("外", 100-tc.n)}
		if got := q.match(other); got != tc.want {
			t.Errorf("%d%%: %q", tc.n, got)
		}
	}
}
