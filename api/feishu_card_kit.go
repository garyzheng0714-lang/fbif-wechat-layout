package main

// feishu_card_kit.go — 各条线审核卡共用的零件（飞书卡片 JSON 2.0）：卡壳和头部、按钮、「谁点的 + 站上链接」状态行、
// 风险块的条数上限（红线 35）、外部文本收敛、卡片指纹、组件计数、旧卡口令核对、往运营群发卡的发卡器，
// 以及发卡、改卡（cardDelivery）和发完记什么（cardDeliveryState）。各条线卡片长什么样仍在各自文件里。

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// feishuCardElementLimit 飞书卡片 JSON 2.0：「一张卡片最多支持 200 个元素（如 tag 为 plain_text 的文本元素）
// 或组件」（open.feishu.cn 卡片 JSON 2.0 结构），超了发卡、更新都被拒（11310 element exceeds the limit）。
const feishuCardElementLimit = 200

// feishuCardElementCount 按飞书的数法数卡里的元素和组件：带 tag 的都算（文本元素、图标也算）。
func feishuCardElementCount(node any) int {
	n := 0
	switch value := node.(type) {
	case map[string]any:
		if _, ok := value["tag"].(string); ok {
			n++
		}
		for _, child := range value {
			n += feishuCardElementCount(child)
		}
	case []any:
		for _, child := range value {
			n += feishuCardElementCount(child)
		}
	case []map[string]any:
		for _, child := range value {
			n += feishuCardElementCount(child)
		}
	}
	return n
}

// feishuCard 卡壳：schema 2.0，update_multi 让群里所有人看到同一张（回调带新卡时一起变）。
func feishuCard(header, body map[string]any) map[string]any {
	return map[string]any{
		"schema": "2.0",
		"config": map[string]any{"update_multi": true},
		"header": header,
		"body":   body,
	}
}

// feishuCardHeader 卡头：颜色、标题，副标题有才带。
func feishuCardHeader(template, title, subtitle string) map[string]any {
	header := map[string]any{"template": template, "title": feishuPlainText(title)}
	if subtitle != "" {
		header["subtitle"] = feishuPlainText(subtitle)
	}
	return header
}

func feishuPlainText(s string) map[string]any {
	return map[string]any{"tag": "plain_text", "content": s}
}

// feishuCardButton 一个按钮；size 各条线各定（文章 tiny、快讯 small、客户投稿 medium），value 是点了回调带回来的，
// 没有 value 就不带回调（文章卡的按钮回调另外挂）。
func feishuCardButton(label, kind, size string, value map[string]any) map[string]any {
	button := map[string]any{
		"tag": "button", "text": feishuPlainText(label), "type": kind, "size": size, "width": "default",
	}
	if value != nil {
		button["behaviors"] = []any{map[string]any{"type": "callback", "value": value}}
	}
	return button
}

// feishuButtonRow schema 2.0 横排按钮：column_set 等宽列（action 容器在 2.0 会报
// 200861，规范坑 1）。
func feishuButtonRow(buttons ...map[string]any) map[string]any {
	columns := make([]any, 0, len(buttons))
	for _, b := range buttons {
		columns = append(columns, map[string]any{
			"tag":            "column",
			"width":          "weighted",
			"weight":         1,
			"direction":      "vertical",
			"vertical_align": "center",
			"elements":       []any{b},
		})
	}
	return map[string]any{
		"tag":                "column_set",
		"flex_mode":          "none",
		"horizontal_spacing": "8px",
		"columns":            columns,
	}
}

// feishuInlineButtons 按钮按内容宽度左对齐排成一行（feishuButtonRow 是等分撑满，
// 一篇几个整宽按钮在聚合卡里太重）；放不下时整枚换行，不压缩按钮。
func feishuInlineButtons(buttons ...map[string]any) map[string]any {
	columns := make([]any, 0, len(buttons))
	for _, button := range buttons {
		columns = append(columns, map[string]any{
			"tag": "column", "width": "auto", "vertical_align": "center", "elements": []any{button},
		})
	}
	return map[string]any{
		"tag": "column_set", "flex_mode": "flow", "horizontal_spacing": "8px", "columns": columns,
	}
}

// ---- 状态行：谁点的、发到哪 ----

// cardActor 状态行里「谁点的」：认得出的飞书用户 @ 出来（后面带空格），系统、管理后台不写。
func cardActor(openID string) string {
	if feishuOpenIDSafe(openID) {
		return "<at id=" + openID + "></at> "
	}
	return ""
}

// cardPublishingStatus 点了发布、还在发。
func cardPublishingStatus(who, site string) string {
	return "<font color='grey'>" + who + "发布了，正在发到 " + site + "</font>"
}

// cardPublishedStatus 发出去了：lead 说谁发的，后面接站上的链接（链接不安全就不带）。
func cardPublishedStatus(lead, site, link string) string {
	if link := reviewCardSafeURL(link); link != "" {
		lead += " [在 " + site + " 查看](" + link + ")"
	}
	return lead
}

// ---- 风险块（红线 35） ----

// 风险块条数：首屏最多 3 条已证实的；其余折叠，已证实的连首屏最多 10 条、待核最多 6 条。
// 哪条算已证实只问 splitPublishRiskItems。
const (
	riskCardFirstScreen  = 3
	riskCardConfirmedMax = 10
	riskCardDeferredMax  = 6
)

// riskCardSplit 首屏逐条写的已证实问题，和折叠起来的（第 4 至 10 条已证实的，再接最多 6 条待核）。
func riskCardSplit(items []publishRiskItem) (shown, folded []publishRiskItem) {
	confirmed, deferred := splitPublishRiskItems(items)
	shown = confirmed[:min(len(confirmed), riskCardFirstScreen)]
	folded = append(append([]publishRiskItem{}, confirmed[len(shown):min(len(confirmed), riskCardConfirmedMax)]...),
		deferred[:min(len(deferred), riskCardDeferredMax)]...)
	return shown, folded
}

// riskCardFold 折叠起来的风险条目，标题写条数；没有就不出。
func riskCardFold(items []publishRiskItem) map[string]any {
	if len(items) == 0 {
		return nil
	}
	lines := make([]string, 0, len(items))
	for _, item := range items {
		lines = append(lines, "- "+riskCardItemLine(item))
	}
	return map[string]any{
		"tag": "collapsible_panel", "expanded": false,
		"header": map[string]any{
			"title":               map[string]any{"tag": "markdown", "content": fmt.Sprintf("<font color='grey'>另有 %d 条待核</font>", len(items))},
			"width":               "auto_when_fold",
			"icon":                map[string]any{"tag": "standard_icon", "token": "down-small-ccm_outlined", "color": "grey"},
			"icon_position":       "follow_text",
			"icon_expanded_angle": -180,
		},
		"elements": []any{map[string]any{"tag": "markdown", "content": strings.Join(lines, "\n")}},
	}
}

// riskCardItemLine 一条风险：分类，加原因（没有原因用原句）。
func riskCardItemLine(item publishRiskItem) string {
	return publishRiskCategoryLabel(item.Category) + "：" + reviewCardSafeText(firstNonEmpty(item.Reason, item.Evidence), 160)
}

// ---- 外部文本、指纹、口令 ----

// reviewCardSafeText 把文章/模型等外部文本收敛成 Feishu markdown 内的纯文本。
// 固定链接与格式标记由调用方代码拼接，外部值不能注入 at、链接、标题或强调语法。
func reviewCardSafeText(value string, limit int) string {
	value = strings.Join(strings.Fields(value), " ")
	value = strings.NewReplacer(
		"https://", "https：／／", "http://", "http：／／",
		"\\", "＼", "<", "‹", ">", "›", "[", "［", "]", "］",
		"(", "（", ")", "）", "*", "＊", "_", "＿", "~", "～",
		"`", "'", "#", "＃", "!", "！", "|", "｜", "{", "｛", "}", "｝",
	).Replace(value)
	return truncateRunes(value, limit)
}

// reviewCardSafeOrDash 空值统一展示为「-」（卡片信息行不留空尾巴）。
func reviewCardSafeOrDash(v string, limit int) string {
	if strings.TrimSpace(v) == "" {
		return "-"
	}
	return reviewCardSafeText(v, limit)
}

// reviewCardSafeURL 专用于 Feishu markdown 的链接目标。url.Parse/String 先拒绝
// 非 HTTP(S) 与控制字符，再对 markdown 可闭合 `](...)` 的字符做百分号
// 编码；否则合法 mp.weixin.qq.com path 也可用 `)` 提前闭链并注入后续标记。
func reviewCardSafeURL(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return ""
	}
	safe := u.String()
	return strings.NewReplacer(
		"\\", "%5C", "(", "%28", ")", "%29", "[", "%5B", "]", "%5D",
		"<", "%3C", ">", "%3E", "\"", "%22", "'", "%27", " ", "%20",
	).Replace(safe)
}

// formatReviewCardTime 存储时间（RFC3339 UTC）→ 北京时间人话展示；解析失败原样返回
// （宁可展示原始串也不空着——卡片是给人看的审计信息）。
func formatReviewCardTime(rfc3339 string) string {
	if rfc3339 == "" {
		return "-"
	}
	t, err := time.Parse(time.RFC3339, rfc3339)
	if err != nil {
		return rfc3339
	}
	return t.In(beijing).Format("2006-01-02 15:04")
}

// reviewCardFingerprint 卡片的指纹：同一篇、同一个样子算出来一样，改了卡片样子就不一样。快讯、客户投稿重启时
// 拿它比群里那张卡（任务上的 CardHash），不一样就原位换新。
func reviewCardFingerprint(card map[string]any) string {
	raw, err := json.Marshal(card)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:8])
}

// cardTokenMatches 卡上按钮带的版本口令和现在的对得上（定长比较，不按字节早退）。旧卡点了不认。
func cardTokenMatches(got, want string) bool {
	return len(got) == len(want) && subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

// ---- 往网站自动运营群发卡 ----

// cardSender 往一个群发卡、原位改卡（快讯、客户投稿；测试换成假的）。
type cardSender interface {
	chatID() string
	send(ctx context.Context, card map[string]any) (string, error)
	update(ctx context.Context, messageID string, card map[string]any) error
}

// opsChatCards 用审核卡那个飞书应用往网站自动运营群发卡；应用每次现取，管理后台换了应用不用重启。
type opsChatCards struct {
	chat     string
	notifier func() (*feishuNotifier, error)
}

// opsChatCards 往 chat 发卡的发卡器（快讯、客户投稿、每日抽查共用）。
func (p *publishPipeline) opsChatCards(chat string) opsChatCards {
	return opsChatCards{chat: chat, notifier: func() (*feishuNotifier, error) {
		if chat == "" || p.deliverySettings == nil {
			return nil, errors.New("未配置网站自动运营群或审核应用")
		}
		settings, apps, err := p.deliverySettings.resolve()
		if err != nil {
			return nil, err
		}
		return p.configuredReviewNotifier(settings, apps, chat)
	}}
}

func (s opsChatCards) chatID() string { return s.chat }

func (s opsChatCards) send(ctx context.Context, card map[string]any) (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.sendCardWithID(ctx, card)
}

func (s opsChatCards) update(ctx context.Context, messageID string, card map[string]any) error {
	n, err := s.notifier()
	if err != nil {
		return err
	}
	return n.updateCard(ctx, messageID, card)
}

// appID 现在往这个群发卡的飞书应用（img_key 跟着应用走）。
func (s opsChatCards) appID() (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.appID, nil
}

// uploadImage 把一张图传到发卡的飞书应用，回卡片 img 用的 img_key。
func (s opsChatCards) uploadImage(ctx context.Context, data []byte) (string, error) {
	n, err := s.notifier()
	if err != nil {
		return "", err
	}
	return n.uploadImageBytes(ctx, "cover.jpg", data)
}

// ---- 发卡、改卡 ----

// cardRetryDelay 快讯、客户投稿发卡或改卡没成，过这么久再试。
const cardRetryDelay = 5 * time.Minute

// cardPost 群里的一张卡：消息、群、发出去时卡片的指纹。
type cardPost struct{ messageID, chatID, hash string }

// cardDelivery 一条线往审核群发卡、原位改卡（快讯、客户投稿；文章审核卡走 publish_notifications.go 的 outbox）。
// 三条线发完、改完记成什么都按 cardDeliveryState。各线不一样的地方：
//   - retry：发卡、改卡没成过一会儿再试（nil 就不再试）；改卡时由调用方说这次要不要再试。
//     卡过了飞书 14 天可改期限（errFeishuMessageExpired）一律不再试（红线 34）。
//   - 上线时卡片样子变了原位换新（current）：快讯、客户投稿重启时比；文章审核卡由 card-refresh 换（红线 34）。
type cardDelivery struct {
	cards cardSender
	logf  func(format string, args ...any)
	retry func(id int64)
}

// inChat 这张卡就在现在的审核群里（没记群的老卡算不在）。
func (d cardDelivery) inChat(messageID, chatID string) bool {
	return d.cards != nil && messageID != "" && chatID == d.cards.chatID()
}

// current 群里那张卡就是 card 这个样子；没装发卡器也算（没卡可换）。
func (d cardDelivery) current(post cardPost, card map[string]any) bool {
	return d.cards == nil || (d.inChat(post.messageID, post.chatID) && post.hash == reviewCardFingerprint(card))
}

// send 发一张新卡；没成记日志，过一会儿再发。
func (d cardDelivery) send(ctx context.Context, id int64, card map[string]any) (cardPost, bool) {
	msgID, err := d.cards.send(ctx, card)
	if err != nil {
		d.logf("WARN #%d 发卡没成：%v", id, err)
		d.later(id, err)
		return cardPost{}, false
	}
	return cardPost{messageID: msgID, chatID: d.cards.chatID(), hash: reviewCardFingerprint(card)}, true
}

// update 原位改卡，成了回新样子的指纹；没成记日志，retry 时过一会儿再改。
func (d cardDelivery) update(ctx context.Context, id int64, messageID string, card map[string]any, retry bool) (string, error) {
	if err := d.cards.update(ctx, messageID, card); err != nil {
		d.logf("WARN #%d 更新卡片没成：%v", id, err)
		if retry {
			d.later(id, err)
		}
		return "", err
	}
	return reviewCardFingerprint(card), nil
}

func (d cardDelivery) later(id int64, err error) {
	if d.retry != nil && !errors.Is(err, errFeishuMessageExpired) {
		d.retry(id)
	}
}

// cardDeliveryState 发卡、改卡之后这条通知记成什么：成了清空；卡过了 14 天可改期限记 expired，不重试、不进死信、
// 不补发新卡（红线 34）；第 attempts 次还没成且到了上限进死信；其余等着再试。
func cardDeliveryState(err error, attempts int) string {
	switch {
	case err == nil:
		return ""
	case errors.Is(err, errFeishuMessageExpired):
		return publishNotificationStateExpired
	case attempts >= publishNotificationMaxAttempts:
		return publishNotificationStateDeadLetter
	}
	return publishNotificationStatePending
}
