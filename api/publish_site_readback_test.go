package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type siteReadbackCase struct {
	Name       string `json:"name"`
	Provenance struct {
		Original bool   `json:"original"`
		Source   string `json:"source"`
	} `json:"provenance"`
	HTML string `json:"html"`
}

func loadSiteReadback(t *testing.T) map[string]siteReadbackCase {
	t.Helper()
	raw, err := os.ReadFile("testdata/site-readback.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Cases []siteReadbackCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	cases := map[string]siteReadbackCase{}
	for _, c := range fixture.Cases {
		if c.HTML == "" {
			t.Fatalf("%s 没有样稿，先跑 GOLDEN_UPDATE=1 node --test tests/site-readback.test.mjs", c.Name)
		}
		cases[c.Name] = c
	}
	return cases
}

func siteReadbackTipLine(t *testing.T, html string) string {
	t.Helper()
	for _, line := range strings.Split(html, "\n") {
		if strings.Contains(line, siteTipStance) {
			return line
		}
	}
	t.Fatalf("样稿里没有文末声明（%s）", siteTipStance)
	return ""
}

// 渲染器真排出来的文末声明、图注、署名，Go 的认法都认得；补链接把「FBIF 原创」改成转载后，和渲染器直接排的转载稿逐字一样。
func TestSiteReadbackParsesRendererOutput(t *testing.T) {
	cases := loadSiteReadback(t)
	own, sourced, unsourced := cases["原创"], cases["转载有来源"], cases["转载说不出来源"]

	if n := len(ownRepostNoticeRe.FindAllStringIndex(own.HTML, -1)); n != 1 {
		t.Fatalf("原创稿的文末声明认出 %d 处，要 1 处", n)
	}
	for _, c := range []siteReadbackCase{sourced, unsourced} {
		if ownRepostNoticeRe.MatchString(c.HTML) {
			t.Fatalf("%s 被认成了 FBIF 原创声明", c.Name)
		}
	}
	for name, want := range map[string]string{"原创": "FBIF食品饮料创新（ID：FoodInnovation）", "转载有来源": "新周刊"} {
		m := repostNoticeTitleRe.FindStringSubmatch(cases[name].HTML)
		if m == nil || m[2] != want || m[3] != "雀巢收购植物基品牌" {
			t.Fatalf("%s 的文末声明没认出来源和标题：%q", name, m)
		}
	}

	repost := publishJob{ID: 1, SourceName: "新周刊"}
	fixed, prefix := repairRepostNoticeSource(repost, own.HTML)
	if prefix == "" || siteReadbackTipLine(t, fixed) != siteReadbackTipLine(t, sourced.HTML) {
		t.Fatalf("补链接改出的声明和渲染器排的不一样：\n%s\n%s", siteReadbackTipLine(t, fixed), siteReadbackTipLine(t, sourced.HTML))
	}
	disclosed := publishJob{ID: 2, SourceName: "FBIF食品饮料创新",
		BlocksJSON: `[{"k":"txt","runs":[{"type":"txt","text":"本文为转载文章。"}]}]`}
	fixed, prefix = repairRepostNoticeSource(disclosed, own.HTML)
	if prefix != siteTipRepostPrefix || siteReadbackTipLine(t, fixed) != siteReadbackTipLine(t, unsourced.HTML) {
		t.Fatalf("说不出来源的转载，补链接改出的声明和渲染器排的不一样：\n%s\n%s", siteReadbackTipLine(t, fixed), siteReadbackTipLine(t, unsourced.HTML))
	}

	kinds := map[string]string{}
	notices := 0
	for _, b := range editReportBlocks(sourced.HTML) {
		kinds[b.Text] = b.Kind
		if editReportRepostNoticeLine(b.Text) {
			notices++
		}
	}
	if kinds["雀巢新品"] != "cap" || kinds["本文为新周刊原创，作者：张三，转载请联系出处。"] != "note" || kinds["雀巢宣布收购某植物基品牌。"] != "p" {
		t.Fatalf("手改周报认段落种类不对：%v", kinds)
	}
	if notices != 1 {
		t.Fatalf("手改周报认出 %d 处文末声明，要 1 处", notices)
	}
}

func TestSiteTipSuffixHasStance(t *testing.T) {
	if !strings.Contains(siteTipTemplate("site_tip_suffix"), siteTipStance) {
		t.Fatalf("规则默认的文末声明不含「%s」，手改周报认不出来", siteTipStance)
	}
	if siteTipOwnPrefix == "" || siteTipRepostPrefix == "" {
		t.Fatal("规则默认值里没有文末声明开头")
	}
}
