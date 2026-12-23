package main

// editreport_wiring.go — 将 api/internal/editreport 接入主包。

import "fbif-wechat-layout/api/internal/editreport"

type (
	editReportBlock           = editreport.Block
	editReportChange          = editreport.Change
	publishEditReportArticle  = editreport.Article
	publishEditReportCategory = editreport.Category
	publishEditReport         = editreport.Report
)

const (
	editReportByline = editreport.CategoryByline
	siteTipStance    = editreport.SiteTipStance
)

var (
	siteTipOwnPrefix    = editreport.SiteTipOwnPrefix
	siteTipRepostPrefix = editreport.SiteTipRepostPrefix
	ownRepostNoticeRe   = editreport.OwnRepostNoticeRE()
	repostNoticeTitleRe = editreport.RepostNoticeTitleRE()
)

func siteTipTemplate(key string) string        { return editreport.SiteTipTemplate(key) }
func siteTipSourcePrefix(source string) string { return editreport.SiteTipSourcePrefix(source) }

func editReportBlocks(raw string) []editReportBlock { return editreport.ParseBlocks(raw) }
func editReportRepostNoticeLine(text string) bool   { return editreport.IsRepostNoticeLine(text) }
func compareEditReport(ours, live string) []editReportChange {
	return editreport.Compare(ours, live)
}
func splitEditReportFixed(changes, fresh []editReportChange) ([]editReportChange, []editReportChange) {
	return editreport.SplitFixed(changes, fresh)
}
func summarizePublishEditReport(report *publishEditReport) { editreport.Summarize(report) }
func buildPublishEditReportPost(report publishEditReport) map[string]any {
	return editreport.BuildPost(report)
}
func editReportClip(s string, n int) string { return editreport.Clip(s, n) }
