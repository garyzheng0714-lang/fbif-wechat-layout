// Package feishudoc 封装飞书云文档检索、知识库解析、导出为 docx 以及飞书群列表分页接口。
package feishudoc

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const MaxDocMirrorRawBytes int64 = 1 << 30
const maxDocMirrorRawBytes = MaxDocMirrorRawBytes

// AuthErrorClassifier 由主包装配的认证错误分类器。
var AuthErrorClassifier func(error) (status int, code string, ok bool)

func classifyAuthError(err error) (int, string, bool) {
	if AuthErrorClassifier != nil {
		return AuthErrorClassifier(err)
	}
	return 0, "", false
}

// ExportProgress 导出/镜像进度事件。
type ExportProgress struct {
	Phase string `json:"phase"`
	Done  int64  `json:"done"`
	Total int64  `json:"total"`
	Unit  string `json:"unit"`
}

type ExportProgressReporter func(ExportProgress)

type exportProgressContextKey struct{}

func WithExportProgress(ctx context.Context, reporter ExportProgressReporter) context.Context {
	if reporter == nil {
		return ctx
	}
	return context.WithValue(ctx, exportProgressContextKey{}, reporter)
}

func ReportExportProgress(ctx context.Context, phase string, done, total int64, unit string) {
	reporter, _ := ctx.Value(exportProgressContextKey{}).(ExportProgressReporter)
	if reporter == nil {
		return
	}
	if done < 0 {
		done = 0
	}
	if total < 0 {
		total = 0
	}
	if total > 0 && done > total {
		done = total
	}
	reporter(ExportProgress{
		Phase: strings.TrimSpace(phase),
		Done:  done,
		Total: total,
		Unit:  strings.TrimSpace(unit),
	})
}

func reportFeishuExportProgress(ctx context.Context, phase string, done, total int64, unit string) {
	ReportExportProgress(ctx, phase, done, total, unit)
}

type (
	Provider          = feishuProvider
	HTTPProvider      = httpFeishuProvider
	Document          = feishuDocument
	DocumentRef       = feishuDocumentRef
	ExportedFile      = feishuExportedFile
	ExportMetrics     = feishuExportMetrics
	ExportFailureKind = feishuExportFailureKind
	ExportFailure     = feishuExportFailure
	ExportTaskGroup   = feishuExportTaskGroup
	WikiAccessError   = feishuWikiAccessError
	ExportTaskError   = feishuExportTaskError
	APIStatusError    = feishuAPIStatusError
	Chat              = feishuChat
	ChatPage[T any]   = feishuChatPage[T]
)

const (
	FailedNone            = feishuFailedNone
	FailedWikiAccess      = feishuFailedWikiAccess
	FailedWikiNotDocument = feishuFailedWikiNotDocument
	FailedAuth            = feishuFailedAuth
	FailedExportTimeout   = feishuFailedExportTimeout
	FailedDeadline        = feishuFailedDeadline
	FailedCanceled        = feishuFailedCanceled
	FailedTask            = feishuFailedTask
	FailedAPIStatus       = feishuFailedAPIStatus
	FailedUpstream        = feishuFailedUpstream

	TaskOther    = feishuTaskOther
	TaskTooLarge = feishuTaskTooLarge
	TaskDenied   = feishuTaskDenied
	TaskGone     = feishuTaskGone
	TaskTimeout  = feishuTaskTimeout
)

var (
	ErrInvalidDocument = errFeishuInvalidDocument
	ErrWikiNotDocument = errFeishuWikiNotDocument
	ErrExportTimeout   = errFeishuExportTimeout
)

func NewHTTPProvider(client *http.Client) *HTTPProvider { return newHTTPFeishuProvider(client) }
func (p *HTTPProvider) SetAPIBaseURL(base string)       { p.apiBaseURL = base }
func (p *HTTPProvider) SetExportPollInterval(d time.Duration) {
	p.exportPollInterval = d
}
func (p *HTTPProvider) ResolveWikiDocument(ctx context.Context, accessToken string, ref DocumentRef) (DocumentRef, error) {
	return p.resolveWikiDocument(ctx, accessToken, ref)
}
func ParseDocumentURL(raw string) (DocumentRef, error) { return parseFeishuDocumentURL(raw) }
func OfficialDocumentHost(rawHost string) bool         { return officialFeishuDocumentHost(rawHost) }
func ValidateDocumentRef(ref DocumentRef) (DocumentRef, error) {
	return validateFeishuDocumentRef(ref)
}
func ExportFailureOf(err error) ExportFailure      { return feishuExportFailureOf(err) }
func ExportTaskGroupOf(status int) ExportTaskGroup { return feishuExportTaskGroupOf(status) }
func ExportStatusLabel(status int) string          { return feishuExportStatusLabel(status) }
func SanitizeExportFilename(name string) string    { return sanitizeExportFilename(name) }
func ListChatPages[T any](idType string, fetch func(url.Values, *ChatPage[T]) error) ([]T, error) {
	return listFeishuChatPages(idType, fetch)
}

// WebResponse 网页（编辑器导飞书文档、搜文档）错误文案映射。
func (f ExportFailure) WebResponse(authMessages map[string]string) (int, string, string) {
	switch f.Kind {
	case FailedWikiAccess:
		if f.WikiCode == 131005 {
			return http.StatusNotFound, "feishu_wiki_not_found",
				"飞书找不到这篇知识库文档：可能已被删除、移动，或当前登录的飞书账号看不到它。请先确认你自己在飞书里能打开这条链接"
		}
		return http.StatusForbidden, "feishu_wiki_access_denied",
			"飞书拒绝访问这篇知识库文档。如果你在飞书里能打开它，请重新授权飞书（授予「查看知识库节点」权限）再试"
	case FailedWikiNotDocument:
		return http.StatusBadRequest, "feishu_wiki_not_document",
			"这个知识库节点不是文档（可能是表格、多维表格或目录），暂不支持导入"
	case FailedAuth:
		if message, ok := authMessages[f.AuthCode]; ok {
			return f.AuthStatus, f.AuthCode, message
		}
	case FailedExportTimeout, FailedDeadline:
		return http.StatusGatewayTimeout, "feishu_export_timeout", "飞书生成 Word 超时，请稍后重试"
	case FailedCanceled:
		return http.StatusConflict, "feishu_export_canceled", "导出已取消"
	case FailedTask:
		switch ExportTaskGroupOf(f.JobStatus) {
		case TaskTooLarge:
			return http.StatusRequestEntityTooLarge, "feishu_export_too_large", "文档或图片过多，飞书无法导出，请精简后重试"
		case TaskDenied:
			return http.StatusForbidden, "feishu_document_permission_denied", "当前账号没有导出这篇文档的权限"
		case TaskGone:
			return http.StatusNotFound, "feishu_document_not_found", "文档已删除或不存在"
		case TaskTimeout:
			return http.StatusGatewayTimeout, "feishu_export_timeout", "飞书生成 Word 超时，请稍后重试"
		default:
			return http.StatusBadGateway, "feishu_export_failed", "飞书生成 Word 失败，请稍后重试"
		}
	}
	return http.StatusBadGateway, "feishu_api_failed", "飞书云文档服务暂不可用"
}
