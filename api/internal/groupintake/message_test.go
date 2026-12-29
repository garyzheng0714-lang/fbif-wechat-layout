package groupintake

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	larkim "github.com/larksuite/oapi-sdk-go/v3/service/im/v1"
)

const link = "https://mp.weixin.qq.com/s/abc-123"

func event(t *testing.T, kind, body string, at time.Time) *larkim.P2MessageReceiveV1 {
	t.Helper()
	var e larkim.P2MessageReceiveV1
	msg := fmt.Sprintf(`{"schema":"2.0","header":{"event_type":"im.message.receive_v1","app_id":"cli_test"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"ou_editor"}},"message":{"message_id":"om_cmd","chat_type":"group","chat_id":"oc_test","message_type":%q,"create_time":"%d","mentions":[{"key":"@_user_1","id":{"open_id":"ou_bot"}}],"content":%q}}}`, kind, at.UnixMilli(), body)
	if err := json.Unmarshal([]byte(msg), &e); err != nil {
		t.Fatal(err)
	}
	return &e
}

func TestParseCommand(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		text, kind string
		invalid    bool
	}{
		{"@_user_1 " + link + " 快讯", Flash, false},
		{"@_user_1\n文章　" + link, Reprint, false},
		{"@_user_1 " + link + " 转载", Reprint, false},
		{"@_user_1 " + link, "", false},
		{"@_user_1 " + link + " 能发快讯吗", "", true},
		{"@_user_1 " + link + " " + link, "", true},
		{"@_user_1 " + link + " 快讯 文章", "", true},
		{"@_user_1 " + link + " @其他人", "", true},
		{"@排版工具 " + link + " 快讯", "", true},
	} {
		body, _ := json.Marshal(map[string]string{"text": tc.text})
		e := event(t, "text", string(body), now)
		r, ok := Parse(e, "cli_test", "oc_test", "ou_bot", now)
		if !ok || (r.Problem != "") != tc.invalid || !tc.invalid && (r.Kind != tc.kind || r.URL != link || (r.Actor == "") != (r.Kind == "")) {
			t.Errorf("%q -> %+v", tc.text, r)
		}
	}
	post := `{"content":[[{"tag":"at","user_id":"@_user_1"},{"tag":"a","text":"原文","href":"` + link + `"},{"tag":"text","text":" 快讯"}]]}`
	r, ok := Parse(event(t, "post", post, now), "cli_test", "oc_test", "ou_bot", now)
	if !ok || r.Kind != Flash || r.URL != link || r.Problem != "" {
		t.Fatal(r)
	}
	splitLinkPost := `{"content":[[{"tag":"at","user_id":"@_user_1"},{"tag":"text","text":" https"},{"tag":"text","text":"://mp.weixin.qq.com/s/abc-123 快讯"}]]}`
	if r, ok := Parse(event(t, "post", splitLinkPost, now), "cli_test", "oc_test", "ou_bot", now); !ok || r.Kind != Flash || r.URL != link || r.Problem != "" {
		t.Fatalf("跨文本片段拼接的富文本链接不应被静默忽略：ok=%v %+v", ok, r)
	}
	for _, bad := range []string{strings.Replace(post, "原文", "https://example.com", 1), strings.Replace(post, "@_user_1", "ou_stranger", 1)} {
		r, ok := Parse(event(t, "post", bad, now), "cli_test", "oc_test", "ou_bot", now)
		if !ok || r.Problem == "" {
			t.Errorf("带链接的非法富文本未拒绝 %s -> ok=%v %+v", bad, ok, r)
		}
	}
	if r, ok := Parse(event(t, "post", post[:10], now), "cli_test", "oc_test", "ou_bot", now); ok {
		t.Errorf("损坏且无链接的富文本不应受理或回复：%+v", r)
	}
}

func TestOnlyTrustMentionInCurrentGroup(t *testing.T) {
	now := time.Now()
	e := event(t, "text", `{"text":"@_user_1 `+link+` 文章"}`, now)
	for _, tc := range []struct {
		app, chat, bot string
		t              time.Time
	}{
		{"cli_other", "oc_test", "ou_bot", now},
		{"cli_test", "oc_else", "ou_bot", now},
		{"cli_test", "oc_test", "ou_else", now},
		{"cli_test", "oc_test", "ou_bot", now.Add(25 * time.Hour)},
		{"cli_test", "oc_test", "ou_bot", now.Add(-5 * time.Minute)},
	} {
		if _, ok := Parse(e, tc.app, tc.chat, tc.bot, tc.t); ok {
			t.Fatal("不应处理其他应用、群或过期的消息")
		}
	}
	*e.Event.Sender.SenderType = "app"
	if Candidate(e, "cli_test", "oc_test") {
		t.Fatal("机器人的消息可能形成循环")
	}
	*e.Event.Sender.SenderType = "user"
	*e.Event.Message.ChatType = "p2p"
	if Candidate(e, "cli_test", "oc_test") {
		t.Fatal("私聊不认带有他人提及的消息")
	}
	*e.Event.Message.ChatType = "group"
	e.Event.Message.Mentions = nil
	if Candidate(e, "cli_test", "oc_test") || Candidate(nil, "cli_test", "oc_test") {
		t.Fatal("未点名")
	}
}

func TestIgnoreMessagesWithoutLink(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct {
		name, chatType, msgType, content string
		withMention                      bool
	}{
		{"group_feedback_company", "group", "text", `{"text":"@_user_1 这篇没有识别公司库"}`, true},
		{"group_feedback_author", "group", "text", `{"text":"@_user_1 这篇没有识别作者和编辑加到文章前"}`, true},
		{"group_kind_only", "group", "text", `{"text":"@_user_1 快讯"}`, true},
		{"group_mention_only", "group", "text", `{"text":"@_user_1 "}`, true},
		{"group_post_with_image_no_link", "group", "post", `{"content":[[{"tag":"at","user_id":"@_user_1"},{"tag":"text","text":" 这篇没有识别公司库"},{"tag":"img","image_key":"img_1"}]]}`, true},
		{"p2p_feedback_no_link", "p2p", "text", `{"text":"这篇没有识别公司库"}`, false},
		{"p2p_post_no_link", "p2p", "post", `{"content":[[{"tag":"text","text":"收到，谢谢"}]]}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := event(t, tc.msgType, tc.content, now)
			*e.Event.Message.ChatType = tc.chatType
			if !tc.withMention {
				e.Event.Message.Mentions = nil
			}
			if Candidate(e, "cli_test", "oc_test") {
				t.Fatalf("未带链接的消息不应进入候选：%s", tc.content)
			}
			if r, ok := Parse(e, "cli_test", "oc_test", "ou_bot", now); ok {
				t.Fatalf("未带链接的消息不应被受理或生成回复：%+v", r)
			}
		})
	}
}

func TestParseCommandDirect(t *testing.T) {
	now := time.Now()
	for _, tc := range []struct{ typ, content, want string }{
		{"text", `{"text":"` + link + ` 快讯"}`, Flash},
		{"text", `{"text":"转载\n` + link + `"}`, Reprint},
		{"text", `{"text":"` + link + `"}`, ""},
		{"post", `{"content":[[{"tag":"a","href":"` + link + `","text":"原文"},{"tag":"text","text":"转载"}]]}`, Reprint},
	} {
		e := event(t, tc.typ, tc.content, now)
		*e.Event.Message.ChatType = "p2p"
		e.Event.Message.Mentions = nil
		r, ok := Parse(e, "cli_test", "oc_test", "", now)
		if !ok || !r.Direct || r.URL != link || r.Problem != "" || r.Kind != tc.want || r.Sender != "ou_editor" || (r.Actor == "") != (tc.want == "") {
			t.Fatalf("私聊解析错误 %+v", r)
		}
		*e.Event.Message.ChatType = "group"
		if _, ok := Parse(e, "cli_test", "oc_test", "", now); ok {
			t.Fatal("群聊必须真点名机器人")
		}
	}
}

func TestChoiceBoundToOriginalCardAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "jobs.json")
	now := time.Now()
	r := Request{Origin: Origin{AppID: "cli_test", MessageID: "om_1", ChatID: "oc_test", Sender: "ou_a", SentAt: now.UTC().Format(time.RFC3339), URL: link}}
	i := NewInbox(path)
	if ok, err := i.Accept(r); err != nil || !ok {
		t.Fatal(err)
	}
	if ok, err := i.Accept(r); err != nil || ok {
		t.Fatal("事件重试重复受理")
	}
	if err := i.Complete(r, "om_choice"); err != nil {
		t.Fatal(err)
	}
	i = NewInbox(path)
	if work, err := i.Pending(); err != nil || len(work) != 0 {
		t.Fatal("重启重复发选择卡")
	}
	for _, bad := range []struct {
		card, chat, kind string
		at               time.Time
	}{{"om_copy", "oc_test", Flash, now}, {"om_choice", "oc_other", Flash, now}, {"om_choice", "oc_test", "other", now}, {"om_choice", "oc_test", Reprint, now.Add(25 * time.Hour)}} {
		if _, ok, err := i.Choose(r.MessageID, bad.card, bad.chat, "ou_b", "编辑", bad.kind, bad.at); ok || err != nil {
			t.Fatal("错误的群、卡片、类型或时间获准")
		}
	}
	var wg sync.WaitGroup
	var count atomic.Int32
	for n := range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, won, err := i.Choose(r.MessageID, "om_choice", r.ChatID, "ou_b", "编辑", []string{Flash, Reprint}[n%2], now)
			if err != nil {
				t.Error(err)
			}
			if won {
				count.Add(1)
			}
		}()
	}
	wg.Wait()
	i = NewInbox(path)
	work, err := i.Pending()
	if err != nil || count.Load() != 1 || len(work) != 1 || work[0].Actor != "ou_b" || work[0].Sender != "ou_a" || work[0].UUID() != r.UUID() {
		t.Fatalf("重启后选择状态错误 %+v %v", work, err)
	}
	if err := i.Complete(work[0].Request, ""); err != nil {
		t.Fatal(err)
	}
	if work, err := NewInbox(path).Pending(); err != nil || len(work) != 0 {
		t.Fatal("已交稿的消息发生重放")
	}
	bytes, _ := json.Marshal(Choice(r))
	if strings.Contains(string(bytes), "confirm") || strings.Contains(string(bytes), "ou_a") || !strings.Contains(string(bytes), "发快讯") || !strings.Contains(string(bytes), "转载文章") {
		t.Fatal(string(bytes))
	}
}

func TestProgressCardsAndSetProgressCard(t *testing.T) {
	now := time.Now().UTC()
	icons := map[string]string{
		IconHeader:      "img_hdr",
		IconStepRunning: "img_run",
		IconStepDone:    "img_done",
		IconStepBlocked: "img_blk",
		IconStepPending: "img_pend",
		IconSource:      "img_src",
		IconExternal:    "img_ext",
		IconWechat:      "img_wx",
	}
	reprintCard := ReprintProgressCard(ReprintProgressState{
		Stage:            "enriching",
		Title:            "测试标题",
		SourceName:       "新京报",
		CoverImgKey:      "img_cover",
		SourceURL:        link,
		CreatedAt:        now.Add(-12 * time.Second).Format(time.RFC3339),
		EarlyPolicyState: "blocked",
		EarlyPolicyNote:  "命中禁转名单：新京报（付费）",
	}, now, icons)
	raw, _ := json.Marshal(reprintCard)
	s := string(raw)
	for _, want := range []string{`"template":"wathet"`, "转载处理中", "第 3 / 5 步", "命中禁转名单：新京报（付费）", "img_cover", "img_run"} {
		if !strings.Contains(s, want) {
			t.Fatalf("进度卡缺少 %q: %s", want, s)
		}
	}
	flashCard := FlashProgressCard(FlashProgressState{
		Stage:      "checking",
		Title:      "快讯标题",
		SourceName: "小食代",
		SourceURL:  link,
		CreatedAt:  now.Add(-5 * time.Second).Format(time.RFC3339),
	}, now, icons)
	rawFlash, _ := json.Marshal(flashCard)
	if !strings.Contains(string(rawFlash), "快讯处理中") || !strings.Contains(string(rawFlash), "第 3 / 4 步") {
		t.Fatalf("快讯进度卡异常: %s", rawFlash)
	}

	path := filepath.Join(t.TempDir(), "jobs.json")
	inbox := NewInbox(path)
	direct := Request{Origin: Origin{AppID: "cli_test", MessageID: "om_direct", ChatID: "oc_test", Sender: "ou_a", Actor: "ou_a", SentAt: now.Format(time.RFC3339), URL: link}, Kind: Reprint}
	if ok, err := inbox.Accept(direct); err != nil || !ok {
		t.Fatal(err)
	}
	updated, ok, err := inbox.SetProgressCard("om_direct", "om_prog_1")
	if err != nil || !ok || updated.ChoiceCard != "om_prog_1" {
		t.Fatalf("SetProgressCard 失败 %+v %v %v", updated, ok, err)
	}
	// 带类型的指令记录进度卡后，不得再被当成未选择的选择卡重复点选。
	if _, chosen, _ := inbox.Choose("om_direct", "om_prog_1", "oc_test", "ou_a", "编辑", Flash, now); chosen {
		t.Fatal("带类型的进度卡不应允许再次点选类型")
	}
}
