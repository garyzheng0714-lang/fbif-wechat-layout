package main

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestEditorCompanyOptionsOnlySelectSubjects(t *testing.T) {
	stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{
		"东方树叶":     {{ID: 1, CnName: "农夫山泉股份有限公司", URLCode: "tea", Brands: []foodtalks.CompanyBrand{{CompanyID: 1, Name: "东方树叶"}}}},
		"三得利":      {{ID: 2, CnName: "三得利（中国）投资有限公司", ShortCnName: "三得利", URLCode: "other-tea"}},
		"盒马":       {{ID: 3, CnName: "盒马", URLCode: "shop"}},
		"物美":       {{ID: 4, CnName: "物美超市", URLCode: "market"}},
		"好想来":      {{ID: 5, CnName: "好想来", URLCode: "snack"}},
		"7-Eleven": {{ID: 6, CnName: "7-11便利店", EnName: "7-Eleven", URLCode: "store"}},
		"一处提及":     {{ID: 7, CnName: "一处提及", URLCode: "once"}},
	}}
	p := &publishPipeline{now: time.Now, foodTalks: func() (foodTalksAPI, error) { return stub, nil }}
	j := publishJob{Flow: publishFlowManualEditor, Title: "无糖茶调研", Tags: []string{"无糖茶", "盒马"}, ContentHTML: "<p>" +
		strings.Repeat("东方树叶、", 18) + strings.Repeat("三得利、", 14) + strings.Repeat("盒马、", 13) +
		strings.Repeat("物美、", 10) + strings.Repeat("好想来、", 8) + strings.Repeat("7-ELEVEn、", 4) +
		"一处提及、AB7-ElevenT</p><figcaption>一处提及</figcaption>"}
	req := siteEditorDraftPayload{Title: j.Title, ContentHTML: j.ContentHTML, CompanySubjects: []string{"东方树叶", "三得利"}, CompanyMentions: []string{"物美", "好想来", "7-Eleven", "一处提及", "盒马"}}
	options, selected, err := p.editorCompanies(t.Context(), j, req)
	if err != nil || len(options) != 6 || !slices.Equal(companyMatchIDs(selected), []int64{1, 2}) {
		t.Fatalf("只预选主角，保留其余高频候选：%+v %+v %v", options, selected, err)
	}
	for i, n := range []int{18, 14, 13, 10, 8, 4} {
		if options[i].Count != n || options[i].Primary != (i < 2) {
			t.Fatalf("次数或主次不对：%+v", options)
		}
	}
	if slices.Contains(stub.calls, "一处提及") {
		t.Fatalf("不能把图注算作正文：%v", stub.calls)
	}
	req.CompanyIDs = []int64{2, 4, 6}
	news, _, err := p.assembleSiteEditorNews(t.Context(), j, req, "", siteEditorCategoryOption{}, j.ContentHTML)
	if err != nil || !slices.Equal(news.RelatedCompanyIDs, req.CompanyIDs) || strings.Count(news.Content, "mc-company-link") != 3 ||
		!strings.Contains(news.Content, ">7-ELEVEn</a>") || strings.Contains(news.Content, "/company/tea\"") {
		t.Fatalf("编辑换选后只能关联勾选的三家，并保留原文大小写：%v %v %s", err, news.RelatedCompanyIDs, news.Content)
	}
	j.CompanyOptions = options
	j.ReprintNews = &news
	j.Flow = publishFlowAutoReprint
	stub.calls = nil
	_, kept, err := p.editorCompanies(t.Context(), j, siteEditorDraftPayload{})
	if err != nil || !slices.Equal(companyMatchIDs(kept), req.CompanyIDs) || len(stub.calls) != 0 {
		t.Fatalf("重开时应复用已核实的候选与选择：%+v %v %v", kept, stub.calls, err)
	}
	req.CompanyIDs = []int64{}
	cleared, _, err := p.assembleSiteEditorNews(t.Context(), j, req, "", siteEditorCategoryOption{}, news.Content)
	if err != nil || len(cleared.RelatedCompanyIDs) != 0 || cleared.Content != j.ContentHTML {
		t.Fatalf("清空后正文和公司栏均应去掉关联：%v %+v", err, cleared)
	}
	j.ReprintNews = &cleared
	_, kept, err = p.editorCompanies(t.Context(), j, siteEditorDraftPayload{})
	if err != nil || len(kept) != 0 {
		t.Fatal("重开已清空的稿件不能重新勾选")
	}
	for _, ids := range [][]int64{{1, 2, 3, 4}, {2, 2}, {88}, {7}} {
		req.CompanyIDs = ids
		if _, _, err := p.editorCompanies(t.Context(), j, req); err == nil {
			t.Errorf("误收无效编号：%v", ids)
		}
	}
	j.ContentHTML = "<p>物美只提一次</p>"
	if _, _, err := p.editorCompanies(t.Context(), j, siteEditorDraftPayload{CompanyIDs: []int64{4}}); err == nil {
		t.Error("删减后不再符合条件的公司不能继续注入")
	}
}

func TestEditorCompanyPrimaryCapAndExplicitNoSubject(t *testing.T) {
	m, err := parseEnrichmentJSON(`{"tags":["示例甲"],"company_subjects":[],"company_mentions":["示例甲"]}`, nil)
	if err != nil || m.CompanySubjects == nil || len(m.CompanyMentions) != 1 {
		t.Fatalf("没有主角不等于未返回该字段：%+v %v", m, err)
	}
	stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{"示例甲": {{ID: 1, CnName: "示例甲", URLCode: "a"}}}}
	p := &publishPipeline{foodTalks: func() (foodTalksAPI, error) { return stub, nil }}
	j := publishJob{Flow: publishFlowManualEditor, Tags: m.Tags, ContentHTML: "<p>示例甲与示例甲</p>"}
	options, selected, err := p.editorCompanies(t.Context(), j, siteEditorDraftPayload{CompanySubjects: m.CompanySubjects, CompanyMentions: m.CompanyMentions})
	if err != nil || len(options) != 1 || len(selected) != 0 {
		t.Fatalf("无主角时不自动关联：%+v %v %v", options, selected, err)
	}
	var many []siteCompanyOption
	for i := int64(1); i <= 4; i++ {
		many = append(many, siteCompanyOption{ID: i, Primary: true})
	}
	if !slices.Equal(companyMatchIDs(selectedCompanyMatches(many, nil)), []int64{1, 2, 3}) {
		t.Error("主体不得超过三家")
	}
	wrong := foodtalks.Company{ID: 1, CnName: "茶行业集团", URLCode: "a", Brands: []foodtalks.CompanyBrand{{CompanyID: 2, Name: "茶行业"}}}
	if matchFoodTalksCompany([]foodtalks.Company{wrong}, "茶行业") != nil {
		t.Error("公司前缀和其他公司的品牌不能匹配")
	}
}

func TestReprintCompanyOptionsPersistEmptySelectionWithoutFallingBackToTags(t *testing.T) {
	// 明确没有候选和旧稿从未查过公司库，读回后必须仍可区分。
	for _, present := range []bool{true, false} {
		j := publishJob{Flow: publishFlowAutoReprint, Tags: []string{"示例甲"}, ContentHTML: "<p>示例甲发布了公告</p>"}
		if present {
			j.CompanyOptions = []siteCompanyOption{}
		}
		raw, err := json.Marshal(j)
		if err != nil {
			t.Fatal(err)
		}
		var saved publishJob
		if err := json.Unmarshal(raw, &saved); err != nil {
			t.Fatal(err)
		}
		if (saved.CompanyOptions != nil) != present {
			t.Fatalf("存盘丢失公司库检查状态，有过结果=%t：%s", present, raw)
		}
	}
}

func TestReprintFormattingAndCompanyChangesSavedWithoutNewRiskInput(t *testing.T) {
	j := publishJob{Title: "标题", ContentHTML: "<p>章节</p><p>内容</p>"}
	j.ReprintNews = &foodtalks.News{Title: j.Title, Content: j.ContentHTML, RelatedCompanyIDs: []int64{1}}
	base := buildReprintBaseline(j)
	req := siteEditorDraftPayload{Title: j.Title, ContentHTML: j.ContentHTML, CategoryKey: base.CategoryKey}
	if reprintDraftDiffersFromJob(j, req) {
		t.Fatal("相同稿件不应重新保存")
	}
	for _, body := range []string{"<h2>章节</h2><p>内容</p>", "<h3>章节</h3><p>内容</p>", "<p>章节</p><p><strong>内容</strong></p>"} {
		req.ContentHTML = body
		if !reprintDraftDiffersFromJob(j, req) || reprintRiskInputChanged(j, req.Title, body) {
			t.Errorf("纯格式编辑要保存且不重复校对：%s", body)
		}
	}
	req.ContentHTML = j.ContentHTML
	for _, ids := range [][]int64{{}, {2}} {
		req.CompanyIDs = ids
		if !reprintDraftDiffersFromJob(j, req) {
			t.Fatalf("漏掉公司关联变动 %v", ids)
		}
	}
	if !reprintRiskInputChanged(j, req.Title, `<p>章节</p><p><a href="https://example.org/story">内容</a></p>`) {
		t.Fatal("外链变化需要重新校对")
	}
}

func TestCompanyLinksPreserveEncodedBrandText(t *testing.T) {
	company := foodtalks.Company{ID: 9, CnName: "示例", URLCode: "sample"}
	for _, tc := range []struct{ brand, text string }{
		{"M&M", "m&amp;M"},
		{"Sam's", "Sam&#39;s"},
	} {
		body := "<p>新品来自 " + tc.text + "，另有配料 &lt;1%。</p>"
		linked := injectOneCompanyLink(body, "https://example.org", siteCompanyMatch{Anchor: tc.brand, Company: company})
		if !strings.Contains(linked, ">"+tc.text+"</a>") || stripCompanyLinks(linked) != body {
			t.Errorf("添加、取消关联必须保留原有文字和转义：%s → %s", linked, stripCompanyLinks(linked))
		}
	}
	// 旧稿中的转义文字不应在取消关联时变成 HTML 标记。
	raw := `<p><a class="mc-company-link" href="/company/sample">&lt;示例&gt;</a></p>`
	if got := stripCompanyLinks(raw); got != "<p>&lt;示例&gt;</p>" {
		t.Errorf("清除公司链接改变了原有文字：%s", got)
	}
}
