package feishucard

import "testing"

func TestCardFieldEscapes(t *testing.T) {
	if got := SafeText("  [甲]\n*乙* https://example.org/  ", 40); got != "［甲］ ＊乙＊ https：／／example.org/" {
		t.Errorf("SafeText = %q", got)
	}
	if got := SafeText("<文> 末尾", 3); got != "‹文›" {
		t.Errorf("SafeText truncated = %q", got)
	}
	if got := SafeText("https://x", 6); got != "https：" {
		t.Errorf("SafeText truncated inside URL = %q", got)
	}
	if got := SafeURL("https://example.org/a?q=[x](y)"); got != "https://example.org/a?q=%5Bx%5D%28y%29" {
		t.Errorf("SafeURL = %q", got)
	}
	if got := SafeURL("https://example.org/a?q='"); got != "https://example.org/a?q=%27" {
		t.Errorf("SafeURL with single quote = %q", got)
	}
	if got := SafeURL("relative/path"); got != "" {
		t.Errorf("unexpected relative URL %q", got)
	}
}
