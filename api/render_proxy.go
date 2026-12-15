package main

// render_proxy.go — 程序化排版 API（供 FBIF 资讯订阅一键发布流水线调用）。
//   POST /api/render          → 薄代理到本机 Node 渲染服务（render-service/，生产渲染器 headless 复用）
//   POST /api/html-to-blocks  → 复用 extractArticleBlocks：文章 HTML → 中立 Block[]
// 两端点均要求 Authorization: Bearer $RENDER_TOKEN；缺配置时 fail loud 拒答。
// 背景与决策见 WORKLOG-render-api.md。

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const defaultRenderServiceURL = "http://127.0.0.1:19091"

var errRenderBodyTooLarge = fmt.Sprintf("请求体过大（最大 %d MiB）", maxArticlePageBytes>>20)

func renderToken() string {
	return strings.TrimSpace(os.Getenv("RENDER_TOKEN"))
}

func renderServiceURL() string {
	if v := strings.TrimSpace(os.Getenv("RENDER_SERVICE_URL")); v != "" {
		return strings.TrimRight(v, "/")
	}
	return defaultRenderServiceURL
}

// requireRenderToken 校验 Bearer token；RENDER_TOKEN 未配置时拒绝服务而非裸奔
// （同运行期服务凭证的缺配置哲学）。
func requireRenderToken(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := renderToken()
		if token == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "RENDER_TOKEN 未配置：渲染 API 拒绝无鉴权提供服务"})
			return
		}
		if r.Header.Get("Authorization") != "Bearer "+token {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next(w, r)
	}
}

func registerRenderRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/render", requireRenderToken(handleRenderProxy))
	mux.HandleFunc("POST /api/html-to-blocks", requireRenderToken(handleHTMLToBlocks))
}

// newRenderServiceRequest 渲染服务转发内核：构造发往 Node 渲染服务 /render 的请求。
// /api/render 薄代理与发布流水线 rendering 阶段共用这一份（ADR 四层模型 L1：能力代码
// 只此一份，差异只以参数进入），杜绝第二套转发实现漂移。
func newRenderServiceRequest(ctx context.Context, body []byte, authorization string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, renderServiceURL()+"/render", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", authorization)
	return req, nil
}

// renderServiceHTTPClient 渲染服务专用 HTTP 客户端（60s 超时，与历史行为一致）。
func renderServiceHTTPClient() *http.Client {
	return &http.Client{Timeout: 60 * time.Second}
}

// handleRenderProxy 原样转发请求体到本机 Node 渲染服务。渲染服务未就绪时返回明确 502
// （调用方据此把发布任务置为 failed，提示「排版服务未就绪」，不得挂起）。
func handleRenderProxy(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxArticlePageBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": errRenderBodyTooLarge})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "读取请求体失败: " + err.Error()})
		return
	}
	req, err := newRenderServiceRequest(r.Context(), body, r.Header.Get("Authorization"))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	resp, err := renderServiceHTTPClient().Do(req)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "渲染服务未就绪（render-service 未启动或不可达）: " + err.Error()})
		return
	}
	defer resp.Body.Close()
	respBody, err := readBoundedBody(resp.Body, maxArticlePageBytes)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "渲染服务响应过大或读取失败"})
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(respBody)
}

// handleHTMLToBlocks 文章 HTML → 中立 Block[]，供无原文 URL（或抓取失败）的调用方降级使用。
// 输出形状对齐 /api/fetch-article 的主路径（title/blocks/author），可直接喂 /api/render。
func handleHTMLToBlocks(w http.ResponseWriter, r *http.Request) {
	var req struct {
		HTML string `json:"html"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxArticlePageBytes)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": errRenderBodyTooLarge})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体不是合法 JSON: " + err.Error()})
		return
	}
	if strings.TrimSpace(req.HTML) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "html 不能为空"})
		return
	}
	title, blocks, author := extractArticleBlocks(req.HTML)
	writeJSON(w, http.StatusOK, map[string]any{
		"title":  title,
		"blocks": blocks,
		"author": author,
	})
}

// renderSiteHTML 发布流水线的排版（复用上面的转发内核）；自动发布强制 latest 模式，
// 由 Node 在每次请求内读取选定规则包的最新激活规则，不接受任务内旧快照。
func renderSiteHTML(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
	return renderSiteHTMLForPack(ctx, publishRulePackIDFromContext(ctx), title, source, blocksJSON, isRepost)
}

func renderSiteHTMLForPack(ctx context.Context, rulePackID, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
	rulePackID, err := normalizeSitePublishRulePackID(rulePackID)
	if err != nil {
		return publishRenderResult{}, err
	}
	request := map[string]any{
		"title":    title,
		"source":   source,
		"blocks":   json.RawMessage(blocksJSON),
		"isRepost": isRepost,
		"packId":   rulePackID,
		"ruleMode": "latest",
	}
	if originalTitle := publishOriginalTitleFromContext(ctx); originalTitle != "" {
		request["originalTitle"] = originalTitle
	}
	if provenance, ok := ctx.Value(publishRenderProvenanceContextKey{}).(articleProvenance); ok {
		request["provenance"] = provenance
	}
	return callRenderService(ctx, request)
}

// callRenderService 进程内调渲染服务（render-service/server.mjs → render.mjs renderArticle），请求字段照 renderArticle。
func callRenderService(ctx context.Context, request map[string]any) (publishRenderResult, error) {
	token := renderToken()
	if token == "" {
		return publishRenderResult{}, errors.New("RENDER_TOKEN 未配置：无法调用渲染服务")
	}
	payload, err := json.Marshal(request)
	if err != nil {
		return publishRenderResult{}, fmt.Errorf("序列化渲染请求失败: %w", err)
	}
	req, err := newRenderServiceRequest(ctx, payload, "Bearer "+token)
	if err != nil {
		return publishRenderResult{}, err
	}
	resp, err := renderServiceHTTPClient().Do(req)
	if err != nil {
		return publishRenderResult{}, publishRenderUnavailable("渲染服务未就绪（render-service 未启动或不可达）: %w", err)
	}
	defer resp.Body.Close()
	body, err := readBoundedBody(resp.Body, maxArticlePageBytes)
	if err != nil {
		return publishRenderResult{}, fmt.Errorf("读渲染服务响应失败: %w", err)
	}
	var out publishRenderResult
	jsonErr := json.Unmarshal(body, &out)
	if resp.StatusCode >= 500 {
		detail := out.Error
		if jsonErr != nil || detail == "" {
			detail = truncateRunes(strings.TrimSpace(string(body)), 200)
		}
		return publishRenderResult{}, publishRenderUnavailable("渲染服务错误（HTTP %d）: %s", resp.StatusCode, detail)
	}
	if jsonErr != nil {
		return publishRenderResult{}, fmt.Errorf("渲染服务响应异常（HTTP %d）: %w", resp.StatusCode, jsonErr)
	}
	if resp.StatusCode != http.StatusOK {
		if out.Error != "" {
			return publishRenderResult{}, fmt.Errorf("渲染服务错误（HTTP %d）: %s", resp.StatusCode, out.Error)
		}
		return publishRenderResult{}, fmt.Errorf("渲染服务错误（HTTP %d）", resp.StatusCode)
	}
	if strings.TrimSpace(out.HTML) == "" {
		return publishRenderResult{}, errors.New("渲染服务返回空 HTML")
	}
	return out, nil
}
