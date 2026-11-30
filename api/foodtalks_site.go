package main

// foodtalks_site.go — 每篇稿发到哪个 FoodTalks（2026-11-30 用户定：新流程先发测试站）。
//
// 自动转载、客户投稿先发 FoodTalks 测试站，伙伴在「FoodTalks 网站自动运营」群里审；文章那条线、
// 首页轮播图照旧发正式站。站点在建单那一刻定下、记在任务上（publishJob.FoodTalksSite），
// 之后读写 FoodTalks 一律经 p.siteAPI(job) 取客户端、经 publishJobFrontURL(job) 拼网址，
// 测试站的稿子碰不到正式站，正式站的稿子也不会跑去测试站。快讯那条线也从这里取测试站客户端。

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	foodTalksSiteMain = ""     // 服务配置的那个站（FOODTALKS_BASE_URL，现在是正式站）；存量任务都是它
	foodTalksSiteTest = "test" // FoodTalks 测试站

	// foodTalksAutoOpsChatEnv「FoodTalks 网站自动运营」群：测试站的稿（快讯、自动转载、客户投稿）审核卡都发这个群。
	foodTalksAutoOpsChatEnv = "FOODTALKS_AUTO_OPS_CHAT_ID"

	foodTalksTestTokenEnv = "FOODTALKS_TEST_TOKEN" // 测试站凭证，中台下发；缺了就报错，不拿正式站的顶
	foodTalksTestBaseURL  = "https://api-we-test.foodtalks.cn"
	foodTalksTestFrontURL = "https://test.foodtalks.cn"
)

var errFoodTalksTestNotConfigured = fmt.Errorf("FoodTalks 测试站凭证没配（中台 %s）", foodTalksTestTokenEnv)

// newFoodTalksTestClientFromEnv 测试站客户端。测试站网关要带浏览器的三个头（origin 不空就带），
// 见 docs/foodtalks-api-contract.md。
func newFoodTalksTestClientFromEnv() (*foodTalksClient, error) {
	token := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(os.Getenv(foodTalksTestTokenEnv)), "Bearer "))
	if token == "" {
		return nil, errFoodTalksTestNotConfigured
	}
	return &foodTalksClient{httpClient: &http.Client{Timeout: 30 * time.Second}, baseURL: foodTalksTestBaseURL,
		token: token, origin: foodTalksTestFrontURL}, nil
}

// foodTalksClientForSite 这个站的客户端（流水线外要用具体客户端的地方，比如铸官方预览令牌）。
func foodTalksClientForSite(site string) (*foodTalksClient, error) {
	if site == foodTalksSiteTest {
		return newFoodTalksTestClientFromEnv()
	}
	return newFoodTalksClientFromEnv()
}

// normalizeFoodTalksSite 只认空（正式站）和 test。
func normalizeFoodTalksSite(raw string) (string, error) {
	switch strings.TrimSpace(raw) {
	case foodTalksSiteMain:
		return foodTalksSiteMain, nil
	case foodTalksSiteTest:
		return foodTalksSiteTest, nil
	}
	return "", fmt.Errorf("不认识的 FoodTalks 站点 %q", raw)
}

// foodTalksSiteLabel 卡片、提示里说发到哪。
func foodTalksSiteLabel(site string) string {
	if site == foodTalksSiteTest {
		return "FoodTalks 测试站"
	}
	return "FoodTalks"
}

// foodTalksSiteFrontURL 这个站前台网址的前缀（不带结尾斜杠）。
func foodTalksSiteFrontURL(site string) string {
	if site == foodTalksSiteTest {
		return foodTalksTestFrontURL
	}
	return siteFrontURL()
}

// foodTalksSiteTarget 这个站是哪个 FoodTalks 环境（口径同 foodTalksURLTarget），环境守卫用。
func foodTalksSiteTarget(site string) string {
	if site == foodTalksSiteTest {
		return "test"
	}
	return currentFoodTalksTarget()
}

// foodTalksAutoOpsChatID 网站自动运营群；没配回空。
func foodTalksAutoOpsChatID() string { return strings.TrimSpace(os.Getenv(foodTalksAutoOpsChatEnv)) }

func publishJobFrontURL(job publishJob) string { return foodTalksSiteFrontURL(job.FoodTalksSite) }

// publishJobOnMainSite 这篇发正式站（文章那条线）。测试站的稿子不外发、不自动公开、不建首页轮播图、
// 不进每周手改清单。
func publishJobOnMainSite(job publishJob) bool { return job.FoodTalksSite == foodTalksSiteMain }

// siteAPI 这篇稿该读写的那个 FoodTalks。流水线里取 FoodTalks 客户端只走这里（有源码测试守着）。
func (p *publishPipeline) siteAPI(job publishJob) (foodTalksAPI, error) {
	if p == nil {
		return nil, errFoodTalksNotConfigured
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
		return nil, errFoodTalksNotConfigured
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
