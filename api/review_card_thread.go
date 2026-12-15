package main

// review_card_thread.go — 回复在审核卡话题里的提醒：校对提醒（红线 44，publish_proofread.go）与外发待修改提醒
// （红线 36 例外，publish_external_reminders.go）共用的部分：发到哪个应用和群、怎么回复在卡片下、@ 谁开头，
// 以及持久 outbox。各自发什么、什么时候发、同一组只发一次怎么认，留在各自的文件里。
//
// outbox：pending → sending → 发成清空；没发成且没到上限回 pending，按通知退避重试；到了上限进死信
// （监控计数，红线 30）。盘上的值与外发卡的 outbox 同是 pending/sending/dead_letter，但两边各管各的。

import (
	"context"
	"encoding/json"
	"strings"

	"fbif-wechat-layout/api/internal/plaintext"
)

const (
	cardThreadPending     = "pending"
	cardThreadSending     = "sending"
	cardThreadDeadLetter  = "dead_letter"
	cardThreadMaxAttempts = 10
)

// cardThreadOutbox 一条话题提醒存在任务上的 outbox 字段。
type cardThreadOutbox struct {
	state    *string
	attempts *int
	err      *string
}

// claim 认领这一次发送。
func (o cardThreadOutbox) claim() {
	*o.state = cardThreadSending
	*o.attempts++
	*o.err = ""
}

// settle 记下这一次发送的结果。
func (o cardThreadOutbox) settle(sendErr error) {
	if sendErr == nil {
		*o.state, *o.err = "", ""
		return
	}
	if *o.attempts >= cardThreadMaxAttempts {
		*o.state = cardThreadDeadLetter
	} else {
		*o.state = cardThreadPending
	}
	*o.err = plaintext.TruncateRunes(strings.Join(strings.Fields(sendErr.Error()), " "), 500)
}

// cardThreadNext 记完结果后要不要再发：还是 pending 时，发的期间又有变化就马上再发，否则按通知退避重试。
func (p *publishPipeline) cardThreadNext(state string, attempts int, changed bool, schedule func()) func() {
	if state != cardThreadPending {
		return nil
	}
	if changed {
		return schedule
	}
	if p.retryNotification != nil {
		delay := publishNotificationRetryDelay(attempts)
		return func() { p.retryNotification(delay, schedule) }
	}
	return nil
}

// recoverCardThread 启动时把中断的提醒接着发：发到一半的退回 pending 再排，pending 的直接排。
func (p *publishPipeline) recoverCardThread(job publishJob, outbox func(*publishJob) cardThreadOutbox, schedule func(int64)) {
	switch *outbox(&job).state {
	case cardThreadSending:
		reset, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
			return *outbox(&current).state == cardThreadSending
		}, func(current *publishJob) {
			*outbox(current).state = cardThreadPending
		})
		if err == nil && swapped {
			schedule(reset.ID)
		}
	case cardThreadPending:
		schedule(job.ID)
	}
}

// cardThreadTargets 提醒发到哪个应用、哪些群：跟这篇审核卡走（卡发在哪就回复在哪）。
func (p *publishPipeline) cardThreadTargets(job publishJob) (publishDeliverySettings, error) {
	if app := strings.TrimSpace(job.ReviewDeliveryAppID); app != "" && len(job.ReviewDeliveryChatIDs) > 0 {
		return publishDeliverySettings{AppProfileID: app, ChatIDs: append([]string(nil), job.ReviewDeliveryChatIDs...)}, nil
	}
	settings, _, err := p.reviewDeliveryForJob(job)
	return settings, err
}

// reviewCardMessageIDForChat 这篇文章在这个群里的审核卡（聚合卡里任一篇的都算同一张）。
func (p *publishPipeline) reviewCardMessageIDForChat(job publishJob, chatID string) string {
	if parent := reviewCardMessageID(job, chatID); parent != "" {
		return parent
	}
	if batch, err := p.reviewCardBatch(job); err == nil {
		for _, candidate := range batch {
			if parent := reviewCardMessageID(candidate, chatID); parent != "" {
				return parent
			}
		}
	}
	return ""
}

// replyInCardThread 用审核应用把一条富文本回复在 parent 这张审核卡的话题里；parent 为空时直接发到群里。
func (p *publishPipeline) replyInCardThread(ctx context.Context, job publishJob, chatID, parent string, post map[string]any) (string, error) {
	settings, apps, err := p.reviewDeliveryForJob(job)
	if err != nil {
		return "", err
	}
	notifier, err := p.configuredReviewNotifier(settings, apps, chatID)
	if err != nil {
		return "", err
	}
	if parent == "" {
		content, err := json.Marshal(post)
		if err != nil {
			return "", err
		}
		return notifier.sendMessageWithID(ctx, "post", string(content))
	}
	return notifier.replyPostWithID(ctx, parent, post, true)
}

// cardThreadMentions 提醒第一行开头：逐个 @（富文本里 @ 才提醒得到），后面接正文。
func cardThreadMentions(owners []publishDistributionOwner) []any {
	var head []any
	for _, owner := range owners {
		if id := strings.TrimSpace(owner.OpenID); id != "" {
			head = append(head, postAt(id), postText(" ", false))
		}
	}
	return head
}

// 富文本（post）的几种元素。
func postText(text string, bold bool) map[string]any {
	el := map[string]any{"tag": "text", "text": text}
	if bold {
		el["style"] = []string{"bold"}
	}
	return el
}

func postLink(text, href string) map[string]any {
	return map[string]any{"tag": "a", "text": text, "href": href}
}

func postAt(openID string) map[string]any {
	return map[string]any{"tag": "at", "user_id": openID}
}

func postMessage(lines [][]any) map[string]any {
	return map[string]any{"zh_cn": map[string]any{"title": "", "content": lines}}
}
