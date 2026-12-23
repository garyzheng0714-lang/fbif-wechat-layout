package editreport

import (
	"fmt"
	"sort"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
)

func splitEditReportFixed(changes, fresh []editReportChange) (kept, fixed []editReportChange) {
	remaining := map[string]bool{}
	for _, c := range fresh {
		remaining[c.Category] = true
	}
	if remaining[editReportRewritten] && len(fresh) == 1 {
		rewritten := false
		for _, c := range changes {
			rewritten = rewritten || c.Category == editReportRewritten
		}
		if !rewritten {
			return changes, nil
		}
	}
	for _, c := range changes {
		// 当初整篇重排过：重排后还有任何差异就照列。
		if remaining[c.Category] || (c.Category == editReportRewritten && len(fresh) > 0) {
			kept = append(kept, c)
		} else {
			fixed = append(fixed, c)
		}
	}
	return kept, fixed
}

// publishEditReportArticle 一篇的比对结果。Fixed 是用现在的规则重排后已和编辑终稿一样的手改，不进清单。
type publishEditReportArticle struct {
	JobID   int64              `json:"job_id"`
	NewsID  int64              `json:"news_id"`
	Title   string             `json:"title"`
	URL     string             `json:"url"`
	Changes []editReportChange `json:"changes,omitempty"`
	Fixed   []editReportChange `json:"fixed_by_rules,omitempty"`
	// Recheck 没能用现在的规则重排核对的原因（没存原文块、渲染失败）；这时手改照列。
	Recheck string `json:"recheck_skipped,omitempty"`
}

type publishEditReportExample struct {
	JobID  int64  `json:"job_id"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	Detail string `json:"detail"`
}

type publishEditReportCategory struct {
	Key      string                     `json:"key"`
	Label    string                     `json:"label"`
	Articles int                        `json:"articles"`
	JobIDs   []int64                    `json:"job_ids"`
	Examples []publishEditReportExample `json:"examples"`
}

// publishEditReport 一周的清单。Categories 是全部类别（含不到 3 篇的），Listed 是要发出去的；
// Fixed 是现在的规则已能自动排出来的那些类（不管几篇都不列，只在私信里提一句）。
type publishEditReport struct {
	WeekStart  string                      `json:"week_start"` // 周一，北京时间 YYYY-MM-DD
	WeekEnd    string                      `json:"week_end"`   // 周日
	Compared   int                         `json:"compared"`   // 比对了几篇
	Edited     int                         `json:"edited"`     // 其中编辑手改过的（含规则后来改好了的）
	Unreadable int                         `json:"unreadable"` // 读不到 FoodTalks 正文的
	Categories []publishEditReportCategory `json:"categories"`
	Listed     []publishEditReportCategory `json:"listed"`
	Fixed      []publishEditReportCategory `json:"fixed_by_rules,omitempty"`
	Articles   []publishEditReportArticle  `json:"articles,omitempty"`
}

// summarizePublishEditReport 按类数篇数（一篇同类多处只算一篇），每类按稿件编号取前几个例子。
func summarizePublishEditReport(report *publishEditReport) {
	report.Edited = 0
	for _, article := range report.Articles {
		if len(article.Changes) > 0 || len(article.Fixed) > 0 {
			report.Edited++
		}
	}
	report.Categories = groupEditReportCategories(report.Articles, func(a publishEditReportArticle) []editReportChange { return a.Changes })
	report.Fixed = groupEditReportCategories(report.Articles, func(a publishEditReportArticle) []editReportChange { return a.Fixed })
	report.Listed = nil
	for _, cat := range report.Categories {
		if cat.Articles >= publishEditReportMinArticles {
			report.Listed = append(report.Listed, cat)
		}
	}
}

func groupEditReportCategories(articles []publishEditReportArticle, pick func(publishEditReportArticle) []editReportChange) []publishEditReportCategory {
	byKey := map[string]*publishEditReportCategory{}
	for _, article := range articles {
		seen := map[string]bool{}
		for _, change := range pick(article) {
			if seen[change.Category] {
				continue
			}
			seen[change.Category] = true
			cat := byKey[change.Category]
			if cat == nil {
				cat = &publishEditReportCategory{Key: change.Category, Label: publishEditReportCategoryLabels[change.Category]}
				byKey[change.Category] = cat
			}
			cat.Articles++
			cat.JobIDs = append(cat.JobIDs, article.JobID)
			if len(cat.Examples) < publishEditReportMaxExamples {
				cat.Examples = append(cat.Examples, publishEditReportExample{
					JobID: article.JobID, Title: article.Title, URL: article.URL, Detail: change.Detail,
				})
			}
		}
	}
	order := map[string]int{}
	for i, key := range publishEditReportCategoryOrder {
		order[key] = i
	}
	out := make([]publishEditReportCategory, 0, len(byKey))
	for _, cat := range byKey {
		out = append(out, *cat)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Articles != out[j].Articles {
			return out[i].Articles > out[j].Articles
		}
		return order[out[i].Key] < order[out[j].Key]
	})
	return out
}

// buildPublishEditReportPost 私信正文（飞书富文本）：一句总数，再逐类列篇数与例子。
func buildPublishEditReportPost(report publishEditReport) map[string]any {
	title := fmt.Sprintf("FoodTalks 手改周报（%s–%s）", editReportDateLabel(report.WeekStart), editReportDateLabel(report.WeekEnd))
	var lines [][]any
	summary := fmt.Sprintf("上周流水线发到 FoodTalks 的 %d 篇里，编辑在后台手改了 %d 篇。", report.Compared, report.Edited)
	if report.Compared == 0 {
		summary = "上周没有流水线发到 FoodTalks 的文章。"
	}
	if report.Unreadable > 0 {
		summary += fmt.Sprintf("另有 %d 篇读不到 FoodTalks 上的正文，没算进去。", report.Unreadable)
	}
	lines = append(lines, []any{feishucard.PostText(summary, false)})
	if report.Compared > 0 && len(report.Listed) == 0 {
		lines = append(lines, []any{feishucard.PostText(fmt.Sprintf("没有哪一类改了 %d 篇以上，不用处理。", publishEditReportMinArticles), false)})
	}
	if len(report.Listed) > 0 {
		lines = append(lines, []any{feishucard.PostText(fmt.Sprintf("同一类改了 %d 篇以上的：", publishEditReportMinArticles), false)})
	}
	for i, cat := range report.Listed {
		lines = append(lines, []any{feishucard.PostText(fmt.Sprintf("%d. %s（%d 篇）", i+1, cat.Label, cat.Articles), true)})
		shown := map[int64]bool{}
		for _, example := range cat.Examples {
			shown[example.JobID] = true
			label := fmt.Sprintf("#%d《%s》", example.JobID, feishucard.SafeOrDash(example.Title, 30))
			line := []any{feishucard.PostText("· ", false)}
			if strings.TrimSpace(example.URL) != "" {
				line = append(line, feishucard.PostLink(label, example.URL))
			} else {
				line = append(line, feishucard.PostText(label, false))
			}
			lines = append(lines, append(line, feishucard.PostText("："+example.Detail, false)))
		}
		var rest []string
		for _, id := range cat.JobIDs {
			if !shown[id] {
				rest = append(rest, fmt.Sprintf("#%d", id))
			}
		}
		if len(rest) > 10 {
			rest = append(rest[:10], fmt.Sprintf("等 %d 篇", len(rest)))
		}
		if len(rest) > 0 {
			lines = append(lines, []any{feishucard.PostText("· 还有 "+strings.Join(rest, " "), false)})
		}
	}
	if len(report.Listed) > 0 {
		lines = append(lines, []any{feishucard.PostText(fmt.Sprintf("只改了 1–%d 篇的零星情况不列。", publishEditReportMinArticles-1), false)})
	}
	if len(report.Fixed) > 0 {
		names := make([]string, len(report.Fixed))
		for i, cat := range report.Fixed {
			names[i] = fmt.Sprintf("%s（%d 篇）", cat.Label, cat.Articles)
		}
		lines = append(lines, []any{feishucard.PostText("另有"+strings.Join(names, "、")+"的手改，用现在的规则重排已经和编辑改的一样（规则后来改好了），不用处理。", false)})
	}
	post := feishucard.PostMessage(lines)
	post["zh_cn"].(map[string]any)["title"] = title
	return post
}

// editReportClip 截到 n 个字，截了就补「…」。
func editReportClip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// editReportDateLabel 2026-10-05 → 10月5日。
func editReportDateLabel(date string) string {
	var y, m, d int
	if _, err := fmt.Sscanf(date, "%d-%d-%d", &y, &m, &d); err != nil {
		return date
	}
	return fmt.Sprintf("%d月%d日", m, d)
}
