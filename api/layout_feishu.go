package main

// layout_feishu.go — 排版接口导飞书文档。
//
// 用「排版工具」登录应用（FEISHU_LOGIN_APP_ID/SECRET）自己的应用身份（tenant_access_token）导出，不借任何人的授权，
// 所以文档要先把这个应用加进来（文档右上角「…」→「更多」→「添加文档应用」）。导出、拆图、图片转存都是编辑器
// 那一套（authService.prepareFeishuDocumentExport）；排队用 feishuExportJobManager，但接口有自己的一份
// （同时 2 篇、最多 16 条、结果合计 64 MB），编辑器同事的导出额度不受影响。
// 导出时已经拆好图、转存到 OSS，结果直接当 docx 载体交给排版程序，不再拆一遍。

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/feishu"
)

// layoutFeishuAppName 飞书里搜得到的应用名，说明书和 feishu_not_shared 的改法里都用它。
const layoutFeishuAppName = "排版工具"

const (
	layoutFeishuJobTTL   = time.Minute // 失败的导出留一分钟就清；成功的取走结果立即清
	layoutFeishuTokenTTL = 15 * time.Second
)

type layoutFeishuDoc struct {
	Title          string
	FileName       string
	Docx           []byte
	ImagesMirrored int
}

type layoutFeishu struct {
	jobs    *feishuExportJobManager
	token   func(ctx context.Context) (string, error)
	prepare func(ctx context.Context, accessToken string, ref feishuDocumentRef, requestID string) (preparedFeishuDocument, error)
}

// newLayoutFeishuFromEnv 登录应用没配齐就返回 nil，飞书链接一律 feishu_unavailable。
func newLayoutFeishuFromEnv(auth *authService) *layoutFeishu {
	if auth == nil || auth.config.FeishuAppID == "" || auth.config.FeishuSecret == "" {
		return nil
	}
	app := feishu.NewClient(auth.config.FeishuAppID, auth.config.FeishuSecret, layoutFeishuTokenTTL)
	feishu := newLayoutFeishu(app.TenantAccessToken, auth.prepareFeishuDocumentExport)
	feishu.jobs.startGC(time.Minute)
	return feishu
}

func newLayoutFeishu(
	token func(ctx context.Context) (string, error),
	prepare func(ctx context.Context, accessToken string, ref feishuDocumentRef, requestID string) (preparedFeishuDocument, error),
) *layoutFeishu {
	jobs := newFeishuExportJobManager(nil,
		withFeishuExportCapacity(layoutFeishuConcurrent, layoutFeishuMaxJobs, layoutFeishuResultBytes),
		withFeishuExportRetention(layoutFeishuJobTTL, 0))
	return &layoutFeishu{jobs: jobs, token: token, prepare: prepare}
}

// layoutFeishuTokenError 应用拿不到访问凭证，和读文档出的错分开说。报错文字照旧是原错误。
type layoutFeishuTokenError struct{ err error }

func (e *layoutFeishuTokenError) Error() string { return e.err.Error() }
func (e *layoutFeishuTokenError) Unwrap() error { return e.err }

// exportAs 智能体替人排时先用这个人自己的飞书授权读（他读得到的文档都行，不用加应用）；
// 他没授权、读不到，再用应用身份读，这时出的错和排版接口一样（没加应用就说加应用）。person 为 nil 只用应用身份。
func (f *layoutFeishu) exportAs(ctx context.Context, opID, requestID string, ref feishuDocumentRef, person func(context.Context) (string, error)) (layoutFeishuDoc, *layoutError) {
	if person != nil {
		doc, lerr := f.exportWith(ctx, opID+"-person", requestID, ref, person)
		if lerr == nil || (lerr.Code != layoutErrFeishuNotShared && lerr.Code != layoutErrFeishuUnavailable) || ctx.Err() != nil {
			return doc, lerr
		}
	}
	return f.exportWith(ctx, opID, requestID, ref, f.token)
}

// exportWith 导出一篇，等到导完或 ctx 到点；每篇用自己的任务主人（layout-api:操作编号），不会顶掉别的导出。
func (f *layoutFeishu) exportWith(ctx context.Context, opID, requestID string, ref feishuDocumentRef, tokenFor func(context.Context) (string, error)) (layoutFeishuDoc, *layoutError) {
	owner := "layout-api:" + opID
	job, err := f.jobs.create(owner, func(jobCtx context.Context, _ feishuExportProgressReporter) (preparedFeishuDocument, error) {
		token, err := tokenFor(jobCtx)
		if err != nil {
			return preparedFeishuDocument{}, &layoutFeishuTokenError{err: err}
		}
		return f.prepare(jobCtx, token, ref, requestID)
	})
	if err != nil {
		return layoutFeishuDoc{}, newLayoutError(layoutErrFeishuUnavailable, "同时在导的飞书文档太多").
			withCause(err).withRetryAfter(5 * time.Second)
	}
	for {
		status, changed, ok := f.jobs.status(owner, job.id)
		if !ok {
			return layoutFeishuDoc{}, newLayoutError(layoutErrFeishuUnavailable, "飞书导出任务不见了")
		}
		switch status.State {
		case "completed":
			return f.collect(owner, job.id)
		case "failed", "canceled":
			return layoutFeishuDoc{}, layoutFeishuFailureError(status)
		}
		select {
		case <-changed:
		case <-ctx.Done():
			f.jobs.cancel(owner, job.id)
			return layoutFeishuDoc{}, layoutErr(layoutErrTimeout).withCause(ctx.Err())
		}
	}
}

func (f *layoutFeishu) collect(owner, jobID string) (layoutFeishuDoc, *layoutError) {
	_, result, ok := f.jobs.result(owner, jobID)
	f.jobs.markResultConsumed(owner, jobID)
	if !ok || result == nil {
		return layoutFeishuDoc{}, newLayoutError(layoutErrFeishuUnavailable, "飞书导出结果不见了")
	}
	if result.ImagesDeferred {
		// 拆出了图但没转存成：编辑器那边还能退回浏览器逐张取，接口不行，排版程序碰不到本地图。
		return layoutFeishuDoc{}, layoutErr(layoutErrImageMirrorFailed).withCause(errors.New("飞书文档的图片没转存成"))
	}
	if lerr := checkLayoutDocxCarrier(result.Content); lerr != nil {
		return layoutFeishuDoc{}, lerr
	}
	fileName := strings.TrimSpace(result.Filename)
	title := strings.TrimSuffix(fileName, path.Ext(fileName))
	return layoutFeishuDoc{Title: title, FileName: fileName, Docx: result.Content, ImagesMirrored: result.ImageCount}, nil
}

// layoutFeishuFailureError 应用身份读文档，被拒、找不到基本都是没加应用（也可能删了、链接错），统一说 feishu_not_shared；
// 网页按登录的人读，删了（111、123）说找不到，和这里不同（feishuExportFailure.webResponse）。
func layoutFeishuFailureError(status feishuExportJobStatus) *layoutError {
	f := status.failure
	var tokenErr *layoutFeishuTokenError
	if errors.As(f.Err, &tokenErr) {
		return newLayoutError(layoutErrFeishuUnavailable, "排版工具的飞书应用拿不到访问凭证").withCause(tokenErr.err)
	}
	if f.Kind == feishuFailedNone {
		// 导出成功但任务管理器没收下：单篇超过结果上限就是太大，否则是同时导的结果太多。
		if status.unstoredBytes > layoutFeishuResultBytes {
			return newLayoutError(layoutErrFeishuTooLarge,
				fmt.Sprintf("飞书导出的 Word 有 %d MB", status.unstoredBytes>>20))
		}
		return newLayoutError(layoutErrFeishuUnavailable, "飞书导出结果暂时存不下（"+status.Code+"）").withRetryAfter(5 * time.Second)
	}
	switch f.Kind {
	case feishuFailedDeadline, feishuFailedExportTimeout, feishuFailedCanceled:
		return layoutErr(layoutErrTimeout).withCause(f.Err)
	case feishuFailedWikiNotDocument:
		return layoutErr(layoutErrFeishuNotDocument).withCause(f.Err)
	case feishuFailedWikiAccess:
		return layoutErr(layoutErrFeishuNotShared).withCause(f.Err)
	case feishuFailedTask:
		switch feishuExportTaskGroupOf(f.JobStatus) {
		case feishuTaskTooLarge:
			return layoutErr(layoutErrFeishuTooLarge).withCause(f.Err)
		case feishuTaskDenied, feishuTaskGone:
			return layoutErr(layoutErrFeishuNotShared).withCause(f.Err)
		case feishuTaskTimeout:
			return layoutErr(layoutErrTimeout).withCause(f.Err)
		}
	case feishuFailedAPIStatus:
		if f.HTTPStatus == http.StatusBadRequest || f.HTTPStatus == http.StatusForbidden || f.HTTPStatus == http.StatusNotFound {
			return layoutErr(layoutErrFeishuNotShared).withCause(f.Err)
		}
	}
	return layoutErr(layoutErrFeishuUnavailable).withCause(f.Err)
}
