package main

import (
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestDistributionPublishedProjectFooter(t *testing.T) {
	const (
		expo   = "https://cdn.example/assets/foodtalks-site/fbif-expo-qr.jpg"
		mp     = "https://cdn.example/assets/foodtalks-site/fbif-mp-qr.jpg"
		body   = `<p>正文里也会提到关注FBIF食品创新展。</p><p>提示：请核对入场时间。</p><p>参观安排以现场为准。</p>`
		group1 = `<p style="color: #01396a; font-size: 20px;"><strong>关注FBIF食品创新展</strong></p><p><br /></p><p><img src="` + expo + `" width="600" /></p>`
		group2 = `<p><strong>关注FBIF食品饮料创新公众号</strong></p><p><img src="` + mp + `" width="600" /></p>`
		note   = `<p><em><span style="color: #7f7f7f; font-size: 14px;">底部补充说明</span></em></p>`
		logo   = `<p><img src="` + ftFooterLogo + `" alt="FoodTalks logo" width="130" height="27" /></p>`
		link   = `<p>点击获取更多<a href="https://www.foodtalks.cn/">全球食品资讯</a></p>`
		biz    = `<p><a href="https://mp.foodtalks.cn/">资讯投稿</a>欢迎点击提交，商务合作请查看“FoodTalks商务合作方案”，并联系Bobo。</p><p><img src="https://cdn.example/bobo.jpg" /></p>`
	)
	stubDistributionImageSize(t, map[string][2]int{expo: {600, 267}, mp: {600, 267}, ftFooterLogo: {130, 27}})
	for name, tail := range map[string]string{
		"双码":        group1 + group2 + logo + link,
		"单码":        group2 + logo + link,
		"单码带说明只有标志": group1 + note + logo,
		"双码各有说明":    group1 + note + group2 + note + logo + link,
		"单码只有链接":    group1 + link,
		"单码带说明只有链接": group2 + note + link,
		"常规仅商务":     biz,
		"常规声明及商务":   "<p>提示：</p><p>*本文为FBIF食品饮料创新原创。</p>" + biz,
	} {
		t.Run(name, func(t *testing.T) {
			if leak := publishHTMLWechatTrailerLeak(body + tail); leak != "" {
				t.Fatalf("误拦合法 FoodTalks 正文: %s", leak)
			}
			job, err := overlayPublishJobWithPublishedNews(publishJob{}, foodtalks.NewsDetail{
				Title: "食品创新展参观安排", SourceName: "FBIF食品创新展", Content: body + tail, CoverImg: "https://cdn.example/cover.jpg",
			})
			if err != nil {
				t.Fatal(err)
			}
			for _, key := range []string{"toutiao", "baijiahao"} {
				_, out, err := buildRobotOutgoing(job, testPlatform(t, key), publishExternalDraft{}, nil)
				if err != nil {
					t.Fatalf("%s: %v", key, err)
				}
				want := "txt 正文里也会提到关注FBIF食品创新展。\ntxt 提示：请核对入场时间。\ntxt 参观安排以现场为准。\ntxt 本文为FBIF食品创新展原创，转载请联系授权。"
				if got := distributionOutline(out.Blocks); got != want || out.Cover != "https://cdn.example/cover.jpg" {
					t.Errorf("%s 正文被误切或拖尾泄漏，封面 %s，输出\n%s", key, out.Cover, got)
				}
			}
		})
	}
}

func TestDistributionRejectsResidualProjectFooter(t *testing.T) {
	for _, block := range []Block{
		{K: "img", Src: "https://cdn.example/assets/foodtalks-site/fbif-expo-qr.jpg?ver=1"},
		{K: "img", Src: "https://cdn.example/assets/foodtalks-site/fbif-mp-qr.jpg"},
		{K: "txt", Text: "关注 FBIF 食品饮料创新公众号"},
	} {
		base := &distributionContent{Blocks: []Block{{K: "txt", Text: "正文"}, block}}
		_, _, err := buildRobotOutgoing(publishJob{Title: "食品创新展参观安排"}, testPlatform(t, "toutiao"), publishExternalDraft{}, base)
		if err == nil || !strings.Contains(err.Error(), "导流尾") {
			t.Errorf("漏拦 %+v: %v", block, err)
		}
	}
}

func TestProjectFooterKeepsBody(t *testing.T) {
	blocks := []Block{{K: "txt", Text: "关注FBIF食品创新展"}, {K: "img", Src: "https://cdn.example/report.jpg"}, {K: "txt", Text: "现场报道。"}}
	if got := stripWechatTrailerBlocks(blocks); len(got) != len(blocks) {
		t.Fatalf("正文被误切: %+v", got)
	}
}
