package main

// foodtalks_site.go — 每篇稿发到哪个 FoodTalks（2026-11-30 用户定：新流程先发测试站）。
//
// 自动转载先发 FoodTalks 测试站，伙伴在「FoodTalks 网站自动运营」群里审（客户投稿测试、正式两条线，见 contrib_line.go）；文章那条线、
// 首页轮播图照旧发正式站。站点在建单那一刻定下、记在任务上（publishJob.FoodTalksSite），
// 之后读写 FoodTalks 一律经 p.siteAPI(job) 取客户端、经 publishJobFrontURL(job) 拼网址，
// 测试站的稿子碰不到正式站，正式站的稿子也不会跑去测试站。
//
// 一个站的事（任务上记的键、站名、前台网址、卡片颜色、写入锁）只写在下面的表里；客户端只经 foodTalksClients 现建。
// 库里存的写法不动：文章任务、投稿线记站点键（"" / "test"），快讯任务记站名（production / test，空是测试站），读进来就换成这张表里的站。

import (
	"errors"
	"fmt"
	"sync"

	"fbif-wechat-layout/api/internal/foodtalks"
)

const (
	foodTalksSiteMain = ""     // 服务配置的那个站（FOODTALKS_BASE_URL，现在是正式站）；存量任务都是它
	foodTalksSiteTest = "test" // FoodTalks 测试站

	foodTalksTestBaseURL  = "https://api-we-test.foodtalks.cn"
	foodTalksTestFrontURL = "https://test.foodtalks.cn"
)

// foodTalksSite 一个 FoodTalks 站。
type foodTalksSite struct {
	key       string // 任务上记的站点键
	name      string // production / test：快讯任务上记的值、监控里报的站名
	label     string // 卡片、提示里说发到哪
	fullLabel string // 带「正式站」的全称：客户投稿正式线点通过就真公开了，卡片、提示一眼分清（红线 55）
	adminHome string
	cardColor string // 客户投稿卡片头的颜色：正式站醒目（红线 55）；快讯卡两站都用 wathet（flash_card.go）
	writes    *sync.Mutex
}

var (
	foodTalksMain = foodTalksSite{key: foodTalksSiteMain, name: "production", label: "FoodTalks", fullLabel: "FoodTalks 正式站",
		adminHome: "https://admin-we.foodtalks.cn/", cardColor: "orange", writes: &sync.Mutex{}}
	foodTalksTest = foodTalksSite{key: foodTalksSiteTest, name: "test", label: "FoodTalks 测试站", fullLabel: "FoodTalks 测试站",
		adminHome: "https://admin-we-test.foodtalks.cn/", cardColor: "wathet", writes: &sync.Mutex{}}
)

// foodTalksSiteByKey 任务上记的站点键认是哪个站；不认识的回 false，调用方不写（fail closed）。
func foodTalksSiteByKey(key string) (foodTalksSite, bool) {
	switch key {
	case foodTalksSiteMain:
		return foodTalksMain, true
	case foodTalksSiteTest:
		return foodTalksTest, true
	}
	return foodTalksSite{}, false
}

// foodTalksSiteNamed 发哪个站的中台开关（FLASH_FOODTALKS_TARGET、REPRINT_FOODTALKS_TARGET）：只认逐字的 production，
// 别的（没写、写错）都是测试站（红线 53、54）。
func foodTalksSiteNamed(target string) foodTalksSite {
	if target == foodTalksMain.name {
		return foodTalksMain
	}
	return foodTalksTest
}

func (s foodTalksSite) main() bool { return s.key == foodTalksSiteMain }

// target 这个站是哪个 FoodTalks 环境（口径同 foodTalksURLTarget），环境守卫用。正式站那条线看服务连的地址。
func (s foodTalksSite) target() string {
	if s.main() {
		return currentFoodTalksTarget()
	}
	return foodTalksTest.name
}

// frontURL 这个站前台网址的前缀（不带结尾斜杠）。
func (s foodTalksSite) frontURL() string {
	if s.main() {
		return siteFrontURL()
	}
	return foodTalksTestFrontURL
}

// lockWrite 同站各条线从最后一次查重到写入结果落盘串行。不同标题也可能是同文或同一件事。
func (s foodTalksSite) lockWrite() func() {
	s.writes.Lock()
	return s.writes.Unlock
}

// 下面三个按站点键取，键不认识的按正式站说（只用在提示、网址上；读写客户端不认识就拒）。
func foodTalksSiteLabel(key string) string    { return siteForDisplay(key).label }
func foodTalksSiteFrontURL(key string) string { return siteForDisplay(key).frontURL() }
func foodTalksSiteTarget(key string) string   { return siteForDisplay(key).target() }

func siteForDisplay(key string) foodTalksSite {
	if key == foodTalksSiteTest {
		return foodTalksTest
	}
	return foodTalksMain
}

var (
	errFoodTalksTestNotConfigured = fmt.Errorf("FoodTalks 测试站凭证没配（中台 %s）", foodTalksTestTokenEnv)
	errFoodTalksSiteUnknown       = errors.New("FoodTalks 站点不认识")
	errFoodTalksNotProduction     = errors.New("排版工具连的 FoodTalks 不是正式站")
)

// foodTalksClients 现建 FoodTalks 客户端只走这里。正式站的客户端都挂同一份凭证健康（auth）：哪条线先收到 401，
// 监控都报凭证失效（以前只有文章那条线挂了，快讯、投稿正式线收到 401 监控照样全绿）。测试站的 401 不算正式凭证的证据。
type foodTalksClients struct {
	auth *foodtalks.AuthHealth // 可空：测试装配、流水线外的零星读取不报
}

func (c foodTalksClients) client(s foodTalksSite) (*foodTalksClient, error) {
	if !s.main() {
		// 测试站网关要带浏览器的三个头（origin 不空就带），见 docs/foodtalks-api-contract.md。
		token := foodTalksTestToken()
		if token == "" {
			return nil, errFoodTalksTestNotConfigured
		}
		return wrapFoodTalksClient(foodtalks.New(foodTalksTestBaseURL, token, foodTalksTestFrontURL, nil))
	}
	return wrapFoodTalksClient(foodtalks.New(foodTalksBaseURL(), foodTalksToken(), foodTalksOrigin(), c.auth))
}

// foodTalksClient 一个站的 FoodTalks 客户端（internal/foodtalks），加上同站查重读在架稿的两样（liveRows、readLive，在 site_match.go）。
type foodTalksClient struct{ *foodtalks.Client }

func wrapFoodTalksClient(c *foodtalks.Client, err error) (*foodTalksClient, error) {
	if err != nil {
		return nil, err
	}
	return &foodTalksClient{c}, nil
}

// newFoodTalksClientFromEnv 正式站客户端，从中台下发的 env 构造；任一凭证缺失返回 foodtalks.ErrNotConfigured
// （fail loud）。不留默认 Base URL：测试/正式环境域名不同，写死任何一个都会让缺配置静默打错环境。不挂凭证健康。
func newFoodTalksClientFromEnv() (*foodTalksClient, error) {
	return foodTalksClients{}.client(foodTalksMain)
}

// 各线要的接口都由同一个客户端满足。
var (
	_ siteReader         = (*foodTalksClient)(nil)
	_ foodTalksAPI       = (*foodTalksClient)(nil)
	_ foodTalksFlashAPI  = (*foodTalksClient)(nil)
	_ foodTalksBannerAPI = (*foodTalksClient)(nil)
	_ contribSiteAPI     = (*foodTalksClient)(nil)
)

// lineClient 快讯、客户投稿这种自己定发哪个站的线写的客户端：只给认识的站；正式站只在排版工具连的就是正式环境时给
// （临时测试实例连着测试环境，不能冒称正式站写，红线 53、55）。两种拒绝由线自己说成人话。
func (c foodTalksClients) lineClient(key string) (*foodTalksClient, error) {
	s, ok := foodTalksSiteByKey(key)
	if !ok {
		return nil, fmt.Errorf("%w：%s", errFoodTalksSiteUnknown, key)
	}
	if s.main() {
		if target := currentFoodTalksTarget(); target != foodTalksMain.name {
			return nil, fmt.Errorf("%w（%s）", errFoodTalksNotProduction, target)
		}
	}
	return c.client(s)
}

// asSiteAPI 把现建的客户端交成各线要的接口；建不成时交回真正的 nil 接口，不是装着空指针的接口。
func asSiteAPI[T any](c *foodTalksClient, err error) (T, error) {
	var zero T
	if err != nil {
		return zero, err
	}
	return any(c).(T), nil
}

// foodTalksClientForSite 流水线外要用具体客户端的地方（铸官方预览令牌）；键不认识的按正式站。
func foodTalksClientForSite(key string) (*foodTalksClient, error) {
	return foodTalksClients{}.client(siteForDisplay(key))
}

func publishJobFrontURL(job publishJob) string { return foodTalksSiteFrontURL(job.FoodTalksSite) }

// publishJobOnMainSite 这篇发正式站（文章那条线）。测试站的稿子不外发、不建首页轮播图、
// 不进每周手改清单。
func publishJobOnMainSite(job publishJob) bool { return job.FoodTalksSite == foodTalksSiteMain }

// draftOnTestSite 草稿建在测试站：StagingTarget 记的是建稿时的环境目标（不是站点键），没记的老稿也按测试站。
func (j publishJob) draftOnTestSite() bool {
	return j.StagingTarget == "" || j.StagingTarget == foodTalksTest.name
}

// sites 流水线的客户端工厂：正式站的都挂流水线的凭证健康。
func (p *publishPipeline) sites() foodTalksClients { return foodTalksClients{auth: p.foodTalksAuth} }

// siteAPI 这篇稿该读写的那个 FoodTalks。流水线里取 FoodTalks 客户端只走这里（有源码测试守着）。
func (p *publishPipeline) siteAPI(job publishJob) (foodTalksAPI, error) {
	if p == nil {
		return nil, foodtalks.ErrNotConfigured
	}
	if job.FoodTalksSite == foodTalksSiteTest {
		if p.testFoodTalks == nil {
			return nil, errFoodTalksTestNotConfigured
		}
		return p.testFoodTalks()
	}
	if job.FoodTalksSite != foodTalksSiteMain {
		return nil, errors.New("任务记的 FoodTalks 站点不认识：" + job.FoodTalksSite)
	}
	if p.foodTalks == nil {
		return nil, foodtalks.ErrNotConfigured
	}
	return p.foodTalks()
}

// hasSiteAPI 这篇稿的站点客户端装没装（测试里常只装一个）。
func (p *publishPipeline) hasSiteAPI(job publishJob) bool {
	if p == nil {
		return false
	}
	if job.FoodTalksSite == foodTalksSiteTest {
		return p.testFoodTalks != nil
	}
	return p.foodTalks != nil
}

// mainSiteAPI 不针对某一篇、只管正式站的活（每周手改清单、按资讯编号修存量链接）用它。
func (p *publishPipeline) mainSiteAPI() (foodTalksAPI, error) {
	return p.siteAPI(publishJob{})
}
