package main

import "testing"

func TestWechatCoverTemplateDoesNotAuthorizeAnotherImage(t *testing.T) {
	const stored = "https://img.invalid/old.png?v=1"
	const manual = "https://img.invalid/manual.png?v=1"
	if wechatCoverMatchesBaseline(manual, stored, true) {
		t.Error("旧图为模板时也应保留另一张人工封面")
	}
	if wechatCoverMatchesBaseline("", stored, true) {
		t.Error("站上已移除封面，不能按本地模板自动回填")
	}
}

func TestWechatCoverTemplateAllowsSameImageOnly(t *testing.T) {
	const stored = "https://img.invalid/template.png?v=1"
	const renewed = "https://img.invalid/template.png?v=2"
	if !wechatCoverMatchesBaseline(renewed, stored, true) {
		t.Error("同一模板图仅查询串发生变化，应允许同步")
	}
	if wechatCoverMatchesBaseline(renewed, stored, false) {
		t.Error("普通图仍需精确匹配")
	}
	if !wechatCoverMatchesBaseline(stored, stored, false) {
		t.Error("普通图仍与基线相同时应允许同步")
	}
}
