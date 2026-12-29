// Package foodtalks FoodTalks 后台接口的客户端：资讯、标签、公司库、预览令牌（本文件），快讯（flash.go），
// 首页轮播图（banner.go），以及凭证有没有失效（auth_health.go）。只管请求和回包，不认识任务和流水线；
// 每篇稿用哪个站的客户端由主包 foodtalks_site.go 定。唯一真相源：docs/foodtalks-api-contract.md
// （2026-07-10 冒烟 + 2026-08-14 双环境补测），要点：
//   - 网关（契约 §1）：测试环境需 Origin + Referer + 浏览器形 UA；正式环境白名单模式
//     必须反过来清空这些浏览器伪装头。应用层无/错 token 才是 401。
//   - 响应（契约 §2）：统一 {"code":0,"msg":"success","data":<newsId>}；业务失败也是
//     HTTP 200（code!=0 + 中文 msg），客户端必须判 code，不能信 HTTP 状态码。
//   - publishStatus（契约 §3）：0=草稿/1=发布/2=下线；单向门 1↛0（驳回回炉用 2）。
//     API 不校验枚举范围（乱值也 success），客户端只准发 0/1/2——本文件发前显式校验。
//   - PUT 是全量覆盖语义（契约 §7）：请求体与 POST 同一份完整字段集，不是增量 patch。
//
// 地址、令牌、Origin 由主包从环境变量读好传进来（FOODTALKS_BASE_URL / FOODTALKS_TOKEN；测试环境另配
// FOODTALKS_ORIGIN），绝不入库、入 git、入日志；缺 URL/token 即失败（fail loud），不以真实域名默认兜底。
package foodtalks

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/outbound"
)

const (
	// NewsPath 发布与编辑共用同一路径：POST 创建、PUT 全量覆盖编辑。
	NewsPath = "/news/admin/news"

	// TagTypeArticleSource CMS「来源出处」下拉的标签类型。
	// 文档曾写 GET /admin/tag/type/{tagTypeId}/list，正式环境该路径 404。
	// 2026-08-13 生产实测：GET /basic/tag/page?type=10&status=1&keywords=
	// 缺失时 POST /basic/admin/tag/by-name {"name","typeId"}，成功 data 为标签 id，同名幂等。
	TagTypeArticleSource int64 = 10
	tagPagePath                = "/basic/tag/page"
	tagByNamePath              = "/basic/admin/tag/by-name"

	// companySearchPath 公司库检索（2026-08-17 生产实测）：文档记载的
	// /company/admin/companies/page 对服务账号返回「Access is denied」（缺 company
	// 模块权限），而前台公开检索接口同域可用且字段更全（cnName/shortCnName/urlCode），
	// 用它做正文公司库关联的解析源。
	companySearchPath = "/company/companies/search"

	// browserUA 仅用于 FOODTALKS_ORIGIN 非空的测试网关：该环境要求浏览器形
	// UA；正式白名单模式恰好相反，request 构造会显式清空 UA（契约 §1）。
	browserUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

// publishStatus 已确认语义的枚举（契约 §3 实测）。API 侧不校验范围，客户端必须自律。
const (
	PublishStatusDraft     = 0 // 草稿：进站态，前台完全不可见（流水线「先隐藏发布」用它）
	PublishStatusPublished = 1 // 已发布：前台可见。⚠️ 单向门：发布过永远回不到草稿 0
	PublishStatusOffline   = 2 // 下线：前台不可见，可再翻回 1；驳回回炉用它，不用 0
)

// ErrNotConfigured 凭证未配置——调用方应显式落败并提示，不得静默跳过。
var ErrNotConfigured = errors.New("FoodTalks 发布未配置（需 env FOODTALKS_BASE_URL / FOODTALKS_TOKEN；FOODTALKS_ORIGIN 仅测试环境需要）")

// ErrUnauthorized 应用层鉴权失败（HTTP 401，或带 JSON 体的 403）。
// 降级行为：job 落 failed 并给人话「FoodTalks 凭证过期」，不静默重试打爆接口。
var ErrUnauthorized = errors.New("FoodTalks 凭证过期或无效，请更换 FOODTALKS_TOKEN")

// ErrGatewayBlocked nginx/WAF 层拦截（HTTP 403 + 非 JSON 的 HTML 错误页，契约 §1）。
// 与 ErrUnauthorized 分开指路：这一类改 token 没用，要查请求头或出口 IP。
var ErrGatewayBlocked = errors.New("FoodTalks 网关拦截：请求缺 Origin/Referer 头，或服务器出口 IP 被拦")

// APIError 业务错误（HTTP 200 但 code!=0，契约 §2）。Msg 是 API 返回的中文人话原文
// （例：「不允许将已发布的资讯改为草稿状态！」），原样携带供 job 失败原因展示。
type APIError struct {
	Code int
	Msg  string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("FoodTalks 业务错误 code=%d msg=%s", e.Code, e.Msg)
}

// NewsTag 是发布/编辑接口确认过的 newsTags 元素结构。tagId 必须来自
// tag_type_id=6 的真实标签库；2026-08-14 复测确认 PUT 已修复，主链路会发送按规范化
// 名称解析到的现有标签且不自动创建。类型层同时禁止退回会 500 的字符串数组。
type NewsTag struct {
	TagID   int64  `json:"tagId"`
	TagName string `json:"tagName"`
}

// Tag 标签库条目。来源出处下拉用 tagTypeId=10 的 id/name。
type Tag struct {
	ID        int64  `json:"id"`
	Name      string `json:"name"`
	TagTypeID int64  `json:"tagTypeId"`
	Sort      int    `json:"sort"`
}

// News 资讯全量字段集。JSON tag 与抓包接口文档逐字对齐（wiki「【API】FoodTalks 后台
// 资讯发布&编辑」）；PUT 是全量覆盖语义，调用方必须带完整字段，不能只带改动项。
// ID 不直接序列化：POST 时 API 要求传空字符串 ""、PUT 时传数字（同一字段两种形态），
// 由 CreateNews/UpdateNews 构造请求体时显式写入（见 newsBody）。
type News struct {
	ID int64 `json:"-"` // 资讯 id：CreateNews 必须为 0，UpdateNews 必须 >0（幂等锚点）

	Title               string    `json:"title"`
	CoverImg            string    `json:"coverImg"`
	SourceType          int       `json:"sourceType"`
	PublishStatus       int       `json:"publishStatus"` // 只准 0/1/2，见包常量
	IsPublic            int       `json:"isPublic"`      // ⚠️ 实测不是可见性开关（契约 §4），隐藏靠 publishStatus
	SourceID            int64     `json:"sourceId"`      // CMS「来源出处」下拉绑定的标签 id（tagTypeId=10）；0 时后台显示「请选择」
	SourceName          string    `json:"sourceName"`
	Author              string    `json:"author"`
	Summary             string    `json:"summary"`
	NewsTags            []NewsTag `json:"newsTags"`
	IsLatest            int       `json:"isLatest"`         // 是否最新资讯；官方示例恒 1，首页最新模块按此过滤
	ImgPreviewEnable    bool      `json:"imgPreviewEnable"` // 接口文档中唯一的布尔字段；官方示例 true
	CommentEnable       int       `json:"commentEnable"`    // 是否允许评论；官方示例 1
	Content             string    `json:"content"`          // 正文 HTML；图片必须已转存（外链裸奔由流水线上游把关）
	PublishTime         string    `json:"publishTime"`      // 格式 YYYY-MM-DD HH:mm:ss
	PrimaryCategoryID   int64     `json:"primaryCategoryId"`
	SEOTitle            string    `json:"seoTitle"`
	SEOKeywords         string    `json:"seoKeywords"`
	SEODescription      string    `json:"seoDescription"`
	NewsRelationIDs     []int64   `json:"newsRelationIds"`
	CategoryIDs         []int64   `json:"categoryIds"`
	TopicSectionIDList  []int64   `json:"topicSectionIdList"`
	RelatedCompanyIDs   []int64   `json:"relatedCompanyIds"`
	RelatedFoodpediaIDs []int64   `json:"relatedFoodpediaIds"`
	Language            string    `json:"language"` // 中文站固定 "ZH"（NewsDefaults）
	TOC                 string    `json:"toc"`
}

// seoSuffix 后台发布资讯、快讯的页面标题一变就把 SEO 标题填成「标题-FoodTalks全球食品资讯」，两种都照它填。
const seoSuffix = "-FoodTalks全球食品资讯"

// NewsDefaults 每篇进站资讯都一样的字段：中文站、SEO 标题带站名、isPublic 恒 1
// （实测不是可见性开关，契约 §4；隐藏靠 publishStatus=0）。isLatest、imgPreviewEnable、commentEnable
// 是发布/编辑接口必填：PUT 全量覆盖，Go 零值会把 CMS 默认值盖成 0/false；官方文档示例与字段表均为
// isLatest=1 / imgPreviewEnable=true / commentEnable=1，isLatest=0 时文章直链可见，但进不了首页「最新资讯」。
func NewsDefaults(title string) News {
	return News{
		Title:            title,
		IsPublic:         1,
		IsLatest:         1,
		ImgPreviewEnable: true,
		CommentEnable:    1,
		Language:         "ZH",
		SEOTitle:         title + seoSuffix,
	}
}

// newsBody 请求体 = id + News 全字段。id 是本 API 的怪点：POST 传空字符串 ""、
// PUT 传数字（抓包文档逐字口径）。用 json.RawMessage 显式承载两种字面形态，
// 不用 interface{} 糊。
type newsBody struct {
	ID json.RawMessage `json:"id"`
	News
}

// buildNewsBody 组装请求体，并把 nil 切片归一为空切片：抓包样例中数组字段一律是
// []，序列化成 null 属于契约外形态（后端行为未定义），不冒这个险。
func buildNewsBody(idRaw json.RawMessage, n News) newsBody {
	if n.NewsTags == nil {
		n.NewsTags = []NewsTag{}
	}
	if n.NewsRelationIDs == nil {
		n.NewsRelationIDs = []int64{}
	}
	if n.CategoryIDs == nil {
		n.CategoryIDs = []int64{}
	}
	if n.TopicSectionIDList == nil {
		n.TopicSectionIDList = []int64{}
	}
	if n.RelatedCompanyIDs == nil {
		n.RelatedCompanyIDs = []int64{}
	}
	if n.RelatedFoodpediaIDs == nil {
		n.RelatedFoodpediaIDs = []int64{}
	}
	return newsBody{ID: idRaw, News: n}
}

// validatePublishStatus 客户端侧枚举自律（契约 §3）：API 对乱值也返回 success，
// 一旦发出去行为未定义（且可能踩单向门），所以必须在发出前拦下。
func validatePublishStatus(v int) error {
	switch v {
	case PublishStatusDraft, PublishStatusPublished, PublishStatusOffline:
		return nil
	}
	return fmt.Errorf("publishStatus=%d 不在允许集 {0=草稿,1=发布,2=下线}：API 不校验枚举，客户端只准发已确认语义的值", v)
}

// Client 一个 FoodTalks 站的后台客户端。
type Client struct {
	HTTPClient   *http.Client `json:"-"`
	UploadClient *http.Client `json:"-"` // 可选：仅用于测试拦截对可信 uploadHost 的直传请求；生产留空走默认 outbound 安全客户端
	baseURL      string
	token        string
	origin       string      // Origin 头原值；Referer 由它派生（契约 §1：值随意有效域即可）
	auth         *AuthHealth // 可空；挂上的每次有鉴权结论都记进去，监控据此报凭证失效
}

// 诊断信息里不展开凭证或请求配置，包含 %+v 和 %#v。
func (Client) String() string     { return "FoodTalks 客户端" }
func (c Client) GoString() string { return c.String() }

// New 建客户端；baseURL、token 缺一个就返回 ErrNotConfigured（fail loud）。不留默认 Base URL：
// 测试/正式环境域名不同，写死任何一个都会让缺配置静默打错环境。
func New(baseURL, token, origin string, auth *AuthHealth) (*Client, error) {
	if baseURL == "" || token == "" {
		return nil, ErrNotConfigured
	}
	return &Client{
		HTTPClient: &http.Client{Timeout: 30 * time.Second},
		baseURL:    baseURL,
		token:      token,
		origin:     origin,
		auth:       auth,
	}, nil
}

// CreateNews 创建资讯（POST，id 传 ""），返回新资讯 id——调用方必须回填 publish job
// 作幂等锚点。n.ID 必须为 0：已有锚点的文章应走 UpdateNews，误走 CreateNews 会建重复文章。
func (c *Client) CreateNews(ctx context.Context, n News) (int64, error) {
	if n.ID != 0 {
		return 0, fmt.Errorf("CreateNews 收到已有资讯 id=%d：已回填锚点的文章必须走 UpdateNews，否则会创建重复文章", n.ID)
	}
	if err := validatePublishStatus(n.PublishStatus); err != nil {
		return 0, err
	}
	newsID, err := c.send(ctx, http.MethodPost, buildNewsBody(json.RawMessage(`""`), n))
	if err != nil {
		return 0, err
	}
	if newsID == nil {
		// 契约 §2：成功时 data 就是资讯 id；拿不到 id 等于丢了幂等锚点，必须显式失败。
		return 0, errors.New("FoodTalks 创建成功但响应 data 为空，拿不到资讯 id（幂等锚点缺失）")
	}
	if *newsID <= 0 {
		return 0, errors.New("FoodTalks 创建资讯响应中的 id 不是正数，无法确认创建结果")
	}
	return *newsID, nil
}

// UpdateNews 编辑资讯（PUT，id 传数字）。全量覆盖语义（契约 §7）：n 必须是完整字段集，
// 缺的字段会被覆盖成零值。注意单向门：已发布(1)的文章不能改回草稿(0)，会收到业务错误。
func (c *Client) UpdateNews(ctx context.Context, n News) error {
	if n.ID <= 0 {
		return fmt.Errorf("UpdateNews 需要已有资讯 id（>0），当前 id=%d：新文章应走 CreateNews", n.ID)
	}
	if err := validatePublishStatus(n.PublishStatus); err != nil {
		return err
	}
	_, err := c.send(ctx, http.MethodPut, buildNewsBody(json.RawMessage(strconv.FormatInt(n.ID, 10)), n))
	return err
}

// ListTagsByType 按标签类型查目录。来源出处下拉对应 type=10。
// keywords 非空时按名称检索（来源库有数千条，不能全量拉取再本地过滤）。
func (c *Client) ListTagsByType(ctx context.Context, tagTypeID int64, keywords string) ([]Tag, error) {
	if tagTypeID <= 0 {
		return nil, fmt.Errorf("ListTagsByType 需要正数 tagTypeId，当前 %d", tagTypeID)
	}
	query := url.Values{}
	query.Set("current", "1")
	query.Set("size", "50")
	query.Set("type", strconv.FormatInt(tagTypeID, 10))
	query.Set("status", "1")
	if strings.TrimSpace(keywords) != "" {
		query.Set("keywords", strings.TrimSpace(keywords))
	}
	path := tagPagePath + "?" + query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 构造标签列表请求: %w", err)
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return nil, fmt.Errorf("FoodTalks 接口不可达（GET %s）: %w", path, err)
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, responseLimit(resp))
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 读标签列表响应: %w", err)
	}
	switch resp.StatusCode {
	case http.StatusOK:
	default:
		return nil, c.statusError("接口", resp.StatusCode, respBody)
	}
	tags, err := parseTagList(respBody)
	if err != nil {
		return nil, fmt.Errorf("FoodTalks 标签列表无法解析（HTTP 200，响应片段：%s）: %w", c.snippet(respBody), err)
	}
	return tags, nil
}

type createTagBody struct {
	Name   string `json:"name"`
	TypeID int64  `json:"typeId"`
}

// CreateTagByName 按名称创建标签。来源出处用 typeId=10。
// 生产实测：成功 {code:0,data:<id>}；同名再调返回同一 id，不会建重复。
func (c *Client) CreateTagByName(ctx context.Context, tagTypeID int64, name string) (int64, error) {
	name = strings.TrimSpace(name)
	if tagTypeID <= 0 {
		return 0, fmt.Errorf("CreateTagByName 需要正数 typeId，当前 %d", tagTypeID)
	}
	if name == "" {
		return 0, fmt.Errorf("CreateTagByName 需要非空名称")
	}
	raw, err := json.Marshal(createTagBody{Name: name, TypeID: tagTypeID})
	if err != nil {
		return 0, fmt.Errorf("foodtalks: 序列化创建标签请求: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+tagByNamePath, bytes.NewReader(raw))
	if err != nil {
		return 0, fmt.Errorf("foodtalks: 构造创建标签请求: %w", err)
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return 0, fmt.Errorf("FoodTalks 接口不可达（POST %s）: %w", tagByNamePath, err)
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, responseLimit(resp))
	if err != nil {
		return 0, fmt.Errorf("foodtalks: 读创建标签响应: %w", err)
	}
	switch resp.StatusCode {
	case http.StatusOK, http.StatusBadRequest:
		// 400 仍可能是 JSON 业务错误（「标签名称不能为空」），按 body.code 判定。
	default:
		return 0, c.statusError("接口", resp.StatusCode, respBody)
	}
	var env struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data *int64 `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return 0, fmt.Errorf("FoodTalks 创建标签响应不是预期 JSON（HTTP %d，响应片段：%s）: %w", resp.StatusCode, c.snippet(respBody), err)
	}
	if env.Code != 0 {
		return 0, &APIError{Code: env.Code, Msg: env.Msg}
	}
	if env.Data == nil || *env.Data <= 0 {
		return 0, errors.New("FoodTalks 创建标签成功但响应 data 不是正数 id")
	}
	return *env.Data, nil
}

func parseTagList(respBody []byte) ([]Tag, error) {
	var env struct {
		Code int             `json:"code"`
		Msg  string          `json:"msg"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return nil, err
	}
	if env.Code != 0 {
		return nil, &APIError{Code: env.Code, Msg: env.Msg}
	}
	if len(env.Data) == 0 || string(env.Data) == "null" {
		return []Tag{}, nil
	}
	var tags []Tag
	if err := json.Unmarshal(env.Data, &tags); err == nil {
		if tags == nil {
			tags = []Tag{}
		}
		return tags, nil
	}
	var wrapped struct {
		Records []Tag `json:"records"`
	}
	if err := json.Unmarshal(env.Data, &wrapped); err != nil {
		return nil, err
	}
	if wrapped.Records == nil {
		wrapped.Records = []Tag{}
	}
	return wrapped.Records, nil
}

func MatchSourceID(tags []Tag, sourceName string) int64 {
	want := NormalizeSourceName(sourceName)
	if want == "" {
		return 0
	}
	for _, tag := range tags {
		if NormalizeSourceName(tag.Name) == want && tag.ID > 0 {
			return tag.ID
		}
	}
	return 0
}

func NormalizeSourceName(name string) string {
	name = strings.TrimSpace(name)
	name = strings.ReplaceAll(name, " ", "")
	name = strings.ReplaceAll(name, "　", "")
	return strings.ToLower(name)
}

// send 发一次请求并按契约分类结果：网络错 / 401 / 403(JSON=凭证, HTML=网关) / code!=0 业务错。
// 成功时返回 data（资讯 id；可能为 null 故用指针区分「没给」和 0）。
func (c *Client) send(ctx context.Context, method string, body newsBody) (*int64, error) {
	raw, err := json.Marshal(body)
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 序列化请求体: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+NewsPath, bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 构造请求: %w", err)
	}
	c.applyHeaders(req)

	resp, err := c.do(req)
	if err != nil {
		return nil, fmt.Errorf("FoodTalks 接口不可达（%s %s）: %w", method, NewsPath, err)
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, responseLimit(resp))
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 读响应: %w", err)
	}

	switch resp.StatusCode {
	case http.StatusOK:
		// 继续走 body 判定——HTTP 200 不代表成功（契约 §2）。
	default:
		return nil, c.statusError("接口", resp.StatusCode, respBody)
	}

	var env struct {
		Code *int   `json:"code"`
		Msg  string `json:"msg"`
		Data *int64 `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return nil, fmt.Errorf("FoodTalks 响应不是预期 JSON（HTTP 200，响应片段：%s）: %w", c.snippet(respBody), err)
	}
	if env.Code == nil {
		return nil, errors.New("FoodTalks 写资讯响应缺少有效 code")
	}
	if *env.Code != 0 {
		return nil, &APIError{Code: *env.Code, Msg: env.Msg}
	}
	return env.Data, nil
}

// applyHeaders 统一请求头（send 与 PreviewToken 共用）：
// 浏览器头模式（origin 已配置）：测试环境网关要求 Origin/Referer/UA，缺任一 403（契约 §1）。
// 白名单模式（origin 未配置）：正式环境按 IP 放行，不伪装浏览器（2026-07-10 用户裁定，
// 实测纯 token 直达应用层）；显式置空 UA 压掉 Go 默认的 Go-http-client。
func (c *Client) applyHeaders(req *http.Request) {
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json;charset=UTF-8")
	req.Header.Set("Accept", "application/json, text/plain, */*")
	if c.origin != "" {
		req.Header.Set("Origin", c.origin)
		req.Header.Set("Referer", c.origin+"/")
		req.Header.Set("User-Agent", browserUA)
	} else {
		req.Header.Set("User-Agent", "")
	}
}

// NewsListItem 资讯列表页条目（同题防重用最小字段集）。
type NewsListItem struct {
	IsBanned      int    `json:"isBanned"`
	ID            int64  `json:"id"`
	Title         string `json:"title"`
	PublishStatus int    `json:"publishStatus"`
	SourceName    string `json:"sourceName"`
	PublishTime   string `json:"publishTime"` // YYYY-MM-DD HH:mm:ss，北京时间
}

// NewsDetail 资讯详情（GET /news/admin/news/{id}）。外发只读这篇，
// 不用任务里存过的历史正文。ID 必须从 JSON 读出，不能复用 News
// （那边的 ID 是 json:"-"，给 POST/PUT 用）。
type NewsDetail struct {
	IsBanned           int                    `json:"isBanned"`
	ID                 int64                  `json:"id"`
	Title              string                 `json:"title"`
	Language           string                 `json:"language"`
	CoverImg           string                 `json:"coverImg"`
	SourceType         int                    `json:"sourceType"`
	SourceID           int64                  `json:"sourceId"`
	SourceName         string                 `json:"sourceName"`
	Author             string                 `json:"author"`
	Summary            string                 `json:"summary"`
	Content            string                 `json:"content"`
	TOC                string                 `json:"toc"`
	NewsCategories     []NewsCategoryDetail   `json:"newsCategories"`
	NewsTags           []NewsTag              `json:"newsTags"`
	NewsRelation       []NewsRelationDetail   `json:"newsRelation"`
	RelatedCompanies   []RelatedCompanyDetail `json:"relatedCompanies"`
	RelatedFoodpedias  []RelatedFoodpedia     `json:"relatedFoodpedias"`
	TopicSectionIDList []int64                `json:"topicSectionIdList"`
	PublishStatus      int                    `json:"publishStatus"`
	IsPublic           bool                   `json:"isPublic"`
	IsLatest           int                    `json:"isLatest"`
	ImgPreviewEnable   bool                   `json:"imgPreviewEnable"`
	CommentEnable      int                    `json:"commentEnable"`
	SEOTitle           string                 `json:"seoTitle"`
	SEOKeywords        string                 `json:"seoKeywords"`
	SEODescription     string                 `json:"seoDescription"`
	PublishTime        string                 `json:"publishTime"`
}

type NewsCategoryDetail struct {
	IsPrimary       int                  `json:"isPrimary"`
	CategoryTagID   int64                `json:"categoryTagId"`
	ChildCategories []NewsCategoryDetail `json:"childCategories"`
}

// NewsRelationDetail 相关文章一行。2026-10-08 生产实测：关联文章 id 字段是
// relatedNewsId；id 是关联记录自身 id，newsId 是本稿 id，二者都不是关联文章。
type NewsRelationDetail struct {
	ID            int64 `json:"id"`
	NewsID        int64 `json:"newsId"`
	RelatedNewsID int64 `json:"relatedNewsId"`
}

type RelatedCompanyDetail struct {
	ID        int64 `json:"id"`
	CompanyID int64 `json:"companyId"`
}

type RelatedFoodpedia struct {
	ID          int64 `json:"id"`
	FoodpediaID int64 `json:"foodpediaId"`
}

// 后台同一份长稿可能出现在详情、查重列表和写入回包里，成功时按完整文章读，错误页仍只读 1 MiB。
func responseLimit(resp *http.Response) int64 {
	if resp.StatusCode == http.StatusOK {
		return outbound.MaxPageBytes
	}
	return 1 << 20
}

// GetNews 读取一篇资讯的当前详情（GET /news/admin/news/{id}）。
// 2026-08-19 生产实测：返回完整 content/coverImg/publishStatus，供外发只用
// 网站上最新已发布稿，而不是流水线库存里的历史版本。
func (c *Client) GetNews(ctx context.Context, newsID int64) (NewsDetail, error) {
	if newsID <= 0 {
		return NewsDetail{}, fmt.Errorf("GetNews 需要已有资讯 id（>0），当前 id=%d", newsID)
	}
	n, err := getDetail[NewsDetail](ctx, c, "资讯", NewsPath, newsID)
	if err == nil && n.ID == 0 {
		return NewsDetail{}, errors.New("FoodTalks 资讯详情响应缺 data")
	}
	return n, err
}

// 发布前查重会逐篇读资讯和快讯。两类详情都含完整富文本，共用整篇文章的上限。
// 直接解码到目标类型，避免额外复制一份完整的 data。
func getDetail[T any](ctx context.Context, c *Client, kind, basePath string, id int64) (T, error) {
	var zero T
	path := basePath + "/" + strconv.FormatInt(id, 10)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return zero, fmt.Errorf("foodtalks: 构造%s详情请求: %w", kind, err)
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return zero, fmt.Errorf("FoodTalks 接口不可达（GET %s）: %w", path, err)
	}
	defer resp.Body.Close()
	limit := responseLimit(resp)
	respBody, err := outbound.ReadBounded(resp.Body, limit)
	if errors.Is(err, outbound.ErrResponseTooLarge) {
		return zero, fmt.Errorf("FoodTalks %s %d 的详情响应超过 %d MiB：%w", kind, id, limit>>20, err)
	}
	if err != nil {
		return zero, fmt.Errorf("foodtalks: 读%s详情响应: %w", kind, err)
	}
	if resp.StatusCode != http.StatusOK {
		return zero, c.statusError(kind+"详情", resp.StatusCode, respBody)
	}
	var env struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data *T     `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return zero, fmt.Errorf("FoodTalks %s详情响应不是预期 JSON（响应片段：%s）: %w", kind, c.snippet(respBody), err)
	}
	if env.Code != 0 {
		return zero, &APIError{Code: env.Code, Msg: env.Msg}
	}
	if env.Data == nil {
		return zero, fmt.Errorf("FoodTalks %s详情响应缺 data", kind)
	}
	return *env.Data, nil
}

// SearchNewsByTitle 读完同题稿所有分页。第一页可能全是草稿，已发布的同名稿在后面。
func (c *Client) SearchNewsByTitle(ctx context.Context, title string) ([]NewsListItem, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		return nil, nil
	}
	query := url.Values{"size": {"20"}, "title": {title}}
	var items []NewsListItem
	seen := make(map[int64]bool)
	for page := 1; ; page++ {
		query.Set("current", strconv.Itoa(page))
		data, err := c.AdminCall(ctx, "标题检索", http.MethodGet, NewsPath+"/page?"+query.Encode(), nil)
		if err != nil {
			return nil, err
		}
		var result struct {
			Records []NewsListItem `json:"records"`
			Total   int            `json:"total"`
		}
		if err := json.Unmarshal(data, &result); err != nil || result.Records == nil {
			return nil, errors.New("FoodTalks 标题检索列表不完整")
		}
		for _, item := range result.Records {
			if item.ID <= 0 || seen[item.ID] {
				return nil, errors.New("FoodTalks 标题检索缺编号或分页重复")
			}
			seen[item.ID] = true
			items = append(items, item)
		}
		if len(items) >= result.Total {
			return items, nil
		}
		if len(result.Records) == 0 {
			return nil, errors.New("FoodTalks 标题检索缺页")
		}
	}
}

// ListRecentPublishedNews 只拉第 1 页最新已发布资讯（GET /news/admin/news/page?current=1&size=N&publishStatus=1）。
// 后台发布兜底对账一轮只发这一条请求，避免按待审任务数逐篇调标题检索。
func (c *Client) ListRecentPublishedNews(ctx context.Context, size int) ([]NewsListItem, error) {
	if size <= 0 || size > 100 {
		size = 100
	}
	query := url.Values{
		"current":       {"1"},
		"size":          {strconv.Itoa(size)},
		"publishStatus": {strconv.Itoa(PublishStatusPublished)},
	}
	data, err := c.AdminCall(ctx, "近期已发布列表", http.MethodGet, NewsPath+"/page?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	var result struct {
		Records []NewsListItem `json:"records"`
	}
	if err := json.Unmarshal(data, &result); err != nil || result.Records == nil {
		return nil, errors.New("FoodTalks 近期已发布列表不完整")
	}
	out := make([]NewsListItem, 0, len(result.Records))
	seen := make(map[int64]bool, len(result.Records))
	for _, item := range result.Records {
		if item.ID <= 0 || seen[item.ID] {
			continue
		}
		seen[item.ID] = true
		out = append(out, item)
	}
	return out, nil
}

// CompanyBrand 只认公司库登记、归属与本条公司编号一致的品牌。
type CompanyBrand struct {
	CompanyID int64  `json:"companyId"`
	Name      string `json:"name"`
}

// Company 公司库检索结果（2026-08-17 生产实测字段）。
// URLCode 是前台公司页地址段（/company/<urlCode>；数字 id 打不开公司页，实测 404 文案）。
type Company struct {
	Brands      []CompanyBrand `json:"brands"`
	ID          int64          `json:"id"`
	CnName      string         `json:"cnName"`      // 全称：贵州茅台酒股份有限公司
	ShortCnName string         `json:"shortCnName"` // 简称逗号表：贵州茅台,茅台股份,茅台（可空）
	EnName      string         `json:"enName"`
	ShortEnName string         `json:"shortEnName"`
	URLCode     string         `json:"urlCode"`
}

// SearchCompanies 按关键词检索公司库（GET /company/companies/search）。
// 返回前 20 条，避免商超等高频关联巨头（如沃尔玛）被上下游提及挤出首页；调用方负责精确匹配与母/子公司选择。
func (c *Client) SearchCompanies(ctx context.Context, keyword string) ([]Company, error) {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		return nil, nil
	}
	query := url.Values{}
	query.Set("current", "1")
	query.Set("size", "20")
	query.Set("keyword", keyword)
	path := companySearchPath + "?" + query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 构造公司检索请求: %w", err)
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return nil, fmt.Errorf("FoodTalks 接口不可达（GET %s）: %w", companySearchPath, err)
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, responseLimit(resp))
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 读公司检索响应: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, c.statusError("公司检索", resp.StatusCode, respBody)
	}
	var env struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data *struct {
			Records []Company `json:"records"`
		} `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return nil, fmt.Errorf("FoodTalks 公司检索响应不是预期 JSON（响应片段：%s): %w", c.snippet(respBody), err)
	}
	if env.Code != 0 {
		return nil, &APIError{Code: env.Code, Msg: env.Msg}
	}
	if env.Data == nil {
		return []Company{}, nil
	}
	return env.Data.Records, nil
}

// PreviewToken 为未上架文章现铸官方预览 token（2026-07-10 从管理后台前端代码挖到并
// 实测：POST /news/admin/news/{id}/preview/token → {code:0, data:{id, token}}）。
// token 短期有效（前台横幅「将在短期内失效」）——**每次要用时现铸，不落库**。
// 前台预览页 = {FOODTALKS_FRONT_URL}/preview/news/{id}?token={token}。
func (c *Client) PreviewToken(ctx context.Context, newsID int64) (string, error) {
	if newsID <= 0 {
		return "", fmt.Errorf("PreviewToken 需要已有资讯 id（>0），当前 id=%d", newsID)
	}
	path := "/news/admin/news/" + strconv.FormatInt(newsID, 10) + "/preview/token"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, strings.NewReader("{}"))
	if err != nil {
		return "", fmt.Errorf("foodtalks: 构造预览 token 请求: %w", err)
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return "", fmt.Errorf("FoodTalks 接口不可达（POST %s）: %w", path, err)
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, responseLimit(resp))
	if err != nil {
		return "", fmt.Errorf("foodtalks: 读预览 token 响应: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return "", c.statusError("预览 token 接口", resp.StatusCode, respBody)
	}
	var env struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
		Data *struct {
			Token string `json:"token"`
		} `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return "", fmt.Errorf("FoodTalks 预览 token 响应不是预期 JSON（响应片段：%s): %w", c.snippet(respBody), err)
	}
	if env.Code != 0 {
		return "", &APIError{Code: env.Code, Msg: env.Msg}
	}
	if env.Data == nil || strings.TrimSpace(env.Data.Token) == "" {
		return "", errors.New("FoodTalks 预览 token 响应缺 data.token")
	}
	return env.Data.Token, nil
}

// do 是全部 FoodTalks 请求的唯一出口：任何 2xx 都说明凭证被接受（业务 code 另判）。
// 失效结论由 statusError 记录，两处合起来就是监控的凭证信号。
func (c *Client) do(req *http.Request) (*http.Response, error) {
	resp, err := c.HTTPClient.Do(req)
	if err == nil && resp.StatusCode >= 200 && resp.StatusCode < 300 {
		c.auth.Record(true)
	}
	return resp, err
}

// statusError 把非成功 HTTP 状态归类：401 与带 JSON 体的 403 是凭证失效（换 token），
// HTML 403 是网关拦截（查请求头/出口 IP），其余带打码片段原样报出。
func (c *Client) statusError(what string, status int, body []byte) error {
	switch {
	case status == http.StatusUnauthorized:
		c.auth.Record(false)
		return fmt.Errorf("%w（HTTP 401）", ErrUnauthorized)
	case status == http.StatusForbidden && json.Valid(body):
		c.auth.Record(false)
		return fmt.Errorf("%w（HTTP 403）", ErrUnauthorized)
	case status == http.StatusForbidden:
		return fmt.Errorf("%w（HTTP 403，响应片段：%s）", ErrGatewayBlocked, c.snippet(body))
	default:
		return fmt.Errorf("FoodTalks %s异常（HTTP %d，响应片段：%s）", what, status, c.snippet(body))
	}
}

// snippet 截取响应前 200 字进错误信息（够定位 nginx 错误页/意外形态，不刷屏日志）。
// FoodTalks 鉴权失败会在 data 里原样回显所传 token（2026-09-28 生产实测），
// 所以先打码再截断——先截断会把切在边界上的半截 token 漏进日志。
func (c *Client) snippet(b []byte) string {
	s := strings.TrimSpace(string(b))
	if c.token != "" {
		s = strings.ReplaceAll(s, c.token, "[FOODTALKS_TOKEN]")
	}
	r := []rune(s)
	if len(r) > 200 {
		return string(r[:200]) + "…"
	}
	return s
}

// AdminCall 发一次 FoodTalks 后台请求（轮播图、快讯、检索、查重共用）：HTTP 200 也要看 code，成功时交回 data；what 只用在出错的说法里。
func (c *Client) AdminCall(ctx context.Context, what, method, path string, body io.Reader) (json.RawMessage, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 构造%s请求: %w", what, err)
	}
	c.applyHeaders(req)
	resp, err := c.do(req)
	if err != nil {
		return nil, fmt.Errorf("FoodTalks 接口不可达（%s %s）: %w", method, strings.SplitN(path, "?", 2)[0], err)
	}
	defer resp.Body.Close()
	respBody, err := outbound.ReadBounded(resp.Body, responseLimit(resp))
	if err != nil {
		return nil, fmt.Errorf("foodtalks: 读%s响应: %w", what, err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, c.statusError(what+"接口", resp.StatusCode, respBody)
	}
	var env struct {
		Code int             `json:"code"`
		Msg  string          `json:"msg"`
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(respBody, &env); err != nil {
		return nil, fmt.Errorf("FoodTalks %s响应不是预期 JSON（响应片段：%s）: %w", what, c.snippet(respBody), err)
	}
	if env.Code != 0 {
		return nil, &APIError{Code: env.Code, Msg: env.Msg}
	}
	if len(env.Data) == 0 {
		return nil, fmt.Errorf("FoodTalks %s响应缺 data", what)
	}
	return env.Data, nil
}

// PublishTime 将业务时间转为 FoodTalks publishTime（YYYY-MM-DD HH:mm:ss，北京时间）。
// 存储串解析失败时回退当前时间——publishTime 只影响前台展示排序，不值得让任务失败。
func PublishTime(at string, fallback time.Time) string {
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		t = fallback
	}
	// FoodTalks 是中文站，publishTime 无时区字段，按运营口径固定北京时间。
	return t.In(beijing.Zone).Format("2006-01-02 15:04:05")
}
