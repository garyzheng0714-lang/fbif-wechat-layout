package main

// contrib_line.go — 客户投稿的两条线（2026-12-03 用户定：投稿开 FoodTalks 正式站，和测试站各走各的）。
//
// 一条线一整套：投稿系统专用入口（本机端口）、口令、回调钥匙、回调地址、审稿图地址前缀、任务库、FoodTalks 站、
// 卡片上的站名。启动时每条线各装一个 contribPipeline，线和线之间不共用任何一样：
//
//   - 站点客户端只在 siteClient 按这条线的站取，测试线拿不到正式站的客户端，正式线拿不到测试站的；
//     正式线另要排版工具连的就是 FoodTalks 正式站，连到别的环境（临时测试实例）就不写。
//   - 口令只认这条线自己的，一条线的口令到另一条线的端口上一律 401；两条线的口令或回调钥匙一样就不装后装的那条。
//   - 任务库各一个文件，编号各自从 1 起；通知链接、预览签名、管理接口都区分站点，不会串到另一条线的同号投稿。
//   - 这条线的口令、回调钥匙中台没下发全，就不装（端口不开、不收稿）。
//
// 业内通行的多环境隔离（各环境各一套凭证和存储、环境在启动时绑死不由请求选、界面上一眼分清正式环境）照这个做。

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"net/url"
	"path/filepath"
	"strings"
)

type contribLine struct {
	name              string        // test / prod：预览签名、管理接口路径、日志里认是哪条线
	site              foodTalksSite // FoodTalks 哪个站；卡片、提示里的站名和卡片头颜色也跟站走（foodtalks_site.go）
	listenAddr        string        // 投稿系统专用入口，只听本机
	tokenEnv          string        // 投稿系统调入口带的口令（X-Contrib-Token）
	webhookEnv        string        // 状态推回投稿系统的签名钥匙（whsec_ 写法）
	callbackURL       string        // 投稿系统收状态的地址（本机，框架方案 9.4：收件方写死在 L，不由请求带）
	callbackIDPrefix  string        // 推送的 webhook-id 前缀
	adminPath         string        // 本线独立的飞书登录入口
	reviewImagePrefix string        // 投稿系统审稿图的路径前缀
	jobsFile          string        // 任务库文件名，放在文章任务库旁边
}

var (
	contribLineTest = contribLine{
		name: "test", site: foodTalksTest,
		listenAddr: "127.0.0.1:9011", tokenEnv: "CONTRIB_L_TOKEN", webhookEnv: "CONTRIB_WEBHOOK_SECRET",
		callbackURL: "http://127.0.0.1:18230/internal/contrib/status", callbackIDPrefix: "layout-contrib",
		adminPath: "/test-admin/", reviewImagePrefix: "/test/files/review/", jobsFile: "contrib-jobs.json",
	}
	contribLineProd = contribLine{
		name: "prod", site: foodTalksMain,
		listenAddr: "127.0.0.1:9012", tokenEnv: "CONTRIB_PROD_L_TOKEN", webhookEnv: "CONTRIB_PROD_WEBHOOK_SECRET",
		callbackURL: "http://127.0.0.1:18232/internal/contrib/status", callbackIDPrefix: "layout-contrib-prod",
		adminPath: "/admin/", reviewImagePrefix: "/files/review/", jobsFile: "contrib-prod-jobs.json",
	}
	contribAllLines = []contribLine{contribLineTest, contribLineProd}
)

// contribLineNames 管理接口认的线名，告警提示照这个写（以前手写成 production，照着调回 404）。
func contribLineNames() string {
	names := make([]string, 0, len(contribAllLines))
	for _, line := range contribAllLines {
		names = append(names, line.name)
	}
	return strings.Join(names, " 或 ")
}

const contribSiteHost = "mp.foodtalks.cn" // 投稿系统的网址（两个站同一个域名，测试站挂在 /test 下）

func (l contribLine) token() string { return strings.TrimSpace(tableEnv(l.tokenEnv)) }

// webhookKey 读 whsec_<base64> 写法的回调钥匙，至少 24 字节（和投稿系统 internal/webhook 同一个规矩）。
func (l contribLine) webhookKey() ([]byte, error) {
	raw, ok := strings.CutPrefix(strings.TrimSpace(tableEnv(l.webhookEnv)), "whsec_")
	if !ok {
		return nil, errors.New("没配投稿回调钥匙（中台 " + l.webhookEnv + "，要写成 whsec_<base64>）")
	}
	key, err := base64.StdEncoding.DecodeString(raw)
	if err != nil || len(key) < 24 {
		return nil, errors.New("投稿回调钥匙不对（中台 " + l.webhookEnv + "，至少 24 字节的 base64）")
	}
	return key, nil
}

// label 卡片、提示里说发到哪；cardTemplate 卡片头的颜色：正式站醒目，审核入口跟随站点。
func (l contribLine) label() string        { return l.site.fullLabel }
func (l contribLine) cardTemplate() string { return l.site.cardColor }

// adminURL 只导航到本线。站点与路径来自线路配置，投稿人不能指定跳转地址。
func (l contribLine) adminURL(draftID string) string {
	if l.adminPath == "" {
		return ""
	}
	u := url.URL{Scheme: "https", Host: contribSiteHost, Path: l.adminPath}
	if draftID != "" {
		u.RawQuery = url.Values{"draft": {draftID}}.Encode()
	}
	return u.String()
}

// siteClient 这条线写的 FoodTalks。投稿取 FoodTalks 客户端只走这里（有源码测试守着）。
func (l contribLine) siteClient(sites foodTalksClients) func() (contribSiteAPI, error) {
	return func() (contribSiteAPI, error) {
		c, err := sites.lineClient(l.site.key)
		if errors.Is(err, errFoodTalksNotProduction) {
			return nil, fmt.Errorf("排版工具连的 FoodTalks 不是正式站（%s），%s这条线不写", currentFoodTalksTarget(), l.label())
		}
		return asSiteAPI[contribSiteAPI](c, err)
	}
}

// reviewImageURLAllowed 交稿时的图只许是这条线那个投稿站的审稿图。
func (l contribLine) reviewImageURLAllowed(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Host != contribSiteHost || u.Fragment != "" ||
		strings.Contains(u.Path, "..") || u.RawPath != "" {
		return false
	}
	return strings.HasPrefix(u.Path, l.reviewImagePrefix) && len(u.Path) > len(l.reviewImagePrefix)
}

func (l contribLine) jobsPath(publishJobsPath string) string {
	return filepath.Join(filepath.Dir(publishJobsPath), l.jobsFile)
}

// contribLines 装上的几条线（没装的不在里面）。
type contribLines []*contribPipeline

func (ls contribLines) byName(name string) *contribPipeline {
	for _, cp := range ls {
		if cp.line.name == name {
			return cp
		}
	}
	return nil
}

// monitoringFailures 几条投稿线里要找人的篇数（口径 lineNeedsPerson）；哪条线的任务库读不了算一篇。
func (ls contribLines) monitoringFailures() int {
	n := 0
	for _, cp := range ls {
		k, _ := cp.NeedsPerson(cp.now())
		n += k
	}
	return n
}

func (ls contribLines) recover() {
	for _, cp := range ls {
		cp.Recover()
	}
}

// installContribLines 中台给这条线下发了口令和回调钥匙才装；和已装的线口令或钥匙一样的不装。
func installContribLines(p *publishPipeline, publishPath string) contribLines {
	var lines contribLines
	admin := newContribAdminServiceFromEnv(filepath.Dir(publishPath))
	for _, line := range contribAllLines {
		if why := contribLineMissing(line, lines); why != "" {
			log.Printf("contrib %s: %s，%s这条线不装", line.name, why, line.label())
			continue
		}
		cp := newContribPipelineFromEnv(p, line, publishPath)
		cp.admin = admin
		lines = append(lines, cp)
	}
	return lines
}

// contribLineMissing 这条线装不了的原因；空是能装。
func contribLineMissing(line contribLine, installed contribLines) string {
	token := line.token()
	if token == "" {
		return "没配 " + line.tokenEnv
	}
	key, err := line.webhookKey()
	if err != nil {
		return err.Error()
	}
	for _, other := range installed {
		if other.line.token() == token {
			return line.tokenEnv + " 和 " + other.line.tokenEnv + " 是同一把，两条线要各用各的"
		}
		if otherKey, _ := other.line.webhookKey(); string(otherKey) == string(key) {
			return line.webhookEnv + " 和 " + other.line.webhookEnv + " 是同一把，两条线要各用各的"
		}
	}
	return ""
}
