package main

// 客户投稿只发通知。所有审核决定、理由和操作人都由投稿审核后台记录。
import (
	"strconv"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const contribCardActionPrefix = "contrib_"

func buildContribCard(j contribJob, line contribLine) map[string]any {
	elements := []any{contribCardHero(j)}
	if meta := contribCardMeta(j); meta != "" {
		elements = append(elements, map[string]any{"tag": "markdown", "text_size": "notation", "content": meta})
	}
	if link := line.adminURL(j.DraftID); link != "" {
		label, style := "查看稿件", "default"
		if j.Stage == contribStageAwaitingReview {
			label, style = "去审核", "primary_filled"
		}
		button := feishucard.Button(label, style, "medium", nil)
		button["width"] = "fill"
		button["behaviors"] = []any{map[string]any{"type": "open_url", "default_url": link}}
		elements = append(elements, button)
	}
	tag, color := contribCardStageTag(j.Stage)
	return contribCardShell(line, j, line.cardTemplate(), tag, color, elements)
}

func contribCardShell(line contribLine, j contribJob, template, tag, color string, elements []any) map[string]any {
	header := feishucard.Header(template, line.label()+" "+contribKindLabel(j.Content), "")
	tags := []any{contribCardTag(tag, color)}
	if j.Version > 1 {
		tags = append(tags, contribCardTag("第 "+strconv.Itoa(j.Version)+" 次提交", "blue"))
	}
	header["text_tag_list"] = tags
	return feishucard.Card(header, map[string]any{
		"direction": "vertical", "padding": "12px 16px 16px 16px", "vertical_spacing": "12px", "elements": elements,
	})
}

func contribCardTag(text, color string) map[string]any {
	return map[string]any{"tag": "text_tag", "text": feishucard.PlainText(text), "color": color}
}

func contribCardStageTag(stage string) (string, string) {
	switch stage {
	case contribStageAwaitingReview:
		return "待审核", "yellow"
	case contribStagePublishing:
		return "发布中", "blue"
	case contribStagePublished:
		return "已发布", "green"
	case contribStageReturned:
		return "已退回", "neutral"
	case contribStageFailed:
		return "发布失败", "red"
	}
	return "处理中", "neutral"
}

// buildContribVoidCard 换了版本或重发了卡，旧卡改成这样，不再保留任何入口。
func buildContribVoidCard(j contribJob, line contribLine) map[string]any {
	return contribCardShell(line, j, "grey", "已作废", "neutral", []any{
		map[string]any{"tag": "markdown", "content": "**" + feishucard.SafeText(j.reviewContent().Title, 100) + "**"},
		map[string]any{"tag": "markdown", "content": "<font color='grey'>这张卡已作废，请用最新那张</font>"},
	})
}

// contribKindLabel 卡头上写的稿件类型。
func contribKindLabel(c contribContent) string {
	if c.flash() {
		return "客户快讯"
	}
	return "客户投稿"
}

func contribSubtypeLabel(c contribContent) string {
	return c.subtypes()[c.Subtype].label
}

// 资讯与快讯共用一套版式，快讯和缺封面的稿件不预留图片栏。
func contribCardHero(j contribJob) map[string]any {
	title := map[string]any{
		"tag": "lark_md", "content": "**" + feishucard.SafeOrDash(j.reviewContent().Title, 100) + "**",
		"text_size": "heading-3", "lines": 3,
	}
	text := []any{map[string]any{"tag": "div", "text": title}}
	if !j.flash() {
		if s := strings.TrimSpace(contribSummary(j)); s != "" {
			summary := map[string]any{
				"tag": "plain_text", "content": feishucard.SafeText(s, 200),
				"lines": 2, "text_color": "grey",
			}
			text = append(text, map[string]any{"tag": "div", "text": summary})
		}
	}
	columns := []any{map[string]any{
		"tag": "column", "width": "weighted", "weight": 3,
		"direction": "vertical", "vertical_spacing": "4px", "elements": text,
	}}
	if key := strings.TrimSpace(j.CardCover.Key); key != "" && !j.flash() {
		cover := map[string]any{
			"tag": "img", "img_key": key, "alt": feishucard.PlainText("稿件封面"),
			"scale_type": "fit_horizontal", "corner_radius": "8px", "preview": false,
		}
		columns = append(columns, map[string]any{
			"tag": "column", "width": "weighted", "weight": 1,
			"vertical_align": "top", "elements": []any{cover},
		})
	}
	return map[string]any{"tag": "column_set", "flex_mode": "none", "horizontal_spacing": "12px", "columns": columns}
}

func contribCardMeta(j contribJob) string {
	meta := []string{}
	if label := contribSubtypeLabel(j.Content); label != "" {
		meta = append(meta, "<text_tag color='blue'>"+label+"</text_tag>")
	}
	if who := strings.TrimSpace(feishucard.SafeText(j.Member.Company, 40) + " " + feishucard.SafeText(j.Member.Name, 20)); who != "" {
		meta = append(meta, who)
	}
	if j.Stage == contribStageAwaitingReview {
		switch {
		case j.Risk != nil && j.Risk.Level == riskcheck.LevelBlock:
			meta = append(meta, "<text_tag color='red'>禁止发布</text_tag>")
		case j.Risk == nil || riskcheck.HasSystemFailure(j.Risk.Items):
			meta = append(meta, "<text_tag color='orange'>请人工通读</text_tag>")
		case j.Risk.Level == riskcheck.LevelWarning:
			meta = append(meta, "<text_tag color='orange'>需核对</text_tag>")
		}
		if j.Duplicate != nil && j.Duplicate.found() {
			meta = append(meta, "<text_tag color='orange'>疑似重复</text_tag>")
		}
	}
	return strings.Join(meta, "　")
}

// 旧消息有可能已超过飞书可更新期限。所有旧投稿回调到此为止，不能落入其他业务的审批路由。
func refuseContribCardAction(cardEvent, cardPermission) (reviewCardOutcome, bool) {
	return reviewCardOutcome{toastType: "error", toastContent: "请到客户投稿管理后台审核，旧卡片不能再操作。"}, true
}

// contribPreviewSig 预览签名绑线名、投稿编号和版本：换了版本，旧卡上的预览地址就打不开（框架方案 6.3）；
// 两条线编号各自从 1 起，测试线的签名打不开正式线的同号投稿。
func contribPreviewSig(line string, id int64, version int) string {
	return linkSignature("contrib-preview", line, strconv.FormatInt(id, 10), strconv.Itoa(version))
}
