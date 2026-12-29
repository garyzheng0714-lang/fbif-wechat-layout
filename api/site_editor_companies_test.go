package main

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestReprintCompanyAfterPrefillTimeout(t *testing.T) {
	env := newReprintTestEnv(t)
	stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{
		"娃哈哈": {{ID: 113, CnName: "杭州娃哈哈集团有限公司", ShortCnName: "娃哈哈,娃哈哈集团", URLCode: "Wahaha"}},
	}}
	p := env.pipeline
	p.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
	p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
		return publishEnrichment{}, errAIStalled
	}
	job, _, err := env.store.createSeeded("site:"+testPublishSourceURL, testPublishSourceURL, func(j *publishJob) {
		j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
		j.Title = "娃哈哈巢湖工厂已正式关停，绝大多数员工签了0.6N离职补偿协议"
		j.ContentHTML = "<p>据报道，娃哈哈巢湖工厂已关停。</p>" + strings.Repeat("<p>娃哈哈</p>", 5)
		j.SourceName = "蓝鲸新闻"
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.stageEnrich(t.Context(), job); err != nil {
		t.Fatal(err)
	}
	saved := mustJob(t, env, job.ID)
	if len(saved.CompanyOptions) != 1 || saved.CompanyOptions[0].Count != 6 || !saved.CompanyOptions[0].Primary {
		t.Fatalf("预填超时后漏选了标题主体：%+v", saved.CompanyOptions)
	}
	if !strings.Contains(saved.ContentHTML, ">娃哈哈</a>巢湖工厂") || len(saved.Tags) != 0 {
		t.Fatalf("首次提及要有链接，不应编造标签：%s %v", saved.ContentHTML, saved.Tags)
	}
	news, err := p.buildSiteNews(t.Context(), saved, foodtalks.PublishStatusDraft)
	if err != nil || !slices.Equal(news.RelatedCompanyIDs, []int64{113}) ||
		strings.Count(news.Content, "mc-company-link") != 1 || !strings.Contains(news.Content, "/company/Wahaha") {
		t.Fatalf("预览与发布应关联同一家公司且只链一次：%v %+v %s", err, news.RelatedCompanyIDs, news.Content)
	}
	saved.ReprintNews = &news
	req := siteEditorDraftPayload{Title: saved.Title, ContentHTML: news.Content, CompanyIDs: []int64{}}
	cleared, _, err := p.assembleSiteEditorNews(t.Context(), saved, req, "", siteEditorCategoryOption{}, news.Content)
	if err != nil || len(cleared.RelatedCompanyIDs) != 0 || strings.Contains(cleared.Content, "mc-company-link") {
		t.Fatalf("编辑取消后不能补回公司：%v %v", cleared.RelatedCompanyIDs, err)
	}
}

func TestCompanyPrefillFallbackNeedsUnambiguousHeadline(t *testing.T) {
	const body = "<p>娃哈哈巢湖工厂。娃哈哈。</p>"
	for _, tc := range []struct{ name, title, html string }{
		{"仅凭频次", "市场观察", body},
		{"只作例子", "业内怎么看娃哈哈", body},
		{"标题并列", "娃哈哈与盒马", body + "<p>盒马也在文中。</p>"},
		{"只有图注重复", "娃哈哈巢湖工厂", "<p>娃哈哈</p><figcaption>娃哈哈</figcaption>"},
		{"英文词边界", "Sample report", "<p>Sam 与 Sam</p>"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := fallbackEnrichment(publishJob{Title: tc.title, ContentHTML: tc.html}, errAIStalled)
			if len(result.CompanySubjects) != 0 {
				t.Fatalf("不能把不明确的候选当主体：%v", result.CompanySubjects)
			}
		})
	}
}

func TestManualCompanyPrefillRespectsEmptySubjectsAndExactMatches(t *testing.T) {
	const title, body = "娃哈哈巢湖工厂", "<p>娃哈哈巢湖工厂。娃哈哈。</p>"
	stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{
		"娃哈哈": {{ID: 1, ShortCnName: "娃哈哈", URLCode: "a"}},
	}}
	p := &publishPipeline{foodTalks: func() (foodTalksAPI, error) { return stub, nil }}
	check := func(want int) {
		t.Helper()
		fields := p.enrichManualArticle(t.Context(), title, "", "", "", "", "", body, nil)
		subjects, _ := fields["company_subjects"].([]string)
		job := publishJob{Flow: publishFlowManualEditor, Title: title, ContentHTML: body}
		_, got, err := p.editorCompanies(t.Context(), job, siteEditorDraftPayload{CompanySubjects: subjects})
		if err != nil || len(got) != want {
			t.Fatalf("预期选中 %d 家，实际 %+v, %v", want, got, err)
		}
	}
	check(1)
	stub.byKeyword["娃哈哈"] = append(stub.byKeyword["娃哈哈"], foodtalks.Company{ID: 2, ShortCnName: "娃哈哈", URLCode: "b"})
	check(0)
	stub.byKeyword["娃哈哈"] = stub.byKeyword["娃哈哈"][:1]
	p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
		return publishEnrichment{CompanySubjects: []string{}}, nil
	}
	check(0)
}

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

func TestReprintCompanyAfterPrefillTimeoutOutsideTagVocab(t *testing.T) {
	t.Run("李锦记不在静态词表且不在标题最开头仍能在预填超时后自动关联", func(t *testing.T) {
		env := newReprintTestEnv(t)
		stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{
			"李锦记": {{
				ID: 1891, CnName: "李锦记（香港）食品有限公司",
				ShortCnName: "李锦记,李锦记集团,李锦记酱料集团", URLCode: "Lee_Kum_Kee",
				Brands: []foodtalks.CompanyBrand{{CompanyID: 1891, Name: "李锦记"}},
			}},
			"李锦记酱料": {{
				ID: 1891, CnName: "李锦记（香港）食品有限公司",
				ShortCnName: "李锦记,李锦记集团,李锦记酱料集团", URLCode: "Lee_Kum_Kee",
				Brands: []foodtalks.CompanyBrand{{CompanyID: 1891, Name: "李锦记"}},
			}},
		}}
		p := env.pipeline
		p.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
		p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
			return publishEnrichment{}, errAIStalled
		}
		job, _, err := env.store.createSeeded("site:"+testPublishSourceURL+"#lkk", testPublishSourceURL, func(j *publishJob) {
			j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
			j.Title = "独家！30年“营销悍将”刘理健，出任李锦记酱料中国区新总裁"
			j.ContentHTML = "<p>刘理健先生将于2027年1月4日正式加入李锦记酱料，出任中国区总裁。</p>" +
				"<p>此次任命是李锦记酱料近期高层调整的关键一环，承载着李锦记深化本土转型的期待。</p>" +
				"<p>在加入李锦记之前，刘理健曾任多家消费品企业高管，李锦记持续引入职业经理人。</p>"
			j.SourceName = "食悟"
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := p.stageEnrich(t.Context(), job); err != nil {
			t.Fatal(err)
		}
		saved := mustJob(t, env, job.ID)
		if len(saved.CompanyOptions) != 1 || saved.CompanyOptions[0].ID != 1891 || !saved.CompanyOptions[0].Primary {
			t.Fatalf("预填超时后应从公司库核对并预选李锦记，实际：%+v", saved.CompanyOptions)
		}
		news, err := p.buildSiteNews(t.Context(), saved, foodtalks.PublishStatusDraft)
		if err != nil || !slices.Equal(news.RelatedCompanyIDs, []int64{1891}) || strings.Count(news.Content, "/company/Lee_Kum_Kee") != 1 {
			t.Fatalf("李锦记应关联且正文只链一次：%v %+v %s", err, news.RelatedCompanyIDs, news.Content)
		}
	})

	t.Run("伊藤洋华堂不在静态词表且带突发前缀仍能自动关联", func(t *testing.T) {
		env := newReprintTestEnv(t)
		stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{
			"伊藤洋华堂": {{
				ID: 18199, CnName: "伊藤洋华堂（中国）投资有限公司",
				ShortCnName: "伊藤洋华堂", URLCode: "Ito_Yokada",
			}},
		}}
		p := env.pipeline
		p.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
		p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
			return publishEnrichment{}, errAIStalled
		}
		job, _, err := env.store.createSeeded("site:"+testPublishSourceURL+"#ito", testPublishSourceURL, func(j *publishJob) {
			j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
			j.Title = "突发丨伊藤洋华堂中国总部，引入中方股东"
			j.ContentHTML = "<p>12月28日，伊藤洋华堂中国总部发生工商变更。</p><p>伊藤洋华堂在成都深耕多年，此次引入中方股东。</p>"
			j.SourceName = "零售圈"
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := p.stageEnrich(t.Context(), job); err != nil {
			t.Fatal(err)
		}
		saved := mustJob(t, env, job.ID)
		if len(saved.CompanyOptions) != 1 || saved.CompanyOptions[0].ID != 18199 || !saved.CompanyOptions[0].Primary {
			t.Fatalf("预填超时后应自动关联伊藤洋华堂，实际：%+v", saved.CompanyOptions)
		}
	})

	t.Run("简称含中国超市集团的别名匹配沃尔玛与李锦记酱料", func(t *testing.T) {
		walmart := foodtalks.Company{
			ID: 1229, CnName: "沃尔玛（中国）投资有限公司",
			ShortCnName: "沃尔玛中国,沃尔玛超市", URLCode: "Walmart_China",
		}
		if hit := matchFoodTalksCompany([]foodtalks.Company{walmart}, "沃尔玛"); hit == nil || hit.ID != 1229 {
			t.Fatalf("沃尔玛应命中简称沃尔玛中国/沃尔玛超市，实际 %+v", hit)
		}
		lkk := foodtalks.Company{
			ID: 1891, CnName: "李锦记（香港）食品有限公司",
			ShortCnName: "李锦记,李锦记集团,李锦记酱料集团", URLCode: "Lee_Kum_Kee",
		}
		if hit := matchFoodTalksCompany([]foodtalks.Company{lkk}, "李锦记酱料"); hit == nil || hit.ID != 1891 {
			t.Fatalf("李锦记酱料应命中简称李锦记酱料集团，实际 %+v", hit)
		}
	})

	t.Run("多公司并列与举例标题不误选唯一主体", func(t *testing.T) {
		stub := &companySearchStub{byKeyword: map[string][]foodtalks.Company{
			"蒙牛":  {{ID: 10, ShortCnName: "蒙牛", URLCode: "mengniu"}},
			"海天":  {{ID: 11, ShortCnName: "海天", URLCode: "haitian"}},
			"山姆":  {{ID: 12, ShortCnName: "山姆", URLCode: "sam"}},
			"盒马":  {{ID: 13, ShortCnName: "盒马", URLCode: "hema"}},
			"娃哈哈": {{ID: 113, ShortCnName: "娃哈哈", URLCode: "Wahaha"}},
			"李锦记": {{ID: 1891, CnName: "李锦记（香港）食品有限公司", ShortCnName: "李锦记", URLCode: "Lee_Kum_Kee"}},
		}}
		for _, tc := range []struct {
			key, title, body string
		}{
			{"multi", "连蒙牛海天都替山姆盒马低价代工了", "<p>蒙牛、海天、山姆、盒马都在变化。蒙牛与海天和山姆、盒马合作。</p>"},
			{"vocab_plus_external", "娃哈哈与李锦记", "<p>娃哈哈和李锦记都在调整渠道。娃哈哈与李锦记各有侧重。</p>"},
			{"vocab_plus_external_exact_pair", "娃哈哈与李锦记", "<p>娃哈哈与李锦记都在调整渠道。娃哈哈与李锦记各有侧重。</p>"},
			{"vocab_plus_external_single_mention", "娃哈哈与李锦记", "<p>娃哈哈巢湖工厂。娃哈哈。李锦记也在关注。</p>"},
			{"vocab_plus_external_predicate_coop", "娃哈哈与李锦记合作", "<p>娃哈哈调整渠道。娃哈哈与李锦记达成协议。</p>"},
			{"vocab_plus_external_predicate_unknown", "娃哈哈与李锦记抢占下沉市场", "<p>娃哈哈调整渠道。娃哈哈与李锦记展开布局。</p>"},
			{"example", "以娃哈哈为例，看行业渠道变迁", "<p>以娃哈哈为例，娃哈哈的渠道模式代表了传统快消。</p>"},
			{"commentary", "业内怎么看娃哈哈", "<p>娃哈哈巢湖工厂。娃哈哈。</p>"},
		} {
			env := newReprintTestEnv(t)
			p := env.pipeline
			p.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
			p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
				return publishEnrichment{}, errAIStalled
			}
			job, _, err := env.store.createSeeded("site:"+testPublishSourceURL, testPublishSourceURL, func(j *publishJob) {
				j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
				j.Title = tc.title
				j.ContentHTML = tc.body
				j.SourceName = "食品内参"
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stageEnrich(t.Context(), job); err != nil {
				t.Fatal(err)
			}
			saved := mustJob(t, env, job.ID)
			for _, o := range saved.CompanyOptions {
				if o.Primary {
					t.Errorf("%s 不应自动标为主体：%+v", tc.title, saved.CompanyOptions)
				}
			}
		}
		// 并列连接词另一侧不是公司库企业（「经销商」）时，唯一明确主角「娃哈哈」仍应预选。
		env := newReprintTestEnv(t)
		p := env.pipeline
		p.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
		p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
			return publishEnrichment{}, errAIStalled
		}
		job, _, err := env.store.createSeeded("site:"+testPublishSourceURL, testPublishSourceURL, func(j *publishJob) {
			j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
			j.Title = "娃哈哈与经销商和解"
			j.ContentHTML = "<p>娃哈哈调整渠道。娃哈哈与经销商达成新协议。</p>"
			j.SourceName = "食品内参"
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := p.stageEnrich(t.Context(), job); err != nil {
			t.Fatal(err)
		}
		saved := mustJob(t, env, job.ID)
		if len(saved.CompanyOptions) != 1 || saved.CompanyOptions[0].ID != 113 || !saved.CompanyOptions[0].Primary {
			t.Fatalf("非企业并列词不应误拦唯一主角娃哈哈：%+v", saved.CompanyOptions)
		}
	})

	t.Run("核对并列第二家公司失败时保守不自动预选", func(t *testing.T) {
		for _, tc := range []struct {
			title, body, failKeyword string
		}{
			{"娃哈哈与盒马", "<p>娃哈哈巢湖工厂。娃哈哈。</p><p>盒马也在文中。</p>", "盒马"},
			{"娃哈哈与李锦记", "<p>娃哈哈巢湖工厂。娃哈哈。</p><p>李锦记酱料调整。李锦记。</p>", "李锦记"},
		} {
			env := newReprintTestEnv(t)
			stub := &failingCompanyLookupStub{
				byKeyword: map[string][]foodtalks.Company{
					"娃哈哈": {{ID: 113, ShortCnName: "娃哈哈", URLCode: "Wahaha"}},
				},
				failKeyword: tc.failKeyword,
			}
			p := env.pipeline
			p.foodTalks = func() (foodTalksAPI, error) { return stub, nil }
			p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
				return publishEnrichment{}, errAIStalled
			}
			job, _, err := env.store.createSeeded("site:"+testPublishSourceURL, testPublishSourceURL, func(j *publishJob) {
				j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
				j.Title = tc.title
				j.ContentHTML = tc.body
				j.SourceName = "食品内参"
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stageEnrich(t.Context(), job); err != nil {
				t.Fatal(err)
			}
			saved := mustJob(t, env, job.ID)
			for _, o := range saved.CompanyOptions {
				if o.Primary {
					t.Fatalf("%s 第二家公司检索失败时不得冒险强选第一家：%+v", tc.title, saved.CompanyOptions)
				}
			}
		}
		// 断言带谓语的并列标题（「娃哈哈与李锦记合作」「娃哈哈与李锦记抢占下沉市场」）实际向公司库查询了「李锦记」且未误选娃哈哈。
		for _, tc := range []struct{ title, body string }{
			{"娃哈哈与李锦记合作", "<p>娃哈哈调整渠道。娃哈哈与李锦记达成协议。</p>"},
			{"娃哈哈与李锦记抢占下沉市场", "<p>娃哈哈调整渠道。娃哈哈与李锦记展开布局。</p>"},
		} {
			rec := &failingCompanyLookupStub{
				byKeyword: map[string][]foodtalks.Company{
					"娃哈哈": {{ID: 113, ShortCnName: "娃哈哈", URLCode: "Wahaha"}},
					"李锦记": {{ID: 1891, CnName: "李锦记（香港）食品有限公司", ShortCnName: "李锦记", URLCode: "Lee_Kum_Kee"}},
				},
			}
			env := newReprintTestEnv(t)
			p := env.pipeline
			p.foodTalks = func() (foodTalksAPI, error) { return rec, nil }
			p.enrich = func(context.Context, publishJob) (publishEnrichment, error) {
				return publishEnrichment{}, errAIStalled
			}
			job, _, err := env.store.createSeeded("site:"+testPublishSourceURL, testPublishSourceURL, func(j *publishJob) {
				j.Flow, j.Stage = publishFlowAutoReprint, publishStageEnriching
				j.Title = tc.title
				j.ContentHTML = tc.body
				j.SourceName = "食品内参"
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := p.stageEnrich(t.Context(), job); err != nil {
				t.Fatal(err)
			}
			saved := mustJob(t, env, job.ID)
			queriedLKK := false
			for _, q := range rec.queries {
				if q == "李锦记" {
					queriedLKK = true
				}
			}
			if !queriedLKK {
				t.Fatalf("%s 未实际向公司库查询李锦记，queries=%v", tc.title, rec.queries)
			}
			for _, o := range saved.CompanyOptions {
				if o.Primary {
					t.Fatalf("%s 不应误选唯一主角：%+v", tc.title, saved.CompanyOptions)
				}
			}
		}
	})
}

type failingCompanyLookupStub struct {
	companySearchStub
	byKeyword   map[string][]foodtalks.Company
	failKeyword string
	queries     []string
}

func (s *failingCompanyLookupStub) SearchCompanies(_ context.Context, keyword string) ([]foodtalks.Company, error) {
	s.queries = append(s.queries, keyword)
	if keyword == s.failKeyword {
		return nil, context.DeadlineExceeded
	}
	return s.byKeyword[keyword], nil
}
