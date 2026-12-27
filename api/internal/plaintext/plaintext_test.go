package plaintext

import (
	"strings"
	"testing"
)

// TestHTMLToPlainText 剥标签内核：块级标签转换行、实体解码、行首尾空白清理——
// 它决定摘要兜底与模型输入的质量。
func TestHTMLToPlainText(t *testing.T) {
	in := `<p>第一段&amp;文字</p><div> 第二段 </div><img src="x"><h2>小标题</h2>`
	want := "第一段&文字\n第二段\n小标题"
	if got := HTMLToPlain(in); got != want {
		t.Fatalf("HTMLToPlain = %q，应为 %q", got, want)
	}
}

func TestTruncateRunes(t *testing.T) {
	for _, tc := range []struct {
		text string
		n    int
		want string
	}{
		{"一二三四五", 3, "一二三"},
		{"a界𠀀b", 3, "a界𠀀"},
		{"摘要", 0, ""},
		{"摘要", 2, "摘要"},
		{"", 1, ""},
		{"\xff\xfe尾", 2, "\uFFFD\uFFFD"},
		{"\xff尾", 2, "\xff尾"},
		{"摘要" + strings.Repeat("内容", 3000), 2, "摘要"},
	} {
		if got := TruncateRunes(tc.text, tc.n); got != tc.want {
			t.Errorf("TruncateRunes(%.16q, %d) = %.32q, want %q", tc.text, tc.n, got, tc.want)
		}
	}
}

func BenchmarkTruncateRunes(b *testing.B) {
	text := strings.Repeat("单元测试输入", 1000)
	b.ReportAllocs()
	for b.Loop() {
		TruncateRunes(text, 40)
	}
}
