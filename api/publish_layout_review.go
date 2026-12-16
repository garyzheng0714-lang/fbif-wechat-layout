package main

import "net/http"

// 规则后台只读排版当时的提醒和周报已核实的分类，不取原稿、不重新排版、不触发投递。
type layoutEditFinding struct {
	Label    string `json:"label"`
	Articles int    `json:"articles"`
}

func layoutEditFindings(listed []publishEditReportCategory) []layoutEditFinding {
	out := make([]layoutEditFinding, 0, len(listed))
	for _, group := range listed {
		out = append(out, layoutEditFinding{Label: group.Label, Articles: group.Articles})
	}
	return out
}

type layoutReviewItem struct {
	Title    string `json:"title"`
	Notice   string `json:"notice"`
	Test     bool   `json:"test"`
	Revision int    `json:"revision"`
}

type layoutReviewSummary struct {
	Recent   []layoutReviewItem  `json:"recent"`
	Week     string              `json:"week,omitempty"`
	Compared int                 `json:"compared,omitempty"`
	Findings []layoutEditFinding `json:"findings,omitempty"`
}

func (p *publishPipeline) layoutReview(w http.ResponseWriter, _ *http.Request) {
	out := layoutReviewSummary{Recent: []layoutReviewItem{}}
	if err := p.store.ReadWith(func(jobs []publishJob) error {
		for i := len(jobs) - 1; i >= 0 && len(out.Recent) < 10; i-- {
			j := &jobs[i]
			if j.LayoutNotice == "" {
				continue
			}
			out.Recent = append(out.Recent, layoutReviewItem{
				Title: j.Title, Notice: j.LayoutNotice, Test: j.FoodTalksSite == foodTalksSiteTest, Revision: j.RuleRevision,
			})
		}
		return nil
	}); err != nil {
		writeError(w, http.StatusInternalServerError, "排版提醒读取失败")
		return
	}
	if p.editReports != nil {
		records, err := p.editReports.list()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "手改清单读取失败")
			return
		}
		for _, rec := range records {
			// 旧记录只有总数，不能把未留存的分类显示成“没有手改”。
			if rec.State != publishEditReportStateSent || len(rec.Findings) != rec.Listed {
				continue
			}
			out.Week, out.Compared, out.Findings = rec.Week, rec.Compared, rec.Findings
			break
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, out)
}
