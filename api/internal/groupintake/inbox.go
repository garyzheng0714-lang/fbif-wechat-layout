package groupintake

import (
	"errors"
	"fmt"
	"path/filepath"
	"time"

	"fbif-wechat-layout/api/internal/durable"
	"fbif-wechat-layout/api/internal/feishu"
)

// Inbox 只记收到的指令和选择。先落盘再回飞书，重启时由消息号认回已经交出去的任务。
// 不把链接或发布人塞进按钮里。群、原卡、发稿类型与第一次成功的点击同时核对。
type Inbox struct {
	doc durable.Doc[map[string]entry]
}

type entry struct {
	Request
	Reply *Reply `json:"reply,omitempty"`
	Done  bool   `json:"done,omitempty"`
}

// Reply 只保存尚未送达的选择卡或提示卡。已经建单的稿由原任务自己的通知记录负责。
type Reply struct {
	Card     map[string]any `json:"card"`
	Choosing bool           `json:"choosing,omitempty"`
	Attempts int            `json:"attempts"`
}

func NewInbox(publishPath string) *Inbox {
	i := &Inbox{}
	i.doc.Path = filepath.Join(filepath.Dir(publishPath), "group-intake.json")
	i.doc.Spec = durable.Spec[map[string]entry]{
		Tmp: ".group-intake-*.json", DirPerm: 0755, Fresh: func() map[string]entry { return make(map[string]entry) },
		Loaded: func(d map[string]entry) (map[string]entry, error) {
			if d == nil {
				return nil, errors.New("群发稿记录为空")
			}
			return d, nil
		},
		Fail: durable.Corrupt("群发稿记录"),
	}
	return i
}

func (i *Inbox) change(id string, f func(*entry) bool) (Request, bool, error) {
	i.doc.Mu.Lock()
	defer i.doc.Mu.Unlock()
	d, err := i.doc.ReadLocked()
	if err != nil {
		return Request{}, false, err
	}
	e := d[id]
	if !f(&e) {
		return e.Request, false, nil
	}
	d[id] = e
	if err := i.doc.WriteLocked(d); err != nil {
		return Request{}, false, err
	}
	return e.Request, true, nil
}

func (i *Inbox) Accept(r Request) (bool, error) {
	_, ok, err := i.change(r.MessageID, func(e *entry) bool {
		if e.MessageID != "" {
			return false
		}
		e.Request = r
		return true
	})
	return ok, err
}

// BeginReply 在调用飞书前记录本次要回的卡。进程重启后即使取原文已经恢复，也不再执行发稿。
func (i *Inbox) BeginReply(r Request, reply Reply) (bool, error) {
	_, ok, err := i.change(r.MessageID, func(e *entry) bool {
		if e.Done || e.Request != r || (e.Reply != nil && e.Reply.Attempts >= reply.Attempts) {
			return false
		}
		e.Reply = &reply
		return true
	})
	return ok, err
}

func (i *Inbox) Complete(r Request, choiceID string) error {
	if choiceID != "" && !feishu.MessageIDSafe(choiceID) {
		return errors.New("选项卡没有消息编号")
	}
	_, ok, err := i.change(r.MessageID, func(e *entry) bool {
		if e.Done || e.Request != r {
			return false
		}
		e.Reply = nil
		if choiceID != "" {
			e.ChoiceCard = choiceID
		} else {
			// 飞书重投只需保留消息号，已交稿的实名记录在任务内。
			e.Request = Request{Origin: Origin{MessageID: r.MessageID}}
			e.Done = true
		}
		return true
	})
	if err == nil && !ok {
		return fmt.Errorf("指令状态已变化")
	}
	return err
}

// 先取出服务端保存的会话身份，供锁外查询飞书。按钮不能自行声明是私聊或指定收件人。
func (i *Inbox) ChoiceOrigin(id, card, chat, actor string) (Origin, bool, error) {
	d, err := i.doc.Read()
	if err != nil {
		return Origin{}, false, err
	}
	e := d[id]
	return e.Origin, e.canChoose(id, card, chat, actor), nil
}

func (e entry) canChoose(id, card, chat, actor string) bool {
	return !e.Done && e.Kind == "" && e.Problem == "" && e.URL != "" && e.MessageID == id && e.ChatID == chat &&
		card != "" && e.ChoiceCard == card && feishu.OpenIDSafe(actor) && (!e.Direct || e.Sender == actor)
}

func (i *Inbox) Choose(id, card, chat, actor, actorName, kind string, now time.Time) (Request, bool, error) {
	return i.change(id, func(e *entry) bool {
		if !e.canChoose(id, card, chat, actor) || (kind != Flash && kind != Reprint) {
			return false
		}
		at, err := time.Parse(time.RFC3339, e.SentAt)
		if err != nil || now.Sub(at) > 24*time.Hour {
			return false
		}
		e.Kind, e.Actor, e.ActorName = kind, actor, actorName
		return true
	})
}

func (i *Inbox) SetProgressCard(id, card string) (Request, bool, error) {
	if !feishu.MessageIDSafe(card) {
		return Request{}, false, errors.New("进度卡没有消息编号")
	}
	return i.change(id, func(e *entry) bool {
		if e.Done || e.MessageID != id || e.Kind == "" || e.ChoiceCard != "" {
			return false
		}
		e.ChoiceCard = card
		return true
	})
}

func (i *Inbox) Pending() ([]entry, error) {
	d, err := i.doc.Read()
	if err != nil {
		return nil, err
	}
	var out []entry
	for _, e := range d {
		if !e.Done && (e.Kind != "" || e.ChoiceCard == "") {
			out = append(out, e)
		}
	}
	return out, nil
}
