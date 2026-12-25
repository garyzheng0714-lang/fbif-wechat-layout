package main

// 公众号文章发布到 FoodTalks。状态转换和恢复边界见 docs/redlines.md 第 26 条。
// FoodTalks 不允许从公开退回草稿（契约第 3 节）。无论人审还是自动审批，
// 必须先保存与当前内容匹配的批准记录。公开结果不明时只核对，重启也不能重发。

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/riskcheck"
	"fbif-wechat-layout/api/internal/statuscallback"
	"fbif-wechat-layout/api/internal/workerpool"
)

// sitePublishRulePackID 网站渠道默认排版规则包（registry 的 ft-default）。
const sitePublishRulePackID = "ft-default"

// publishRulePackContextKey 让抓取与渲染这两个既有函数签名继续保持稳定，
// 同时把一次提交选择的规则包沿着当前 worker 传下去。规则包本身会持久化在
// publishJob.RulePackID，context 只负责把它带到本次外部调用。
type publishRulePackContextKey struct{}

func normalizeSitePublishRulePackID(raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		id = sitePublishRulePackID
	}
	meta, ok := accountMetaByID(id)
	if !ok || meta.Channel != "ft" || meta.TemplateID != "foodtalks-site" {
		return "", fmt.Errorf("未知网站规则包 %q：请使用 account_catalog 中登记的 ft 规则包", id)
	}
	return id, nil
}

type publishOriginalTitleContextKey struct{}
type publishRenderProvenanceContextKey struct{}
type publishSourceNameContextKey struct{}

// publishRenderContext 渲染请求的上下文：规则包 + 原创/转载判定 + 来源号（匹配项目推文等按出处生效的拖尾方案）+ 转载声明用的原文真标题。
func publishRenderContext(ctx context.Context, rulePackID string, job publishJob) context.Context {
	ctx = withPublishRulePackID(ctx, rulePackID)
	ctx = context.WithValue(ctx, publishRenderProvenanceContextKey{}, articleProvenanceFor(job))
	if src := strings.TrimSpace(job.SourceName); src != "" {
		ctx = context.WithValue(ctx, publishSourceNameContextKey{}, src)
	}
	if title := publishOriginalTitleForRender(job); title != "" {
		ctx = context.WithValue(ctx, publishOriginalTitleContextKey{}, title)
	}
	return ctx
}

func publishSourceNameFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	src, _ := ctx.Value(publishSourceNameContextKey{}).(string)
	return strings.TrimSpace(src)
}

func publishOriginalTitleFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	title, _ := ctx.Value(publishOriginalTitleContextKey{}).(string)
	return strings.TrimSpace(title)
}

func withPublishRulePackID(ctx context.Context, rulePackID string) context.Context {
	return context.WithValue(ctx, publishRulePackContextKey{}, rulePackID)
}

func publishRulePackIDFromContext(ctx context.Context) string {
	if ctx != nil {
		if id, ok := ctx.Value(publishRulePackContextKey{}).(string); ok {
			if normalized, err := normalizeSitePublishRulePackID(id); err == nil {
				return normalized
			}
		}
	}
	return sitePublishRulePackID
}

func publishRulePackIDForJob(job publishJob) (string, error) {
	return normalizeSitePublishRulePackID(job.RulePackID)
}

// 分类、前台、自家号单子没在 env 配时的默认（变量见 runtime_config.go）。
const (
	defaultSiteCategoryIDs       = "52,58"                     // 原创：独家专栏（与 2026-07-10 冒烟一致；契约 §9：线上分类表待后端给全集）
	defaultSiteRepostCategoryIDs = "53"                        // 转载：食品新闻（2026-08-14 用户裁定 + 7 月实证，独家专栏是原创专属）
	defaultSiteFrontURL          = "https://test.foodtalks.cn" // 默认测试环境前台；生产切换只改 env
	// 自家账号清单（原创判定，规范文档 §1）：近一月库内 source_type=0 的全部来源名。
	defaultSiteOwnAccounts = "FBIF食品饮料创新,FBIF食品饮料创新论坛,FoodTalks,FBIF食品创新展"
)

const (
	publishReviewApprove = "approve"
	publishReviewReject  = "reject"
	// 阻断级风险下的强制发布（2026-08-07 用户裁定：风险阻断只当警示不当锁）。
	// 持久化时归一为 approve + ReviewForced=true，publicize 侧凭 ReviewForced 放行。
	publishReviewForceApprove = "force_approve"
)

// errStagingOutcomeUncertain 表示 CreateNews 可能已被服务端执行，调用方绝不能把任务
// 降成普通 failed 后自动重试 POST。stageStage 会尽力落 reconciliation_required；若连
// 本地写也失败，则保留此前已持久化的 staging_creating intent，交给启动扫描转人工。
var errStagingOutcomeUncertain = errors.New("FoodTalks CreateNews 结果不确定")

// errPublicizeOutcomeUncertain 表示不可逆 PUT 已进入可能外调的窗口。此后不论
// 传输报错还是本地落盘报错，都不得用普通 failed/retry 盲重放。
var errPublicizeOutcomeUncertain = errors.New("FoodTalks UpdateNews 公开结果不确定")

// errPublishContentSuperseded 表示更高权威内容在当前阶段执行期间到达；旧 worker
// 只能放弃快照并从持久化的新版本继续，不能把它记成普通失败。
var errPublishContentSuperseded = errors.New("publish content version superseded")

var errPublishDuplicateSuperseded = errors.New("publish job superseded by canonical duplicate")

// foodTalksAPI FoodTalks 发布客户端能力面（*foodTalksClient 满足；测试可注入 fake）。
type foodTalksAPI interface {
	siteReader
	CreateNews(ctx context.Context, n foodtalks.News) (int64, error)
	UpdateNews(ctx context.Context, n foodtalks.News) error
	GetNews(ctx context.Context, newsID int64) (foodtalks.NewsDetail, error)
	ListTagsByType(ctx context.Context, tagTypeID int64, keywords string) ([]foodtalks.Tag, error)
	CreateTagByName(ctx context.Context, tagTypeID int64, name string) (int64, error)
	SearchNewsByTitle(ctx context.Context, title string) ([]foodtalks.NewsListItem, error)
	SearchCompanies(ctx context.Context, keyword string) ([]foodtalks.Company, error)
}

type publishResolvedRule struct {
	AccountID  string `json:"account_id"`
	PresetID   string `json:"preset_id"`
	Revision   int    `json:"revision"`
	ConfigHash string `json:"config_hash"`
	Source     string `json:"source"`
}

type publishRenderResult struct {
	OriginalAuthor   string              `json:"original_author,omitempty"`
	HTML             string              `json:"html"`
	LayoutNotice     string              `json:"layout_notice,omitempty"`
	ResolvedRule     publishResolvedRule `json:"resolved_rule"`
	RendererBuildSHA string              `json:"renderer_build_sha"`
	OutputHash       string              `json:"output_hash"`
	Error            string              `json:"error,omitempty"`
}

func publishRenderOutputHash(html string) string {
	digest := sha256.Sum256([]byte(html))
	return fmt.Sprintf("sha256:%x", digest[:])
}

// publishPipeline 状态机执行器。函数字段的默认值在 newPublishPipeline 装配为
// 进程内复用实现，测试逐项替换。
type publishPipeline struct {
	checkReprint func(context.Context, reprintPolicyRequest) (reprintPermission, error)
	// 各项功能自己的锁、缓存和测试接缝，各在自己的文件里定义（登记表见 publish_features.go）。
	publishReviewCardState
	publishExternalState
	publishProofreadState
	publishHomeBannerState
	publishEditReportState
	publishRepostSourceState
	liveNewsEdits sync.Map // liveNewsKey → struct{}，仅在读取现稿到写回期间保留

	catalog    *siteCatalog
	spotchecks *spotcheckWorker
	store      *publishJobStore
	rules      *rulePresetStore
	// deliverySettings 是审核卡投递配置的服务端真相源。任务进入待审核时
	// 会把当前选择快照到 publishJob，后续改后台配置不会把旧卡切到别的群。
	deliverySettings *publishDeliverySettingsStore
	// publicDir 只用于 readiness 复核部署生成物；生产入口必须写入实际静态目录。
	publicDir string
	// workerPool 仅在生产入口显式启用。单元测试默认保留可注入的同步/异步
	// spawn，避免每个测试 pipeline 都创建常驻 goroutine。
	workerPool         *workerpool.Pool
	externalWorkerPool *workerpool.Pool
	// 快讯这条线（flash_pipeline.go）：没开（FLASH_ENABLED）时 nil，入口回 503。
	flash        *flashPipeline
	group        *groupPublisher
	opsMembers   opsMemberCache
	staleReviews staleReviewCleanup
	reviewTable  reviewTableWorker
	// 客户投稿装上的几条线（contrib_line.go）：中台没下发哪条线的口令和回调钥匙，哪条就不在里面、本机入口不开。
	contrib                contribLines
	manualPublishCallbacks *statuscallback.Sender
	articleChecker         *articleChecker
	// 来源出处按名称检索（type=10）的进程内短缓存。测试可预置 sourceTags。
	sourceTagsMu     sync.Mutex
	sourceTags       []foodtalks.Tag
	sourceTagsLoaded time.Time
	sourceIDByName   map[string]int64
	sourceIDCacheAt  time.Time

	// fetch 公众号 URL → publishFetchedArticle（默认复用 fetchDirectBlocksWithOptions）。
	fetch func(ctx context.Context, articleURL string) (publishFetchedArticle, error)
	// fetchWechatTitle 只取公众号文章标题与发文时间（Mote 系列链改站内用）。生产装配走
	// 轻量 HTML 抓取、读不到再走 TikHub；测试注入，避免组装层打到真实微信。
	fetchWechatTitle func(ctx context.Context, articleURL string) (wechatArticleRef, error)
	// render Block[] → 选定网站规则包内联 HTML（默认走 render_proxy 转发内核）。
	// 规则由渲染服务在每次请求内读取最新激活版本，调用方只传文章语义。
	render func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error)
	// ossUpload 整批图片 URL → OSS 转存（默认走 /api/oss-upload 的上游代理内核，urls 模式）
	ossUpload func(ctx context.Context, urls []string) (map[string]string, error)
	// reprintMediaFetch 正式站自动转载人审通过后、转存 FoodTalks 图床前下载获准原图；nil 走默认安全下载器。
	reprintMediaFetch func(ctx context.Context, rawURL string) ([]byte, error)
	// enrich AI 预填发布参数（M5，默认 aiEnrichArticle）；nil / 失败都走规则兜底，
	// WARN 不 fail job——AI 是加速器不是闸门
	enrich func(ctx context.Context, job publishJob) (publishEnrichment, error)
	// assessRisk 发布前红线风险检查；失败降级 warning 并留痕，绝不把未检查当 pass，
	// 也绝不修改 ContentHTML。
	assessRisk func(ctx context.Context, job publishJob) (riskcheck.Assessment, error)
	// foodTalks 每次任务执行现构造（凭证 env-only 运行期可变；缺配置的错误落到具体任务上）
	foodTalks func() (foodTalksAPI, error) // 正式站；按任务取用 p.siteAPI(job)
	// testFoodTalks FoodTalks 测试站（foodtalks_site.go）。
	testFoodTalks func() (foodTalksAPI, error)
	// reviewMemberName 按 open_id 读审核群里这个人的名字（自动转载核验审核人用）；测试里换成假的。
	reviewMemberName func(ctx context.Context, job publishJob, openID string) (string, error)
	// foodTalksAuth 汇总所有现建客户端的鉴权结论；nil 时监控不报凭证信号（测试装配）。
	foodTalksAuth   *foodtalks.AuthHealth
	cmsSyncInterval time.Duration
	// notify 人审群通知；nil 或返回错误都不阻断流水线——人可以查任务列表，通知只是加速器
	notify func(ctx context.Context, text string) error
	// monitorNotify P0 监控私聊；与审核群物理分开，缺配置时监控 relay 必须失败，
	// 绝不能回退到 notify 把异常、恢复或心跳发进审核群。
	monitorNotify func(ctx context.Context, card map[string]any) error
	// notifyCard 审核交互卡片发送（M4）；nil 或失败降级回 notify 文本，同样不阻断流水线
	notifyCard func(ctx context.Context, card map[string]any) error
	// notifyCardWithID 与 notifyCard 相同，但返回飞书 message_id，供同一张审核卡后续原位更新。
	// 旧注入点保留作兼容回退；生产环境优先使用带 ID 的发送器。
	notifyCardWithID func(ctx context.Context, card map[string]any) (string, error)
	// updateCard 更新当前应用发送的飞书交互卡；没有已持久化 message_id 时不调用。
	updateCard func(ctx context.Context, messageID string, card map[string]any) error
	// recallCard 撤回当前应用发送的消息；仅 card-refresh 的 resend 路径使用。
	recallCard func(ctx context.Context, messageID string) error
	// coverImgKey 封面 URL → 飞书图片素材 img_key（卡片内呈现封面用）；nil 或失败
	// 降级为卡片不带图，同样不阻断流水线
	coverImgKey func(ctx context.Context, imgURL string) (string, error)
	// spawn 异步推进入口（生产 go routine；测试注入同步执行保证确定性）
	spawn func(func())
	// externalSpawn 将分发服务的慢 HTTP（存草稿要在服务器浏览器里填稿）与 FoodTalks 主发布 worker 物理隔离；
	// 否则几个慢请求就能占满主池，使审核发布和卡片通知一起饥饿。
	externalSpawn func(func())
	// retryNotification 失败通知的延迟重试调度；测试可注入捕获回调。
	retryNotification func(time.Duration, func())
	// 搬图、排版和发布前核对共用单次延时调度。重启后由 recoverJobs 从持久状态续跑。
	retryStageLater func(time.Duration, func())
	now             func() time.Time
}

// enableBoundedWorkers 把所有发布任务和通知发送收敛到固定数量的 worker。
// 队列满时 submit 会形成背压；任务本身已经持久化，进程退出期间未执行的任务
// 会在下一次启动时由 recoverJobs 恢复。
func (p *publishPipeline) enableBoundedWorkers(workerCount, queueCapacity int) {
	pool := workerpool.New(workerCount, queueCapacity)
	externalPool := workerpool.New(2, 32)
	p.workerPool = pool
	p.externalWorkerPool = externalPool
	p.spawn = func(f func()) {
		if !pool.Submit(f) {
			log.Printf("publish: worker pool 已停止，拒绝新的异步任务")
		}
	}
	p.externalSpawn = func(f func()) {
		if !externalPool.Submit(f) {
			log.Printf("publish: external worker pool 已停止，拒绝新的外发任务")
		}
	}
}

func (p *publishPipeline) shutdownWorkers(ctx context.Context) error {
	if stop := p.reviewTable.stop; stop != nil {
		stop()
	}
	if stop := p.staleReviews.expiry.stop; stop != nil {
		stop()
	}
	if p.externalWorkerPool != nil {
		if err := p.externalWorkerPool.Shutdown(ctx); err != nil {
			return err
		}
	}
	if p.workerPool != nil {
		return p.workerPool.Shutdown(ctx)
	}
	return nil
}

func (p *publishPipeline) spawnExternalWork(f func()) {
	if p.externalSpawn != nil {
		p.externalSpawn(f)
		return
	}
	// 单测沿用可注入的同步 spawn；未启用 bounded workers 的开发模式也保持异步。
	p.spawn(f)
}

// publishPipelineDeps 发布流水线的全部依赖，构造时一次给齐，后台循环起来前不会有半装好的字段。
type publishPipelineDeps struct {
	store            *publishJobStore
	rules            *rulePresetStore
	deliverySettings *publishDeliverySettingsStore
	editReports      *publishEditReportStore
	publicDir        string
	// server 为 true（main）时再读外发账号、装快讯、客户投稿、站内查重、抽查，并把异步任务收进固定数量的
	// worker；命令行对账和单测只要核心。
	server         bool
	auth           *authService
	articleChecker *articleChecker
}

// newPublishPipeline 生产装配：全部依赖用进程内复用的默认实现。
func newPublishPipeline(deps publishPipelineDeps) *publishPipeline {
	store, rules := deps.store, deps.rules
	p := &publishPipeline{
		store:             store,
		rules:             rules,
		deliverySettings:  deps.deliverySettings,
		publicDir:         deps.publicDir,
		articleChecker:    deps.articleChecker,
		render:            renderSiteHTML,
		ossUpload:         ossUploadByURLs,
		enrich:            aiEnrichArticle,
		assessRisk:        aiAssessPublishRisk,
		foodTalksAuth:     &foodtalks.AuthHealth{},
		spawn:             func(f func()) { go f() },
		externalSpawn:     func(f func()) { go f() },
		retryNotification: func(delay time.Duration, f func()) { time.AfterFunc(delay, f) },
		retryStageLater:   func(delay time.Duration, f func()) { time.AfterFunc(delay, f) },
		now:               time.Now,
	}
	p.foodTalks = func() (foodTalksAPI, error) { return asSiteAPI[foodTalksAPI](p.sites().client(foodTalksMain)) }
	p.testFoodTalks = func() (foodTalksAPI, error) { return asSiteAPI[foodTalksAPI](p.sites().client(foodTalksTest)) }
	p.watchFoodTalksCredential()
	p.reviewMemberName = p.lookupReviewMemberName
	p.fetch = func(ctx context.Context, articleURL string) (publishFetchedArticle, error) {
		return fetchSiteArticleWithContext(ctx, rules, articleURL)
	}
	p.fetchWechatTitle = defaultFetchWechatTitle
	if n := newFeishuNotifierFromEnv(); n != nil {
		p.notify = n.send
		p.notifyCard = n.sendCard
		p.notifyCardWithID = n.sendCardWithID
		p.updateCard = n.updateCard
		p.recallCard = n.recallMessage
		p.coverImgKey = n.uploadImageByURL
	} else {
		log.Printf("publish: 飞书通知未配置（需 FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_REVIEW_CHAT_ID），审核群通知禁用")
	}
	if n := newFeishuMonitorNotifierFromEnv(); n != nil {
		p.monitorNotify = n.sendCard
	} else {
		log.Printf("publish: 监控私聊未配置（需 FEISHU_APP_ID / FEISHU_APP_SECRET / %s），监控 relay 禁用", publishMonitorFeishuUserIDEnv)
	}
	for _, f := range publishFeatures() {
		if f.install != nil {
			f.install(p, deps)
		}
	}
	if !deps.server {
		return p
	}
	// 快讯（flash_pipeline.go）：中台 FLASH_ENABLED 开了才装，没开时入口回 503。
	p.flash = newFlashPipelineFromEnv(p, deps.auth, store.Path)
	// 客户投稿（contrib_line.go）：测试线、正式线各自中台下发了口令和回调钥匙才装，投稿系统专用入口各听本机一个端口。
	p.contrib = installContribLines(p, store.Path)
	connectSiteCatalog(p)
	p.spotchecks = newSpotcheckWorker(p, intervals.spotcheck)
	p.enableBoundedWorkers(4, 128)
	if app, ok := defaultFeishuNotificationApp(); ok && foodTalksAutoOpsChatID() != "" {
		p.group = newGroupPublisher(p, app)
	}
	return p
}

// ---- source_key 归一化（幂等键，语义照抄资讯订阅仓 NormalizeSiteSourceKey）----

// normalizeSiteSourceKey 公众号文章 URL → 幂等键。
// 规范化：强制 https + 小写 host、去 fragment；长链身份只用 __biz/mid/idx。
// sn/chksm/scene 都不参与身份：同一篇文章的签名/分享上下文可变，保留会让同文重复建单；
// /s/<slug> 短链本身就是稳定定位，去全部 query。返回形如 site:https://mp.weixin.qq.com/...。
func normalizeSiteSourceKey(rawURL string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return "", fmt.Errorf("链接无法解析: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", errors.New("链接必须以 http:// 或 https:// 开头")
	}
	host := strings.ToLower(u.Hostname())
	if host != "mp.weixin.qq.com" {
		return "", errors.New("仅支持微信公众号文章链接（mp.weixin.qq.com）")
	}
	if u.User != nil || u.Port() != "" {
		return "", errors.New("公众号文章链接不得包含用户信息或自定义端口")
	}
	u.Scheme = "https"
	u.Host = host
	u.Fragment = ""
	path := strings.TrimRight(u.Path, "/")
	// /s/<slug> 的 path 已是文章稳定身份：query（哪怕长得像 __biz/mid）都可能是
	// 分享上下文，必须全丢；尾斜杠同样归一。slug 大小写保持原样。
	if strings.HasPrefix(path, "/s/") && len(path) > len("/s/") && !strings.Contains(strings.TrimPrefix(path, "/s/"), "/") {
		u.Path = path
		u.RawPath = ""
		u.RawQuery = ""
		return "site:" + u.String(), nil
	}
	u.Path = path
	u.RawPath = ""
	if u.Path != "/s" {
		return "", errors.New("仅支持微信公众号文章路径 /s 或 /s/<slug>")
	}
	q := u.Query()
	for _, required := range []string{"__biz", "mid", "idx"} {
		if strings.TrimSpace(q.Get(required)) == "" {
			return "", errors.New("长链缺少文章身份参数 __biz/mid/idx，请从公众号文章页复制完整链接")
		}
	}
	kept := url.Values{}
	for _, k := range []string{"__biz", "mid", "idx"} {
		kept.Set(k, q.Get(k))
	}
	u.RawQuery = kept.Encode() // Encode 按 key 排序，同文不同参数顺序也归一
	return "site:" + u.String(), nil
}

// publishFetchedArticle 原文抓取结果。Byline 是发布者填的结构化署名，比 AI 从正文猜
// 准确——AI 只在它为空时兜底（M7）；OriginalSourceURL 是转载稿「阅读原文」地址，网站
// 转载声明超链接优先用它；CoverURL/Digest 是公众号原封面与摘要，网站直接沿用
// （2026-10-07 用户裁定「与公众号保持一致」）。
type publishFetchedArticle struct {
	ArticlePage       bool
	Title             string
	SourceName        string
	Byline            string
	CanonicalURL      string
	OriginalSourceURL string
	BlocksJSON        string
	CoverURL          string
	Digest            string
	DeclaredOriginal  bool   // 公众号标了「原创」
	RepostedFrom      string // 用公众号「转载」功能转的：原号名
}

// fetchSiteArticleWithContext 复用编辑器的抓取主路径 fetchDirectBlocksWithOptions（含限流重试），
// 没解析出正文按失败处理。规则包从当前 worker context 进入。
func fetchSiteArticleWithContext(ctx context.Context, rules *rulePresetStore, articleURL string) (publishFetchedArticle, error) {
	rulePackID := publishRulePackIDFromContext(ctx)
	direct, err := fetchDirectBlocksWithOptions(articleURL, articleBlockOptionsForAccount(rules, rulePackID))
	if err != nil {
		return publishFetchedArticle{}, fmt.Errorf("文章抓取失败: %w", err)
	}
	if len(direct.Blocks) == 0 {
		return publishFetchedArticle{}, errors.New("未能从文章解析出内容块（链接可能已过期或被限流，请稍后重试）")
	}
	raw, err := json.Marshal(direct.Blocks)
	if err != nil {
		return publishFetchedArticle{}, fmt.Errorf("序列化内容块失败: %w", err)
	}
	return publishFetchedArticle{
		Title: direct.Title, SourceName: direct.SourceName, Byline: direct.Byline, CanonicalURL: direct.CanonicalURL, ArticlePage: direct.articlePage,
		OriginalSourceURL: direct.OriginalSourceURL, BlocksJSON: string(raw), CoverURL: direct.CoverURL, Digest: direct.Digest,
		DeclaredOriginal: direct.DeclaredOriginal, RepostedFrom: direct.RepostedFrom,
	}, nil
}

// runJob 从当前阶段推进任务直至 awaiting_review / 终态 / failed。一般阶段出错落
// failed + failed_stage 供 retry；CreateNews 和公开 PUT 一旦进入持久 intent 窗口，结果
// 不确定时必须进 reconciliation，绝不走普通 retry。
func (p *publishPipeline) submitWithRulePackAndMetadataContext(
	ctx context.Context, sourceURL, rulePackID, classification, classifier, submittedOriginalURL, flow string,
) (publishJob, bool, error) {
	return p.submitSiteURL(ctx, sourceURL, rulePackID, classification, classifier, submittedOriginalURL, flow, nil)
}

func (p *publishPipeline) submitSiteURL(ctx context.Context, sourceURL, rulePackID, classification, classifier, submittedOriginalURL, flow string, group *groupintake.Origin) (publishJob, bool, error) {
	if publishWorkersPaused() {
		return publishJob{}, false, errPublishWorkersPaused
	}
	rulePackID, err := normalizeSitePublishRulePackID(rulePackID)
	if err != nil {
		return publishJob{}, false, err
	}
	classification = strings.TrimSpace(classification)
	classifier = strings.TrimSpace(classifier)
	ctx = withPublishRulePackID(ctx, rulePackID)
	sourceKey, err := normalizeSiteSourceKey(sourceURL)
	if err != nil {
		return publishJob{}, false, err
	}
	// /s/<slug> 只在单条分享链接内部稳定，两个不同 slug 仍可能指向同一篇文章。
	// 因此短链必须先抓取页面并解析 __biz/mid/idx canonical identity，再原子建单；
	// 绝不能先创建临时 job、事后把冲突输家打成 failed。
	if publishSourceKeyIsShort(sourceKey) || group != nil {
		fetched, fetchErr := p.fetch(ctx, sourceURL)
		title, canonicalURL, fetchedOriginalURL, blocksJSON := fetched.Title, fetched.CanonicalURL, fetched.OriginalSourceURL, fetched.BlocksJSON
		if fetchErr != nil {
			return publishJob{}, false, fetchErr
		}
		if group != nil && (!fetched.ArticlePage || flow != publishFlowAutoReprint) {
			return publishJob{}, false, errGroupNotArticle
		}
		canonicalKey, keyErr := normalizeSiteSourceKey(canonicalURL)
		if keyErr != nil || publishSourceKeyIsShort(canonicalKey) {
			if keyErr != nil {
				return publishJob{}, false, fmt.Errorf("短链未解析出可验证的文章规范身份: %w", keyErr)
			}
			return publishJob{}, false, errors.New("短链未解析出 __biz/mid/idx 文章规范身份，请使用公众号文章完整链接")
		}
		if !publishSourceKeyIsShort(sourceKey) && canonicalKey != sourceKey {
			return publishJob{}, false, errors.New("原文与发送的链接不一致")
		}
		title = strings.TrimSpace(title)
		if title == "" || strings.TrimSpace(blocksJSON) == "" {
			return publishJob{}, false, errors.New("短链解析结果缺少标题或正文内容块，未创建发布任务")
		}
		seed := newPublishContentSeed(publishContentWebFetch, title, fetched.SourceName, fetched.Byline, blocksJSON, fetched.CoverURL)
		job, created, createErr := p.store.createSeeded(canonicalKey, sourceURL, func(j *publishJob) {
			j.Flow, j.FoodTalksSite = flow, foodTalksSiteMain
			if sourceKey != canonicalKey {
				j.SourceAliases = []string{sourceKey}
			}
			j.RulePackID = rulePackID
			j.Classification = classification
			j.Classifier = classifier
			applyPublishContentSeed(j, seed)
			j.OriginalSourceURL = preferOriginalSourceURL(fetchedOriginalURL, submittedOriginalURL)
			applyWechatSourceMeta(j, fetched)
			j.Group = group
			j.flow().seedIntake(j)
			if group != nil {
				j.ReviewDeliveryChatIDs = []string{group.ReviewChat()}
			}
		})
		if createErr != nil {
			return publishJob{}, false, createErr
		}
		if created {
			p.spawn(func() { p.runJob(job.ID) })
		}
		return job, created, nil
	}
	submittedOriginal := normalizeSubmittedOriginalSourceURL(submittedOriginalURL)
	job, created, err := p.store.createSeeded(sourceKey, sourceURL, func(j *publishJob) {
		j.Flow, j.FoodTalksSite = flow, foodTalksSiteMain
		j.RulePackID = rulePackID
		j.Classification = classification
		j.Classifier = classifier
		if submittedOriginal != "" {
			j.OriginalSourceURL = submittedOriginal
		}
		j.flow().seedIntake(j)
	})
	if err != nil {
		return publishJob{}, false, err
	}
	if !created && submittedOriginal != "" && !isHTTPURL(job.OriginalSourceURL) {
		updated, updateErr := p.store.Update(job.ID, func(current *publishJob) {
			if !isHTTPURL(current.OriginalSourceURL) {
				current.OriginalSourceURL = submittedOriginal
			}
		})
		if updateErr == nil {
			job = updated
		}
	}
	if created {
		p.spawn(func() { p.runJob(job.ID) })
	}
	return job, created, nil
}

func publishSourceKeyIsShort(sourceKey string) bool {
	if !strings.HasPrefix(sourceKey, "site:") {
		return false
	}
	u, err := url.Parse(strings.TrimPrefix(sourceKey, "site:"))
	if err != nil {
		return false
	}
	path := strings.TrimRight(u.Path, "/")
	return strings.HasPrefix(path, "/s/") && len(path) > len("/s/")
}

// buildSiteNews News 组装唯一入口：staging（草稿）与 publicizing（公开）都从这一个函数
// 拿同一份全量字段——PUT 是全量覆盖语义（契约 §7），两处各自组装一旦漂移，公开时缺的
// 字段会被覆盖成零值。可配项集中在此走 env，绝不散落多处硬编码。
func (p *publishPipeline) buildSiteNews(ctx context.Context, job publishJob, publishStatus int) (foodtalks.News, error) {
	if reprintOpsLine.owns(job) && job.Stage == publishStagePublicizing {
		if job.ReprintNews == nil || job.ReprintNews.Content == "" {
			return foodtalks.News{}, errors.New("缺少审核时的定稿，请重新排版审核")
		}
		news := *job.ReprintNews
		news.Content = stripReprintEditorLine(job.previewContent())
		news.PublishStatus, news.SourceID = publishStatus, job.ReprintSourceID
		// 隐藏稿和翻公开共用同一确认时间，跨日待审稿不能排回抓取当天。
		news.PublishTime = foodtalks.PublishTime(job.ReviewedAt, pipelineNow(p))
		news = applyReprintSiteMedia(news, job.ReprintSiteMedia)
		return news, nil
	}
	if (reprintOpsLine.owns(job) || job.Flow == publishFlowManualEditor) &&
		(job.Stage == publishStageUnpublishing || job.Stage == publishStageRepublishing) &&
		job.ReprintNews != nil && job.ReprintNews.Content != "" {
		news := *job.ReprintNews
		news.Content = stripReprintEditorLine(job.previewContent())
		news.PublishStatus = publishStatus
		if job.ReprintSourceID > 0 {
			news.SourceID = job.ReprintSourceID
		}
		if job.ReprintSitePublishTime != "" {
			news.PublishTime = job.ReprintSitePublishTime
		}
		if reprintOpsLine.owns(job) {
			news = applyReprintSiteMedia(news, job.ReprintSiteMedia)
		}
		return news, nil
	}
	// 来源类型、来源、分类见 siteSourceFields（原创/转载只问 publishArticleProvenance，红线 37）。
	// author 不回落 source_name：编辑部 132/163 篇作者为空、来源归 sourceName 字段。
	if leak := publishHTMLWechatTrailerLeak(job.ContentHTML); leak != "" {
		return foodtalks.News{}, fmt.Errorf("正文仍含公众号导流尾（%s），禁止写入 FoodTalks", leak)
	}
	src, err := siteSourceFields(job)
	if err != nil {
		return foodtalks.News{}, err
	}
	// 公司库关联（2026-08-17 用户裁定，规范 step2-(5)），见 applySiteCompanyLinks。
	enriched, relatedCompanyIDs := p.applySiteCompanyLinks(ctx, job)
	// Mote 系列互推链（2026-08-24 用户裁定，金标准 62285 Tazo→/news/62236）：
	// 仅 Mote/莫特文，把正文里的公众号文章链改成已发布站内稿；找不到保留原链。
	// 在公司链接之后、目录之前，锚点仍基于最终正文。
	enriched = p.rewriteMoteSeriesLinks(ctx, job, enriched)
	// 系列标签链：段首「这是我 XX系列（的）第 N 篇」声明与链到公众号合集的「XX系列」都链到系列标签页，
	// 找标签的顺序见 siteSeriesTags；Mote 文的新系列按声明名新建，用到的系列标签补进文章标签。
	newsTags := p.siteNewsTagsFor(ctx, job)
	mote := publishSiteIsMoteArticle(job)
	if !reprintOpsLine.owns(job) && p.hasSiteAPI(job) {
		if ft, ftErr := p.siteAPI(job); ftErr == nil {
			series := newSiteSeriesTags(ctx, ft, newsTags, mote)
			enriched = publishSiteLinkSeriesTags(enriched, publishJobFrontURL(job), series.id)
			newsTags = publishSiteMergeSeriesTags(newsTags, series.used)
		}
	}
	// 目录（2026-08-17 用户裁定：所有文章一视同仁，不分原创/转载——此前只给原创/Mote
	// 是误解，历史转载没目录多为人工漏掉）：字数与标题数达标即注入 h2 锚点并写 toc
	// 字段；锚点由内容哈希派生，重复组装字节一致。阈值见 publishSiteTocForContent。
	// 在公司链接注入之后计算，锚点基于最终正文。Mote 文章二级标题也进目录（2026-09-29）。
	content, toc := publishSiteTocForContent(enriched, mote)
	if reprintOpsLine.owns(job) || job.Flow == publishFlowManualEditor {
		content = stripReprintEditorLine(content)
	}
	news := foodtalks.NewsDefaults(job.Title)
	news.CoverImg = job.CoverURL // mirroring 后已是转存 OSS URL；enriching 可能换成 AI 选中图
	news.SourceType = src.sourceType
	if !reprintOpsLine.owns(job) {
		news.SourceID = p.articleSourceID(ctx, job, src.sourceName)
	}
	news.SourceName = src.sourceName
	news.PublishStatus = publishStatus
	news.Author = strings.TrimSpace(job.Author)
	news.Summary = job.Summary // M5 AI 摘要（兜底=正文前 100 字）
	// newsTags（2026-08-14 复测解除封印）：契约 §9 记载的「PUT 带标签必 500 且污染
	// 文章」已在后端修复——测试环境 7321/7322 实测 POST/PUT 带标签、重复 PUT、清空
	// 全部 code=0 且读写闭环；生产 62765 运营带标签多次编辑亦正常。所有文章解析
	// AI 标签，Mote/系列标签优先，总数最多 3 个且只解析不创建（见 siteNewsTagsFor）。
	news.NewsTags = newsTags
	news.Content = content // mirroring 后成品（图片已全部 OSS 化）；组装层再注入公司链接、Mote 系列站内链与 h2 锚点 id
	news.TOC = toc
	news.RelatedCompanyIDs = relatedCompanyIDs
	if !reprintOpsLine.owns(job) {
		news.PublishTime = foodtalks.PublishTime(job.CreatedAt, p.now())
	}
	news.PrimaryCategoryID = src.primary
	news.CategoryIDs = src.categoryIDs
	if reprintOpsLine.owns(job) && len(job.ReprintSiteMedia) > 0 {
		news = applyReprintSiteMedia(news, job.ReprintSiteMedia)
	}
	return news, nil
}

const foodTalksSourceTagCacheTTL = 10 * time.Minute

func (p *publishPipeline) articleSourceID(ctx context.Context, job publishJob, sourceName string) int64 {
	if strings.TrimSpace(sourceName) == "" {
		return 0
	}
	if ctx == nil {
		ctx = context.Background()
	}
	now := time.Now()
	if p != nil && p.now != nil {
		now = p.now()
	}
	norm := foodtalks.NormalizeSourceName(sourceName)
	// 缓存只记正式站的来源标签；测试站的稿少，每次现查，免得两站的编号混在一起。
	cacheable := publishJobOnMainSite(job)
	if p != nil && cacheable {
		p.sourceTagsMu.Lock()
		if !p.sourceTagsLoaded.IsZero() && now.Sub(p.sourceTagsLoaded) < foodTalksSourceTagCacheTTL {
			tags := p.sourceTags
			p.sourceTagsMu.Unlock()
			return foodtalks.MatchSourceID(tags, sourceName)
		}
		if !p.sourceIDCacheAt.IsZero() && now.Sub(p.sourceIDCacheAt) < foodTalksSourceTagCacheTTL {
			if id, ok := p.sourceIDByName[norm]; ok {
				p.sourceTagsMu.Unlock()
				return id
			}
		}
		p.sourceTagsMu.Unlock()
	}
	if !p.hasSiteAPI(job) {
		return 0
	}
	ft, err := p.siteAPI(job)
	if err != nil {
		log.Printf("publish: 拉取来源出处列表失败，CMS 下来源无法自动选中（%s）：%v", sourceName, err)
		return 0
	}
	tags, err := ft.ListTagsByType(ctx, foodtalks.TagTypeArticleSource, sourceName)
	if err != nil {
		log.Printf("publish: 拉取来源出处列表失败，CMS 下来源无法自动选中（%s）：%v", sourceName, err)
		return 0
	}
	id := foodtalks.MatchSourceID(tags, sourceName)
	if id == 0 {
		created, err := ft.CreateTagByName(ctx, foodtalks.TagTypeArticleSource, strings.TrimSpace(sourceName))
		if err != nil {
			log.Printf("publish: 来源出处 %q 不在 CMS 标签库，自动创建失败：%v", sourceName, err)
		} else {
			id = created
			log.Printf("publish: 来源出处 %q 已写入 CMS 标签库（id=%d）", sourceName, id)
		}
	}
	if id > 0 && cacheable {
		p.sourceTagsMu.Lock()
		if p.sourceIDByName == nil || p.sourceIDCacheAt.IsZero() || now.Sub(p.sourceIDCacheAt) >= foodTalksSourceTagCacheTTL {
			p.sourceIDByName = map[string]int64{}
			p.sourceIDCacheAt = now
		}
		p.sourceIDByName[norm] = id
		p.sourceTagsMu.Unlock()
	}
	return id
}

// siteFrontURL 前台地址（article_url 回填用），默认测试环境；生产切换只改 env。
func siteFrontURL() string {
	if v := foodTalksFrontURLSetting(); v != "" {
		return v
	}
	return defaultSiteFrontURL
}

// siteCategoryIDs 解析分类配置：第一个为主分类（primaryCategoryId），全集进 categoryIds。
func siteCategoryIDs() (int64, []int64, error) {
	raw := siteCategoryIDsSetting()
	if raw == "" {
		raw = defaultSiteCategoryIDs
	}
	return parseSiteCategoryIDs(raw, siteCategoryIDsEnv)
}

// siteCategoryIDsFor 按原创/转载分派分类（2026-08-14 用户裁定 + 7 月 256 篇实证：
// 独家专栏(52)是原创专属栏目，转载 108/120 挂食品新闻(53)；此前一刀切 52 把
// PackHorizon 等转载稿错标成独家专栏）。原创沿用 FOODTALKS_CATEGORY_IDS 现状，
// 转载走 FOODTALKS_REPOST_CATEGORY_IDS（默认 53 食品新闻）。
func siteCategoryIDsFor(sourceType int) (int64, []int64, error) {
	if sourceType != 0 {
		raw := siteRepostCategoryIDsSetting()
		if raw == "" {
			raw = defaultSiteRepostCategoryIDs
		}
		return parseSiteCategoryIDs(raw, siteRepostCategoryIDsEnv)
	}
	return siteCategoryIDs()
}

func parseSiteCategoryIDs(raw, envName string) (int64, []int64, error) {
	var ids []int64
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		id, err := strconv.ParseInt(part, 10, 64)
		if err != nil {
			return 0, nil, fmt.Errorf("分类配置 %s 非法（%q 不是数字）", envName, part)
		}
		ids = append(ids, id)
	}
	if len(ids) == 0 {
		return 0, nil, fmt.Errorf("分类配置 %s 为空：至少需要一个分类 id", envName)
	}
	return ids[0], ids, nil
}
