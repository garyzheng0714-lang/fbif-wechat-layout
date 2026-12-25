package groupintake

import (
	"fmt"
	"strings"
	"time"
)

type ReprintProgressState struct {
	Stage            string
	Title            string
	Summary          string
	SourceName       string
	CoverImgKey      string
	SourceURL        string
	CreatedAt        string
	EarlyPolicyState string
	EarlyPolicyNote  string
	TagCount         int
	RiskLevel        string
	Forced           bool
}

type FlashProgressState struct {
	Stage      string
	Title      string
	SourceName string
	SourceURL  string
	CreatedAt  string
	RiskLevel  string
	Forced     bool
}

func elapsedLabel(createdAt string, now time.Time) string {
	at, err := time.Parse(time.RFC3339, strings.TrimSpace(createdAt))
	if err != nil {
		return ""
	}
	sec := int(now.Sub(at).Seconds())
	if sec < 1 {
		return "刚刚开始"
	}
	return fmt.Sprintf("已推进 %d 秒", sec)
}

func ReprintProgressCard(s ReprintProgressState, now time.Time, icons map[string]string) map[string]any {
	source := strings.TrimSpace(s.SourceName)
	step1State, step1Note := StepRunning, source
	step2State, step2Note := StepPending, ""
	step3State, step3Note := StepPending, ""
	step4State, step4Note := StepPending, ""
	step5State, step5Note := StepPending, ""
	stepIdx, activeDesc := 1, "正在抓取原文与排版"

	applyPolicy := func() {
		switch s.EarlyPolicyState {
		case "done":
			step2State, step2Note = StepDone, s.EarlyPolicyNote
		case "blocked":
			step2State, step2Note = StepBlocked, s.EarlyPolicyNote
		case "warn":
			step2State, step2Note = StepWarn, s.EarlyPolicyNote
		default:
			step2State, step2Note = StepDone, "已预检"
		}
	}
	tagNote := func() string {
		if s.TagCount > 0 {
			return fmt.Sprintf("标签 %d 个", s.TagCount)
		}
		return ""
	}

	switch s.Stage {
	case "created", "fetching", "rendering", "mirroring":
		if s.Stage == "mirroring" {
			step1Note, activeDesc = "图片处理中", "正在转存文章图片"
		} else if s.Stage == "rendering" {
			step1Note, activeDesc = "排版中", "正在整理正文版式"
		} else {
			step1Note = "抓取中"
		}
		if s.EarlyPolicyState != "" {
			applyPolicy()
		}
	case "enriching":
		step1State = StepDone
		if s.EarlyPolicyState != "" {
			applyPolicy()
		} else {
			step2State, step2Note = StepRunning, "核对中"
		}
		step3State, step3Note = StepRunning, "生成中"
		stepIdx, activeDesc = 3, "正在 AI 预填摘要与标签"
	case "assessing", "assessing_review":
		step1State = StepDone
		applyPolicy()
		step3State, step3Note = StepDone, tagNote()
		step4State, step4Note = StepRunning, "检查中"
		stepIdx, activeDesc = 4, "正在风险与错字校对"
	case "staging":
		step1State = StepDone
		applyPolicy()
		step3State, step3Note = StepDone, tagNote()
		step4State = StepDone
		switch s.RiskLevel {
		case "block":
			step4State, step4Note = StepBlocked, "发现高风险"
		case "pass":
			step4Note = "无阻断项"
		default:
			step4State, step4Note = StepWarn, "有核查提示"
		}
		step5State, step5Note = StepRunning, "查重与定稿中"
		stepIdx, activeDesc = 5, "正在查重并准备发布"
	case "publicizing", "publicizing_updating":
		step1State = StepDone
		applyPolicy()
		step3State, step3Note = StepDone, tagNote()
		step4State = StepDone
		if s.Forced {
			step4State, step4Note = StepWarn, "已确认强制发布"
		} else if s.RiskLevel == "pass" {
			step4Note = "无阻断项"
		}
		step5State, step5Note = StepRunning, "发布中"
		stepIdx, activeDesc = 5, "正在发布到 FoodTalks"
		if s.Forced {
			activeDesc = "正在强制发布到 FoodTalks"
		}
	}

	return ProgressCard(ProgressInput{
		KindLabel:   "转载",
		Title:       s.Title,
		Summary:     s.Summary,
		SourceName:  source,
		CoverImgKey: s.CoverImgKey,
		SourceURL:   s.SourceURL,
		StepIndex:   stepIdx,
		ActiveDesc:  activeDesc,
		ElapsedText: elapsedLabel(s.CreatedAt, now),
		Steps: []Step{
			{State: step1State, Label: "抓取原文与排版", Note: step1Note},
			{State: step2State, Label: "核对转载权限", Note: step2Note},
			{State: step3State, Label: "AI 预填摘要与标签", Note: step3Note},
			{State: step4State, Label: "风险与错字校对", Note: step4Note},
			{State: step5State, Label: "查重并发布 FoodTalks", Note: step5Note},
		},
	}, icons)
}

func FlashProgressCard(s FlashProgressState, now time.Time, icons map[string]string) map[string]any {
	source := strings.TrimSpace(s.SourceName)
	step1State, step1Note := StepDone, source
	step2State, step2Note := StepPending, ""
	step3State, step3Note := StepPending, ""
	step4State, step4Note := StepPending, ""
	stepIdx, activeDesc := 2, "正在 AI 改写快讯"

	switch s.Stage {
	case "queued", "writing":
		step2State, step2Note = StepRunning, "撰写中"
		stepIdx, activeDesc = 2, "正在 AI 改写快讯"
	case "checking":
		step2State, step2Note = StepDone, "已完成"
		step3State, step3Note = StepRunning, "核查中"
		stepIdx, activeDesc = 3, "正在核对原文与风险"
	case "publishing":
		step2State, step2Note = StepDone, "已完成"
		step3State = StepDone
		if s.Forced {
			step3State, step3Note = StepWarn, "已确认强制发布"
		} else {
			step3Note = "检查通过"
		}
		step4State, step4Note = StepRunning, "发布中"
		stepIdx, activeDesc = 4, "正在发布到 FoodTalks"
		if s.Forced {
			activeDesc = "正在强制发布到 FoodTalks"
		}
	default:
		step1State, step1Note = StepRunning, "读取中"
		stepIdx, activeDesc = 1, "正在收录公众号原文"
	}

	return ProgressCard(ProgressInput{
		KindLabel:   "快讯",
		Title:       s.Title,
		SourceName:  source,
		SourceURL:   s.SourceURL,
		StepIndex:   stepIdx,
		ActiveDesc:  activeDesc,
		ElapsedText: elapsedLabel(s.CreatedAt, now),
		Steps: []Step{
			{State: step1State, Label: "收录原文事实", Note: step1Note},
			{State: step2State, Label: "AI 改写快讯", Note: step2Note},
			{State: step3State, Label: "原文核对与风险检查", Note: step3Note},
			{State: step4State, Label: "查重并发布 FoodTalks", Note: step4Note},
		},
	}, icons)
}
