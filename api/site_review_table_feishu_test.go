package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
)

const tableTestIDs = "baseTest/tblTest"
const tableTestPath = "/open-apis/bitable/v1/apps/baseTest/tables/tblTest/records"

func tableTestClient(t *testing.T, transport roundTripFunc) *reviewTableClient {
	t.Helper()
	api := feishu.NewClient("", "", time.Second)
	api.Token, api.TokenExpire = "test-token", time.Now().Add(48*time.Hour)
	api.HTTPClient.Transport = transport
	client, err := newReviewTableClient(tableTestIDs, api)
	if err != nil || client.path != tableTestPath {
		t.Fatalf("解析子表编号失败 %+v %v", client, err)
	}
	return client
}

func tableResponse(body string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body))}
}

func TestReviewTableHubIdentifiers(t *testing.T) {
	// 中台的普通配置只收编号。飞书链接含查询参数，不能用作接口清单的路径后缀。
	t.Setenv("FOODTALKS_REVIEW_TABLE", tableTestIDs)
	c, err := newReviewTableClient(foodTalksReviewTableSetting(), nil)
	if err != nil || c.path != tableTestPath {
		t.Fatalf("无法用中台下发的大表和子表编号定位记录 %v", err)
	}
	for _, raw := range []string{"", "/tblTest", "baseTest/", "baseTest/tbl", "baseTest/notTable", "baseTest/tblTest/other", "baseTest/tblTest?view=one", "https://example.feishu.cn/base/baseTest?table=tblTest"} {
		if _, err := newReviewTableClient(raw, nil); err == nil {
			t.Fatalf("不应接收完整链接、缺失编号或额外路径 %q", raw)
		}
	}
}

func TestReviewTableSearchSafety(t *testing.T) {
	const a = `{"record_id":"recA","fields":{"审核编号":[{"text":"转载-"},{"text":"1"}],"理由":[{"text":"补记"}]}}`
	const b = `{"record_id":"recB","fields":{"审核编号":"快讯-1","送审时间":1790000000000,"标题":{"text":"例子","link":"https://example.com","type":"url"}}}`
	pages := []string{
		`{"data":{"has_more":true,"total":2,"page_token":"next","items":[` + a + `]}}`,
		`{"data":{"has_more":false,"total":2,"items":[` + b + `]}}`,
	}
	count := 0
	client := tableTestClient(t, func(req *http.Request) (*http.Response, error) {
		if req.Method != http.MethodPost || req.URL.Path != tableTestPath+"/search" || (count == 1 && req.URL.Query().Get("page_token") != "next") {
			t.Fatalf("读取了其他范围 %s %s", req.Method, req.URL)
		}
		res := tableResponse(pages[count])
		count++
		return res, nil
	})
	rows, err := client.search(t.Context(), []string{"转载-1", "快讯-1"})
	if err != nil || count != 2 || rows["转载-1"].Fields["理由"] != "补记" || rows["快讯-1"].Fields["送审时间"] != int64(1790000000000) ||
		rows["快讯-1"].Fields["标题"] != (tableLink{"例子", "https://example.com"}) {
		t.Fatalf("分页或类型转换出错 %+v %v", rows, err)
	}
	for _, body := range []string{
		`{"data":{}}`, `{"data":{"total":1,"has_more":false,"items":[]}}`,
		`{"data":{"total":2,"has_more":false,"items":[` + a + "," + a + `]}}`,
		`{"data":{"total":1,"has_more":false,"items":[` + b + `]}}`,
		`{"data":{"total":2,"has_more":true,"items":[` + a + `]}}`,
		`{"code":91403,"msg":"不能外泄的内容"}`, `不可解析，不能外泄的内容`,
	} {
		client := tableTestClient(t, func(req *http.Request) (*http.Response, error) {
			if !strings.HasSuffix(req.URL.Path, "/search") {
				t.Fatal("查询异常时不应新建或覆盖")
			}
			return tableResponse(body), nil
		})
		w := reviewTableWorker{client: client}
		w.initQueue()
		w.note(tableTestReprint(1).reviewTableRow(tableTestChat))
		if err := w.sync(t.Context()); err == nil || strings.Contains(err.Error(), "不能外泄") || len(w.pending) != 1 {
			t.Fatalf("错误处理不安全 %v %v", err, w.pending)
		}
	}
}

// 模拟飞书的查行、创建和按字段更新。请求返回前也能推进任务，验证网络调用没有占住任务锁。
type tableTestBase struct {
	rows                    map[string]reviewTableRecord
	creates, updates, reads int
	beforeReply             func()
}

func (base *tableTestBase) client(t *testing.T) *reviewTableClient {
	t.Helper()
	return tableTestClient(t, func(req *http.Request) (*http.Response, error) {
		var body struct {
			Filter struct {
				Conditions []struct {
					Field    string   `json:"field_name"`
					Operator string   `json:"operator"`
					Value    []string `json:"value"`
				} `json:"conditions"`
			} `json:"filter"`
			Fields map[string]any `json:"fields"`
		}
		if err := json.NewDecoder(req.Body).Decode(&body); err != nil {
			t.Fatal(err)
		}
		reply := func(data any) *http.Response {
			b, _ := json.Marshal(map[string]any{"code": 0, "data": data})
			return tableResponse(string(b))
		}
		if req.URL.Path == tableTestPath+"/search" && req.Method == http.MethodPost {
			base.reads++
			var items []reviewTableRecord
			if len(body.Filter.Conditions) == 0 || len(body.Filter.Conditions) > 20 {
				t.Fatal("查询必须限制在当前一批稿件")
			}
			for _, cond := range body.Filter.Conditions {
				if cond.Field != "审核编号" || cond.Operator != "is" || len(cond.Value) != 1 {
					t.Fatal("没有按审核编号精确查询")
				}
				if row, ok := base.rows[cond.Value[0]]; ok {
					items = append(items, row)
				}
			}
			return reply(map[string]any{"items": items, "total": len(items), "has_more": false}), nil
		}
		var saved reviewTableRecord
		switch req.Method {
		case http.MethodPost:
			key, _ := body.Fields["审核编号"].(string)
			if key == "" || base.rows[key].ID != "" || req.URL.Path != tableTestPath || req.URL.Query().Get("client_token") == "" {
				t.Fatalf("新增时丢失编号或重复创建 %s", key)
			}
			base.creates++
			saved = reviewTableRecord{ID: fmt.Sprintf("rec%d", base.creates), Fields: body.Fields}
			base.rows[key] = saved
		case http.MethodPut:
			for _, row := range base.rows {
				if req.URL.Path == tableTestPath+"/"+row.ID {
					saved = row
					maps.Copy(saved.Fields, body.Fields)
					break
				}
			}
			if saved.ID == "" || body.Fields["审核编号"] != nil || body.Fields["送审时间"] != nil {
				t.Fatalf("更新错行或改了固定信息 %+v", body.Fields)
			}
			base.updates++
		default:
			t.Fatalf("意外请求 %s %s", req.Method, req.URL)
		}
		if fn := base.beforeReply; fn != nil {
			base.beforeReply = nil
			fn()
			return nil, context.DeadlineExceeded
		}
		return reply(map[string]any{"record": saved}), nil
	})
}

func TestReviewTableStoreToFeishuAndRestart(t *testing.T) {
	r, f := tableTestReprint(1), tableTestFlash(1)
	f.CardMessageID = "" // 送审卡还没有发出去。
	p := newStaleReviewTest(t, []flashJob{f}, []publishJob{r}).env.pipeline
	base := tableTestBase{rows: map[string]reviewTableRecord{}}
	start := func(p *publishPipeline) {
		p.reviewTable.client = base.client(t)
		p.reviewTable.initQueue()
		if err := p.observeReviews(tableTestChat); err != nil {
			t.Fatal(err)
		}
	}
	start(p)
	w := &p.reviewTable
	syncRows := func() {
		t.Helper()
		if err := w.sync(t.Context()); err != nil || len(w.pending) > 0 {
			t.Fatalf("同步失败 %v %+v", err, w.pending)
		}
	}
	base.beforeReply = func() {
		// 飞书已收下待审行，尚未回包时编辑点了不发。
		_, err := p.store.Update(1, func(j *publishJob) { j.rejectReview("editor", staleOld, "", "来源未核实") })
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := w.sync(t.Context()); err == nil || base.creates != 1 || len(w.pending) != 1 {
		t.Fatalf("丢回包后应留待重查 %v %+v", err, w.pending)
	}
	syncRows()
	a := base.rows["转载-1"]
	if base.creates != 1 || base.updates != 1 || a.Fields["结果"] != "决定不发" || a.Fields["理由"] != "来源未核实" {
		t.Fatalf("未认回原行或覆盖了新决定 %+v", base)
	}
	if _, err := p.flash.store.Update(1, func(j *flashJob) { j.CardMessageID = "om_flash_1" }); err != nil {
		t.Fatal(err)
	}
	syncRows()
	b := base.rows["快讯-1"]
	if b.ID == "" || b.ID == a.ID || b.Fields["结果"] != "待审核" {
		t.Fatal("同号快讯没有另起一行")
	}
	b.Fields["理由"] = []any{map[string]any{"type": "text", "text": "编辑手工补写"}}
	if _, err := p.flash.store.Update(1, func(j *flashJob) {
		j.Stage, j.FlashURL, j.PublishedAt = flashStagePublished, "https://example.com/flash/1", staleOld
	}); err != nil {
		t.Fatal(err)
	}
	syncRows()
	if b.Fields["结果"] != "已发布" || b.Fields["发布稿"] == nil || reviewCell(b.Fields["理由"]) != "编辑手工补写" {
		t.Fatalf("快讯发布或手工备注错误 %+v", b.Fields)
	}
	reads := base.reads
	if _, err := p.flash.store.Update(1, func(j *flashJob) { j.CardHash = "unrelated" }); err != nil {
		t.Fatal(err)
	}
	syncRows()
	if base.reads != reads {
		t.Fatal("无关的回执变动也触发了查表")
	}
	restarted := &publishPipeline{store: newPublishJobStore(p.store.Path), flash: &flashPipeline{store: newFlashJobStore(p.flash.store.Path)}}
	start(restarted)
	w = &restarted.reviewTable
	syncRows()
	if base.reads != reads+1 || base.creates != 2 || base.updates != 2 {
		t.Fatalf("重启没有逐行核对或发生了重复写入 %+v", base)
	}
}

func TestReviewTableSameTokenAndManualReason(t *testing.T) {
	var token string
	client := tableTestClient(t, func(req *http.Request) (*http.Response, error) {
		got := req.URL.Query().Get("client_token")
		if !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(got) || token != "" && got != token {
			t.Fatal("同稿重试的创建标识不稳定")
		}
		token = got
		return nil, errors.New("未收到回包")
	})
	row := tableTestReprint(1).reviewTableRow(tableTestChat)
	for _, result := range []string{"待审核", "发布中", "决定不发"} {
		row.result = result
		if _, err := client.save(t.Context(), row, reviewTableRecord{}); err == nil {
			t.Fatal("没有收到回包不能算写入成功")
		}
	}
	row.reason = "数据已过期"
	fields, _ := row.fields()
	fields["理由"], fields["结果"] = "编辑补充", "待审核"
	base := tableTestBase{rows: map[string]reviewTableRecord{row.key: {ID: "rec1", Fields: fields}}}
	if _, err := base.client(t).save(t.Context(), row, base.rows[row.key]); err != nil {
		t.Fatal(err)
	}
	if got := fields["理由"].(string); !strings.Contains(got, "编辑补充") || !strings.Contains(got, row.reason) {
		t.Fatalf("应保留两个来源 %q", got)
	}
}

func TestReviewTableMissingOrDuplicateRowDoesNotBlockOtherCards(t *testing.T) {
	one, two := tableTestReprint(1).reviewTableRow(tableTestChat), tableTestFlash(1).reviewTableRow(tableTestChat)
	base := tableTestBase{rows: map[string]reviewTableRecord{}}
	w := reviewTableWorker{client: base.client(t)}
	w.initQueue()
	w.note(one)
	if err := w.sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	original := base.rows[one.key]
	delete(base.rows, one.key) // 模拟搜索索引暂时没返回刚写好的行。
	one.result, one.reason = "决定不发", "标题与正文不符"
	w.note(one)
	w.note(two)
	if err := w.sync(t.Context()); err == nil || !w.pending[one.key] || w.pending[two.key] || base.creates != 2 || base.updates != 0 {
		t.Fatalf("找不到原行时，不能又建一条，也不能影响快讯 %v %+v", err, base)
	}
	base.rows[one.key] = original
	if err := w.sync(t.Context()); err != nil || len(w.pending) != 0 || base.creates != 2 || base.updates != 1 || original.Fields["结果"] != one.result {
		t.Fatalf("索引恢复后未更新原行 %v %+v", err, base)
	}
	original.duplicate = true
	if _, err := w.client.save(t.Context(), one, original); err == nil || base.updates != 1 {
		t.Fatal("重复编号不能猜着更新")
	}
}
