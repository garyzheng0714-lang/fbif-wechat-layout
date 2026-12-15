package plaintext

import (
	"strings"

	"golang.org/x/net/html"
)

// Attr 取 HTML 节点上某个属性的值，没有返回空。
func Attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

// FirstNonEmpty 第一个去掉空白后不为空的值（原样返回，不去空白）。
func FirstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
