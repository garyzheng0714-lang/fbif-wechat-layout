package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

type flashEditTest struct {
	*contribTestEnv
	job  contribJob
	call func(method, endpoint string, reviewer bool, body any, status int) map[string]any
}

func newFlashEditTest(t *testing.T, news bool) flashEditTest {
	t.Helper()
	env := newContribTestEnvOn(t, contribLineTest)
	const token = "local-edit-test"
	t.Setenv(contribLineTest.tokenEnv, token)
	sub := env.flashSub(t, 1, "new_product")
	if news {
		sub = env.sub(t, 1, "资讯正文")
	}
	job, _, err := env.p.submit(sub)
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	h := contribHandler(env.p)
	call := func(method, endpoint string, reviewer bool, body any, status int) map[string]any {
		t.Helper()
		path := "/api/contrib/v1/admin/submissions/" + job.DraftID + "/" + endpoint
		if endpoint == "customer" {
			path = "/api/contrib/v1/submissions/" + job.DraftID + "/final"
		}
		caller := contribAdminCaller{ID: "internal-editor", Name: "测试编辑", CompanyCode: contribAdminCompanyCode}
		if reviewer {
			caller.Departments = []string{contribMediaDeptName}
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(mustJSON(body)))
		req.Header.Set(contribTokenHeader, token)
		req.Header.Set(contribAdminUserHeader, encodeAdminCaller(caller))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s 期望 %d，实际 %d %s", method, path, status, w.Code, w.Body.String())
		}
		var out map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	return flashEditTest{env, job, call}
}

func (e flashEditTest) request(title string) map[string]any {
	blocks := append([]contribBlock{}, e.job.Content.Blocks...)
	blocks[0].Runs = []contribRun{{Type: "txt", Text: "示例食品宣布，新品单瓶零售价为15元。", Bold: true}}
	return map[string]any{"version": e.job.Version, "cardBatch": e.job.CardBatch, "title": title, "blocks": blocks}
}

func editRisk(level string) riskcheck.Assessment {
	return riskcheck.Assessment{Level: level, Items: []riskcheck.Item{{Category: riskcheck.CategoryNumber, Level: level, Evidence: "15元", Reason: "请核对价格口径"}}}
}

func TestContribFlashEditAndHumanPublish(t *testing.T) {
	e := newFlashEditTest(t, false)
	j := e.job
	const title = "示例食品披露燕麦饮品零售价"
	before := e.call("GET", "edit", true, nil, 200)
	if before["title"] != j.Content.Title || len(before["history"].([]any)) != 0 {
		t.Fatal(before)
	}
	checks := 0
	e.p.risk = func(_ context.Context, got, body, _ string) (riskcheck.Assessment, error) {
		checks++
		if got != title || !strings.Contains(body, "15元") {
			t.Fatalf("未检查改后正文 %s %s", got, body)
		}
		return editRisk(riskcheck.LevelWarning), nil
	}
	req := e.request(title)
	item := e.call("POST", "edit", true, req, 200)["item"].(map[string]any)
	if item["title"] != title || item["editCount"] != float64(1) || item["flashEditable"] != true || item["finalHash"] == j.FinalHash || checks != 1 {
		t.Fatal(item)
	}
	updated, err := e.p.store.byID(j.ID)
	if err != nil || updated.Stage != contribStageAwaitingReview || updated.CardBatch != j.CardBatch+1 || updated.Risk.Level != riskcheck.LevelWarning || updated.Hash != j.Hash || updated.Content.hash() != j.Hash || updated.StatusCallback.Seq != j.StatusCallback.Seq || updated.FinalHash != item["finalHash"] {
		t.Fatalf("误改原稿、状态或批次：%v %v", err, item)
	}
	if _, creates := e.site.flashSnapshot(); len(creates) > 0 || e.cards.sentCount() != 1 {
		t.Fatal("保存不能发布或重复发卡")
	}
	customer := e.call("GET", "customer", true, nil, 200)
	preview := e.call("GET", "final", true, nil, 200)
	if customer["html"] != j.HTML || customer["hash"] != j.FinalHash || preview["hash"] != updated.FinalHash || !strings.Contains(preview["html"].(string), "15元") {
		t.Fatal("客户与审核预览不一致")
	}
	view := e.call("GET", "edit", true, nil, 200)
	history := view["history"].([]any)
	if view["original"].(map[string]any)["title"] != j.Content.Title || len(history) != 1 || history[0].(map[string]any)["by"] != "测试编辑" || strings.Contains(string(mustJSON(history)), "internal-editor") {
		t.Fatal(view)
	}
	e.call("POST", "edit", true, req, 409)
	if _, err := e.p.approveWithName(j.ID, j.Version, j.CardBatch, "a", "审批"); err == nil {
		t.Fatal("旧批次不可通过")
	}
	if _, err := e.p.approveWithName(j.ID, j.Version, updated.CardBatch, "a", "审批"); err != nil {
		t.Fatal(err)
	}
	published := waitContribStage(t, e.p, j.ID, contribStagePublished)
	_, created := e.site.flashSnapshot()
	if len(created) != 1 || created[0].Title != title || !strings.Contains(created[0].Content, "15元") || !strings.Contains(created[0].Content, "oss.example.com") || !newContribState(published).EditedByEditor || newContribState(published).Hash != j.Hash {
		t.Fatalf("发布或回执错误 %+v", created)
	}
	if got := e.call("GET", "customer", true, nil, 200); got["title"] != title || got["html"] != updated.HTML {
		t.Fatal(got)
	}
	e.call("POST", "edit", true, req, 409)
}

func TestContribFlashEditScopeAndFailure(t *testing.T) {
	e := newFlashEditTest(t, false)
	news := newFlashEditTest(t, true)
	for _, method := range []string{"GET", "POST"} {
		e.call(method, "edit", false, nil, 403)
		news.call(method, "edit", true, nil, 409)
	}
	long := e.request("标题")["blocks"].([]contribBlock)
	long[0].Runs[0].Text = strings.Repeat("字", 501)
	for _, tc := range []struct {
		field  string
		value  any
		status int
	}{
		{"by", "冒名者", 400}, {"title", strings.Repeat("题", 31), 422}, {"title", "　", 422},
		{"blocks", []contribBlock{{K: "txt", Runs: []contribRun{{Type: "txt", Text: "移除了原图"}}}}, 422},
		{"version", 0, 409}, {"cardBatch", nil, 409}, {"blocks", long, 422},
	} {
		req := e.request("标题")
		req[tc.field] = tc.value
		e.call("POST", "edit", true, req, tc.status)
	}
	req := e.request("标题")
	e.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{}, errors.New("模拟超时")
	}
	e.call("POST", "edit", true, req, 503)
	e.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return riskcheck.OrFallback(riskcheck.Assessment{}, errors.New("模拟降级")), nil
	}
	e.call("POST", "edit", true, req, 503)
	current, _ := e.p.store.byID(e.job.ID)
	if current.FinalHash != e.job.FinalHash || current.HTML != e.job.HTML || current.CardBatch != e.job.CardBatch {
		t.Fatal("失败后应保留上一版")
	}
}

func TestContribFlashEditProtectsNewerChanges(t *testing.T) {
	e := newFlashEditTest(t, false)
	// 模拟第一人查风险尚未返回、第二人先成功改稿，还留下了新讨论。
	e.p.risk = func(_ context.Context, title, _, _ string) (riskcheck.Assessment, error) {
		if title == "较慢的修改" {
			e.call("POST", "edit", true, e.request("先保存的修改"), 200)
		} else {
			e.call("POST", "comments", true, map[string]string{"visibility": "internal", "body": "核对售价"}, 201)
		}
		return riskcheck.Assessment{Level: riskcheck.LevelPass}, nil
	}
	e.call("POST", "edit", true, e.request("较慢的修改"), 409)
	latest, err := e.p.store.byID(e.job.ID)
	if err != nil || latest.reviewContent().Title != "先保存的修改" || len(latest.Comments) != 1 || latest.CardBatch != e.job.CardBatch+1 || len(latest.flashReview().History) != 1 {
		t.Fatal("并发写入有覆盖")
	}
	if _, err := e.p.returnForRevisionWithName(latest.ID, latest.Version, latest.CardBatch, "请补充价格依据", "a", "编辑"); err != nil {
		t.Fatal(err)
	}
	e.call("GET", "edit", true, nil, 409)
	if _, _, err := e.p.submit(e.flashSub(t, 2, "pop_up")); err != nil {
		t.Fatal(err)
	}
	latest = waitContribStage(t, e.p, latest.ID, contribStageAwaitingReview)
	if latest.flashReview() != nil || latest.reviewContent().Title != e.job.Content.Title || len(latest.FlashReviews) != 1 || latest.FlashReviews[0].History[0].ByID != "internal-editor" || latest.FlashReviews[0].Original.Title != e.job.Content.Title || newContribState(latest).EditedByEditor {
		t.Fatal("重交后应隔离旧改稿，保留旧记录")
	}
	view := e.call("GET", "edit", true, nil, 200)
	if len(view["history"].([]any)) != 0 {
		t.Fatal("重交版本不应引用上一次的改稿")
	}
}

func TestContribFlashEditBlockAndRevise(t *testing.T) {
	e := newFlashEditTest(t, false)
	e.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return editRisk(riskcheck.LevelBlock), nil
	}
	e.call("POST", "edit", true, e.request("需再核对"), 200)
	// 保存后还会异步更新原卡并写回指纹，等它结束再继续改稿或释放临时目录。
	j := waitContribStage(t, e.p, e.job.ID, contribStageAwaitingReview)
	if _, err := e.p.approveWithName(j.ID, j.Version, j.CardBatch, "a", "编辑"); err == nil {
		t.Fatal("命中阻断风险的改稿不能发布")
	}
	e.job = j
	e.call("POST", "edit", true, e.request("需再核对"), 422)
	e.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		return riskcheck.Assessment{Level: riskcheck.LevelPass}, nil
	}
	site := e.p.site
	e.p.site = func() (contribSiteAPI, error) { return nil, errors.New("无法查重") }
	e.call("POST", "edit", true, e.request("已核对"), 503)
	e.p.site = site
	e.call("POST", "edit", true, e.request("已核对"), 200)
	waitContribStage(t, e.p, e.job.ID, contribStageAwaitingReview)
	view := e.call("GET", "edit", true, nil, 200)
	h := view["history"].([]any)
	if len(h) != 2 || h[0].(map[string]any)["title"] != "需再核对" || h[1].(map[string]any)["title"] != "已核对" || view["title"] != "已核对" {
		t.Fatal("记录应按实际保存顺序保留")
	}
}

func TestContribFlashEditRefreshesDuplicateHint(t *testing.T) {
	e := newFlashEditTest(t, false)
	const duplicate = "示例品牌今日公布新品价格"
	e.site.mu.Lock()
	e.site.news = map[int64]foodtalks.NewsDetail{5: {ID: 5, Title: duplicate, Content: "<p>同题资讯</p>", PublishStatus: 1}}
	e.site.mu.Unlock()
	e.call("POST", "edit", true, e.request(duplicate), 200)
	latest := waitContribStage(t, e.p, e.job.ID, contribStageAwaitingReview)
	if latest.Duplicate == nil || !strings.HasSuffix(latest.Duplicate.Link, "/news/5") {
		t.Fatal("未根据修改后标题查重")
	}
	if text := contribCardText(t, e.p.card(latest)); !strings.Contains(text, duplicate) || !strings.Contains(text, "疑似重复") {
		t.Fatal("通知没有反映新标题和查重结果")
	}
	e.job = latest
	e.call("POST", "edit", true, e.request("另一条快讯"), 200)
	next := waitContribStage(t, e.p, latest.ID, contribStageAwaitingReview)
	if next.Duplicate != nil || e.cards.sentCount() != 1 {
		t.Fatal("变更后应移除旧撞稿信息且不重发通知")
	}
}

func TestContribFlashEditCannotRestoreReturnedDraft(t *testing.T) {
	e := newFlashEditTest(t, false)
	e.p.risk = func(context.Context, string, string, string) (riskcheck.Assessment, error) {
		_, err := e.p.returnForRevisionWithName(e.job.ID, e.job.Version, e.job.CardBatch, "补充来源", "other", "另一位编辑")
		if err != nil {
			t.Fatal(err)
		}
		return riskcheck.Assessment{Level: riskcheck.LevelPass}, nil
	}
	e.call("POST", "edit", true, e.request("不应覆盖退回"), 409)
	latest, _ := e.p.store.byID(e.job.ID)
	if latest.Stage != contribStageReturned || latest.flashReview() != nil || latest.FinalHash != e.job.FinalHash {
		t.Fatal("晚到的检查不应恢复已退回稿")
	}
}

func TestContribFlashEditPreservesMediaAndBlocks(t *testing.T) {
	e := newFlashEditTest(t, false)
	j := e.job
	base := append([]contribBlock{}, j.Content.Blocks...)
	base = append(base, contribBlock{K: "video", Src: "contrib-video:vid_sample", Poster: "contrib-image:img_poster"})
	j.Content.Blocks = base
	copyBlocks := func() []contribBlock { return append([]contribBlock{}, base...) }
	for name, alter := range map[string]func([]contribBlock){
		"替图":   func(b []contribBlock) { b[1].Src = "contrib-image:img_other" },
		"换视频":  func(b []contribBlock) { b[3].Src = "contrib-video:vid_other" },
		"换海报":  func(b []contribBlock) { b[3].Poster = "contrib-image:img_other" },
		"改尺寸":  func(b []contribBlock) { b[1].DataW = "360" },
		"调换顺序": func(b []contribBlock) { b[1], b[3] = b[3], b[1] },
		"危险链接": func(b []contribBlock) {
			b[0].Runs = []contribRun{{Type: "link", Href: "javascript:alert(1)", Text: "测试"}}
		},
	} {
		b := copyBlocks()
		alter(b)
		if _, reason := j.validateFlashEdit(contribFlashText{Title: "改标题", Blocks: b}); reason == "" {
			t.Errorf("%s 应拒绝", name)
		}
	}
	b := copyBlocks()
	b[0].Runs = []contribRun{{Type: "link", Text: "新品", Href: "https://example.com", Bold: true}}
	b[2].Text = "改后的图注"
	b = append(b, contribBlock{K: "li", Ordered: true, Runs: []contribRun{{Type: "txt", Text: "第一条"}}},
		contribBlock{K: "table", Rows: [][]contribCell{{{Runs: []contribRun{{Type: "txt", Text: "价格"}}}}}})
	if c, reason := j.validateFlashEdit(contribFlashText{Title: "改标题", Blocks: b}); reason != "" || len(c.Blocks) != 6 || !c.Blocks[0].Runs[0].Bold {
		t.Fatalf("只改内容应保留结构和媒体，实际 %s", reason)
	}
}
