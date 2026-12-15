package plaintext

import "testing"

// TestHTMLToPlainText 剥标签内核：块级标签转换行、实体解码、行首尾空白清理——
// 它决定摘要兜底与模型输入的质量。
func TestHTMLToPlainText(t *testing.T) {
	in := `<p>第一段&amp;文字</p><div> 第二段 </div><img src="x"><h2>小标题</h2>`
	want := "第一段&文字\n第二段\n小标题"
	if got := HTMLToPlain(in); got != want {
		t.Fatalf("HTMLToPlain = %q，应为 %q", got, want)
	}
	if got := TruncateRunes("一二三四五", 3); got != "一二三" {
		t.Fatalf("TruncateRunes 按字符截断错误：%q", got)
	}
}
