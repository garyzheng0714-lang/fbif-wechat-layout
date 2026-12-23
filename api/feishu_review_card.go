package main

// feishu_review_card.go — 飞书审核卡片 JSON 构建（施工图 M4，卡片规范以
// feishu-cardkit skill references 为权威，不凭记忆写字段）。
//
// 卡片红线（cardkit skill）：
//   - 一律禁 emoji；
//   - schema 2.0 严格模式：不用 note / action 容器（会报 200861 unsupported tag），
//     横排按钮用 column_set、小灰字用 markdown text_size=notation；
//   - 「通过并发布」必须带 confirm 二次确认（发布是唯一不可逆动作）；
//   - 按钮层级照规范 §9：primary_filled 主操作（带 done_outlined）/ danger 危险
//     （权威示例「驳回」不带 icon）/ default 工具（带 preview_outlined）；
//   - config.update_multi=true：回调响应带新卡时群内所有人同步看到终态。
//
// 状态色联动（规范 §4）：蓝=待审核（tag 黄）、绿=已发布（succeed_filled + tag 绿）、
// 红=已驳回/失败、橙=公开结果待核对。

import (
	"fmt"
	"regexp"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// feishuCardActionApprove / Reject 回调 value 的 action 取值（发送与回调两侧共用，
// 字面量漂移会让按钮点了没反应）。
const (
	feishuCardActionApprove            = "approve"
	feishuCardActionReject             = "reject"
	feishuCardActionUnpublish          = "unpublish"
	feishuCardActionRepublish          = "republish"
	feishuCardActionDistributeExternal = "distribute_external"
	feishuCardActionUpdateLatest       = "update_latest"
	// 阻断级风险卡上的强制发布（2026-08-07 用户裁定：阻断只当警示不当锁）。
	feishuCardActionForceApprove = "force_approve"
)

const reviewCardHeaderTitle = "网站发布审核"

// publishJobReviewCardCover 审核卡上的封面图（publishJob 内嵌，JSON 平铺；在任务里排在进审核时刻之后，所以和
// publishJobReviewCard 分开两段）。
type publishJobReviewCardCover struct {
	// ReviewCoverImgKey 待审核卡上传封面时拿到的飞书 img_key。终态卡复用它，
	// 才能在审核通过后仍然展示封面——卡片回调必须同步返回新卡，不能在那里
	// 现走一次图片上传。旧任务没有这个值时终态卡自动退化为无封面单列。
	ReviewCoverImgKey string `json:"review_cover_img_key,omitempty"`
	// ReviewThumbImgKey 审核聚合卡的方形封面（公众号编辑选的 1:1 封面，没有时由横版封面
	// 居中裁出，thumbFeishuCoverJPEG）。由建聚合卡前的 prepareReviewThumbs 按需补传，
	// 失败时聚合卡退回 ReviewCoverImgKey（补成正方形的横版封面）。
	ReviewThumbImgKey string `json:"review_thumb_img_key,omitempty"`
}

// buildReviewBatchCard 把同一投递批次的文章收进一张卡：每篇一个浅灰块（版式见
// reviewBatchArticleBlock），篇与篇之间靠 8px 间距分开，最后是折叠的风险核查。
// 头部不放图标，标题与正文共用左边线（用户：「极其极其讨厌对不齐」）。
func reviewCardTagsWithForced(job publishJob, tags ...any) []any {
	if !job.ReviewForced {
		return tags
	}
	return append(tags, map[string]any{
		"tag": "text_tag", "text": feishucard.PlainText("强制发布"), "color": "red",
	})
}

// buildReviewPendingCard 待审核卡：蓝 header + 「待审核」黄 tag + grey-100 信息色块
// （封面/标题/标签/摘要/预览）+ 基础信息 + AI 优化说明段 + 审核按钮行。
// 预览键使用稳定的本站签名入口，每次点击现铸 FoodTalks 短期 token 后跳到官方预览页；
// 原文链接降为基础信息一行。
// coverImgKey 是封面图经飞书图片素材接口转存后的 img_key（卡片 img 元素只认
// img_key）；上传失败或无封面时传空串 → 卡片不带图，其余不变（卡片永不阻塞流水线）。
func buildReviewPendingCard(job publishJob, coverImgKey string) map[string]any {
	if reprintOpsLine.owns(job) {
		if coverImgKey != "" {
			job.ReviewCoverImgKey = coverImgKey
		}
		return buildReviewBatchCard([]publishJob{job})
	}
	approveValue := map[string]any{"action": feishuCardActionApprove, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}
	rejectValue := map[string]any{"action": feishuCardActionReject, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}
	approveButton := map[string]any{
		"tag":   "button",
		"text":  feishucard.PlainText("通过并发布"),
		"type":  "primary_filled",
		"size":  "medium",
		"width": "fill",
		"icon":  map[string]any{"tag": "standard_icon", "token": "done_outlined"},
		"confirm": map[string]any{
			"title": feishucard.PlainText("通过并发布？"),
			"text":  feishucard.PlainText("发布公开动作不可逆；如需纠正内容，可在配置的窗口内下线，之后也能重新发布。"),
		},
		"behaviors": []any{map[string]any{"type": "callback", "value": approveValue}},
	}
	rejectButton := map[string]any{
		"tag":   "button",
		"text":  feishucard.PlainText("驳回"),
		"type":  "danger",
		"size":  "medium",
		"width": "fill",
		"confirm": map[string]any{
			"title": feishucard.PlainText("驳回该文章？"),
			"text":  feishucard.PlainText("驳回后任务终止，文章保留在 FoodTalks 草稿态，不对外可见。"),
		},
		"behaviors": []any{map[string]any{"type": "callback", "value": rejectValue}},
	}
	buttons := feishucard.ButtonRow(approveButton, rejectButton)
	if !riskcheck.AllowsManualApprove(job.RiskLevel) {
		// 缺失/未知级别（检查没跑完）仍只呈现驳回；阻断级给「强制发布」显式出口
		//（2026-08-07 用户裁定），确认文案明说是在无视阻断结论。
		buttons = feishucard.ButtonRow(rejectButton)
		if job.RiskLevel == riskcheck.LevelBlock {
			forceValue := map[string]any{"action": feishuCardActionForceApprove, "job_id": job.ID, "review_version": publishReviewCardVersion(job)}
			forceButton := map[string]any{
				"tag":   "button",
				"text":  feishucard.PlainText("强制发布"),
				"type":  "danger",
				"size":  "medium",
				"width": "fill",
				"confirm": map[string]any{
					"title": feishucard.PlainText("无视风险阻断，强制发布？"),
					"text":  feishucard.PlainText("风险检查判定为阻断级。强制发布将忽略该结论，文章公开可见且不可逆，操作以你的名义留痕。"),
				},
				"behaviors": []any{map[string]any{"type": "callback", "value": forceValue}},
			}
			buttons = feishucard.ButtonRow(forceButton, rejectButton)
		}
	}
	elements := []any{reviewCardHeroBlock(job, coverImgKey), reviewCardInfoBlock(job, true)}
	if dup := reviewCardDuplicateBlock(job); dup != nil {
		elements = append(elements, dup)
	}
	if headline := reviewCardRiskHeadlineBlock(job); headline != nil {
		elements = append(elements, headline)
	}
	if details := reviewCardDetailsPanel(job); details != nil {
		elements = append(elements, details)
	}
	elements = append(elements, buttons)
	headerTemplate := "blue"
	headerTagColor := "yellow"
	headerTagText := reviewPendingStatusText(job)
	if job.RiskLevel == riskcheck.LevelBlock {
		headerTemplate = "red"
		headerTagColor = "red"
		headerTagText = "风险阻断"
	} else if !riskcheck.LevelKnown(job.RiskLevel) {
		headerTemplate = "orange"
		headerTagColor = "orange"
		headerTagText = "风险未完成"
	}
	return map[string]any{
		"schema": "2.0",
		"config": map[string]any{"update_multi": true, "width_mode": "default"},
		"header": map[string]any{
			"template": headerTemplate,
			"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
			"title":    feishucard.PlainText(reviewCardHeaderTitle),
			"subtitle": feishucard.PlainText(fmt.Sprintf("%s · 任务 #%d", reviewCardEnvironmentLabel(job), job.ID)),
			"text_tag_list": []any{map[string]any{
				"tag": "text_tag", "text": feishucard.PlainText(headerTagText), "color": headerTagColor,
			}},
		},
		"body": map[string]any{
			"direction":        "vertical",
			"padding":          "12px 12px 16px 12px",
			"vertical_spacing": "12px",
			"horizontal_align": "left",
			"vertical_align":   "top",
			"elements":         elements,
		},
	}
}

// buildReviewPublishingCard approve 已被 CAS 接受后立即返回的无按钮进度卡。FoodTalks
// PUT 在后台执行，回调不等待外部网络；失败/成功都可由任务详情与终态通知追踪。
func buildReviewPublishingCard(job publishJob) map[string]any {
	if reprintOpsLine.owns(job) {
		return buildReprintCard(job, job.reprintCardState())
	}
	elements := []any{reviewCardInfoBlock(job, false), map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   reviewCardAuditTrail(job, "已通过本文，后台正在发布"),
	}}
	return feishucard.Card(map[string]any{
		"template": "blue",
		"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
		"title":    feishucard.PlainText(reviewCardHeaderTitle),
		"subtitle": feishucard.PlainText("请求已受理，最终结果以随后终态卡为准"),
		"text_tag_list": reviewCardTagsWithForced(job, map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("发布中"), "color": "blue",
		}),
	}, map[string]any{
		"direction": "vertical", "padding": "12px 12px 12px 12px",
		"vertical_spacing": "8px", "elements": elements,
	})
}

// buildReviewLifecycleProgressCard 保留发布、下线、重新发布的“已受理”中间态，
// 但始终由同一张卡片更新到最终状态。
func buildReviewLifecycleProgressCard(job publishJob, action string) map[string]any {
	if reprintOpsLine.owns(job) {
		return buildReprintCard(job, job.reprintCardState())
	}
	label := "处理中"
	content := "后台正在处理这篇文章，最终结果会更新到同一张卡片。"
	switch action {
	case feishuCardActionUnpublish:
		label = "下线中"
		content = "已受理下线请求，正在等待 FoodTalks 返回最终结果。"
	case feishuCardActionRepublish:
		label = "重新发布中"
		content = "已受理重新发布请求，正在等待 FoodTalks 返回最终结果。"
	}
	elements := []any{reviewCardInfoBlock(job, false), map[string]any{
		"tag": "markdown", "text_size": "notation",
		"content": content + "\n\n" + reviewCardAuditTrail(job, content),
	}}
	elements = append(elements, reviewCardExternalDistributionElements(job, false)...)
	return feishucard.Card(map[string]any{
		"template": "blue",
		"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
		"title":    feishucard.PlainText(reviewCardHeaderTitle),
		"subtitle": feishucard.PlainText("请求已受理，最终结果以随后终态卡为准"),
		"text_tag_list": []any{map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText(label), "color": "blue",
		}},
	}, map[string]any{
		"direction": "vertical", "padding": "12px 12px 12px 12px",
		"vertical_spacing": "8px", "elements": elements,
	})
}

// buildReviewDoneCard 终态卡：按 job 当前终态渲染。approve → 绿「已发布」+ 查看文章；
// reject → 红「已驳回」。底部一行操作留痕（person capsule + 动作 + 时间，规范 §6.4）。
//
// 终态卡与待审核卡共用 reviewCardHeroBlock：审核前能看到的封面、标题、标签、摘要、
// 预览与原文链接，审核后必须一个不少。这张卡在群里会长期留存，是事后回看「发了什么」
// 的唯一入口；只留来源/作者/时间和任务号，等于把一篇文章压成一个查不动的编号。
// 封面用待审核时存下的 img_key（卡片回调要同步返回新卡，不能在这里现传图片）。
func buildReviewDoneCard(job publishJob) map[string]any {
	if reprintOpsLine.owns(job) || job.Stage == publishStageRejected && job.ReviewedBy == publishStaleCleanupActor {
		return buildReviewBatchCard([]publishJob{job})
	}
	published := job.Stage == publishStagePublished
	offline := job.Stage == publishStageOffline
	header := map[string]any{
		"title": feishucard.PlainText(reviewCardHeaderTitle),
	}
	var actionLabel string
	elements := []any{
		reviewCardHeroBlock(job, strings.TrimSpace(job.ReviewCoverImgKey)),
		reviewCardInfoBlock(job, false),
	}
	if published {
		header["template"] = "green"
		header["icon"] = map[string]any{"tag": "standard_icon", "token": "succeed_filled"}
		header["subtitle"] = feishucard.PlainText("文章已在 FoodTalks 公开可见 · " + publishUnpublishWindowLabel(job, time.Now().UTC()))
		header["text_tag_list"] = reviewCardTagsWithForced(job, map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("已发布"), "color": "green",
		})
		actionLabel = "通过并发布了本文"
		if job.ReviewedBy == publishAutoPublishActor {
			actionLabel = "自动发布了本文"
		}
		if job.ReviewForced {
			actionLabel = "强制发布了本文（当时风险结论为阻断级）"
		}
		if job.PublicationAction == publishPublicationActionRepublish {
			actionLabel = "重新发布了本文"
		}
		if job.PublicationAction == publishPublicationActionManualCMS {
			actionLabel = "确认本文已由人工在后台发布"
			elements = append(elements, map[string]any{
				"tag":       "markdown",
				"text_size": "notation",
				"content":   "**备注：** 这篇文章是人工手动后台发布",
				"margin":    "4px 0px 0px 0px",
			})
		}
		if job.ArticleURL != "" {
			elements = append(elements, feishucard.ButtonRow(map[string]any{
				"tag":   "button",
				"text":  feishucard.PlainText("查看文章"),
				"type":  "default",
				"size":  "medium",
				"width": "fill",
				"icon":  map[string]any{"tag": "standard_icon", "token": "preview_outlined"},
				"behaviors": []any{map[string]any{
					"type": "open_url", "default_url": job.ArticleURL,
					"pc_url": "", "ios_url": "", "android_url": "",
				}},
			}))
		}
		elements = append(elements, reviewCardExternalDistributionElements(job, true)...)
		if publishUnpublishAvailable(job, time.Now().UTC()) {
			unpublishValue := map[string]any{
				"action": feishuCardActionUnpublish, "job_id": job.ID,
				"lifecycle_version": publishLifecycleCardVersion(job),
			}
			elements = append(elements, feishucard.ButtonRow(map[string]any{
				"tag": "button", "text": feishucard.PlainText("下线文章"), "type": "danger",
				"size": "medium", "width": "fill",
				"confirm": map[string]any{
					"title": feishucard.PlainText("下线这篇文章？"),
					"text":  feishucard.PlainText("文章会暂时从 FoodTalks 前台下线，仍可在窗口内重新发布。"),
				},
				"behaviors": []any{map[string]any{"type": "callback", "value": unpublishValue}},
			}))
		}
	} else if offline {
		header["template"] = "orange"
		header["icon"] = map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"}
		header["subtitle"] = feishucard.PlainText("文章已下线，可重新发布")
		header["text_tag_list"] = []any{map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("已下线"), "color": "orange",
		}}
		actionLabel = "下线了本文"
		republishValue := map[string]any{
			"action": feishuCardActionRepublish, "job_id": job.ID,
			"lifecycle_version": publishLifecycleCardVersion(job),
		}
		elements = append(elements, feishucard.ButtonRow(map[string]any{
			"tag": "button", "text": feishucard.PlainText("重新发布"), "type": "primary_filled",
			"size": "medium", "width": "fill",
			"confirm": map[string]any{
				"title": feishucard.PlainText("重新发布这篇文章？"),
				"text":  feishucard.PlainText("将使用原审核通过的版本恢复为公开状态。"),
			},
			"behaviors": []any{map[string]any{"type": "callback", "value": republishValue}},
		}))
		// 外部平台与 FoodTalks 生命周期彼此独立。若下线前已经发起分发，仍需在
		// 同一张卡上保留其最终结果；但不再提供新的分发入口。
		elements = append(elements, reviewCardExternalDistributionElements(job, false)...)
	} else {
		header["template"] = "red"
		header["subtitle"] = feishucard.PlainText("任务终止，文章保留在 FoodTalks 草稿态")
		header["text_tag_list"] = []any{map[string]any{
			"tag": "text_tag", "text": feishucard.PlainText("已驳回"), "color": "red",
		}}
		actionLabel = "驳回了本文"
	}
	elements = append(elements, map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   reviewCardAuditTrail(job, actionLabel),
		"margin":    "4px 0px 0px 0px",
	})
	return feishucard.Card(header, map[string]any{
		"direction":        "vertical",
		"padding":          "12px 12px 12px 12px",
		"vertical_spacing": "8px",
		"horizontal_align": "left",
		"vertical_align":   "top",
		"elements":         elements,
	})
}

var (
	externalReasonSizeRe = regexp.MustCompile(`(\d+)\s*[x×*]\s*(\d+)`)
)

// externalLaneFailureReason 失败原因的人话。经分发服务的落盘时就写成了人话（publish_external_robot.go），
// 原样用。云梭（2026-10-24 下线）旧 lane 的回执说的是旧通道为什么没发出去（登录失效、超时），重新存草稿
// 走的是分发服务，这些话只会误导，不写；只留重存时照样要改的封面尺寸。
func externalLaneFailureReason(lane publishExternalLane) string {
	raw := strings.TrimSpace(plaintext.FirstNonEmpty(lane.Remark, lane.Error))
	if lane.Driver == externalDriverRobot {
		return raw
	}
	if strings.Contains(raw, "封面图尺寸过小") {
		sizes := externalReasonSizeRe.FindAllStringSubmatch(raw, -1)
		reason := "封面图太小"
		if len(sizes) >= 2 {
			reason += fmt.Sprintf("（%s×%s，要求至少 %s×%s）", sizes[0][1], sizes[0][2], sizes[1][1], sizes[1][2])
		} else if len(sizes) == 1 {
			reason += fmt.Sprintf("（%s×%s）", sizes[0][1], sizes[0][2])
		}
		return reason
	}
	return ""
}

// buildReviewIssueCard 是发布窗口的异常终态：仍更新原审核卡，不另起一张通知卡。
// uncertain=true 表示外部 PUT 的结果无法确认，不能误报为失败，也不能自动重试。
func buildReviewIssueCard(job publishJob, uncertain bool) map[string]any {
	if reprintOpsLine.owns(job) {
		return buildReprintCard(job, job.reprintCardState())
	}
	header := map[string]any{
		"title":    feishucard.PlainText(reviewCardHeaderTitle),
		"icon":     map[string]any{"tag": "standard_icon", "token": "readinfo_outlined"},
		"template": "red",
	}
	status := "发布失败"
	subtitle := "公开请求未完成，文章仍保留在 FoodTalks 草稿态"
	actionLabel := "发布失败"
	color := "red"
	if job.PublicationAction == publishPublicationActionUnpublish {
		status = "下线失败"
		subtitle = "下线请求未完成，文章仍保持公开状态"
		actionLabel = "下线失败"
	} else if job.PublicationAction == publishPublicationActionRepublish {
		status = "重新发布失败"
		subtitle = "重新发布请求未完成，文章仍保持下线状态"
		actionLabel = "重新发布失败"
	}
	if uncertain {
		header["template"] = "orange"
		status = "待人工核对"
		subtitle = "操作结果暂时无法确认，请先核对网站状态"
		actionLabel = "操作结果待核对"
		color = "orange"
	}
	header["subtitle"] = feishucard.PlainText(subtitle)
	header["text_tag_list"] = []any{map[string]any{
		"tag": "text_tag", "text": feishucard.PlainText(status), "color": color,
	}}
	// 异常卡同样长期留在群里，且往往需要有人接手排查——不能只留一个任务号，
	// 让人无从判断是哪篇文章出的问题（与终态卡同口径）。
	elements := []any{
		reviewCardHeroBlock(job, strings.TrimSpace(job.ReviewCoverImgKey)),
		reviewCardInfoBlock(job, false),
		map[string]any{
			"tag":       "markdown",
			"text_size": "notation",
			"content":   "<font color='grey'>处理说明</font>\n" + feishucard.SafeOrDash(job.Error, 600),
		}}
	elements = append(elements, reviewCardExternalDistributionElements(job, false)...)
	elements = append(elements, map[string]any{
		"tag":       "markdown",
		"text_size": "notation",
		"content":   reviewCardAuditTrail(job, actionLabel),
		"margin":    "4px 0px 0px 0px",
	})
	return feishucard.Card(header, map[string]any{
		"direction":        "vertical",
		"padding":          "12px 12px 12px 12px",
		"vertical_spacing": "8px",
		"horizontal_align": "left",
		"vertical_align":   "top",
		"elements":         elements,
	})
}

// reviewCardHeroBlock 把封面、标题、标签、摘要和预览键收进同一个横向媒体容器：
// 封面素材已在上传前生成方形画布，在紧凑左栏内等比显示；文案列占据剩余宽度，
// 原图不被裁切且竖图不再主导整卡高度。无封面时自动退化为单列，不留空白占位。
