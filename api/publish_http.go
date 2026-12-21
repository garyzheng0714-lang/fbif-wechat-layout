package main

// publish_http.go — 发布流水线 HTTP 端点（施工图 S5）。机器提交/紧凑状态查询使用
// 独立 PUBLISH_SYNC_SERVICE_TOKEN；完整详情、重试与对账使用登录角色或 CI 专用操作令牌。
// HTTP 审核默认关闭，生产审批只接受飞书白名单审核人的持久化决策。

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/plaintext"
)

// rejectedPublishContentFields 返回请求里出现的、发布入口一律拒绝的内容类字段名。
//
// 红线（2026-08-06 用户裁定）：对外发布接口**只接收文章链接**，`site-sync` 与
// `official-sync` 同此一条，不留任何正文旁路。允许外部提交正文有两重代价：
//
//  1. 排版路径分叉。外部正文走 extractArticleBlocks（硬编码 defaultArticleBlockOptions），
//     自抓正文走 extractArticleBlocksWithOptions + articleBlockOptionsForAccount——
//     后者按账号规则包取图注阈值等参数，前者读不到。当前 rule_behavior.go 里这些
//     参数的默认值恰好等于硬编码默认值，所以差异要等有人在后台调过参数才显形；
//     但两条路径本身就不同，喂进来的还是官方 API 的二手 HTML（与网页版结构不同，
//     靠字号判定的 hasHeadingFontSize 小标题识别是否等价，无样本可证）。
//     用户报告的任务 #72 排版崩坏（长文零小标题、正文段落被排成灰色小字图注）
//     即出自这条正文路径；具体崩在哪一步未经复现，故此处只陈述机制不断言成因。
//  2. 内容可信度。外部可投递任意正文，当时 official_api/supplier 的优先级还高于
//     自抓的 web_fetch，投什么就发什么（那条投递通道已整条删除）。
//
// 因此两个入口共用这一份判定（ADR 四层模型 L1：能力代码只此一份，杜绝复制漂移）。
// 静默忽略比拒绝更危险：调用方会以为自己传的正文生效了。
func rejectedPublishContentFields(contentHTML, title, sourceName, author, coverURL string) []string {
	candidates := []struct {
		name  string
		value string
	}{
		{"content_html", contentHTML},
		{"title", title},
		{"source_name", sourceName},
		{"author", author},
		{"cover_url", coverURL},
	}
	var rejected []string
	for _, c := range candidates {
		if strings.TrimSpace(c.value) != "" {
			rejected = append(rejected, c.name)
		}
	}
	return rejected
}

// publishContentRejectionMessage 两个发布入口共用的拒绝文案：说清楚被挡的是哪些
// 字段，以及正文究竟由谁负责——让调用方能自己改对，而不是来回猜。
func publishContentRejectionMessage(rejected []string) string {
	return fmt.Sprintf(
		"本接口只接收文章链接，请移除 %s。正文、标题、来源、作者与封面一律由排版服务从原文现抓，"+
			"外部提交的内容不会被采用。", strings.Join(rejected, "、"))
}

// publishIntakeRequest 两个机器入口共用的请求体。
type publishIntakeRequest struct {
	URL               string `json:"url"`
	RulePackID        string `json:"rule_pack_id"`
	RuleID            string `json:"rule_id,omitempty"` // 兼容监控方更短的字段名；内部统一为 rule_pack_id
	ContentKind       string `json:"content_kind"`
	Classification    string `json:"classification"`
	ClassifierVersion string `json:"classifier_version"`
	// 官方接口「阅读原文」：不是正文旁路，只补出处链接。
	ContentSourceURL  string `json:"content_source_url"`
	OriginalSourceURL string `json:"original_source_url"`
	// 可选：状态一变就 POST 到这里（docs/publish-status-callback.md）；不带就和以前一样。
	StatusCallbackURL string `json:"status_callback_url"`
	// 可选：资讯订阅投递自动转载时附带的选稿理由（清洗控制字符、限 140 字，仅对 auto_reprint 落库直出飞书通知卡）。
	SelectionBasis string `json:"selection_basis"`

	// 以下字段只为「显式拒绝」而保留，绝不参与排版（红线，见 rejectedPublishContentFields）。
	// 静默忽略比拒绝更危险：调用方会以为自己传的正文生效了。
	ContentHTML string `json:"content_html"`
	Title       string `json:"title"`
	SourceName  string `json:"source_name"`
	Author      string `json:"author"`
	CoverURL    string `json:"cover_url"`

	// 只有 site-sync 读这几个字段（official-sync 的请求体里没有，传了也不认）。
	flow                          string
	rerenderLatest, refetchLatest bool
}

// publishIntake 两个机器入口各自不同的两处：怎么读请求体，建单之后怎么收尾。
// 拒正文字段、规则包、机器证据、回调地址、建单、回包都走 publishIntakeHandler 同一份。
type publishIntake struct {
	// decode 读请求体；不过时已写好 400。
	decode func(w http.ResponseWriter, r *http.Request) (publishIntakeRequest, bool)
	// settle 建单后的收尾，返回回给调用方的任务和回包；出错时已写好错误。
	settle func(w http.ResponseWriter, r *http.Request, req publishIntakeRequest, job publishJob, created bool, rulePackID string) (publishJob, map[string]any, bool)
}

func (p *publishPipeline) publishIntakeHandler(intake publishIntake) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		req, ok := intake.decode(w, r)
		if !ok {
			return
		}
		if rejected := rejectedPublishContentFields(
			req.ContentHTML, req.Title, req.SourceName, req.Author, req.CoverURL,
		); len(rejected) > 0 {
			writeError(w, http.StatusBadRequest, publishContentRejectionMessage(rejected))
			return
		}
		flow, flowErr := normalizePublishFlow(req.flow)
		if flowErr != nil {
			writeError(w, http.StatusBadRequest, flowErr.Error())
			return
		}
		rulePackID, ruleErr := normalizeSitePublishRulePackID(plaintext.FirstNonEmpty(req.RulePackID, req.RuleID))
		if ruleErr != nil {
			writeError(w, http.StatusBadRequest, ruleErr.Error())
			return
		}
		machineRequest := strings.TrimSpace(r.Header.Get(publishSyncServiceHeader)) != ""
		if machineRequest {
			// 正文入口已关闭，机器提交恒为 URL-only，证据校验不再看正文。
			if evidenceErr := validatePublishMachineEvidence(req.ContentKind, req.Classification, req.ClassifierVersion); evidenceErr != nil {
				writeError(w, http.StatusUnprocessableEntity, evidenceErr.Error())
				return
			}
		}
		callbackURL, callbackErr := publishStatusCallbackTarget(req.StatusCallbackURL)
		if callbackErr != nil {
			writeError(w, http.StatusBadRequest, callbackErr.Error())
			return
		}
		job, created, err := p.submitWithRulePackAndMetadataContext(
			r.Context(), req.URL, rulePackID, req.Classification, req.ClassifierVersion,
			plaintext.FirstNonEmpty(req.ContentSourceURL, req.OriginalSourceURL), flow)
		if errors.Is(err, errPublishFlowConflict) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error(), "code": "flow_conflict"})
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		job, response, ok := intake.settle(w, r, req, job, created, rulePackID)
		if !ok {
			return
		}
		if !registerPublishStatusCallback(w, p, &job, callbackURL, response) {
			return
		}
		writePublishIntakeResponse(w, job, created, response)
	}
}

func writePublishIntakeResponse(w http.ResponseWriter, job publishJob, created bool, response map[string]any) {
	response["job"] = newPublishSyncJobSummary(job)
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	writeJSON(w, status, response)
}

// siteSyncIntake 资讯订阅与同步中心的提交口：可带 flow、可要求按最新规则重排或重抓。
func siteSyncIntake(p *publishPipeline) publishIntake {
	return publishIntake{
		decode: func(w http.ResponseWriter, r *http.Request) (publishIntakeRequest, bool) {
			var body struct {
				publishIntakeRequest
				RerenderLatest bool `json:"rerender_latest"`
				RefetchLatest  bool `json:"refetch_latest"`
				// 可选：auto_reprint=资讯订阅的自动转载（publish_reprint.go）；不带就和以前一样。
				Flow string `json:"flow"`
			}
			// 只收链接，正文入口关闭 → body 上限从 8MB 收到 64KB，超限即 400。
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil || body.URL == "" {
				writeError(w, http.StatusBadRequest, "url is required")
				return publishIntakeRequest{}, false
			}
			req := body.publishIntakeRequest
			req.flow, req.rerenderLatest, req.refetchLatest = body.Flow, body.RerenderLatest, body.RefetchLatest
			return req, true
		},
		settle: func(w http.ResponseWriter, r *http.Request, req publishIntakeRequest, job publishJob, created bool, rulePackID string) (publishJob, map[string]any, bool) {
			explicitRulePack := strings.TrimSpace(req.RulePackID) != "" || strings.TrimSpace(req.RuleID) != ""
			if !created && explicitRulePack && plaintext.FirstNonEmpty(job.RulePackID, sitePublishRulePackID) != rulePackID && !req.rerenderLatest {
				writeError(w, http.StatusConflict, fmt.Sprintf("同一原文已绑定规则包 %q；如需切换规则，请同时设置 rerender_latest=true", plaintext.FirstNonEmpty(job.RulePackID, sitePublishRulePackID)))
				return job, nil, false
			}
			var err error
			rerendered := false
			if (req.rerenderLatest || req.refetchLatest) && !created {
				rerenderPackID := rulePackID
				if !explicitRulePack {
					rerenderPackID = plaintext.FirstNonEmpty(job.RulePackID, sitePublishRulePackID)
				}
				if req.refetchLatest {
					job, err = p.refetchLatestWithRulePack(r.Context(), job.ID, rerenderPackID)
				} else if !explicitRulePack {
					job, err = p.rerenderLatest(job.ID)
				} else {
					job, err = p.rerenderLatestWithRulePack(job.ID, rerenderPackID)
				}
				if err != nil {
					writeError(w, http.StatusConflict, err.Error())
					return job, nil, false
				}
				rerendered = true
			}
			basis := sanitizeSelectionBasis(req.SelectionBasis)
			needBasis := job.Flow == publishFlowAutoReprint && basis != ""
			if req.Classification != "" || needBasis {
				job, err = p.store.Update(job.ID, func(current *publishJob) {
					if req.Classification != "" && (current.Classification == "" || current.Classification == "unknown") {
						current.Classification = req.Classification
						current.Classifier = req.ClassifierVersion
					}
					if needBasis {
						current.SelectionBasis = basis
					}
				})
				if err != nil {
					writeError(w, http.StatusInternalServerError, err.Error())
					return job, nil, false
				}
			}
			return job, map[string]any{"existing": !created, "rerendered": rerendered}, true
		},
	}
}

// officialSyncIntake 微信官方接口线的提交口：分类钉成 ordinary_confirmed（见路由处注释）。
func officialSyncIntake(p *publishPipeline) publishIntake {
	return publishIntake{
		decode: func(w http.ResponseWriter, r *http.Request) (publishIntakeRequest, bool) {
			var req publishIntakeRequest
			// 只收链接，正文入口关闭 → body 上限从 8MB 收到 64KB，超限即 400。
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
				writeError(w, http.StatusBadRequest, "invalid JSON: "+err.Error())
				return req, false
			}
			if strings.TrimSpace(req.URL) == "" {
				writeError(w, http.StatusBadRequest, "url is required")
				return req, false
			}
			return req, true
		},
		settle: func(w http.ResponseWriter, _ *http.Request, req publishIntakeRequest, job publishJob, created bool, _ string) (publishJob, map[string]any, bool) {
			classifier := strings.TrimSpace(req.ClassifierVersion)
			if classifier == "" {
				classifier = "wechat-official-api-v1"
			}
			job, err := p.store.Update(job.ID, func(current *publishJob) {
				current.Classification = "ordinary_confirmed"
				current.Classifier = classifier
			})
			if err != nil {
				writeError(w, http.StatusInternalServerError, err.Error())
				return job, nil, false
			}
			return job, map[string]any{"existing": !created}, true
		},
	}
}

// withHTTPReviewEnabled HTTP 审核默认关着，关着时先回 404，不露这条接口要不要登录。
func withHTTPReviewEnabled(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !publishHTTPReviewEnabled() {
			http.NotFound(w, r)
			return
		}
		next(w, r)
	}
}

func registerPublishRoutes(mux *http.ServeMux, p *publishPipeline, authServices ...*authService) {
	var auth *authService
	if len(authServices) > 0 {
		auth = authServices[0]
	}
	registerPublishFeatureRoutes(mux, p, auth)
	registerSiteEditorPublishRoutes(mux, p, auth)
	registerEditorFeedbackRoutes(mux, p, auth)
	mux.HandleFunc("GET /api/publish/readiness", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, currentPublishReadiness(p))
	}))

	// 提交同步任务：source_key 幂等（已有未终态 job 返回它）→ 建 job → goroutine 异步推进。
	mux.HandleFunc("POST /api/publish/site-sync", withSubmitOrAdmin(auth, p.publishIntakeHandler(siteSyncIntake(p))))

	// 微信官方来源的已发布文章提交口。**只接收链接**（红线，见
	// rejectedPublishContentFields）：正文由排版服务按 rule_pack_id 现抓现排，与
	// 用户在网页工具粘链接完全同一条解析路径，杜绝二手 HTML 造成的排版失真。
	//
	// 与 site-sync 的唯一区别是身份证据：调用方已用官方草稿类型确认这是普通图文，
	// 因此这里把 classification 钉成 ordinary_confirmed，防止小绿书/图集误投
	// （红线 29 fail closed）。除此之外两个入口的排版行为必须一致。
	mux.HandleFunc("POST /api/publish/official-sync", withSubmitOrAdmin(auth, p.publishIntakeHandler(officialSyncIntake(p))))

	// 同步中心批量读取紧凑状态。只返回跨系统编排所需字段，不返回正文、blocks、
	// 图片映射、风险模型原文或通知载荷。
	mux.HandleFunc("POST /api/publish/sync-status", withSubmitOrAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			JobIDs []int64 `json:"job_ids"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		if len(req.JobIDs) == 0 || len(req.JobIDs) > 200 {
			writeError(w, http.StatusBadRequest, "job_ids must contain 1 to 200 ids")
			return
		}
		wanted := make(map[int64]struct{}, len(req.JobIDs))
		for _, id := range req.JobIDs {
			if id <= 0 {
				writeError(w, http.StatusBadRequest, "job_ids must be positive integers")
				return
			}
			wanted[id] = struct{}{}
		}
		jobs, err := p.store.All()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		summaries := make([]publishSyncJobSummary, 0, len(wanted))
		found := make(map[int64]struct{}, len(wanted))
		for _, job := range jobs {
			if _, ok := wanted[job.ID]; !ok {
				continue
			}
			summaries = append(summaries, newPublishSyncJobSummary(job))
			found[job.ID] = struct{}{}
		}
		missing := make([]int64, 0)
		for _, id := range req.JobIDs {
			if _, ok := found[id]; !ok {
				missing = append(missing, id)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"jobs": summaries, "missing_ids": missing})
	}))

	mux.HandleFunc("GET /api/publish/jobs", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		limit := 20
		if v := r.URL.Query().Get("limit"); v != "" {
			if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 200 {
				limit = n
			}
		}
		jobs, err := p.store.list(limit)
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
	}))

	// 管理后台「失败任务」：列出所有停在 failed 的任务，供网页上点重试 / 放弃。
	mux.HandleFunc("GET /api/publish/failed-jobs", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		jobs, err := p.store.All()
		if err != nil {
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}
		out := []publishFailedJobSummary{}
		for i := len(jobs) - 1; i >= 0; i-- {
			if jobs[i].Stage != publishStageFailed {
				continue
			}
			out = append(out, publishFailedJobSummary{
				publishSyncJobSummary: newPublishSyncJobSummary(jobs[i]),
				Abandonable:           publishJobAbandonable(jobs[i]),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"jobs": out})
	}))

	mux.HandleFunc("GET /api/publish/jobs/{id}", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.store.ByID(id)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	}))

	// 人审：approve 只原子落 publicizing/授权凭据并立即返回，后台 worker 执行唯一
	// 不可逆的翻公开动作；reject 置终态。仅 awaiting_review 可操作。
	mux.HandleFunc("POST /api/publish/jobs/{id}/review", withHTTPReviewEnabled(withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var req struct {
			Action string `json:"action"`
			Reason string `json:"reason"`
			Note   string `json:"reject_note"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		reviewer := publishHTTPReviewerOpenID()
		if !feishuReviewerAllowed(reviewer) {
			writeError(w, http.StatusServiceUnavailable, "HTTP review reviewer is not configured in the reviewer allowlist")
			return
		}
		job, err := p.reviewWithRiskVersion(r.Context(), id, req.Action, reviewer, "", reviewRefusal{req.Reason, req.Note})
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": job})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	})))

	mux.HandleFunc("POST /api/publish/jobs/{id}/unpublish", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var req struct {
			LifecycleVersion string `json:"lifecycle_version"`
			Reason           string `json:"reason"`
		}
		if r.Body != nil {
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
				writeError(w, http.StatusBadRequest, "invalid JSON")
				return
			}
		}
		job, err := p.requestUnpublish(id, requestActor(r, auth).openIDOr("admin"), req.LifecycleVersion, req.Reason)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": job})
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]any{"job": job})
	}))

	mux.HandleFunc("POST /api/publish/jobs/{id}/republish", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var req struct {
			LifecycleVersion string `json:"lifecycle_version"`
		}
		if r.Body != nil {
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
				writeError(w, http.StatusBadRequest, "invalid JSON")
				return
			}
		}
		job, err := p.requestRepublish(id, requestActor(r, auth).openIDOr("admin"), req.LifecycleVersion)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": job})
			return
		}
		writeJSON(w, http.StatusAccepted, map[string]any{"job": job})
	}))

	// failed 任务从 failed_stage 续跑（异步）。
	mux.HandleFunc("POST /api/publish/jobs/{id}/retry", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.retry(id)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": job})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	}))

	// 按任务编号用已存 blocks 走最新规则重排。短链原文过期时 site-sync
	// 会在建单前去解析 __biz/mid/idx 并 400，这条入口不回源，专给待审/可重排失败单续跑。
	mux.HandleFunc("POST /api/publish/jobs/{id}/rerender-latest", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.rerenderLatest(id)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "rerendered": true})
	}))

	// 测试站时期的存量待审单：正式站上同一资讯 id 已是另一篇文章。
	// 先摘掉旧锚点，再按已存正文块重排并在当前环境新建隐藏草稿。
	mux.HandleFunc("POST /api/publish/jobs/{id}/restage-current", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		job, err := p.restageCurrentAndRerender(id)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "restaged": true, "rerendered": true})
	}))

	// 无法继续的失败单结案：原文失效或测试站旧锚点不再处理。结案后不再点亮 24 小时失败铃。
	mux.HandleFunc("POST /api/publish/jobs/{id}/abandon", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var req struct {
			Reason string `json:"reason"`
		}
		if r.Body != nil {
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
				writeError(w, http.StatusBadRequest, "invalid JSON")
				return
			}
		}
		job, err := p.abandonFailedJob(id, req.Reason)
		if err != nil {
			writeJSON(w, http.StatusConflict, map[string]any{"error": err.Error(), "job": newPublishSyncJobSummary(job)})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": newPublishSyncJobSummary(job), "abandoned": true})
	}))

	// CreateNews 结果不确定态的人工对账。运营在 FoodTalks 后台核对后，只能二选一：
	// 回填已存在 news id；或明确确认未创建，才重新进入 staging 发起新 POST。
	mux.HandleFunc("POST /api/publish/jobs/{id}/reconcile", withPublishAdmin(auth, func(w http.ResponseWriter, r *http.Request) {
		if !requireDeploymentWritesActive(w) {
			return
		}
		id, ok := publishJobIDFromPath(w, r)
		if !ok {
			return
		}
		var req struct {
			FoodTalksNewsID       int64 `json:"foodtalks_news_id"`
			ConfirmNotCreated     bool  `json:"confirm_not_created"`
			ConfirmPublished      bool  `json:"confirm_published"`
			ConfirmNotPublished   bool  `json:"confirm_not_published"`
			ConfirmOffline        bool  `json:"confirm_offline"`
			ConfirmStillPublished bool  `json:"confirm_still_published"`
			ConfirmStillOffline   bool  `json:"confirm_still_offline"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid JSON")
			return
		}
		var job publishJob
		var err error
		current, loadErr := p.store.ByID(id)
		if loadErr != nil {
			writeError(w, http.StatusNotFound, loadErr.Error())
			return
		}
		switch current.Stage {
		case publishStageUnpublishReconciliationRequired:
			job, err = p.reconcileUnpublish(id, req.ConfirmOffline, req.ConfirmStillPublished)
		case publishStageRepublishReconciliationRequired:
			job, err = p.reconcileRepublish(id, req.ConfirmPublished, req.ConfirmStillOffline)
		case publishStagePublicizeReconciliationRequired:
			job, err = p.reconcilePublicize(id, req.ConfirmPublished, req.ConfirmNotPublished)
		default:
			job, err = p.reconcileStaging(id, req.FoodTalksNewsID, req.ConfirmNotCreated)
		}
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "job": job})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	}))
}

// registerPublishStatusCallback 两个提交口共用：带了回调地址就登记到任务上（登记即推一次当前状态），
// 并在响应里回显 status_callback_url，调用方据此确认这边认了这个字段。没带什么都不做。
func registerPublishStatusCallback(w http.ResponseWriter, p *publishPipeline, job *publishJob, callbackURL string, response map[string]any) bool {
	if callbackURL == "" {
		return true
	}
	registered, err := p.store.registerStatusCallback(job.ID, callbackURL)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return false
	}
	*job = registered
	response["status_callback_url"] = callbackURL
	return true
}

type publishSyncJobSummary struct {
	*OpsSummary
	ID                   int64               `json:"id"`
	SourceKey            string              `json:"source_key"`
	SourceURL            string              `json:"source_url"`
	Title                string              `json:"title,omitempty"`
	RulePackID           string              `json:"rule_pack_id"`
	Stage                string              `json:"stage"`
	FailedStage          string              `json:"failed_stage,omitempty"`
	Error                string              `json:"error,omitempty"`
	FoodTalksNewsID      int64               `json:"foodtalks_news_id,omitempty"`
	ArticleURL           string              `json:"article_url,omitempty"`
	PublishedAt          string              `json:"published_at,omitempty"`
	UnpublishedAt        string              `json:"unpublished_at,omitempty"`
	UnpublishWindowHours int                 `json:"unpublish_window_hours,omitempty"`
	UnpublishWindowUntil string              `json:"unpublish_window_until,omitempty"`
	PublicationAction    string              `json:"publication_action,omitempty"`
	PublicationActor     string              `json:"publication_actor,omitempty"`
	PublicationActionAt  string              `json:"publication_action_at,omitempty"`
	SupersededByJobID    int64               `json:"superseded_by_job_id,omitempty"`
	ReviewAction         string              `json:"review_action,omitempty"`
	ReviewedBy           string              `json:"reviewed_by,omitempty"`
	ReviewedAt           string              `json:"reviewed_at,omitempty"`
	EditedBy             string              `json:"edited_by,omitempty"`
	EditFields           []string            `json:"edit_fields,omitempty"`
	EditSummary          *publishEditSummary `json:"edit_summary,omitempty"`
	Flow                 string              `json:"flow,omitempty"`           // 建单时定下的流程，调用方据此核对标记生效了
	FoodTalksSite        string              `json:"foodtalks_site,omitempty"` // 自动转载明写 production；普通文章沿用原值
	CreatedAt            string              `json:"created_at"`
	UpdatedAt            string              `json:"updated_at"`
	Retryable            bool                `json:"retryable"`
	RetryBlockReason     string              `json:"retry_block_reason,omitempty"`
	ReconcileRequired    bool                `json:"reconcile_required"`
	AvailableActions     []string            `json:"available_actions"`
}

type publishFailedJobSummary struct {
	publishSyncJobSummary
	Abandonable bool `json:"abandonable"`
}

func newPublishSyncJobSummary(job publishJob) publishSyncJobSummary {
	now := time.Now().UTC()
	retryable, retryBlockReason := publishJobRetryability(job, now)
	reconcileRequired := publishStageClassOf(job.Stage).needsReconcile()
	actions := make([]string, 0, 1)
	switch {
	case retryable:
		actions = append(actions, "retry")
	case reconcileRequired:
		actions = append(actions, "reconcile")
	case job.Stage == publishStageAwaitingReview:
		actions = append(actions, "review_in_feishu")
	case publishUnpublishAvailable(job, now):
		actions = append(actions, "unpublish")
	case job.Stage == publishStageOffline && validPersistedPublishApproval(job):
		actions = append(actions, "republish")
	case job.Stage == publishStageSupersededDuplicate && job.SupersededByJobID > 0:
		actions = append(actions, "open_winner")
	}
	site, newsID := job.FoodTalksSite, job.FoodTalksNewsID
	if job.retiredOps() {
		site, actions, retryable = foodTalksTest.name, nil, false
	} else if reprintOpsLine.owns(job) {
		site = foodTalksMain.name
		if job.PublishedAt == "" {
			newsID = 0
		}
	}
	editFields := normalizePublishEditFields(job.EditFields)
	var editSummary *publishEditSummary
	if !job.EditSummary.isZero() {
		cp := *job.EditSummary
		editSummary = &cp
	}
	editedBy := strings.TrimSpace(job.EditedBy)
	if len(editFields) == 0 && editSummary == nil {
		editedBy = ""
	}
	return publishSyncJobSummary{
		OpsSummary: job.flow().opsSummary(job),
		ID:         job.ID, SourceKey: job.SourceKey, SourceURL: job.SourceURL, Title: job.Title,
		RulePackID: plaintext.FirstNonEmpty(job.RulePackID, sitePublishRulePackID),
		Stage:      job.Stage, FailedStage: job.FailedStage, Error: plaintext.TruncateRunes(job.Error, 500),
		FoodTalksNewsID: newsID, ArticleURL: job.ArticleURL,
		PublishedAt: job.PublishedAt, UnpublishedAt: job.UnpublishedAt,
		UnpublishWindowHours: job.UnpublishWindowHours, UnpublishWindowUntil: job.UnpublishWindowUntil,
		PublicationAction: job.PublicationAction, PublicationActor: job.PublicationActor,
		PublicationActionAt: job.PublicationActionAt,
		SupersededByJobID:   job.SupersededByJobID,
		ReviewAction:        job.ReviewAction, ReviewedBy: job.ReviewedBy, ReviewedAt: job.ReviewedAt,
		EditedBy: editedBy, EditFields: editFields, EditSummary: editSummary,
		Flow: job.Flow, FoodTalksSite: site,
		CreatedAt: job.CreatedAt, UpdatedAt: job.UpdatedAt, Retryable: retryable,
		RetryBlockReason: retryBlockReason, ReconcileRequired: reconcileRequired,
		AvailableActions: actions,
	}
}

func publishJobIDFromPath(w http.ResponseWriter, r *http.Request) (int64, bool) {
	return adminPathID(w, r, false, "任务")
}

// 修复、重同步一类管理接口（同步公众号封面摘要、重抓原文、更新第三方平台、补链接、补记后台已发、修导流尾、CMS 重推、
// 校对提醒、手改周报）共用下面三步。各接口先查什么、做不成回什么状态码、dry_run 在查询串还是请求体、暂停时让不让 dry run
// 仍各写各的，整理前的样子钉在 publish_admin_endpoints_test.go 那张表上。

// adminDryRun ?dry_run=1：只看不做。
func adminDryRun(r *http.Request) bool { return r.URL.Query().Get("dry_run") == "1" }

// adminPathID 要写的接口（writes）先看写入有没有暂停，再取路径里的 {id}；what 是报错里的叫法（任务、资讯）。
func adminPathID(w http.ResponseWriter, r *http.Request, writes bool, what string) (int64, bool) {
	if writes && !requireDeploymentWritesActive(w) {
		return 0, false
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, what+" id 必须是正整数")
		return 0, false
	}
	return id, true
}

// writeAdminRefused 做不成：回 refused 和 {"error": 原因, key: value}。
func writeAdminRefused(w http.ResponseWriter, refused int, err error, key string, value any) {
	writeJSON(w, refused, map[string]any{"error": err.Error(), key: value})
}
