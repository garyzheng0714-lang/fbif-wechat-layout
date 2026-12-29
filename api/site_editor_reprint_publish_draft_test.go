package main

import (
	"net/http"
	"testing"
)

func TestReprintPublishRejectsOneField(t *testing.T) {
	var req siteEditorDraftPayload
	req.Title, req.ContentHTML = "改过的标题", " \t\u3000"
	if save, code, err := validateReprintPublishDraft(req, false); save || code != http.StatusBadRequest || err == nil {
		t.Errorf("缺正文时应拒绝，save=%t code=%d err=%v", save, code, err)
	}
	req.Title, req.ContentHTML = "", "<p>改过的正文</p>"
	if save, code, err := validateReprintPublishDraft(req, false); save || code != http.StatusBadRequest || err == nil {
		t.Errorf("缺标题时应拒绝，save=%t code=%d err=%v", save, code, err)
	}
	if save, code, err := validateReprintPublishDraft(req, true); save || code != http.StatusConflict || err == nil {
		t.Errorf("校对重试冲突应优先，save=%t code=%d err=%v", save, code, err)
	}
}

func TestReprintPublishStoredOrCompleteDraft(t *testing.T) {
	var req siteEditorDraftPayload
	req.ReviewVersion = "v1"
	if save, _, err := validateReprintPublishDraft(req, false); save || err != nil {
		t.Errorf("允许确认已保存版本，save=%t err=%v", save, err)
	}
	if save, code, err := validateReprintPublishDraft(req, true); save || code != http.StatusConflict || err == nil {
		t.Errorf("校对重试不允许仅确认版本，save=%t code=%d err=%v", save, code, err)
	}
	req.Title, req.ContentHTML = "当前标题", "<p>当前正文</p>"
	if save, _, err := validateReprintPublishDraft(req, true); !save || err != nil {
		t.Errorf("完整稿应进入原重试保存流程，save=%t err=%v", save, err)
	}
}
