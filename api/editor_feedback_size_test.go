package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestEditorFeedbackReadsEscapedSnapshotsAcrossKinds(t *testing.T) {
	auth, _ := newSiteEditorAuthFixture(t)
	previous := editorFeedbackFileOverride
	editorFeedbackFileOverride = filepath.Join(t.TempDir(), "feedback.jsonl")
	t.Cleanup(func() { editorFeedbackFileOverride = previous })
	mux := http.NewServeMux()
	registerEditorFeedbackRoutes(mux, nil, auth)

	// 浏览器发送字面量 <，落盘时每个字符被 JSON 转成六个字节。
	snapshot := strings.Repeat("<", 48<<10)
	for _, data := range []string{
		`{"kind":"suggestion","note":"之前"}`,
		`{"kind":"layout","note":"长行","context":{"raw_paste_snapshot":"` + snapshot + `","preview_html_snapshot":"` + snapshot + `"}}`,
		`{"kind":"suggestion","note":"之后"}`,
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/editor/feedback", strings.NewReader(data))
		req.Header.Set("Content-Type", "application/json")
		req = req.WithContext(withLayoutUser(req.Context(), "feishu:fbif:ou_ordinary"))
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusCreated {
			t.Fatalf("提交失败 %d", rec.Code)
		}
	}
	for _, kind := range []string{"layout", "suggestion"} {
		resp := doSiteEditorReq(t, mux, http.MethodGet, "/api/admin/editor-feedback?kind="+kind, "feishu:fbif:ou_admin", nil)
		if resp.Code != http.StatusOK {
			t.Errorf("读取 %s 失败 %d", kind, resp.Code)
			continue
		}
		var list struct {
			Items []editorFeedbackRecord `json:"items"`
			Total int                    `json:"total"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		if kind == "layout" {
			if list.Total != 1 || len(list.Items) != 1 || list.Items[0].Context.RawPasteSnapshot != snapshot ||
				list.Items[0].Context.PreviewHTMLSnapshot != snapshot {
				t.Error("两份快照应完整返回")
			}
		} else if list.Total != 2 || len(list.Items) != 2 || list.Items[0].Note != "之后" || list.Items[1].Note != "之前" {
			t.Error("长行前后的另一类反馈都应按倒序返回")
		}
	}
}

func TestEditorFeedbackStoredRecordLimit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "feedback.jsonl")
	rec := editorFeedbackRecord{Kind: "layout", Note: "a"}
	raw, err := json.Marshal(rec)
	if err != nil {
		t.Fatal(err)
	}
	rec.Note += strings.Repeat("a", editorFeedbackMaxRecordBytes-len(raw))
	if err := appendEditorFeedbackRecord(path, rec); err != nil {
		t.Fatal(err)
	}
	tooLarge := rec
	tooLarge.Note += "b"
	if err := appendEditorFeedbackRecord(path, tooLarge); err == nil {
		t.Fatal("超限记录不应写入")
	}
	items, total, err := readEditorFeedbackRecords(path, "", 1)
	if err != nil || total != 1 || len(items) != 1 || items[0].Note != rec.Note {
		t.Fatalf("边界记录应完整可读，total=%d err=%v", total, err)
	}
}
