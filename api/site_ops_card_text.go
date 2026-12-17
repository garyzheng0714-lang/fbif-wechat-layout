package main

import (
	"fmt"
	"regexp"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
)

var (
	opsPendingLink   = regexp.MustCompile(`^待发(快讯|资讯|投稿)任务 #[0-9]+$`)
	opsPublishedLink = regexp.MustCompile(`^https?://[^/?#\s]+/(news|flash)/[0-9]+$`)
)

// 转载有结构化的 CrossDuplicate。快讯持久化的是 siteMatch.reason()，
// 仅在出卡时识别完整的查重记录，不搜索、替换稿件或人工输入中的数字。
func opsStoredMatch(reason string) (siteMatch, bool) {
	raw, ok := strings.CutPrefix(reason, "FoodTalks 已有")
	if !ok {
		return siteMatch{}, false
	}
	label, link, ok := strings.Cut(raw, "的稿件，")
	if !ok || (!opsPendingLink.MatchString(link) && !opsPublishedLink.MatchString(link)) {
		return siteMatch{}, false
	}
	for _, kind := range []siteMatchKind{siteMatchSameSource, siteMatchSameBody, siteMatchSameTitle, siteMatchSameEvent, siteMatchSuspect, siteMatchSupplement} {
		if kind.label() == label {
			return siteMatch{Kind: kind, Link: link}, true
		}
	}
	return siteMatch{}, false
}

func opsDuplicateText(match siteMatch, review bool) string {
	other := "一篇已发布的稿件"
	switch {
	case strings.HasPrefix(match.Link, "待发资讯"):
		other = "一篇待发资讯"
	case strings.HasPrefix(match.Link, "待发快讯"):
		other = "一条待发快讯"
	case strings.HasPrefix(match.Link, "待发投稿"):
		other = "一篇待发投稿"
	case strings.HasPrefix(match.Link, "待发"):
		other = "一篇待发稿件"
	default:
		if m := opsPublishedLink.FindStringSubmatch(match.Link); m != nil {
			other = "一篇已发布的资讯"
			if m[1] == "flash" {
				other = "一条已发布的快讯"
			}
		}
	}
	label := match.Kind.label()
	end := "。"
	if review {
		end = "，请核实后再决定。"
	}
	switch match.Kind {
	case siteMatchSameEvent:
		return "还有" + other + "报道了" + label + end
	case siteMatchSuspect:
		return "这篇稿件与" + other + label + "。"
	case siteMatchSupplement:
		return "还有" + other + "，系统判断为" + label + "。"
	default:
		return "还有" + other + "用了" + label + end
	}
}

func opsDuplicateNote(match siteMatch) map[string]any {
	message := opsText(opsDuplicateText(match, true))
	if url := feishucard.SafeURL(match.Link); url != "" {
		message += "　[查看原稿](" + url + ")"
	}
	return opsMarkdown(message)
}

func opsHoldNote(reason string) map[string]any {
	if match, ok := opsStoredMatch(reason); ok {
		return opsDuplicateNote(match)
	}
	return opsNote("等人看：" + reason)
}

var opsSameEventReason = regexp.MustCompile(`^同一件事已经有快讯任务 #[0-9]+$`)

func opsDecisionReason(reason string) string {
	if opsSameEventReason.MatchString(reason) {
		return "同一件事已经有一条快讯在处理。"
	}
	if match, ok := opsStoredMatch(reason); ok {
		return opsDuplicateText(match, false)
	}
	return reason
}

// 只匹配本站读回、查重和存储代码生成的完整错误格式。官网的拒绝原因原样展示。
var (
	opsMissingTask     = regexp.MustCompile(`^(快讯|发布|投稿)任务 #[0-9]+ 不存在$`)
	opsReadMismatch    = regexp.MustCompile(`^(快讯|资讯) [0-9]+ 读回编号不符$`)
	opsDetailTooLarge  = regexp.MustCompile(`^FoodTalks (快讯|资讯) [0-9]+ 的详情响应超过 [0-9]+ MiB：`)
	opsSiteUnavailable = regexp.MustCompile(`^FoodTalks 接口不可达（(?:GET /news/admin/(?:short/)?news/[0-9]+|PUT /news/admin/short/news/banned)）: `)
	flashNotPublic     = regexp.MustCompile(`^FoodTalks 快讯 [0-9]+ 读回不是公开状态（发布 -?[0-9]+、下架 -?[0-9]+）$`)
)

func opsReadError(message string) string {
	prefix, cause := "", message
	for _, intro := range []string{"更新前读取 FoodTalks 现稿失败，未覆盖: ", "FoodTalks 查重没完成：", "持久化网站覆盖意图失败: "} {
		if raw, ok := strings.CutPrefix(message, intro); ok {
			prefix, cause = strings.TrimRight(intro, ": ：")+"：", raw
			break
		}
	}
	if m := opsMissingTask.FindStringSubmatch(cause); m != nil {
		return prefix + "找不到这条" + m[1] + "任务。"
	}
	if m := opsReadMismatch.FindStringSubmatch(cause); m != nil {
		return prefix + "官网返回的" + m[1] + "与待核对的稿件不符。"
	}
	if m := opsDetailTooLarge.FindStringSubmatch(cause); m != nil {
		return prefix + "官网返回的" + m[1] + "内容太大，没能核对。"
	}
	if opsSiteUnavailable.MatchString(cause) {
		return prefix + "无法连接官网。"
	}
	return message
}

// 只识别共用兜底的完整原句，保留模型写的其他结论。
func opsRiskHeadline(headline string) string {
	if headline == "判定为阻断级，0 条提示需人工处理后再决定。" {
		return "判定为阻断级，需人工处理后再决定。"
	}
	return headline
}

// 官网明确未公开时，失败卡和重新核对期间都不给前台链接。
func (j flashJob) mayBePublicAfterFailure() bool {
	return (j.failedAfterCreation() || j.recheckingPublication()) && !flashNotPublic.MatchString(j.Error)
}

// restart 保留失败步骤和官网编号。核对期间流水线仍在 publishing，但不会再建稿。
func (j flashJob) recheckingPublication() bool {
	return j.Stage == flashStagePublishing && j.FailedStage == flashStagePublishing && j.FlashID > 0
}

func flashCardError(message string) string {
	if message == "快讯读回编号不符" {
		return "官网返回的快讯与待核对的稿件不符。"
	}
	return opsReadError(message)
}

func flashConfirmationText(j flashJob, retryable bool) string {
	if flashNotPublic.MatchString(j.Error) {
		const note = "稿子已经传到官网，但还没公开。请联系管理员处理"
		if retryable {
			return note + "，处理好后点下面重新核对。"
		}
		return note + "。"
	}
	text := "稿子可能已经在官网上，还没确认到。"
	cause := strings.TrimPrefix(j.Error, fmt.Sprintf("建好了 %d，读回没成：", j.FlashID))
	switch {
	case opsDetailTooLarge.MatchString(cause):
		text += "官网返回的快讯内容太大。"
	case cause == "读回超时":
		text += "连接官网超时。"
	case cause != "":
		reason := flashCardError(cause)
		// 原因是可选补充。遇到未识别的内部说法，保留整句状态，不拼接残句。
		if !strings.Contains(reason, "读回") && !strings.Contains(reason, "已创建") {
			text += strings.TrimSuffix(reason, "。") + "。"
		}
	}
	if !retryable {
		text += "请联系管理员处理。"
	}
	return text
}
