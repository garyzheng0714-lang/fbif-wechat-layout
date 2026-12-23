package main

// feishudoc_wiring.go — 将 api/internal/feishudoc 接入主包。

import (
	"context"
	"net/http"
	"net/url"

	"fbif-wechat-layout/api/internal/feishudoc"
)

func init() {
	feishudoc.AuthErrorClassifier = authErrorStatus
}

type (
	feishuProvider               = feishudoc.Provider
	httpFeishuProvider           = feishudoc.HTTPProvider
	feishuDocument               = feishudoc.Document
	feishuDocumentRef            = feishudoc.DocumentRef
	feishuExportedFile           = feishudoc.ExportedFile
	feishuExportMetrics          = feishudoc.ExportMetrics
	feishuExportFailure          = feishudoc.ExportFailure
	feishuExportTaskGroup        = feishudoc.ExportTaskGroup
	feishuWikiAccessError        = feishudoc.WikiAccessError
	feishuExportTaskError        = feishudoc.ExportTaskError
	feishuAPIStatusError         = feishudoc.APIStatusError
	feishuChat                   = feishudoc.Chat
	feishuChatPage[T any]        = feishudoc.ChatPage[T]
	feishuExportProgress         = feishudoc.ExportProgress
	feishuExportProgressReporter = feishudoc.ExportProgressReporter
)

const (
	feishuFailedNone            = feishudoc.FailedNone
	feishuFailedWikiAccess      = feishudoc.FailedWikiAccess
	feishuFailedWikiNotDocument = feishudoc.FailedWikiNotDocument
	feishuFailedAuth            = feishudoc.FailedAuth
	feishuFailedExportTimeout   = feishudoc.FailedExportTimeout
	feishuFailedDeadline        = feishudoc.FailedDeadline
	feishuFailedCanceled        = feishudoc.FailedCanceled
	feishuFailedTask            = feishudoc.FailedTask
	feishuFailedAPIStatus       = feishudoc.FailedAPIStatus

	feishuTaskTooLarge = feishudoc.TaskTooLarge
	feishuTaskDenied   = feishudoc.TaskDenied
	feishuTaskGone     = feishudoc.TaskGone
	feishuTaskTimeout  = feishudoc.TaskTimeout
)

var (
	errFeishuInvalidDocument = feishudoc.ErrInvalidDocument
	errFeishuWikiNotDocument = feishudoc.ErrWikiNotDocument
	errFeishuExportTimeout   = feishudoc.ErrExportTimeout
)

func newHTTPFeishuProvider(client *http.Client) *httpFeishuProvider {
	return feishudoc.NewHTTPProvider(client)
}
func parseFeishuDocumentURL(raw string) (feishuDocumentRef, error) {
	return feishudoc.ParseDocumentURL(raw)
}
func officialFeishuDocumentHost(rawHost string) bool {
	return feishudoc.OfficialDocumentHost(rawHost)
}
func validateFeishuDocumentRef(ref feishuDocumentRef) (feishuDocumentRef, error) {
	return feishudoc.ValidateDocumentRef(ref)
}
func feishuExportFailureOf(err error) feishuExportFailure { return feishudoc.ExportFailureOf(err) }
func feishuExportTaskGroupOf(status int) feishuExportTaskGroup {
	return feishudoc.ExportTaskGroupOf(status)
}
func feishuExportStatusLabel(status int) string { return feishudoc.ExportStatusLabel(status) }
func sanitizeExportFilename(name string) string { return feishudoc.SanitizeExportFilename(name) }
func listFeishuChatPages[T any](idType string, fetch func(url.Values, *feishuChatPage[T]) error) ([]T, error) {
	return feishudoc.ListChatPages(idType, fetch)
}
func withFeishuExportProgress(ctx context.Context, reporter feishuExportProgressReporter) context.Context {
	return feishudoc.WithExportProgress(ctx, reporter)
}
func reportFeishuExportProgress(ctx context.Context, phase string, done, total int64, unit string) {
	feishudoc.ReportExportProgress(ctx, phase, done, total, unit)
}
