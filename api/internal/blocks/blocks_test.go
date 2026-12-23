package blocks

import (
	"reflect"
	"testing"
)

func TestCanonicalKindAndPlainText(t *testing.T) {
	t.Parallel()
	if got := CanonicalKind(" P "); got != "txt" {
		t.Fatalf("CanonicalKind(P)=%q", got)
	}
	if got := CanonicalKind("IMAGE"); got != "img" {
		t.Fatalf("CanonicalKind(IMAGE)=%q", got)
	}
	b := Block{K: "txt", Runs: []Run{{Type: "txt", Text: "a"}, {Type: "link", Text: "b", Href: "https://x"}}}
	if got := b.PlainText(); got != "ab" {
		t.Fatalf("PlainText=%q", got)
	}
	if got := (Block{K: "h", Text: "标题"}).PlainText(); got != "标题" {
		t.Fatalf("PlainText(Text)=%q", got)
	}
}

func TestParseInlineStyleAndImages(t *testing.T) {
	t.Parallel()
	decls := ParseInlineStyle("color: #333 !important; background-color: red; badtoken;")
	if len(decls) != 3 || decls[0].Prop != "color" || decls[0].Value() != "#333" || !decls[2].Malformed {
		t.Fatalf("unexpected decls: %+v", decls)
	}

	raw := `<p><img src="https://a/1.jpg?a=1&amp;b=2"><img src="https://a/1.jpg?a=1&amp;b=2"><img src="https://a/2.jpg"></p>`
	got := ExtractImgSrcs(raw)
	want := []string{"https://a/1.jpg?a=1&b=2", "https://a/2.jpg"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ExtractImgSrcs=%v want %v", got, want)
	}
	rewritten := RewriteImgSrcs(raw, map[string]string{"https://a/1.jpg?a=1&b=2": "https://oss/1.jpg"})
	if got2 := ExtractImgSrcs(rewritten); !reflect.DeepEqual(got2, []string{"https://oss/1.jpg", "https://a/2.jpg"}) {
		t.Fatalf("RewriteImgSrcs -> %v", got2)
	}
}
