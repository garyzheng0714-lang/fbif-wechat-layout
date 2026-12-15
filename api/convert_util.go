package main

// convert_util.go — 转换和抓取各处都用的小工具。

import (
	"strings"

	"golang.org/x/net/html"
)

func getAttr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

// trimCreditLead 去掉首尾空白和行首的括号：署名、图片来源、图注常写成「（图片来源：X）」「【作者】」。
func trimCreditLead(text string) string {
	return strings.TrimLeft(strings.TrimSpace(text), "（([【 ")
}
