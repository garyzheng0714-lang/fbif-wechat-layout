package main

// risk_assess.go — 风险检查调模型的那一处：提示词是 editorial/risk_prompt.md，模型走 Pro 档（ai_models.go）。
// 文章、快讯、投稿和网页校对都经这里；怎么拼输入、怎么解析、口径在 internal/riskcheck。

import (
	"context"
	_ "embed"
	"log"
	"time"

	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

//go:embed editorial/risk_prompt.md
var publishRiskPromptTemplate string

// publishRiskSystemPrompt 风险检查的 system prompt。与 enrich 侧同样的组织方式：
// prompt 是可评审、可 diff 的数据资产（api/editorial/risk_prompt.md），不是代码里的
// 长字符串——它会随编辑部口径持续迭代，埋在 Go 里没人愿意读也看不清改了什么。
func publishRiskSystemPrompt() string {
	return publishRiskPromptTemplate
}

// aiAssessRiskText 对一份标题和纯文字正文做风险检查；who 只用来在日志里说是哪篇。
func aiAssessRiskText(ctx context.Context, title, bodyText, who string) (riskcheck.Assessment, error) {
	return aiAssessRiskForTier(ctx, aiTierRisk, title, bodyText, who)
}

func aiAssessRiskForTier(ctx context.Context, tier aiTier, title, bodyText, who string) (riskcheck.Assessment, error) {
	if _, _, err := aiCredential(ctx); err != nil {
		return riskcheck.Assessment{}, err
	}
	text, err := aiResponsesCall(ctx, aiModel(tier), publishRiskSystemPrompt(),
		[]map[string]any{{"type": "input_text", "text": riskcheck.UserInput(title, bodyText, time.Now())}})
	if err != nil {
		return riskcheck.Assessment{}, err
	}
	result, err := riskcheck.ParseAssessment(text)
	if err != nil {
		result.Raw = plaintext.TruncateRunes(text, 2000)
		return result, err
	}
	// 两道服务端约束，都不能只靠 prompt 自觉：编造的证据降级、合规族收敛成一条。
	// 标题和正文一起送给了模型（UserInput），溯源比对同样包含标题，避免标题里的真错被误降级。
	var downgraded int
	result.Items, downgraded = riskcheck.GroundEvidence(result.Items, title+"\n"+bodyText)
	if downgraded > 0 {
		log.Printf("publish: WARN %s 风险条目 %d 条的 evidence 不在正文中，已降级为待核", who, downgraded)
	}
	result.Items = riskcheck.MergeComplianceItems(result.Items)
	return result, nil
}
