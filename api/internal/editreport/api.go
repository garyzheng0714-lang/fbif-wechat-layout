// Package editreport 负责 FoodTalks 已公开稿的回读识别、正文块对比、人工手改聚类与每周手改清单正文生成。
package editreport

import "regexp"

type (
	Block    = editReportBlock
	Change   = editReportChange
	Article  = publishEditReportArticle
	Category = publishEditReportCategory
	Report   = publishEditReport
)

var (
	SiteTipOwnPrefix    = siteTipOwnPrefix
	SiteTipRepostPrefix = siteTipRepostPrefix
)

const (
	CategoryByline = editReportByline
	SiteTipStance  = siteTipStance
)

func SiteTipTemplate(key string) string        { return siteTipTemplate(key) }
func SiteTipSourcePrefix(source string) string { return siteTipSourcePrefix(source) }

func OwnRepostNoticeRE() *regexp.Regexp   { return ownRepostNoticeRe }
func RepostNoticeTitleRE() *regexp.Regexp { return repostNoticeTitleRe }
func ParseBlocks(raw string) []Block      { return editReportBlocks(raw) }
func IsRepostNoticeLine(text string) bool { return editReportRepostNoticeLine(text) }
func Compare(ours, live string) []Change  { return compareEditReport(ours, live) }
func SplitFixed(changes, fresh []Change) (kept, fixed []Change) {
	return splitEditReportFixed(changes, fresh)
}
func Summarize(report *Report)               { summarizePublishEditReport(report) }
func BuildPost(report Report) map[string]any { return buildPublishEditReportPost(report) }
func Clip(s string, n int) string            { return editReportClip(s, n) }
