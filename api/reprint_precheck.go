package main

import (
	"context"
	"errors"
	"log"
	"slices"
	"strings"

	"fbif-wechat-layout/api/internal/riskcheck"
)

// 只在已选中的自动转载任务里，排好全文就可以开始检查。转存图片和补齐发布信息
// 不依赖这个结果。结果只归当前一次任务推进所有，仍到原审核步骤才落盘。
type reprintRiskWork struct {
	version int64
	key     string
	cancel  context.CancelFunc
	result  chan riskcheck.Assessment
}

func (w *reprintRiskWork) stop() {
	if w.cancel != nil {
		w.cancel()
		w.cancel = nil
		w.result = nil
	}
}

func (w *reprintRiskWork) start(ctx context.Context, p *publishPipeline, job publishJob) {
	if !reprintOpsLine.owns(job) || (job.Stage != publishStageMirroring && job.Stage != publishStageEnriching) {
		return
	}
	if w.result != nil && w.version == job.ContentVersion {
		return
	}
	w.stop()
	work, cancel := context.WithCancel(ctx)
	result := make(chan riskcheck.Assessment, 1)
	w.version, w.key, w.cancel, w.result = job.ContentVersion, editorRiskKey(job), cancel, result
	go func() { result <- p.checkRisk(work, job) }()
}

// 图片地址和站内公司链接不改变校对内容。换过稿、改了标题、正文或外链就重查。
func (w *reprintRiskWork) matches(job publishJob) bool {
	return w.result != nil && job.Stage == publishStageAssessing && reprintOpsLine.owns(job) &&
		w.version == job.ContentVersion && w.key == editorRiskKey(job)
}

func editorRiskKey(job publishJob) string {
	key := articleCheckKey(strings.TrimSpace(job.Title), riskcheck.BodyText(job.ContentHTML))
	// 自动转载有单独的模型配置，不能拿其他入口的结果代替。
	if reprintOpsLine.owns(job) {
		return "reprint:" + key
	}
	return key
}

func reprintProofIncomplete(j publishJob) bool {
	r := j.ProofreadReminder
	return reprintOpsLine.owns(j) && r.Want != "" && r.Checked != r.Want && r.Error != ""
}

func reprintProofKey(job publishJob) string {
	// 纯排版也会递增稿件版本，复核只依赖文字和风险候选。
	job.ContentVersion = 0
	return editorRiskKey(job) + ":" + publishProofreadWant(job)
}

func (p *publishPipeline) reprintProofread(ctx context.Context, job publishJob) publishProofreadReminder {
	want := publishProofreadWant(job)
	if want == "" || riskcheck.HasSystemFailure(job.RiskItems) {
		return publishProofreadReminder{}
	}
	work := func(run context.Context) ([]publishProofreadFinding, error) { return p.verifyProofread(run, job) }
	var findings []publishProofreadFinding
	var err error
	if c := p.articleChecker; c != nil {
		findings, err = c.reprintProofs.get(ctx, c, reprintProofKey(job), work, nil)
	} else {
		findings, err = work(ctx)
	}
	if err != nil {
		log.Printf("publish: 转载 #%d 校对复核未完成：%v", job.ID, err)
		return publishProofreadReminder{Want: want, Error: "校对复核未完成"}
	}
	return publishProofreadReminder{Want: want, Checked: want, Findings: slices.Clone(findings)}
}

func (p *publishPipeline) hasReprintRetry(job publishJob) bool {
	c := p.articleChecker
	if c == nil {
		return false
	}
	if riskcheck.HasSystemFailure(job.RiskItems) {
		_, ok := c.risks.cached(c, editorRiskKey(job))
		return ok
	}
	if reprintProofIncomplete(job) {
		_, ok := c.reprintProofs.cached(c, reprintProofKey(job))
		return ok
	}
	return false
}

// 预检只写传入的副本。编辑器确认时按同一输入取回结果，不能用未完成的旧结论替代新发现的风险。
func (p *publishPipeline) reviewReprintCandidate(ctx context.Context, saved publishJob, candidate *publishJob, retry bool) bool {
	changed := reprintRiskInputChanged(saved, candidate.Title, candidate.ContentHTML)
	if !changed {
		incomplete := riskcheck.HasSystemFailure(saved.RiskItems) || reprintProofIncomplete(saved)
		if !incomplete || !retry && !p.hasReprintRetry(saved) {
			return false
		}
	}
	if changed || riskcheck.HasSystemFailure(saved.RiskItems) {
		a, ok := p.assessEditorRisk(ctx, *candidate)
		if !ok {
			if ctx.Err() != nil {
				return false
			}
			a = riskcheck.Fallback("", errors.New("风险审核未装配"))
		}
		candidate.RiskLevel, candidate.RiskHeadline, candidate.RiskItems, candidate.RiskNotes, candidate.RiskRaw =
			a.Level, a.Headline, a.Items, a.Notes, a.Raw
	}
	candidate.ProofreadReminder = p.reprintProofread(ctx, *candidate)
	return true
}
