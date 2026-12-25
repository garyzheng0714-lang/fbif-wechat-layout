package groupintake

import (
	"crypto/sha256"
	"fmt"

	"fbif-wechat-layout/api/internal/feishucard"
)

// 同一条指令涉及的新卡只发一次，重试沿用飞书的 uuid。后续结果只更新该卡。
func (o Origin) UUID() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte("group-intake:"+o.MessageID)))[:32]
}

// 运营群通知和发起处回执是两条消息，不能共用飞书去重键。
func (o Origin) ReviewUUID() string {
	if !o.CrossChat() {
		return o.UUID()
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte("group-review:"+o.MessageID)))[:32]
}

func Choice(r Request) map[string]any {
	button := func(kind, label string) map[string]any {
		b := feishucard.Button(label, "primary", "medium", map[string]any{"action": ChooseAction, "message": r.MessageID, "kind": kind})
		b["width"] = "fill"
		return b
	}
	return feishucard.Card(feishucard.Header("blue", "发到 FoodTalks", ""), map[string]any{"elements": []any{
		map[string]any{"tag": "markdown", "content": "[查看公众号原文](" + feishucard.SafeURL(r.URL) + ")　选好类型，检查通过后直接发布。"},
		feishucard.ButtonRow(button(Flash, "发快讯"), button(Reprint, "转载文章")),
	}})
}

// Notice 只用于收稿失败或认回已有稿，正常稿全程复用运营卡。
func Notice(title, detail, link string) map[string]any {
	els := []any{map[string]any{"tag": "div", "text": feishucard.PlainText(detail)}}
	if safe := feishucard.SafeURL(link); safe != "" {
		els = append(els, map[string]any{"tag": "markdown", "content": "[查看原稿](" + safe + ")"})
	}
	return feishucard.Card(feishucard.Header("grey", title, ""), map[string]any{"elements": els})
}
