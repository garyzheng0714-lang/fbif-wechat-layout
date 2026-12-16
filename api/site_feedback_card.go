package main

// site_feedback_card.go — 测试站自动快讯、自动转载原卡的轻量选稿反馈区，以及抽查清单上的补报漏选表单。
// 只负责飞书卡片 JSON 2.0 渲染和可反馈资格/版本判定；回调处理与转发见 site_feedback.go。

import (
	"fmt"
	"strconv"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
)

const siteFeedbackURLMaxLength = 1000 // 飞书卡片 input.max_length 上限为 1000

type siteFeedbackOption struct {
	code  string
	label string
}

var (
	siteFeedbackFlashCardOptions = []siteFeedbackOption{
		{"right", "选得准"},
		{"ordinary", "不算热点"},
		{"digest", "只够简报"},
		{"not_flash", "不适合发快讯"},
		{"edit", "成稿要改"},
		{"other", "其他"},
	}
	siteFeedbackReprintCardOptions = []siteFeedbackOption{
		{"right", "选得准"},
		{"not_reprint", "不适合转载"},
		{"weak", "内容太水"},
		{"advert", "广告味重"},
		{"edit", "成稿要改"},
		{"other", "其他"},
	}
	siteFeedbackMissedCardOptions = []siteFeedbackOption{
		{"flash", "适合快讯"},
		{"reprint", "适合转载"},
		{"hot", "值得关注"},
	}
)

// flashFeedbackVersion 判断快讯是否满足测试站自动来源的反馈条件（待审核或已自动发布、有有效版号）。
// 满足时返回十进制版号字符串，否则返回空串；后端回调校验直接复用本函数。
func flashFeedbackVersion(j flashJob) string {
	if j.siteKey() != foodTalksSiteTest || !j.AutoIntake || j.Version <= 0 {
		return ""
	}
	switch j.Stage {
	case flashStageAwaitingReview:
		return strconv.Itoa(j.Version)
	case flashStagePublished:
		if j.AutoPublished {
			return strconv.Itoa(j.Version)
		}
	}
	return ""
}

// reprintFeedbackVersion 判断文章任务是否满足测试站自动转载的反馈条件（待审核或已自动发布、有有效审核卡版本）。
// 满足时返回 publishReviewCardVersion(j)，否则返回空串；后端回调校验直接复用本函数。
func reprintFeedbackVersion(j publishJob) string {
	if !reprintOpsLine.owns(j) || j.FoodTalksSite != foodTalksSiteTest || !j.AutoIntake {
		return ""
	}
	if !j.draftOnTestSite() {
		return ""
	}
	switch j.Stage {
	case publishStageAwaitingReview:
		return publishReviewCardVersion(j)
	case publishStagePublished:
		if j.AutoPublished {
			return publishReviewCardVersion(j)
		}
	}
	return ""
}

func siteFeedbackCardOptionsForLine(line string) []siteFeedbackOption {
	if l := opsLineNamed(line); l != nil {
		return l.info().opinions
	}
	return nil
}

func siteFeedbackSelectOptions(items []siteFeedbackOption) []any {
	options := make([]any, 0, len(items))
	for _, item := range items {
		options = append(options, map[string]any{
			"text":  feishucard.PlainText(item.label),
			"value": item.code,
		})
	}
	return options
}

func siteFeedbackActionValue(action, line string, jobID int64, version string) map[string]any {
	return map[string]any{
		"action":  action,
		"line":    line,
		"job_id":  jobID,
		"version": version,
	}
}

func siteFeedbackFormName(line string, jobID int64) string {
	return fmt.Sprintf("ops_feedback_form_%s_%d", line, jobID)
}

func siteFeedbackSubmitName(line string, jobID int64) string {
	return fmt.Sprintf("ops_feedback_submit_%s_%d", line, jobID)
}

func siteFeedbackMissedFormName(line string, jobID int64) string {
	return fmt.Sprintf("ops_missed_form_%s_%d", line, jobID)
}

func siteFeedbackMissedSubmitName(line string, jobID int64) string {
	return fmt.Sprintf("ops_missed_submit_%s_%d", line, jobID)
}

func siteFeedbackBasisButton(line string, jobID int64, version string) map[string]any {
	return map[string]any{
		"tag":   "button",
		"text":  feishucard.PlainText("查看依据"),
		"type":  "default",
		"size":  "tiny",
		"width": "default",
		"behaviors": []any{map[string]any{
			"type":  "callback",
			"value": siteFeedbackActionValue(siteFeedbackActionBasis, line, jobID, version),
		}},
	}
}

// siteFeedbackCardElements 原卡的轻量反馈区：提醒与查看依据按钮在表单外，避免触发意见必填校验；
// 意见与可选理由独立成根级 form，与不发/下线表单互不干扰。紧凑模式下收起表单以守住 200 元素上限。
func siteFeedbackCardElements(line string, jobID int64, version string, compact bool) []any {
	version = strings.TrimSpace(version)
	opts := siteFeedbackCardOptionsForLine(line)
	if len(opts) == 0 || version == "" {
		return nil
	}
	basis := siteFeedbackBasisButton(line, jobID, version)
	if compact {
		return []any{
			map[string]any{
				"tag":       "markdown",
				"text_size": "notation",
				"content":   "<font color='grey'>测试期稿件较多已收起反馈表单，可先查看入选依据</font>",
			},
			basis,
		}
	}
	hint := "测试期选稿反馈，帮助调准自动判断"
	if line == opsReprint {
		hint = "提交反馈只记录意见，不改变发布状态。"
	}
	headerRow := map[string]any{
		"tag":                "column_set",
		"flex_mode":          "none",
		"horizontal_spacing": "8px",
		"columns": []any{
			map[string]any{
				"tag":            "column",
				"width":          "weighted",
				"weight":         1,
				"vertical_align": "center",
				"elements": []any{map[string]any{
					"tag":       "markdown",
					"text_size": "notation",
					"content":   "<font color='grey'>" + hint + "</font>",
				}},
			},
			map[string]any{
				"tag":            "column",
				"width":          "auto",
				"vertical_align": "center",
				"elements":       []any{basis},
			},
		},
	}
	opinion := map[string]any{
		"tag":         "select_static",
		"name":        siteFeedbackFieldName("opinion", line, jobID),
		"type":        "default",
		"width":       "fill",
		"required":    true,
		"placeholder": feishucard.PlainText("选择对这篇的判断"),
		"options":     siteFeedbackSelectOptions(opts),
	}
	note := map[string]any{
		"tag":         "input",
		"name":        siteFeedbackFieldName("note", line, jobID),
		"width":       "fill",
		"required":    false,
		"max_length":  siteFeedbackNoteMaxRunes,
		"placeholder": feishucard.PlainText("选填一句理由，最多 300 字"),
	}
	submit := map[string]any{
		"tag":              "button",
		"name":             siteFeedbackSubmitName(line, jobID),
		"form_action_type": "submit",
		"text":             feishucard.PlainText("提交反馈"),
		"type":             "default",
		"size":             "small",
		"width":            "default",
		"behaviors": []any{map[string]any{
			"type":  "callback",
			"value": siteFeedbackActionValue(siteFeedbackActionOpinion, line, jobID, version),
		}},
	}
	noteRow := map[string]any{
		"tag":                "column_set",
		"flex_mode":          "none",
		"horizontal_spacing": "8px",
		"columns": []any{
			map[string]any{
				"tag":            "column",
				"width":          "weighted",
				"weight":         1,
				"vertical_align": "center",
				"elements":       []any{note},
			},
			map[string]any{
				"tag":            "column",
				"width":          "auto",
				"vertical_align": "center",
				"elements":       []any{submit},
			},
		},
	}
	form := map[string]any{
		"tag":              "form",
		"name":             siteFeedbackFormName(line, jobID),
		"vertical_spacing": "8px",
		"elements":         []any{opinion, noteRow},
	}
	return []any{headerRow, form}
}

// siteFeedbackMissedElements 抽查清单包含测试站自动发布稿时的反馈提醒与补报漏选表单。
// 补报动作绑定清单中一篇合资格测试稿的 line、job_id、version，供后端验权。
func siteFeedbackMissedElements(line string, jobID int64, version string) []any {
	version = strings.TrimSpace(version)
	if opsLineNamed(line) == nil || jobID <= 0 || version == "" {
		return nil
	}
	reminder := map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   "<font color='grey'>测试期对选稿有意见请回对应原卡提交反馈；发现漏选可直接补报。</font>",
	}
	linkInput := map[string]any{
		"tag":         "input",
		"name":        siteFeedbackFieldName("url", line, jobID),
		"width":       "fill",
		"required":    true,
		"max_length":  siteFeedbackURLMaxLength,
		"placeholder": feishucard.PlainText("粘贴漏选文章链接"),
	}
	kindSelect := map[string]any{
		"tag":         "select_static",
		"name":        siteFeedbackFieldName("opinion", line, jobID),
		"type":        "default",
		"width":       "fill",
		"required":    true,
		"placeholder": feishucard.PlainText("选择适合类型"),
		"options":     siteFeedbackSelectOptions(siteFeedbackMissedCardOptions),
	}
	noteInput := map[string]any{
		"tag":         "input",
		"name":        siteFeedbackFieldName("note", line, jobID),
		"width":       "fill",
		"required":    false,
		"max_length":  siteFeedbackNoteMaxRunes,
		"placeholder": feishucard.PlainText("补充说明（选填，最多 300 字）"),
	}
	submit := map[string]any{
		"tag":              "button",
		"name":             siteFeedbackMissedSubmitName(line, jobID),
		"form_action_type": "submit",
		"text":             feishucard.PlainText("提交补报"),
		"type":             "default",
		"size":             "small",
		"width":            "default",
		"behaviors": []any{map[string]any{
			"type":  "callback",
			"value": siteFeedbackActionValue(siteFeedbackActionMissed, line, jobID, version),
		}},
	}
	noteRow := map[string]any{
		"tag":                "column_set",
		"flex_mode":          "none",
		"horizontal_spacing": "8px",
		"columns": []any{
			map[string]any{
				"tag":            "column",
				"width":          "weighted",
				"weight":         1,
				"vertical_align": "center",
				"elements":       []any{noteInput},
			},
			map[string]any{
				"tag":            "column",
				"width":          "auto",
				"vertical_align": "center",
				"elements":       []any{submit},
			},
		},
	}
	form := map[string]any{
		"tag":              "form",
		"name":             siteFeedbackMissedFormName(line, jobID),
		"vertical_spacing": "8px",
		"elements":         []any{linkInput, kindSelect, noteRow},
	}
	return []any{reminder, form}
}
