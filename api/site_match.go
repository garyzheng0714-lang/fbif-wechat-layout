package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
)

type siteRef struct {
	Flash bool
	ID    int64
}

type siteCandidate struct {
	revision string
	siteRef
	title, body, event, lead       string
	strict                         *reprintMatcher
	followup, pending              bool
	sources, reports, reportTitles []string
}

// siteMatchKind 跨线查重撞上的是哪一种。值存在任务 JSON 里（老任务照读），也正是卡上、原因里写的字；
// 要改卡上的字在 label 里换，别改这几个值。
type siteMatchKind string

const (
	siteMatchSameSource siteMatchKind = "同一篇原文"
	siteMatchSameBody   siteMatchKind = "相同正文"
	siteMatchSameTitle  siteMatchKind = "相同标题"
	siteMatchSameEvent  siteMatchKind = "同一事件"
)

func (k siteMatchKind) label() string { return string(k) }

type siteMatch struct {
	Kind siteMatchKind `json:"kind,omitempty"`
	Link string        `json:"link,omitempty"`
}

func (m siteMatch) found() bool { return m.Link != "" }
func (m siteMatch) reason() string {
	return "FoodTalks 已有" + m.Kind.label() + "的稿件，" + m.Link
}
func (m siteMatch) cardText() string {
	if strings.HasPrefix(m.Link, "待发") {
		return feishucard.SafeText(m.reason(), 120)
	}
	return "FoodTalks 已有" + feishucard.SafeText(m.Kind.label(), 30) + "的稿件，[查看原稿](" + feishucard.SafeURL(m.Link) + ")"
}
func (m siteMatch) sameText() bool {
	return m.Kind == siteMatchSameSource || m.Kind == siteMatchSameBody
}

func siteSourceID(raw string) string {
	raw = strings.TrimPrefix(strings.TrimSpace(raw), "site:")
	if key, err := normalizeSiteSourceKey(raw); err == nil {
		return key
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return ""
	}
	u.Fragment = ""
	u.Host = strings.ToLower(u.Host)
	u.Scheme = "https"
	q := u.Query()
	for k := range q {
		if strings.HasPrefix(strings.ToLower(k), "utm_") {
			q.Del(k)
		}
	}
	if strings.Trim(u.Path, "/") == "" && q.Get("id") == "" && q.Get("articleId") == "" && q.Get("article_id") == "" && q.Get("newsId") == "" && q.Get("p") == "" {
		return ""
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func (q *siteCandidate) addSource(raw ...string) {
	for _, s := range raw {
		if id := siteSourceID(s); id != "" && !slices.Contains(q.sources, id) {
			q.sources = append(q.sources, id)
		}
	}
}

func flashCandidate(j flashJob) siteCandidate {
	q := siteCandidate{siteRef: siteRef{true, j.FlashID}, event: j.EventID}
	q.addSource(j.SourceURL)
	if j.Draft != nil {
		q.title = j.Draft.Title
		q.body = siteBody(foodtalks.FlashHTML(j.Draft.Body))
		q.addSource(j.Draft.Source.URL)
	}
	if j.Source != nil {
		q.addSource(j.Source.Article.URL)
		q.reportTitles = append(q.reportTitles, normalizeSiteTitle(j.Source.Article.Title))
		if ev := j.Source.Event; ev != nil {
			q.event = ev.ID
			q.reportTitles = append(q.reportTitles, normalizeSiteTitle(ev.Title))
			for _, r := range ev.Reports {
				q.reportTitles = append(q.reportTitles, normalizeSiteTitle(r.Title))
				if key := siteSourceID(r.URL); key != "" {
					q.reports = append(q.reports, key)
				}
			}
		}
	}
	return q
}

// contribCandidate 客户快讯记快讯编号，和同号的资讯分开认。
func contribCandidate(j contribJob) siteCandidate {
	ref := siteRef{ID: j.NewsID}
	if j.flash() {
		ref = siteRef{Flash: true, ID: j.FlashID}
	}
	return siteCandidate{siteRef: ref, title: j.Content.Title, body: siteBody(j.HTML)}
}

func newsCandidate(j publishJob) siteCandidate {
	q := siteCandidate{siteRef: siteRef{ID: j.FoodTalksNewsID}, title: j.Title, body: siteBody(j.ContentHTML)}
	q.event, q.followup = j.ReprintEvent, j.ReprintFollowup
	q.lead = reprintLead(j.ContentHTML)
	q.addSource(j.SourceKey, j.SourceURL, j.OriginalSourceURL)
	q.addSource(j.SourceAliases...)
	return q
}

func reprintLead(raw string) string {
	lines := []rune(plaintext.HTMLToPlain(raw))
	return string(lines[:min(600, len(lines))])
}

// 去掉版式与固定声明，避免只因共用页脚、品牌名或一个相似标题就判同文。
func siteBody(raw string) string {
	var lines []string
	for _, s := range strings.Split(plaintext.HTMLToPlain(raw), "\n") {
		if s == siteTipTitle || s == "提示:" {
			break
		}
		if s == flashAINote || s == flashAutoAINote || strings.HasPrefix(s, reprintEditorPrefix) ||
			(strings.HasPrefix(s, "本文为") && strings.Contains(s, "原创")) {
			continue
		}
		lines = append(lines, s)
	}
	return normalizeOriginalTitle(strings.Join(lines, ""))
}

func (q siteCandidate) match(other siteCandidate) siteMatchKind {
	if q.siteRef == other.siteRef && q.ID > 0 {
		return ""
	}
	for _, key := range q.sources {
		if slices.Contains(other.sources, key) {
			return siteMatchSameSource
		}
	}
	if q.body != "" && q.body == other.body {
		return siteMatchSameBody
	}
	if q.strict != nil {
		return q.strictMatch(other, (q.event != "" && q.event == other.event) || q.sameReport(other) || other.sameReport(q))
	}
	if title := normalizeSiteTitle(q.title); title != "" && title == normalizeSiteTitle(other.title) {
		return siteMatchSameTitle
	}
	if (q.event != "" && q.event == other.event) || q.sameReport(other) || other.sameReport(q) {
		return siteMatchSameEvent
	}
	return ""
}

func (q siteCandidate) sameReport(other siteCandidate) bool {
	if title := normalizeSiteTitle(other.title); title != "" && slices.Contains(q.reportTitles, title) {
		return true
	}
	for _, key := range q.reports {
		if slices.Contains(other.sources, key) || slices.Contains(other.reports, key) {
			return true
		}
	}
	return false
}

type siteReader interface {
	liveRows(context.Context, string, time.Time) ([]siteCandidate, error)
	readLive(context.Context, siteRef) (siteCandidate, bool, error)
}

type siteCatalog struct {
	reprintCache map[string]siteCandidate
	// 只合并已发表稿的线索，不向其他流程暴露客户待审稿。
	local func(string) (map[siteRef]siteCandidate, error)
	mu    sync.Mutex
	cache map[string]cachedSiteBody
}

type cachedSiteBody struct {
	title, body string
	sources     []string
	expires     time.Time
}

// siteLine 往 FoodTalks 写稿的一条线（文章、快讯、每条投稿线）：跨线查重共用一本目录（useCatalog），
// 它已发表的稿进目录（publishedOn），任务库一写就告诉看门狗（OnWrite，publish_monitor_wake.go）。加线只在 siteLines 加一行。
type siteLine interface {
	useCatalog(*siteCatalog)
	publishedOn(site string, out map[siteRef]siteCandidate) error
	onWrite(func())
}

func (p *publishPipeline) siteLines() []siteLine {
	lines := []siteLine{articleSiteLine{p}}
	if p.flash != nil {
		lines = append(lines, p.flash)
	}
	for _, cp := range p.contrib {
		lines = append(lines, cp)
	}
	return lines
}

func connectSiteCatalog(p *publishPipeline) {
	c := &siteCatalog{local: p.publishedCandidates, cache: make(map[string]cachedSiteBody)}
	for _, line := range p.siteLines() {
		line.useCatalog(c)
	}
}

// 本服务经手的全部历史来源和事件都参与比对。命中时仍要向本站读回，确认没有下线。
func (p *publishPipeline) publishedCandidates(site string) (map[siteRef]siteCandidate, error) {
	out := make(map[siteRef]siteCandidate)
	for _, line := range p.siteLines() {
		if err := line.publishedOn(site, out); err != nil {
			return nil, err
		}
	}
	return out, nil
}

type articleSiteLine struct{ p *publishPipeline }

func (a articleSiteLine) useCatalog(c *siteCatalog) { a.p.catalog = c }
func (a articleSiteLine) onWrite(fn func())         { a.p.store.OnWrite(fn) }
func (a articleSiteLine) publishedOn(site string, out map[siteRef]siteCandidate) error {
	jobs, err := a.p.store.All()
	if err != nil {
		return err
	}
	for _, j := range jobs {
		if j.FoodTalksSite == site && j.Stage == publishStagePublished && j.FoodTalksNewsID > 0 {
			q := newsCandidate(j)
			out[q.siteRef] = q
		}
	}
	return nil
}

func (p *flashPipeline) useCatalog(c *siteCatalog) { p.catalog = c }
func (p *flashPipeline) onWrite(fn func())         { p.store.OnWrite(fn) }
func (p *flashPipeline) publishedOn(site string, out map[siteRef]siteCandidate) error {
	flashes, err := p.store.List()
	if err != nil {
		return err
	}
	for _, j := range flashes {
		if j.siteKey() == site && j.Stage == flashStagePublished && j.FlashID > 0 {
			q := flashCandidate(j)
			out[q.siteRef] = q
		}
	}
	return nil
}

func (cp *contribPipeline) useCatalog(c *siteCatalog) { cp.catalog = c }
func (cp *contribPipeline) onWrite(fn func())         { cp.store.OnWrite(fn) }
func (cp *contribPipeline) publishedOn(site string, out map[siteRef]siteCandidate) error {
	if cp.line.site.key != site {
		return nil
	}
	entries, err := cp.store.List()
	if err != nil {
		return err
	}
	for _, j := range entries {
		if j.Stage != contribStagePublished {
			continue
		}
		if q := contribCandidate(j); q.ID > 0 {
			out[q.siteRef] = q
		}
	}
	return nil
}

func (c *siteCatalog) lookup(ctx context.Context, site string, client siteReader, q siteCandidate, now time.Time) (siteMatch, error) {
	if client == nil || strings.TrimSpace(q.title) == "" {
		return siteMatch{}, errors.New("没有可核对的稿件或站点")
	}
	var local map[siteRef]siteCandidate
	if c != nil && c.local != nil {
		var err error
		local, err = c.local(site)
		if err != nil {
			return siteMatch{}, err
		}
	}
	rows, err := client.liveRows(ctx, q.title, now)
	if err != nil {
		return siteMatch{}, err
	}
	seen := make(map[siteRef]bool)
	var hint siteMatch
	for ref, known := range local {
		if q.match(known) != "" {
			rows = append(rows, siteCandidate{siteRef: ref})
		}
	}
	for _, r := range rows {
		if r.siteRef == q.siteRef || r.ID <= 0 || seen[r.siteRef] {
			continue
		}
		seen[r.siteRef] = true
		path := "/news/"
		if r.Flash {
			path = "/flash/"
		}
		link := foodTalksSiteFrontURL(site) + path + strconv.FormatInt(r.ID, 10)
		known := local[r.siteRef]
		r.event, r.reports, r.reportTitles = known.event, known.reports, known.reportTitles
		r.sources = append(r.sources, known.sources...)
		if kind := q.match(r); kind != "" && r.title != "" {
			hint = siteMatch{kind, link}
			if hint.sameText() {
				return hint, nil
			}
			if kind == siteMatchSameTitle && !q.Flash && !r.Flash && q.ID > 0 && len(q.sources) > 0 {
				// 文章线同名已是硬闸。客户稿仍需核对正文，给出同文或同名的准确提示。
				continue
			}
		}
		if r.body == "" {
			detail, live, err := c.detail(ctx, client, r, site+"|"+link, now)
			if err != nil {
				return siteMatch{}, err
			}
			if !live {
				continue
			}
			r.body, r.title = detail.body, detail.title
			r.sources = append(r.sources, detail.sources...)
		}
		if kind := q.match(r); kind != "" {
			m := siteMatch{kind, link}
			if m.sameText() {
				return m, nil
			}
			if !hint.found() {
				hint = m
			}
		}
	}
	return hint, nil
}

// 每次重新取在架列表，缓存的只是正文。命中后和回收旧任务时都按站点区分。
func (c *siteCatalog) detail(ctx context.Context, client siteReader, row siteCandidate, cacheKey string, now time.Time) (siteCandidate, bool, error) {
	if c == nil || c.cache == nil || row.title == "" {
		return client.readLive(ctx, row.siteRef)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if item, ok := c.cache[cacheKey]; ok && item.title == row.title && item.expires.After(now) {
		row.body, row.sources = item.body, item.sources
		return row, true, nil
	}
	detail, live, err := client.readLive(ctx, row.siteRef)
	if err == nil && live {
		for k, v := range c.cache {
			if !v.expires.After(now) {
				delete(c.cache, k)
			}
		}
		c.cache[cacheKey] = cachedSiteBody{detail.title, detail.body, detail.sources, now.Add(30 * time.Minute)}
	}
	return detail, live, err
}

// 只取本站后台。从第 1 页读到 30 天边界（与同题规则一致），同标题再不限日期查一次。
func (c *foodTalksClient) liveRows(ctx context.Context, title string, now time.Time) ([]siteCandidate, error) {
	return c.listSiteRows(ctx, []string{title, ""}, now, foodtalks.PublishStatusPublished)
}

// reprintRows 不用标题筛选或时间窗口，分别读完整的已发布和待发布列表。
func (c *foodTalksClient) reprintRows(ctx context.Context) ([]siteCandidate, error) {
	var all []siteCandidate
	for _, status := range []int{foodtalks.PublishStatusPublished, foodtalks.PublishStatusDraft} {
		rows, err := c.listSiteRows(ctx, []string{""}, time.Time{}, status)
		if err != nil {
			return nil, err
		}
		all = append(all, rows...)
	}
	return all, nil
}

func (c *foodTalksClient) listSiteRows(ctx context.Context, filters []string, now time.Time, status int) ([]siteCandidate, error) {
	var out []siteCandidate
	for _, flash := range []bool{false, true} {
		path := foodtalks.NewsPath + "/page"
		if flash {
			path = foodtalks.FlashPagePath
		}
		for _, filter := range filters {
			seen := make(map[int64]bool)
			expected := -1
			for page := 1; ; page++ {
				params := url.Values{"current": {strconv.Itoa(page)}, "size": {"100"}, "publishStatus": {strconv.Itoa(status)}}
				if filter != "" {
					params.Set("title", filter)
				}
				data, err := c.AdminCall(ctx, "查重", http.MethodGet, path+"?"+params.Encode(), nil)
				if err != nil {
					return nil, err
				}
				var result struct {
					Records []struct {
						foodtalks.Flash
						UpdateTime json.RawMessage `json:"updateTime"`
					} `json:"records"`
					Total *int `json:"total"`
				}
				if err = json.Unmarshal(data, &result); err != nil || result.Records == nil {
					return nil, errors.New("FoodTalks 查重列表不完整")
				}
				if now.IsZero() && (result.Total == nil || *result.Total < 0 || (expected >= 0 && expected != *result.Total)) {
					return nil, errors.New("FoodTalks 转载查重缺少总数或翻页期间有变化")
				}
				if result.Total != nil {
					expected = *result.Total
				}
				older := false
				for _, item := range result.Records {
					if item.ID <= 0 || seen[item.ID] {
						return nil, errors.New("FoodTalks 查重列表缺编号或翻页重复")
					}
					seen[item.ID] = true
					if at, err := time.ParseInLocation("2006-01-02 15:04:05", item.PublishTime, beijing.Zone); !now.IsZero() && filter == "" && err == nil && now.Sub(at) > siteDuplicateAutoCloseWindow {
						older = true
						continue
					}
					if item.PublishStatus != status || item.IsBanned != 0 {
						continue
					}
					q := siteCandidate{siteRef: siteRef{flash, item.ID}, title: item.Title, body: siteBody(item.Content)}
					q.pending = status == foodtalks.PublishStatusDraft
					if now.IsZero() {
						if v := string(item.UpdateTime); v != "null" && v != "0" && v != `""` {
							q.revision = v
						}
						q.lead = reprintLead(item.Content)
						q.addOriginalLink(item.Content)
					}
					q.addSource(item.SourceURL)
					out = append(out, q)
				}
				if now.IsZero() && len(seen) > expected {
					return nil, errors.New("FoodTalks 查重总数与列表不符")
				}
				if older || len(seen) >= expected {
					break
				}
				if len(result.Records) == 0 {
					return nil, errors.New("FoodTalks 查重列表缺页")
				}
			}
		}
	}
	return out, nil
}

var originalLinkPattern = regexp.MustCompile(`(?i)<a\b[^>]*?href=["']([^"']+)["'][^>]*>[^<]*《[^<]*》`)

func (q *siteCandidate) addOriginalLink(raw string) {
	if match := originalLinkPattern.FindStringSubmatch(raw); match != nil {
		q.addSource(html.UnescapeString(match[1]))
	}
}

func (c *foodTalksClient) readLive(ctx context.Context, ref siteRef) (siteCandidate, bool, error) {
	return c.readSiteRow(ctx, ref, foodtalks.PublishStatusPublished)
}

func (c *foodTalksClient) readSiteRow(ctx context.Context, ref siteRef, status int) (siteCandidate, bool, error) {
	q := siteCandidate{siteRef: ref}
	if ref.Flash {
		f, err := c.GetFlash(ctx, ref.ID)
		if err != nil {
			return q, false, err
		}
		if f.ID != ref.ID {
			return q, false, fmt.Errorf("快讯 %d 读回编号不符", ref.ID)
		}
		q.title, q.body = f.Title, siteBody(f.Content)
		q.addSource(f.SourceURL)
		q.lead = reprintLead(f.Content)
		return q, f.PublishStatus == status && f.IsBanned == 0, nil
	}
	n, err := c.GetNews(ctx, ref.ID)
	if err != nil {
		return q, false, err
	}
	if n.ID != ref.ID {
		return q, false, fmt.Errorf("资讯 %d 读回编号不符", ref.ID)
	}
	q.title, q.body = n.Title, siteBody(n.Content)
	q.lead = reprintLead(n.Content)
	q.addOriginalLink(n.Content)
	return q, n.PublishStatus == status && n.IsBanned == 0, nil
}
