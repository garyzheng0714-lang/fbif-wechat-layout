package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// defaultDataDir 没配存储路径时数据文件放当前目录下的 data/；各存储写盘前自己建目录。
const defaultDataDir = "data"

func main() {
	host := flag.String("host", "127.0.0.1", "API server listen address; production stays on loopback behind nginx")
	port := flag.Int("port", 9000, "API server port")
	_ = flag.String("db", "", "legacy ignored SQLite database path")
	rulesPath := flag.String("rules", rulesStorePathEnv(), "rule preset JSON store path")
	publicFlag := flag.String("public", publicDirEnv(), "static files directory; if empty falls back to ../public then public relative to cwd")
	emitRegistry := flag.Bool("emit-registry", false, "print generated public/js/rule-packs/registry.js from accountCatalog and exit")
	emitBlocks := flag.Bool("emit-blocks", false, "print generated public/js/blocks/block-registry.gen.js from blockTypeCatalog and exit")
	emitRuleDefaults := flag.Bool("emit-rule-defaults", false, "print generated public/js/rule-defaults.gen.js from the built-in rule defaults and exit")
	cmsResyncDay := flag.String("cms-resync-day", "", "one-off: re-PUT published FoodTalks homepage/source fields for this CST day (YYYY-MM-DD) and exit")
	newLayoutKeyFlag := flag.Bool("new-layout-key", false, "发一把排版接口钥匙：打印钥匙（只这一次）和填进中台「接口调用方」表的指纹，然后退出")
	flag.Parse()

	if *newLayoutKeyFlag {
		text, err := runNewLayoutKey()
		if err != nil {
			log.Fatalf("发排版接口钥匙失败：%v", err)
		}
		fmt.Print(text)
		return
	}

	// codegen：从账号单一真相源生成 registry.js（`npm run gen:registry`）。
	if *emitRegistry {
		fmt.Print(renderRegistryJS())
		return
	}
	// codegen：从区块类型单一真相源生成 block-registry.gen.js（`npm run gen:blocks`）。
	if *emitBlocks {
		fmt.Print(renderBlockRegistryJS())
		return
	}
	// codegen：从内置规则默认值生成 rule-defaults.gen.js（`npm run gen:rule-defaults`）。
	if *emitRuleDefaults {
		fmt.Print(renderRuleDefaultsJS())
		return
	}
	if day := strings.TrimSpace(*cmsResyncDay); day != "" {
		runCMSResyncAndExit(day, *rulesPath)
		return
	}

	if productionRuntime() {
		if err := validateRuntimeConfigSchema(); err != nil {
			log.Fatalf("运行配置 schema 不匹配：%v", err)
		}
	}
	if err := validateSiteURL(); err != nil {
		log.Fatalf("运行配置不对：%v", err)
	}
	loaded, intervalsLine := loadJobIntervals(tableEnv)
	intervals = loaded
	log.Printf("schedule: %s", intervalsLine)

	mux := http.NewServeMux()
	publicDir := resolvePublicDir(*publicFlag)

	// 生成物存在但漂移在所有环境都 fatal；ENV=production 时文件缺失/不可读也 fatal。
	// 本地 codegen/source-only 工作流仍允许缺文件告警，readiness 则始终如实标红。
	if err := validateGeneratedArtifactsForStartup(publicDir, productionRuntime()); err != nil {
		log.Fatalf("生成文件启动校验失败：%v", err)
	}

	// 启动期账号↔preset 挂链校验：DefaultPresetID 悬空则 fail loud（无文件依赖，纯内存比对）。
	if err := validateAccountPresetLinkage(); err != nil {
		log.Fatalf("账号 preset 挂链校验失败：%v", err)
	}

	ruleStore := newRulePresetStore(*rulesPath)
	// schema v3 起每条规则必须显式声明 baseline_id。v1/v2 存量库会按历史
	// 语义迁移；已是 v3 却缺失/指向未知基线则拒绝启动，避免运行期串台。
	if err := ruleStore.validate(); err != nil {
		log.Fatalf("规则库校验失败：%v", err)
	}

	// 谁在用只读入口给的 X-FBIF-User、调飞书用本人授权（auth_login.go）；飞书授权的后台续期只支持单实例，部署是原地重启。
	authService, err := newRuntimeAuthService(context.Background(), *rulesPath)
	if err != nil {
		log.Fatalf("登录服务启动失败：%v", err)
	}
	authService.Register(mux)
	registerFeishuDocumentRoutes(mux, authService)
	registerFeishuChatRoutes(mux, authService)

	registerImageUploadRoutes(mux, authService)

	// Article fetch (direct; non-WeChat pages without a body fall back to Jina Reader)
	mux.HandleFunc("POST /api/fetch-article", handleFetchArticleWithStore(ruleStore))

	// Article meta fetch (lightweight: title + cover image for "更多文章" cards)
	mux.HandleFunc("POST /api/fetch-article-meta", handleFetchArticleMeta)

	// Image proxy (bypass CORS for Canvas compositing)
	mux.HandleFunc("GET /api/image-proxy", handleImageProxy)

	// Legacy .doc (OLE2) → stub .docx conversion via LibreOffice + image cache
	mux.HandleFunc("POST /api/doc-to-docx", expensiveRoute(authService, docConvertCostGuard, handleDocToDocx))

	// Cached image payload for images stripped from converted docx
	mux.HandleFunc("GET /api/doc-cache/{hash}/{filename}", handleDocImageCache)

	// 网页排版时的校对：与发布流水线同一套风险检查和校对复核，只查不建单（article_check.go）。
	// 智能体入口用同一个：同一篇在编辑器里、智能体里只查一次。
	articleChecker := newArticleChecker()
	registerArticleCheckRoute(mux, authService, articleChecker)

	registerRulePresetHandlers(mux, ruleStore, authService)
	registerRuleAdminAccessHandlers(mux, authService)

	// 程序化排版 API（/api/render 代理 + /api/html-to-blocks，Bearer RENDER_TOKEN）
	registerRenderRoutes(mux)
	// 排版接口 v1（/api/layout/v1/*，flk_ 钥匙，名单在中台配置包 api_callers）：只排版，不建发布单。
	layoutAPI := newLayoutAPIFromEnv(ruleStore, authService)
	registerLayoutAPIRoutes(mux, layoutAPI)
	// 智能体入口（MCP，/mcp）：同事在 Codex、Claude Code 里授权登录后排版、校对，排好给编辑器链接；不碰任何平台。
	if err := registerAgentEntry(mux, agentDeps{
		auth:     authService,
		layout:   layoutAPI,
		checker:  articleChecker,
		stateDir: filepath.Dir(authUsersPath(*rulesPath)),
		issuer:   publishPreviewBaseURL(),
		site:     siteURL(),
	}); err != nil {
		log.Fatalf("智能体入口启动失败：%v", err)
	}

	// 发布流水线（公众号 → FoodTalks 网站）：JSON 任务存储 + 状态机 + 人审端点。
	// 机器提交使用最小权限同步凭证；人工管理使用登录会话角色，生产 HTTP 审核默认关闭。
	publishPath := publishJobsPath(*rulesPath)
	publishLock, err := acquirePublishProcessLock(publishPath)
	if err != nil {
		log.Fatalf("发布任务库进程锁获取失败：%v", err)
	}
	defer publishLock.Close()
	publishStore := newPublishJobStore(publishPath)
	deliveryPath := publishDeliverySettingsPath(*rulesPath)
	publishPipe := newPublishPipeline(publishPipelineDeps{
		store:            publishStore,
		rules:            ruleStore,
		deliverySettings: newPublishDeliverySettingsStore(deliveryPath),
		editReports:      newPublishEditReportStore(publishEditReportPath(deliveryPath)),
		publicDir:        publicDir,
		server:           true,
		auth:             authService,
	})
	if !feishuReviewerAllowlistConfigured() {
		log.Printf("publish: FEISHU_REVIEWER_OPEN_IDS 未配置；卡片审核仅在群成员模式与审核群均已配置时可用，否则 fail closed")
	}
	if !publishSyncServiceTokenConfigured() {
		log.Printf("publish: PUBLISH_SYNC_SERVICE_TOKEN 未配置，机器提交与紧凑状态接口仅允许管理员调用，readiness=false")
	}
	// 候选部署先以 DEPLOYMENT_WRITES_PAUSED=1 启动，只开放只读/健康验收；验收通过并
	// 接受该 release 后再解除暂停。这样 rollback 窗口内不会自动恢复任务、发通知或
	// 续跑不可逆外调。正常启动仍先扫描再开放 HTTP，避免与人工 retry 争抢。
	if publishWorkersPaused() {
		log.Printf("publish: 候选部署暂停态，跳过任务恢复、通知 outbox、状态推送与飞书长连接")
	} else {
		publishPipe.startPublishMonitorWake()
		publishPipe.flash.recover()
		publishPipe.contrib.recover()
		publishPipe.recoverJobs()
		publishStore.callbacks.startSending()
		publishPipe.startCMSPublicationSync()
		publishPipe.startExternalAutoDistribution()
		publishPipe.startPublishEditReport()
		publishPipe.spotchecks.start()
	}
	registerPublishRoutes(mux, publishPipe, authService)
	registerFlashRoutes(mux, publishPipe, authService)
	registerContribRoutes(mux, publishPipe, authService)
	contribSrvs := publishPipe.contrib.serve()
	// 飞书回调传输层必须显式互斥；缺失/非法配置安全回落 websocket 行为，公网
	// Webhook 精确返回 404，但 readiness=false，防止部署在含糊配置下假绿。
	feishuMode, feishuModeExplicit := registerConfiguredFeishuCallbackRoute(mux, publishPipe)
	if !feishuModeExplicit {
		log.Printf("publish: %s 未显式配置为 websocket/webhook；安全禁用公网 Webhook，readiness=false", feishuCallbackModeEnv)
	}
	if !publishWorkersPaused() && feishuMode == feishuCallbackModeWebSocket {
		maybeStartFeishuWS(publishPipe)
	}
	// 未上架预览页（M4「预览链接」裁定）：免登录但 HMAC 签名门（key=AUTH_SESSION_SECRET 派生），
	// 签名错/不存在/阶段太早一律 404（见 publish_preview.go 安全模型）。
	registerPublishPreviewRoute(mux, publishStore)

	// Kick off the in-memory image cache GC loop
	startDocImageCacheGC()

	// Health check
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		cacheStats := docImageCache.stats(time.Now())
		writeJSON(w, http.StatusOK, map[string]any{
			"status":                "ok",
			"config_schema_version": runtimeConfigSchemaVersion,
			"doc_cache_entries":     cacheStats.Entries,
			"doc_cache_bytes":       cacheStats.Bytes,
			"doc_cache_evictions":   cacheStats.Evictions,
		})
	})
	// 入口把 /api/* 交给 Go；必须在静态 FileServer
	// 前统一返回 JSON 404，避免新 API 漏登记时落到 SPA HTML 假 200。
	mux.HandleFunc("/api", handleUnknownAPI)
	mux.HandleFunc("/api/", handleUnknownAPI)

	registerChannelRoutes(mux, publicDir)
	mux.Handle("/", cacheStatic(http.FileServer(http.Dir(publicDir))))

	addr := net.JoinHostPort(*host, strconv.Itoa(*port))
	log.Printf("FBIF server listening on %s (API + static from %s)", addr, publicDir)
	srv := newHTTPServer(addr, authService.Wrap(withSecurityHeaders(mux)))
	shutdownSignal, stopSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSignals()
	shutdownHook := func(ctx context.Context) error {
		for _, contribSrv := range contribSrvs {
			_ = contribSrv.Shutdown(ctx)
		}
		return publishPipe.shutdownWorkers(ctx)
	}
	if err := serveUntilShutdown(shutdownSignal, srv, shutdownHook); err != nil {
		log.Fatal(err)
	}
}

const gracefulShutdownTimeout = 30 * time.Second

func newHTTPServer(addr string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      150 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}
}

func serveUntilShutdown(shutdownSignal context.Context, srv *http.Server, shutdownHook func(context.Context) error) error {
	errCh := make(chan error, 1)
	go func() { errCh <- srv.ListenAndServe() }()

	select {
	case err := <-errCh:
		ctx, cancel := context.WithTimeout(context.Background(), gracefulShutdownTimeout)
		defer cancel()
		if shutdownHook != nil {
			if hookErr := shutdownHook(ctx); hookErr != nil {
				return errors.Join(err, hookErr)
			}
		}
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-shutdownSignal.Done():
		log.Printf("FBIF server shutting down gracefully")
		ctx, cancel := context.WithTimeout(context.Background(), gracefulShutdownTimeout)
		defer cancel()
		shutdownErr := srv.Shutdown(ctx)
		if shutdownHook != nil {
			shutdownErr = errors.Join(shutdownErr, shutdownHook(ctx))
		}
		if shutdownErr != nil {
			_ = srv.Close()
			return fmt.Errorf("graceful shutdown: %w", shutdownErr)
		}
		err := <-errCh
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}
