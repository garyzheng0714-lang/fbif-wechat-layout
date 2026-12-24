package main

// publish_proofread.go — 确定错误的校对提醒。
//
// 2026-10-13 用户裁定：「像是早上的这个错误，其实是非常好的校对……他就是属于那种置信度几乎100%的
// 错误，比如还有什么错别字之类的……我觉得是有必要在卡片的话题下，@对应的人来查看的。但是不耽误同步。
// 但是需要提醒确认。注意，模棱两可的，这些可以不提醒」；同日「你可以先@郑梽煌」。
//
// 做法：风险检查（internal/riskcheck）里标了 confirmed 的条目是候选——生产实测里它们大多是真错，但也混着
// 「建议补年份」「建议改绝对日期」这类建议，直接拿来 @ 人不够准。所以审核卡发出后，再用 Pro 档逐条
// 复核一次（editorial/proofread_prompt.md），只留下能写出「把 X 改成 Y」、确定无疑的错误；服务端再校验
// X 逐字在正文里、Y 与 X 不同、不是只改标点。有这样的错误，就在审核卡的话题里回复一条富文本、
// 真 @ 管理后台「发布链路 → 校对负责人」。
//
// 不挡任何东西：不改正文、不改风险结论与审核卡、不影响审核/发布/外发。同一组错误只提醒一次；
// 重跑风险检查后错误变了才再提醒。发到哪、怎么回复、outbox 与外发待修改提醒共用（review_card_thread.go）。

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 一篇最多提醒几处：确定的错误本来就少，超过说明复核在凑数。
const publishProofreadMaxFindings = 10

// publishProofreadFinding 一处确定的错误：正文里的 Wrong 应改为 Correct；Evidence 是所在原句。
type publishProofreadFinding struct {
	Wrong    string `json:"wrong"`
	Correct  string `json:"correct"`
	Evidence string `json:"evidence"`
}

// publishProofreadReminder 一篇文章的校对提醒（按审核群各一条回复）。
type publishProofreadReminder struct {
	// Want 要复核的那份风险结论（正文版本 + 候选条目的指纹）；Checked 已经复核过的那份。
	Want     string                    `json:"want,omitempty"`
	Checked  string                    `json:"checked,omitempty"`
	Findings []publishProofreadFinding `json:"findings,omitempty"`
	// Sent 已经提醒过的那组错误（同样的错不再 @ 第二次）；MessageIDs 是 Round 这组错误在各审核群的回复。
	Sent       string            `json:"sent,omitempty"`
	Round      string            `json:"round,omitempty"`
	MessageIDs map[string]string `json:"message_ids,omitempty"`
	State      string            `json:"state,omitempty"` // outbox，见 review_card_thread.go
	Attempts   int               `json:"attempts,omitempty"`
	Error      string            `json:"error,omitempty"`
	SentAt     string            `json:"sent_at,omitempty"`
	Skipped    string            `json:"skipped,omitempty"` // 没发的原因（如没设校对负责人）
}

func (r *publishProofreadReminder) outbox() cardThreadOutbox {
	return cardThreadOutbox{state: &r.State, attempts: &r.Attempts, err: &r.Error}
}

//go:embed editorial/proofread_prompt.md
var publishProofreadPrompt string

// publishProofreadCandidate 风险检查里可能是确定错误的条目：模型标了 confirmed（且 evidence
// 逐字在正文里，riskcheck.GroundEvidence 已降级编造的），类别是事实、名称、数字或成稿事故。
// 合规族与 system 不是校对问题。
func publishProofreadCandidate(item riskcheck.Item) bool {
	if item.Certainty != riskcheck.CertaintyConfirmed || riskcheck.ComplianceFamily(item.Category) {
		return false
	}
	switch item.Category {
	case riskcheck.CategoryFactual, riskcheck.CategoryNaming, riskcheck.CategoryNumber, riskcheck.CategoryIntegrity:
		return strings.TrimSpace(item.Evidence) != ""
	}
	return false
}

func publishProofreadCandidates(items []riskcheck.Item) []riskcheck.Item {
	var out []riskcheck.Item
	for _, item := range items {
		if publishProofreadCandidate(item) {
			out = append(out, item)
		}
	}
	return out
}

// allProofreadCandidates 合并初检挑出的确定候选与机械叠字预扫候选（仅送复核，不污染风险结论）。
// 返回合并后的切片与其中来自初检的条数（前 riskCount 条与 riskcheck 候选一一对应）。
func allProofreadCandidates(title, bodyText string, items []riskcheck.Item) ([]riskcheck.Item, int) {
	riskCandidates := publishProofreadCandidates(items)
	mechCandidates := riskcheck.MechanicalCandidates(title, bodyText, riskCandidates)
	return append(riskCandidates, mechCandidates...), len(riskCandidates)
}

// publishProofreadWant 这份风险结论与机械预扫候选的指纹；没有候选时为空（不用复核）。
func publishProofreadWant(job publishJob) string {
	candidates, _ := allProofreadCandidates(job.Title, riskcheck.BodyText(job.ContentHTML), job.RiskItems)
	if len(candidates) == 0 {
		return ""
	}
	material, _ := json.Marshal(struct {
		Version int64            `json:"v"`
		Items   []riskcheck.Item `json:"items"`
	}{job.ContentVersion, candidates})
	digest := sha256.Sum256(material)
	return fmt.Sprintf("%x", digest[:8])
}

func publishProofreadSignature(findings []publishProofreadFinding) string {
	if len(findings) == 0 {
		return ""
	}
	parts := make([]string, 0, len(findings))
	for _, finding := range findings {
		parts = append(parts, finding.Wrong+"→"+finding.Correct+"\x00"+riskcheck.EvidenceNormalize(finding.Evidence))
	}
	material, _ := json.Marshal(parts)
	digest := sha256.Sum256(material)
	return fmt.Sprintf("%x", digest[:8])
}

// publishProofreadLegacySignature 旧版（仅按 wrong→correct）提醒指纹，用于把存量任务的 Sent 一次性换算成新版指纹，
// 避免升级后已提醒过的错误被重复发一遍。
func publishProofreadLegacySignature(findings []publishProofreadFinding) string {
	if len(findings) == 0 {
		return ""
	}
	parts := make([]string, 0, len(findings))
	for _, finding := range findings {
		parts = append(parts, finding.Wrong+"→"+finding.Correct)
	}
	material, _ := json.Marshal(parts)
	digest := sha256.Sum256(material)
	return fmt.Sprintf("%x", digest[:8])
}

// notePublishProofread 在写入风险结论的同一次写入里调用：结论变了就排一次复核。返回要不要调度。
func notePublishProofread(job *publishJob) bool {
	if reprintOpsLine.owns(*job) {
		job.ProofreadReminder = publishProofreadReminder{}
		return false
	}
	want := publishProofreadWant(*job)
	r := &job.ProofreadReminder
	if want == r.Want {
		return false
	}
	r.Want = want
	r.Attempts, r.Error = 0, ""
	if want == "" {
		// 新结论里没有候选：不用复核，也不再提醒（已发的回复留在话题里）。
		r.State, r.Checked, r.Findings = "", "", nil
		return false
	}
	r.State = cardThreadPending
	return true
}

// publishProofreadDropped 不再提醒的文章：驳回、放弃、重复稿。失败的稿可能重试后再发卡，先挂着。
func publishProofreadDropped(job publishJob) bool {
	switch job.Stage {
	case publishStageRejected, publishStageAbandoned, publishStageSupersededDuplicate:
		return true
	}
	return false
}

// publishProofreadAwaitingCard 提醒挂着、但审核卡还没发出：在等卡片，不算积压的通知（卡片自己的
// outbox 另有计数）。
func publishProofreadAwaitingCard(job publishJob) bool {
	return job.ProofreadReminder.State == cardThreadPending &&
		len(job.ReviewCardMsgIDs) == 0 && strings.TrimSpace(job.ReviewCardMsgID) == ""
}

func (p *publishPipeline) scheduleProofreadReminder(jobID int64) {
	p.spawnExternalWork(func() { p.dispatchProofreadReminder(jobID) })
}

func (p *publishPipeline) dispatchProofreadReminder(jobID int64) {
	if next := p.dispatchProofreadReminderLocked(jobID); next != nil {
		next()
	}
}

func (p *publishPipeline) dispatchProofreadReminderLocked(jobID int64) func() {
	if publishWorkersPaused() {
		return nil
	}
	p.proofreadReminderMu.Lock()
	defer p.proofreadReminderMu.Unlock()
	job, err := p.store.ByID(jobID)
	if err != nil || job.ProofreadReminder.State != cardThreadPending {
		return nil
	}
	if publishProofreadDropped(job) {
		_, _, _ = p.store.UpdateIf(jobID, func(current publishJob) bool {
			return current.ProofreadReminder.State == cardThreadPending
		}, func(current *publishJob) {
			current.ProofreadReminder.State = ""
			current.ProofreadReminder.Skipped = "文章没有发布，不再提醒"
		})
		return nil
	}
	settings, err := p.cardThreadTargets(job)
	if err != nil || !p.proofreadCardSent(job, settings) {
		// 审核卡还没发出：等卡片发出后（dispatchPublishNotification）再来。
		return nil
	}
	want := job.ProofreadReminder.Want
	claimed, swapped, err := p.store.UpdateIf(jobID, func(current publishJob) bool {
		return current.ProofreadReminder.State == cardThreadPending && current.ProofreadReminder.Want == want
	}, func(current *publishJob) {
		current.ProofreadReminder.outbox().claim()
	})
	if err != nil || !swapped {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	round, opened, skipped, sendErr := p.runProofreadReminder(ctx, claimed)

	failed, restored, persistErr := p.store.UpdateIf(jobID, func(publishJob) bool { return true }, func(current *publishJob) {
		r := &current.ProofreadReminder
		if len(opened) > 0 {
			if r.Round != round {
				r.Round, r.MessageIDs = round, nil
			}
			if r.MessageIDs == nil {
				r.MessageIDs = map[string]string{}
			}
			for chatID, messageID := range opened {
				r.MessageIDs[chatID] = messageID
			}
			r.SentAt = pipelineNow(p).Format(time.RFC3339)
		}
		if r.Want != want || r.State != cardThreadSending {
			// 发送期间风险结论又变了：保持 pending，交给已安排的下一次。
			return
		}
		r.outbox().settle(sendErr)
		if sendErr == nil {
			r.Skipped = skipped
			if skipped == "" && round != "" {
				r.Sent = round
			}
		}
	})
	if persistErr != nil {
		log.Printf("publish: ack proofread reminder for job %d failed: %v", jobID, persistErr)
		return nil
	}
	if !restored {
		return nil
	}
	if sendErr != nil {
		log.Printf("publish: proofread reminder for job %d failed: %v", jobID, sendErr)
	}
	r := failed.ProofreadReminder
	return p.cardThreadNext(r.State, r.Attempts, r.Want != want, func() { p.scheduleProofreadReminder(jobID) })
}

// proofreadCardSent 这篇的审核卡至少在一个审核群里发出去了（提醒要回复在卡片话题下）。
func (p *publishPipeline) proofreadCardSent(job publishJob, settings publishDeliverySettings) bool {
	for _, chatID := range settings.ChatIDs {
		if p.reviewCardMessageIDForChat(job, strings.TrimSpace(chatID)) != "" {
			return true
		}
	}
	return false
}

// runProofreadReminder 没复核过就先复核（结果写回任务），再把确定的错误发到各审核群的卡片话题里。
// 返回这组错误的指纹（一轮）、本次发出的回复（审核群 → message_id）与没发的原因。
func (p *publishPipeline) runProofreadReminder(ctx context.Context, claimed publishJob) (string, map[string]string, string, error) {
	if reprintOpsLine.owns(claimed) {
		return "", nil, "自动转载只在原卡展示校对结果", nil
	}
	r := &claimed.ProofreadReminder
	origSent, origRound := r.Sent, r.Round
	sentSig, roundSig := origSent, origRound
	if len(r.Findings) > 0 {
		if legacy := publishProofreadLegacySignature(r.Findings); legacy != "" {
			modern := publishProofreadSignature(r.Findings)
			if origSent == legacy {
				sentSig = modern
			}
			if origRound == legacy {
				roundSig = modern
			}
		}
	}
	legacyUpgraded := sentSig != origSent || roundSig != origRound
	if r.Checked != r.Want {
		findings, err := p.verifyProofread(ctx, claimed)
		if err != nil {
			return "", nil, "", err
		}
		want := r.Want
		if _, swapped, err := p.store.UpdateIf(claimed.ID, func(current publishJob) bool {
			return current.ProofreadReminder.Want == want
		}, func(current *publishJob) {
			if legacyUpgraded {
				if current.ProofreadReminder.Sent == origSent {
					current.ProofreadReminder.Sent = sentSig
				}
				if current.ProofreadReminder.Round == origRound {
					current.ProofreadReminder.Round = roundSig
				}
			}
			current.ProofreadReminder.Checked = want
			current.ProofreadReminder.Findings = findings
		}); err != nil {
			return "", nil, "", err
		} else if !swapped {
			return "", nil, "", nil // 复核期间结论变了，交给下一次
		}
		r.Checked, r.Findings = want, findings
		if legacyUpgraded {
			r.Sent, r.Round = sentSig, roundSig
		}
	} else if legacyUpgraded {
		if _, _, err := p.store.UpdateIf(claimed.ID, func(current publishJob) bool {
			return current.ProofreadReminder.Sent == origSent && current.ProofreadReminder.Round == origRound
		}, func(current *publishJob) {
			current.ProofreadReminder.Sent = sentSig
			current.ProofreadReminder.Round = roundSig
		}); err != nil {
			return "", nil, "", err
		}
		r.Sent, r.Round = sentSig, roundSig
	}
	round := publishProofreadSignature(r.Findings)
	if round == "" || round == sentSig {
		return "", nil, "", nil
	}
	settings, err := p.cardThreadTargets(claimed)
	if err != nil {
		return round, nil, "", err
	}
	owners, missing, err := p.bylineRecipients(ctx, claimed, settings, p.publishProofreadOwners(settings.AppProfileID))
	if err != nil {
		return round, nil, "", err
	}
	if len(owners) == 0 {
		return round, nil, "没有设置校对负责人，未发提醒", nil
	}
	post := buildProofreadReminder(claimed, owners, missing)
	opened := map[string]string{}
	var failures []string
	for _, chatID := range settings.ChatIDs {
		chatID = strings.TrimSpace(chatID)
		if chatID == "" || (r.Round == round && r.MessageIDs[chatID] != "") {
			continue
		}
		if p.reviewCardMessageIDForChat(claimed, chatID) == "" {
			continue // 这个群里没有这篇的卡：不单独发到群里刷屏
		}
		messageID, err := p.sendProofreadReminderToChat(ctx, claimed, chatID, post)
		if err != nil {
			failures = append(failures, chatID+"："+err.Error())
			continue
		}
		opened[chatID] = messageID
	}
	if len(failures) > 0 {
		return round, opened, "", errors.New("发送校对提醒失败：" + strings.Join(failures, "；"))
	}
	return round, opened, "", nil
}

func (p *publishPipeline) sendProofreadReminderToChat(ctx context.Context, job publishJob, chatID string, post map[string]any) (string, error) {
	if p.proofreadReminderSender != nil {
		return p.proofreadReminderSender(ctx, job, chatID, post)
	}
	return p.replyInCardThread(ctx, job, chatID, p.reviewCardMessageIDForChat(job, chatID), post)
}

// publishProofreadOwners 校对负责人：open_id 按审核应用区分，换了应用就 @ 不到原来的人。
func (p *publishPipeline) publishProofreadOwners(appProfileID string) []publishDistributionOwner {
	if p == nil || p.deliverySettings == nil {
		return nil
	}
	settings, err := p.deliverySettings.Read()
	if err != nil || strings.TrimSpace(settings.ProofreadOwnersApp) != strings.TrimSpace(appProfileID) {
		return nil
	}
	return settings.ProofreadOwners
}

// buildProofreadReminder 话题里的一条：@ 作者编辑或校对负责人，哪篇、几处；每处一行粗体「X」应为「Y」，下一行原句；
// 原创稿署名没对上群里的人时说一句没找到谁；最后一句说不影响同步、请核对。
func buildProofreadReminder(job publishJob, owners []publishDistributionOwner, missing []string) map[string]any {
	findings := job.ProofreadReminder.Findings
	head := append(cardThreadMentions(owners), postText(fmt.Sprintf("#%d《%s》有 %d 处确定的错误，请核对：",
		job.ID, feishucard.SafeOrDash(job.Title, 80), len(findings)), false))
	lines := [][]any{head}
	for i, finding := range findings {
		fix := fmt.Sprintf("%d. 「%s」应为「%s」", i+1, finding.Wrong, finding.Correct)
		lines = append(lines, []any{postText(fix, true)})
		if evidence := proofreadPlain(finding.Evidence, 80); evidence != "" {
			lines = append(lines, []any{postText("原句："+evidence, false)})
		}
	}
	if len(missing) > 0 {
		lines = append(lines, bylineMissingLine(missing))
	}
	lines = append(lines, []any{postText("不影响同步和发布，确认后改正即可。", false)})
	return postMessage(lines)
}

func proofreadPlain(value string, limit int) string {
	return plaintext.TruncateRunes(strings.Join(strings.Fields(value), " "), limit)
}

// proofreadVerifyFunc 复核模型：对一份标题和纯文字正文复核初检挑出的候选，回模型原文。
type proofreadVerifyFunc func(ctx context.Context, title, bodyText string, candidates []riskcheck.Item) (string, error)

// verifyProofreadItems 风险检查（初检）的条目 → 合并初检确定候选与机械叠字预扫候选 → 模型复核 → 只收确定无疑、
// 改法唯一的（parsePublishProofreadIndexed）。发布流水线和网页校对都走这一处（红线 49）；from 是落入确定错误
// 的初检候选序号（从 0 数，不含机械预扫候选）。没有候选不调模型；verifying 在调模型之前调（网页先给看初检条目）。
func verifyProofreadItems(ctx context.Context, title, bodyText string, items []riskcheck.Item, verify proofreadVerifyFunc, verifying func()) (findings []publishProofreadFinding, from []int, err error) {
	candidates, riskCount := allProofreadCandidates(title, bodyText, items)
	if len(candidates) == 0 {
		return nil, nil, nil
	}
	if verifying != nil {
		verifying()
	}
	raw, err := verify(ctx, title, bodyText, candidates)
	if err != nil {
		return nil, nil, err
	}
	findings, rawFrom, err := parsePublishProofreadIndexed(raw, candidates, title+"\n"+bodyText)
	if err != nil {
		return nil, nil, err
	}
	for _, idx := range rawFrom {
		if idx < riskCount {
			from = append(from, idx)
		}
	}
	return findings, from, nil
}

// verifyProofread 复核这篇风险检查的候选。复核看的正文与风险检查同一份（riskcheck.BodyText）：
// 候选的原句是风险检查从那份里摘的，wrong 也要逐字在那份里。
func (p *publishPipeline) verifyProofread(ctx context.Context, job publishJob) ([]publishProofreadFinding, error) {
	verify := func(ctx context.Context, title, bodyText string, candidates []riskcheck.Item) (string, error) {
		if p.proofreadVerify != nil {
			return p.proofreadVerify(ctx, job, bodyText, candidates)
		}
		return aiVerifyProofreadText(ctx, job.flow().modelTier(aiTierPro), title, bodyText, candidates, pipelineNow(p))
	}
	findings, _, err := verifyProofreadItems(ctx, job.Title, riskcheck.BodyText(job.ContentHTML), job.RiskItems, verify, nil)
	return findings, err
}

// aiVerifyProofreadText 对一份标题和纯文字正文复核初检挑出的条目，返回模型原文；发布流水线和网页校对共用。
// 复核走 MiMo Pro（ai_models.go）：结论会直接 @ 人，是高价值判断。now 定提示里的「今天」，和风险检查一样。
func aiVerifyProofreadText(ctx context.Context, tier aiTier, title, bodyText string, candidates []riskcheck.Item, now time.Time) (string, error) {
	var b strings.Builder
	b.WriteString(riskcheck.UserInput(title, bodyText, now))
	b.WriteString("\n\n初检列出的疑似错误：\n")
	for i, item := range candidates {
		fmt.Fprintf(&b, "%d. 原句：%s\n   初检说明：%s\n", i+1,
			strings.Join(strings.Fields(item.Evidence), " "), strings.Join(strings.Fields(item.Reason), " "))
	}
	return aiResponsesCall(ctx, aiModel(tier), publishProofreadPrompt,
		[]map[string]any{{"type": "input_text", "text": b.String()}})
}

// parsePublishProofreadIndexed 只收 definite=true、wrong 逐字在正文和原句里、correct 与 wrong 不同且不只差标点、
// 而且是小改动的条目（proofreadSmallEdit），另外说出每处错误来自第几条候选（从 0 数）。
func parsePublishProofreadIndexed(text string, candidates []riskcheck.Item, sourceText string) ([]publishProofreadFinding, []int, error) {
	cleaned := plaintext.ModelJSONObject(text)
	var out struct {
		Items []struct {
			Index    int    `json:"index"`
			Definite bool   `json:"definite"`
			Wrong    string `json:"wrong"`
			Correct  string `json:"correct"`
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(cleaned), &out); err != nil {
		return nil, nil, fmt.Errorf("校对复核输出不是合法 JSON: %w", err)
	}
	haystack := riskcheck.EvidenceNormalize(sourceText)
	seen := map[string]bool{}
	var taken [][2]int
	var findings []publishProofreadFinding
	var from []int
	for _, item := range out.Items {
		if !item.Definite || item.Index < 1 || item.Index > len(candidates) {
			continue
		}
		wrong := strings.TrimSpace(item.Wrong)
		correct := strings.TrimSpace(item.Correct)
		cand := candidates[item.Index-1]
		evidence := riskcheck.NarrowEvidenceForWrong(cand.Evidence, cand.Reason, wrong)
		evidenceNorm := riskcheck.EvidenceNormalize(evidence)
		wrongNorm := riskcheck.EvidenceNormalize(wrong)
		dedupKey := evidenceNorm + "\x00" + wrong + "→" + correct
		switch {
		case wrong == "" || correct == "" || wrong == correct,
			runeLen(wrong) > 30 || runeLen(correct) > 40,
			strings.ContainsAny(wrong, "\n\r"),
			!proofreadSmallEdit(wrong, correct),
			wrongNorm == "",
			!strings.Contains(haystack, wrongNorm),
			!strings.Contains(evidenceNorm, wrongNorm),
			proofreadOnlyPunctuation(wrong, correct),
			seen[dedupKey]:
			continue
		}
		span, located := proofreadMatchSpan(haystack, evidenceNorm, wrongNorm, riskcheck.EvidenceNormalize(correct))
		if located && proofreadSpanOverlaps(taken, span) {
			continue
		}
		seen[dedupKey] = true
		if located {
			taken = append(taken, span)
		}
		findings = append(findings, publishProofreadFinding{Wrong: wrong, Correct: correct, Evidence: proofreadPlain(evidence, 200)})
		from = append(from, item.Index-1)
		if len(findings) >= publishProofreadMaxFindings {
			break
		}
	}
	return findings, from, nil
}

// proofreadMatchSpan 按归一化正文算出 wrong→correct 剥离共有前后缀后的实际改动字节区间，
// 既能合并不同长度原句指向的同一处错字，又不会误删共享相邻上下文字的两个独立错字。
func proofreadMatchSpan(haystack, evidenceNorm, wrongNorm, correctNorm string) ([2]int, bool) {
	base := -1
	if evAt := strings.Index(haystack, evidenceNorm); evAt >= 0 {
		if wAt := strings.Index(evidenceNorm, wrongNorm); wAt >= 0 {
			base = evAt + wAt
		}
	}
	if base < 0 && strings.Count(haystack, wrongNorm) == 1 {
		base = strings.Index(haystack, wrongNorm)
	}
	if base < 0 {
		return [2]int{}, false
	}
	wr, cr := []rune(wrongNorm), []rune(correctNorm)
	head := 0
	for head < len(wr) && head < len(cr) && wr[head] == cr[head] {
		head++
	}
	tail := 0
	for tail < len(wr)-head && tail < len(cr)-head && wr[len(wr)-1-tail] == cr[len(cr)-1-tail] {
		tail++
	}
	start := base + len(string(wr[:head]))
	end := base + len(string(wr[:len(wr)-tail]))
	return [2]int{start, end}, true
}

func proofreadSpanOverlaps(taken [][2]int, span [2]int) bool {
	for _, existing := range taken {
		switch {
		case span[0] == span[1] && existing[0] == existing[1]:
			if span[0] == existing[0] {
				return true
			}
		case span[0] == span[1]:
			if existing[0] < span[0] && span[0] < existing[1] {
				return true
			}
		case existing[0] == existing[1]:
			if span[0] < existing[0] && existing[0] < span[1] {
				return true
			}
		default:
			if span[0] < existing[1] && existing[0] < span[1] {
				return true
			}
		}
	}
	return false
}

// proofreadSmallEdit 改动够小：编辑距离不超过 2，或不超过原片段长度的三分之一。
//
// 生产 dry_run（2026-10-13，43 篇历史稿）实测：真错别字、漏字、叠字、名称写错都是改一两个字
// （「腌采→腌菜」「层不出穷→层出不穷」「农业水产省→农林水产省」）；整块换掉的都是模型在猜原本该写
// 什么（「伊利伊刻活泉现泡茶→彩虹糖」「深海海水→深层地下水」「近500亿元→约46亿元」），达不到
// 「99% 确定」，不提醒。
func proofreadSmallEdit(wrong, correct string) bool {
	limit := runeLen(wrong) / 3
	if limit < 2 {
		limit = 2
	}
	return proofreadEditDistance([]rune(wrong), []rune(correct)) <= limit
}

// proofreadEditDistance 按字计的编辑距离（插入、删除、替换各算 1）。
func proofreadEditDistance(a, b []rune) int {
	prev := make([]int, len(b)+1)
	cur := make([]int, len(b)+1)
	for j := range prev {
		prev[j] = j
	}
	for i := 1; i <= len(a); i++ {
		cur[0] = i
		for j := 1; j <= len(b); j++ {
			cost := 1
			if a[i-1] == b[j-1] {
				cost = 0
			}
			cur[j] = min(prev[j]+1, cur[j-1]+1, prev[j-1]+cost)
		}
		prev, cur = cur, prev
	}
	return prev[len(b)]
}

// proofreadOnlyPunctuation 两边去掉标点与空白后一样：只是标点问题，不提醒。
func proofreadOnlyPunctuation(wrong, correct string) bool {
	strip := func(s string) string {
		return strings.Map(func(r rune) rune {
			if unicode.IsPunct(r) || unicode.IsSpace(r) || unicode.IsSymbol(r) {
				return -1
			}
			return r
		}, s)
	}
	return strip(wrong) == strip(correct)
}

// registerPublishProofreadRoutes 运维入口：对一篇稿按当前风险结论复核并提醒（管理员或服务令牌）。
// ?dry_run=1 只复核、返回候选、确定的错误与会 @ 谁，不写库、不发；否则重新复核并发到审核卡话题（同一组错误
// 已经提醒过的不再发）。只在风险检查写入时自动触发，存量稿不会自己补发，需要时走这里。
func registerPublishProofreadRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	mux.HandleFunc("POST /api/publish/jobs/{id}/proofread-reminder", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		dryRun := adminDryRun(r)
		id, ok := adminPathID(w, r, !dryRun, "任务")
		if !ok {
			return
		}
		job, err := p.store.ByID(id)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		// 复核要通读全文，可能超过网关时限；用独立 context 跑完，结论照样落库。
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 4*time.Minute)
		defer cancel()
		if dryRun {
			findings, err := p.verifyProofread(ctx, job)
			if err != nil {
				writeError(w, http.StatusBadGateway, err.Error())
				return
			}
			settings, err := p.cardThreadTargets(job)
			if err != nil {
				writeError(w, http.StatusBadGateway, err.Error())
				return
			}
			mentions, missing, err := p.bylineRecipients(ctx, job, settings, p.publishProofreadOwners(settings.AppProfileID))
			if err != nil {
				writeError(w, http.StatusBadGateway, err.Error())
				return
			}
			candidates, _ := allProofreadCandidates(job.Title, riskcheck.BodyText(job.ContentHTML), job.RiskItems)
			writeJSON(w, http.StatusOK, map[string]any{
				"job_id": job.ID, "dry_run": true,
				"candidates": candidates, "findings": findings,
				"bylines": bylineNames(job), "mentions": mentions, "missing_bylines": missing,
			})
			return
		}
		if publishProofreadDropped(job) || publishProofreadWant(job) == "" {
			writeError(w, http.StatusBadRequest, "这篇没有可复核的确定条目，或文章没有发布")
			return
		}
		if _, err := p.store.Update(id, func(current *publishJob) {
			reminder := &current.ProofreadReminder
			reminder.Want, reminder.Checked = publishProofreadWant(*current), ""
			reminder.State, reminder.Attempts, reminder.Error, reminder.Skipped = cardThreadPending, 0, "", ""
		}); err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		p.dispatchProofreadReminder(id)
		updated, err := p.store.ByID(id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job_id": id, "proofread_reminder": updated.ProofreadReminder})
	}))
}

// recoverProofreadReminder 启动时把中断的提醒接着做完。
func (p *publishPipeline) recoverProofreadReminder(job publishJob) {
	if reprintOpsLine.owns(job) {
		return
	}
	p.recoverCardThread(job, func(j *publishJob) cardThreadOutbox { return j.ProofreadReminder.outbox() }, p.scheduleProofreadReminder)
}

// monitorProofreadJob 校对提醒（回复在审核卡下、@ 校对负责人）是持久通知；还在等审核卡发出的不算待发。
func monitorProofreadJob(status *publishMonitoringStatus, watch *publishJobWatch, job publishJob, _ time.Time, _ int64) {
	r := job.ProofreadReminder
	status.noteOutbox(watch, (r.State == cardThreadPending && !publishProofreadAwaitingCard(job)) || r.State == cardThreadSending,
		r.State == cardThreadDeadLetter, r.Error)
}

// publishProofreadState 校对提醒自己的锁和测试接缝（publishPipeline 内嵌）。
type publishProofreadState struct {
	// 校对提醒串行复核与发送（publish_proofread.go）。
	proofreadReminderMu sync.Mutex
	// 以下两个仅测试注入：校对提醒的发送与复核（默认走审核应用与 MiMo Pro）。
	proofreadReminderSender func(ctx context.Context, job publishJob, chatID string, post map[string]any) (string, error)
	proofreadVerify         func(ctx context.Context, job publishJob, bodyText string, candidates []riskcheck.Item) (string, error)
}
