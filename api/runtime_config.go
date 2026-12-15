package main

// runtime_config.go — 本服务读的全部环境变量：一个变量一个读取函数，按用途分组，变量名就写在读它的地方旁边。
// 每次调用现读、不在启动时缓存：中台的值每次启动定下，测试逐个 t.Setenv。别的文件不直接读环境变量
// （TestEnvReadOnlyInRuntimeConfig 守着）；按表取名的两组（投稿两条线 contrib_line.go、后台循环间隔 job_intervals.go）
// 经 tableEnv 读，表本身就是那两组变量的单子。
// 同一个变量两处读法本来就不一样的（WECHAT_UPLOAD_ENDPOINT、LIBREOFFICE_URL/TOKEN），照旧各读各的，函数名上写明。

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

// envOn 开关：1、true、yes、on（去空白、不分大小写）算开，别的都算关。
func envOn(raw string) bool {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// envURL 地址：去空白和结尾的斜杠。
func envURL(raw string) string { return strings.TrimRight(strings.TrimSpace(raw), "/") }

// tableEnv 按表取名的变量，只给文件头说的那两张表用（测试守着）。
func tableEnv(name string) string { return os.Getenv(name) }

// ---- 部署与运行 ----

const (
	runtimeEnvironmentEnv      = "ENV"
	runtimeConfigSchemaEnv     = "FBIF_CONFIG_SCHEMA_VERSION"
	runtimeConfigSchemaVersion = "1"
	deploymentWritesPausedEnv  = "DEPLOYMENT_WRITES_PAUSED"
	foodTalksExpectedTargetEnv = "FOODTALKS_EXPECTED_TARGET"
)

// productionRuntime 正式环境（ENV=production）：缺关键配置就不启动。
func productionRuntime() bool {
	return strings.EqualFold(strings.TrimSpace(os.Getenv(runtimeEnvironmentEnv)), "production")
}

type runtimeConfigSchemaStatus struct {
	Expected string `json:"expected"`
	Actual   string `json:"actual"`
	Matches  bool   `json:"matches"`
}

func currentRuntimeConfigSchemaStatus() runtimeConfigSchemaStatus {
	actual := strings.TrimSpace(os.Getenv(runtimeConfigSchemaEnv))
	return runtimeConfigSchemaStatus{
		Expected: runtimeConfigSchemaVersion,
		Actual:   actual,
		Matches:  actual == runtimeConfigSchemaVersion,
	}
}

func validateRuntimeConfigSchema() error {
	status := currentRuntimeConfigSchemaStatus()
	if !status.Matches {
		return fmt.Errorf("%s=%q, expected %s", runtimeConfigSchemaEnv, status.Actual, status.Expected)
	}
	return nil
}

// publishWorkersPaused 部署验收的暂停态（红线 27）：写操作与后台 worker 都停。
func publishWorkersPaused() bool { return envOn(os.Getenv(deploymentWritesPausedEnv)) }

// foodTalksExpectedTarget 部署声明这台该连哪个 FoodTalks（test / production），小写。
func foodTalksExpectedTarget() string {
	return strings.ToLower(strings.TrimSpace(os.Getenv(foodTalksExpectedTargetEnv)))
}

// 命令行 -rules、-public 的默认值，原样不去空白。
func rulesStorePathEnv() string { return os.Getenv("RULES_STORE_PATH") }
func publicDirEnv() string      { return os.Getenv("PUBLIC_DIR") }

const defaultSiteURL = "https://fbifmp-layout.foodtalks.cn"

// siteURL 人用界面的完整地址（不带结尾的 /）：部署时写进 API 的 .env（.github/workflows/deploy.yml 的 SITE_URL），
// 生产是 https://work.fbif.com/layout；没写是老域名。只给人点的链接用；程序调的地址（排版接口、MCP、预览页）不看它。
func siteURL() string {
	if v := envURL(os.Getenv("SITE_URL")); v != "" {
		return v
	}
	return defaultSiteURL
}

// defaultPublishPreviewBaseURL 生产站点域名。取值顺序：WECHAT_UPLOAD_ORIGIN（deploy.yml
// 已写死为本站生产域名）→ 本常量兜底——不新增平行 env（最少新概念）。
const defaultPublishPreviewBaseURL = "https://fbifmp-layout.foodtalks.cn"

// publishPreviewBaseURL 预览链接的站点前缀（飞书卡片按钮等外发场景用）。
func publishPreviewBaseURL() string {
	if v := envURL(os.Getenv("WECHAT_UPLOAD_ORIGIN")); v != "" {
		return v
	}
	return defaultPublishPreviewBaseURL
}

// ---- 数据文件：显式路径，没配回空，由各存储按规则库或任务库所在目录定 ----

const publishDeliverySettingsEnv = "PUBLISH_DELIVERY_SETTINGS_PATH"

func authUsersPathSetting() string   { return strings.TrimSpace(os.Getenv("AUTH_USERS_PATH")) }
func publishJobsPathSetting() string { return strings.TrimSpace(os.Getenv("PUBLISH_JOBS_PATH")) }
func flashJobsPathSetting() string   { return strings.TrimSpace(os.Getenv("FLASH_JOBS_PATH")) }
func repostSourcesPathSetting() string {
	return strings.TrimSpace(os.Getenv("PUBLISH_REPOST_SOURCES_PATH"))
}
func deliverySettingsPathSetting() string {
	return strings.TrimSpace(os.Getenv(publishDeliverySettingsEnv))
}

// ---- 飞书 ----

const (
	feishuCallbackModeEnv         = "FEISHU_CALLBACK_MODE"
	publishMonitorFeishuUserIDEnv = "PUBLISH_MONITOR_FEISHU_USER_ID"
	publishNotificationAppsEnv    = "FEISHU_NOTIFICATION_APPS_JSON"
	flashSpecDocEnv               = "FLASH_SPEC_DOC"
)

// defaultFeishuNotificationApp 审核应用（FEISHU_APP_ID、FEISHU_APP_SECRET）：没配 FEISHU_NOTIFICATION_APPS_JSON 时
// 审核卡用它；P0 监控私聊和卡片回调长连接一直用它。缺一项回 false。
func defaultFeishuNotificationApp() (feishuNotificationApp, bool) {
	appID := strings.TrimSpace(os.Getenv("FEISHU_APP_ID"))
	appSecret := strings.TrimSpace(os.Getenv("FEISHU_APP_SECRET"))
	if appID == "" || appSecret == "" {
		return feishuNotificationApp{}, false
	}
	return feishuNotificationApp{ID: "default", Name: "FBIF文章排版工具", AppID: appID, AppSecret: appSecret}, true
}

// notificationAppsFromEnvironment 审核卡可选的飞书应用（FEISHU_NOTIFICATION_APPS_JSON）；没配就只有默认审核应用。
func notificationAppsFromEnvironment() ([]feishuNotificationApp, error) {
	raw := strings.TrimSpace(os.Getenv(publishNotificationAppsEnv))
	if raw == "" {
		if app, ok := defaultFeishuNotificationApp(); ok {
			return []feishuNotificationApp{app}, nil
		}
		return []feishuNotificationApp{}, nil
	}
	var input []struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		AppID     string `json:"app_id"`
		AppSecret string `json:"app_secret"`
	}
	if err := json.Unmarshal([]byte(raw), &input); err != nil {
		return nil, errors.New("FEISHU_NOTIFICATION_APPS_JSON 不是有效 JSON")
	}
	if len(input) == 0 || len(input) > 20 {
		return nil, errors.New("FEISHU_NOTIFICATION_APPS_JSON 必须包含 1 到 20 个应用")
	}
	seen := make(map[string]struct{}, len(input))
	apps := make([]feishuNotificationApp, 0, len(input))
	for _, item := range input {
		id := strings.TrimSpace(item.ID)
		name := strings.TrimSpace(item.Name)
		appID := strings.TrimSpace(item.AppID)
		secret := strings.TrimSpace(item.AppSecret)
		if !safePublishDeliveryID(id) || name == "" || len([]rune(name)) > 80 || appID == "" || secret == "" {
			return nil, errors.New("FEISHU_NOTIFICATION_APPS_JSON 包含无效应用")
		}
		if _, ok := seen[id]; ok {
			return nil, fmt.Errorf("FEISHU_NOTIFICATION_APPS_JSON 存在重复应用 %q", id)
		}
		seen[id] = struct{}{}
		apps = append(apps, feishuNotificationApp{ID: id, Name: name, AppID: appID, AppSecret: secret})
	}
	return apps, nil
}

// feishuReviewChatID 旧的单个审核群：规则后台没存投递设置时用它。
func feishuReviewChatID() string { return strings.TrimSpace(os.Getenv("FEISHU_REVIEW_CHAT_ID")) }

// publishMonitorFeishuUserID P0 监控私聊的人。
func publishMonitorFeishuUserID() string {
	return strings.TrimSpace(os.Getenv(publishMonitorFeishuUserIDEnv))
}

// feishuVerificationToken Webhook 卡片回调的 verification token。
func feishuVerificationToken() string {
	return strings.TrimSpace(os.Getenv("FEISHU_VERIFICATION_TOKEN"))
}

// feishuCallbackModeSetting 卡片回调走哪条（小写原值）；认法在 configuredFeishuCallbackMode。
func feishuCallbackModeSetting() string {
	return strings.ToLower(strings.TrimSpace(os.Getenv(feishuCallbackModeEnv)))
}

// feishuReviewerOpenIDs 审核人白名单。
func feishuReviewerOpenIDs() []string {
	return parseFeishuOpenIDList(os.Getenv("FEISHU_REVIEWER_OPEN_IDS"))
}

// feishuReviewerChatModeEnabled 群成员审核模式（2026-08-06 用户裁定：「只要在群里
// 面，就有权限点这个卡片」）。显式 env 开关，默认关闭保持旧白名单行为。
func feishuReviewerChatModeEnabled() bool {
	return envOn(os.Getenv("FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS"))
}

// ruleSuperAdminOpenIDs 规则后台的超级管理员。
func ruleSuperAdminOpenIDs() map[string]struct{} {
	ids := make(map[string]struct{})
	for _, id := range parseFeishuOpenIDList(os.Getenv("RULE_SUPER_ADMIN_OPEN_IDS")) {
		ids[id] = struct{}{}
	}
	return ids
}

// parseFeishuOpenIDList 逗号、分号或空白分隔的 open_id 单子；形态不对的不算。
func parseFeishuOpenIDList(raw string) []string {
	var ids []string
	for _, item := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t' || r == ' '
	}) {
		if id := strings.TrimSpace(item); feishuOpenIDSafe(id) {
			ids = append(ids, id)
		}
	}
	return ids
}

// feishuLoginApp 「排版工具」登录应用：本人授权飞书、排版接口导飞书文档、读快讯规范都用它。
func feishuLoginApp() (appID, appSecret string) {
	return strings.TrimSpace(os.Getenv("FEISHU_LOGIN_APP_ID")), strings.TrimSpace(os.Getenv("FEISHU_LOGIN_APP_SECRET"))
}

// feishuGrantRedirectURL 是本人授权飞书的回调（https://域名/auth/feishu/fbif/qr-callback），要登记在飞书应用的重定向 URL 里。
func feishuGrantRedirectURL() string {
	return strings.TrimSpace(os.Getenv("FEISHU_LOGIN_REDIRECT_URI"))
}

// feishuGrantScopes 是本人授权时要的飞书权限（offline_access 由授权模板自动加）：搜、导出云文档，列审核群，
// 知识库链接换算文档（wiki:node:read）。部署可用 FEISHU_LOGIN_SCOPES 整个换掉。
func feishuGrantScopes() string {
	if configured := strings.TrimSpace(os.Getenv("FEISHU_LOGIN_SCOPES")); configured != "" {
		return configured
	}
	// im:chat:readonly 是飞书真实存在的权限名；此前误写作 im:chat:read（飞书无此权限，授权时被静默丢弃），
	// 导致发布链路后台「审核群」列表始终读取失败。
	return "drive:drive.search:readonly drive:export:readonly im:chat:readonly wiki:node:read"
}

// ssoTokenKey 加密飞书授权 refresh_token 的钥匙，原样不去空白（变量名沿用登录模板时的叫法）。
func ssoTokenKey() string { return os.Getenv("SSO_TOKEN_KEY") }

// ssoHub 智能体停用名单问中台的地址和钥匙；多久问一次是后台循环间隔（job_intervals.go SSO_RECONCILE_SECONDS）。
func ssoHub() (url, key string) {
	return strings.TrimSpace(os.Getenv("SSO_HUB_URL")), strings.TrimSpace(os.Getenv("SSO_HUB_KEY"))
}

// flashSpecDoc 快讯写法规范的飞书文档地址（红线 53）。
func flashSpecDoc() string { return strings.TrimSpace(os.Getenv(flashSpecDocEnv)) }

// ---- FoodTalks ----

const (
	foodTalksBaseURLEnv = "FOODTALKS_BASE_URL"
	foodTalksTokenEnv   = "FOODTALKS_TOKEN"
	foodTalksOriginEnv  = "FOODTALKS_ORIGIN"

	foodTalksTestTokenEnv = "FOODTALKS_TEST_TOKEN" // 测试站凭证，中台下发；缺了就报错，不拿正式站的顶
	// foodTalksAutoOpsChatEnv「FoodTalks 网站自动运营」群：测试站的稿（快讯、自动转载）和两条线的客户投稿，审核卡都发这个群。
	foodTalksAutoOpsChatEnv = "FOODTALKS_AUTO_OPS_CHAT_ID"

	siteCategoryIDsEnv       = "FOODTALKS_CATEGORY_IDS"
	siteRepostCategoryIDsEnv = "FOODTALKS_REPOST_CATEGORY_IDS"
	siteFrontURLEnv          = "FOODTALKS_FRONT_URL"
	siteOwnAccountsEnv       = "SITE_OWN_ACCOUNTS"
	siteAdminURLEnv          = "FOODTALKS_ADMIN_ARTICLE_URL" // readiness 用于校验 API/前台/后台目标环境一致

	flashEnabledEnv           = "FLASH_ENABLED"
	flashFoodTalksTargetEnv   = "FLASH_FOODTALKS_TARGET"   // test（不填也是）或 production
	reprintFoodTalksTargetEnv = "REPRINT_FOODTALKS_TARGET" // test（不填也是）或 production
)

// foodTalksBaseURL 服务连的 FoodTalks 接口根地址（正式站那条线）。
func foodTalksBaseURL() string { return envURL(os.Getenv(foodTalksBaseURLEnv)) }
func foodTalksToken() string   { return strings.TrimSpace(os.Getenv(foodTalksTokenEnv)) }

// foodTalksOrigin 「浏览器头模式」开关（2026-07-10 用户裁定 + 双环境实测）：
//   - 配置了 → 带 Origin/Referer/UA 三头（测试环境网关要求，否则 403）
//   - 不配置 → 纯 token 直连（正式环境走 IP 白名单，后端要求不伪装浏览器）
func foodTalksOrigin() string { return envURL(os.Getenv(foodTalksOriginEnv)) }

// foodTalksTestToken 测试站凭证，可以带 Bearer 前缀。
func foodTalksTestToken() string {
	return strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(os.Getenv(foodTalksTestTokenEnv)), "Bearer "))
}

// foodTalksAutoOpsChatID 网站自动运营群；没配回空。
func foodTalksAutoOpsChatID() string { return strings.TrimSpace(os.Getenv(foodTalksAutoOpsChatEnv)) }

// foodTalksFrontURLSetting 前台地址的显式配置（没配回空）；siteFrontURL 带默认。
func foodTalksFrontURLSetting() string { return envURL(os.Getenv(siteFrontURLEnv)) }

func foodTalksAdminArticleURL() string { return strings.TrimSpace(os.Getenv(siteAdminURLEnv)) }

// 原创、转载的分类和自家公众号名单的显式配置（没配回空）；默认值和解析在 publish_pipeline.go。
func siteCategoryIDsSetting() string { return strings.TrimSpace(os.Getenv(siteCategoryIDsEnv)) }
func siteRepostCategoryIDsSetting() string {
	return strings.TrimSpace(os.Getenv(siteRepostCategoryIDsEnv))
}
func siteOwnAccountsSetting() string { return strings.TrimSpace(os.Getenv(siteOwnAccountsEnv)) }

// flashEnabled 快讯这条线开没开（红线 53）。
func flashEnabled() bool { return envOn(os.Getenv(flashEnabledEnv)) }

// flashFoodTalksTarget / reprintFoodTalksTarget 快讯、自动转载发哪个站：只认 production，别的都是测试站（红线 53、54）。
func flashFoodTalksTarget() string   { return strings.TrimSpace(os.Getenv(flashFoodTalksTargetEnv)) }
func reprintFoodTalksTarget() string { return strings.TrimSpace(os.Getenv(reprintFoodTalksTargetEnv)) }

// opsLineEnv 快讯、自动转载合格新稿自动发（红线 53、54）读的变量（site_ops_lines.go 一条线一组）：每天上限两站共用；
// 开关和署名两站各一个、不互相兜底；署名只有转载有。
type opsLineEnv struct {
	dailyLimit               string
	publishTest, publishMain string
	editorTest, editorMain   string
}

const (
	flashAutoDailyLimitEnv          = "FLASH_AUTO_DAILY_LIMIT"
	flashAutoPublishTestEnv         = "FLASH_AUTO_PUBLISH_TEST"
	flashAutoPublishProductionEnv   = "FLASH_AUTO_PUBLISH_PRODUCTION"
	reprintAutoDailyLimitEnv        = "REPRINT_AUTO_DAILY_LIMIT"
	reprintAutoPublishTestEnv       = "REPRINT_AUTO_PUBLISH_TEST"
	reprintAutoPublishProductionEnv = "REPRINT_AUTO_PUBLISH_PRODUCTION"
	reprintAutoEditorTestEnv        = "REPRINT_AUTO_EDITOR_TEST"
	reprintAutoEditorProductionEnv  = "REPRINT_AUTO_EDITOR_PRODUCTION"
)

var (
	flashAutoEnv   = opsLineEnv{dailyLimit: flashAutoDailyLimitEnv, publishTest: flashAutoPublishTestEnv, publishMain: flashAutoPublishProductionEnv}
	reprintAutoEnv = opsLineEnv{dailyLimit: reprintAutoDailyLimitEnv, publishTest: reprintAutoPublishTestEnv, publishMain: reprintAutoPublishProductionEnv,
		editorTest: reprintAutoEditorTestEnv, editorMain: reprintAutoEditorProductionEnv}
)

// policy 这一站的开关只认逐字的 1，每天上限没配或不是正整数按 15；认不出的站一律关。
func (e opsLineEnv) policy(site string) opsPolicy {
	var publish, editor string
	switch site {
	case foodTalksSiteTest:
		publish, editor = e.publishTest, e.editorTest
	case foodTalksSiteMain:
		publish, editor = e.publishMain, e.editorMain
	default:
		return opsPolicy{}
	}
	read := func(name string) string {
		if name == "" {
			return ""
		}
		return os.Getenv(name)
	}
	n, err := strconv.Atoi(read(e.dailyLimit))
	if err != nil || n <= 0 {
		n = 15
	}
	return opsPolicy{enabled: read(publish) == "1", editor: strings.TrimSpace(read(editor)), limit: n}
}

const defaultFoodTalksFeedBase = "https://feed.foodtalks.cn"

// foodTalksFeedBaseURL 资讯订阅的地址（FOODTALKS_FEED_BASE_URL，没配就是正式域名），不带结尾斜杠。
func foodTalksFeedBaseURL() string {
	if base := envURL(os.Getenv("FOODTALKS_FEED_BASE_URL")); base != "" {
		return base
	}
	return defaultFoodTalksFeedBase
}

// ---- 服务口令 ----

const (
	publishSyncServiceTokenEnv  = "PUBLISH_SYNC_SERVICE_TOKEN"
	publishAdminServiceTokenEnv = "PUBLISH_ADMIN_SERVICE_TOKEN"
	publishHTTPReviewEnv        = "PUBLISH_HTTP_REVIEW_ENABLED"
	publishHTTPReviewerEnv      = "PUBLISH_HTTP_REVIEWER_OPEN_ID"
	expensiveAPITokenEnv        = "EXPENSIVE_API_TOKEN"
)

// publishSyncServiceToken 资讯订阅调机器入口、本服务推状态回去都用它（红线 33、三系统边界 4）。
func publishSyncServiceToken() string {
	return strings.TrimSpace(os.Getenv(publishSyncServiceTokenEnv))
}

func publishAdminServiceToken() string {
	return strings.TrimSpace(os.Getenv(publishAdminServiceTokenEnv))
}

func publishHTTPReviewEnabled() bool { return envOn(os.Getenv(publishHTTPReviewEnv)) }

func publishHTTPReviewerOpenID() string {
	return strings.TrimSpace(os.Getenv(publishHTTPReviewerEnv))
}

// expensiveAPIToken 付费端点（图片转存、.doc 转换）的服务凭证。
func expensiveAPIToken() string { return strings.TrimSpace(os.Getenv(expensiveAPITokenEnv)) }

// authSessionSecret 免登录链接签名的根密钥（linkSignature 按用途派生）。
func authSessionSecret() string { return strings.TrimSpace(os.Getenv("AUTH_SESSION_SECRET")) }

// ---- AI（MiMo）----

const (
	mimoAPIKeyEnv      = "MIMO_API_KEY"
	mimoBaseURLEnv     = "MIMO_BASE_URL"
	mimoProModelEnv    = "MIMO_PRO_MODEL"
	mimoFlashModelEnv  = "MIMO_FLASH_MODEL"
	defaultMimoBaseURL = "https://api.xiaomimimo.com/v1"

	defaultMimoProModel   = "mimo-v2.6-pro"
	defaultMimoFlashModel = "mimo-v2.6-flash"
)

func aiAPIKey() string { return strings.TrimSpace(os.Getenv(mimoAPIKeyEnv)) }

func aiModel(tier aiTier) string {
	if tier == aiTierFlash {
		if v := strings.TrimSpace(os.Getenv(mimoFlashModelEnv)); v != "" {
			return v
		}
		return defaultMimoFlashModel
	}
	if v := strings.TrimSpace(os.Getenv(mimoProModelEnv)); v != "" {
		return v
	}
	return defaultMimoProModel
}

func aiBaseURL() string {
	if v := envURL(os.Getenv(mimoBaseURLEnv)); v != "" {
		return v
	}
	return defaultMimoBaseURL
}

// ---- FBIF 中台 ----

const (
	hubBundleURLEnv = "HUB_BUNDLE_URL"
	hubKeyEnv       = "HUB_KEY"
)

// hubBundleSetting 中台配置包地址和钥匙；地址没配就算没接中台。
func hubBundleSetting() (url, key string) {
	return strings.TrimSpace(os.Getenv(hubBundleURLEnv)), strings.TrimSpace(os.Getenv(hubKeyEnv))
}

// ---- 渲染、上传、转换 ----

const defaultRenderServiceURL = "http://127.0.0.1:19091"

func renderToken() string { return strings.TrimSpace(os.Getenv("RENDER_TOKEN")) }

// renderServiceURLSetting 渲染服务地址的显式配置（没配回空）；renderServiceURL 带默认。
func renderServiceURLSetting() string { return strings.TrimSpace(os.Getenv("RENDER_SERVICE_URL")) }

func renderServiceURL() string {
	if v := renderServiceURLSetting(); v != "" {
		return strings.TrimRight(v, "/")
	}
	return defaultRenderServiceURL
}

// layoutRenderURL 新的排版程序进程（同一份 render-service 代码，RENDER_ROLE=layout）。旧 19096 一个字节不动。
func layoutRenderURL() string {
	if v := strings.TrimSpace(os.Getenv("LAYOUT_RENDER_URL")); v != "" {
		return strings.TrimRight(v, "/")
	}
	return "http://127.0.0.1:19098"
}

// layoutImageHosts 排版接口认作自家图床的域名（逗号分隔）。
func layoutImageHosts() string {
	if raw := strings.TrimSpace(os.Getenv("LAYOUT_IMAGE_HOSTS")); raw != "" {
		return raw
	}
	return layoutDefaultOwnImageHosts
}

// wechatUploadEndpoint 上传服务（图片转存、视频直传、文档拆图），去空白。
func wechatUploadEndpoint() string { return strings.TrimSpace(os.Getenv("WECHAT_UPLOAD_ENDPOINT")) }

// wechatUploadEndpointAsIs 同一个变量不去空白：网页的图片上传代理（handleImageUpload）一直这么读。
func wechatUploadEndpointAsIs() string { return os.Getenv("WECHAT_UPLOAD_ENDPOINT") }

// libreOffice 排版接口转 .doc 用的 LibreOffice 地址和口令，去空白。
func libreOffice() (url, token string) {
	return strings.TrimSpace(os.Getenv("LIBREOFFICE_URL")), strings.TrimSpace(os.Getenv("LIBREOFFICE_TOKEN"))
}

// libreOfficeAsIs 同两个变量不去空白：网页的 /api/doc-to-docx 一直这么读。
func libreOfficeAsIs() (url, token string) {
	return os.Getenv("LIBREOFFICE_URL"), os.Getenv("LIBREOFFICE_TOKEN")
}

// cloudConvertAPIKey /api/doc-to-docx 在 LibreOffice 不行时的付费兜底，原样不去空白。
func cloudConvertAPIKey() string { return os.Getenv("CLOUDCONVERT_API_KEY") }

// ---- 别的外部服务 ----

const (
	distributionAPIURLEnv   = "DISTRIBUTION_API_URL"
	distributionAPITokenEnv = "DISTRIBUTION_API_TOKEN"
)

// distributionRobotSetting 分发服务的接口地址和口令。
func distributionRobotSetting() (baseURL, token string) {
	return envURL(os.Getenv(distributionAPIURLEnv)), strings.TrimSpace(os.Getenv(distributionAPITokenEnv))
}

const defaultTikhubAPIBase = "https://api.tikhub.dev"

func tikhubAPIBase() string {
	if base := envURL(os.Getenv("TIKHUB_API_BASE_URL")); base != "" {
		return base
	}
	return defaultTikhubAPIBase
}

func tikhubAPIKey() string { return strings.TrimSpace(os.Getenv("TIKHUB_API_KEY")) }

// jinaOutboundProxy Jina Reader 出国的代理（socks5，与 Feed 同一出口），原样交给 newJinaReaderHTTPClient 认。
func jinaOutboundProxy() string { return os.Getenv("JINA_OUTBOUND_PROXY") }

// handoverEnv 只读 systemd 和本机交接器下发的进程信息。
func handoverEnv(key string) string {
	switch key {
	case "LISTEN_PID", "LISTEN_FDS", "FBIF_HANDOVER_READY", "FBIF_HANDOVER_JOBS":
		return os.Getenv(key)
	default:
		panic("unknown handover variable")
	}
}
