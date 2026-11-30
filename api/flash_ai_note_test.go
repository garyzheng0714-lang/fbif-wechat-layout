package main

import (
	"strings"
	"testing"
)

// TestFlashAINoteOnlyOnTestSite 测试站的快讯正文最后加 AI 说明，正式站还不加；审核卡上的稿子不带这一行。
func TestFlashAINoteOnlyOnTestSite(t *testing.T) {
	t.Setenv(flashFoodTalksTargetEnv, "")
	test := flashSiteTargetFromEnv()
	if test.aiNote != flashAINote || test.front != foodTalksTestFrontURL {
		t.Fatalf("测试站：%+v", test)
	}
	p := &flashPipeline{aiNote: test.aiNote}
	body := []string{"甲", "乙"}
	html := foodTalksFlashHTML(p.publishedBody(body))
	if !strings.HasSuffix(html, "<p>"+flashAINote+"</p>") || len(body) != 2 {
		t.Fatalf("发出去的正文最后一段应是 AI 说明，原稿不动：%s %v", html, body)
	}
	t.Setenv(flashFoodTalksTargetEnv, "production")
	if prod := flashSiteTargetFromEnv(); prod.aiNote != "" {
		t.Fatal("正式站还没定措辞，不加")
	}
	if got := (&flashPipeline{}).publishedBody(body); len(got) != 2 {
		t.Fatalf("没配说明就原样：%v", got)
	}
}
