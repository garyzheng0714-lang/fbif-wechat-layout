package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
)

// 固定最近 30 天的发稿速度，扩容只加历史。列表全部不带正文、修订号。
type opsReadCount struct {
	recentNews, recentFlash, titleNews, titleFlash int
	newsDetails, flashDetails                      int
	firstNews                                      int
}

type opsTestSite struct {
	mu            sync.Mutex
	now           time.Time
	news, flashes []foodtalks.Flash
	count         opsReadCount
	shift         string
}

type opsTestSiteTemplate struct {
	news, flashes []foodtalks.Flash
}

var (
	opsTestTemplatesMu sync.Mutex
	opsTestTemplates   = map[int]opsTestSiteTemplate{}
)

func opsTestTemplateFor(now time.Time, scale int) opsTestSiteTemplate {
	opsTestTemplatesMu.Lock()
	defer opsTestTemplatesMu.Unlock()
	if tmpl, ok := opsTestTemplates[scale]; ok {
		return tmpl
	}
	makeRows := func(label string, size, perDay int) []foodtalks.Flash {
		rows := make([]foodtalks.Flash, size)
		for i := range rows {
			age := time.Duration(i) * 24 * time.Hour / time.Duration(perDay)
			if i >= 30*perDay {
				age = 30*24*time.Hour + time.Duration(i-30*perDay)*2*time.Hour
			}
			rows[i] = foodtalks.Flash{ID: int64(size - i), Title: label + strconv.Itoa(size-i), PublishStatus: 1, PublishTime: now.Add(-age - time.Minute).Format(time.DateTime)}
		}
		return rows
	}
	tmpl := opsTestSiteTemplate{
		news:    makeRows("历史资讯", 60000*scale, 40),
		flashes: makeRows("历史快讯", 30000*scale, 60),
	}
	opsTestTemplates[scale] = tmpl
	return tmpl
}

func newOpsTestSite(t *testing.T, scale int) (*opsTestSite, *foodTalksClient) {
	t.Helper()
	now := time.Date(2026, 12, 17, 13, 0, 0, 0, beijing.Zone)
	tmpl := opsTestTemplateFor(now, scale)
	s := &opsTestSite{
		now:     now,
		news:    append([]foodtalks.Flash(nil), tmpl.news...),
		flashes: append([]foodtalks.Flash(nil), tmpl.flashes...),
	}
	server := httptest.NewServer(s)
	t.Cleanup(server.Close)
	client, err := wrapFoodTalksClient(foodtalks.New(server.URL, "fake", "", nil))
	if err != nil {
		t.Fatal(err)
	}
	return s, client
}

func (s *opsTestSite) insertNews(title string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.insertLocked(title)
}

func (s *opsTestSite) insertLocked(title string) {
	news := foodtalks.Flash{ID: s.news[0].ID + 1, Title: title, PublishStatus: 1, PublishTime: s.now.Add(-time.Second).Format(time.DateTime)}
	s.news = append([]foodtalks.Flash{news}, s.news...)
}

func (s *opsTestSite) takeCount() opsReadCount {
	s.mu.Lock()
	defer s.mu.Unlock()
	got := s.count
	s.count = opsReadCount{}
	return got
}

func (s *opsTestSite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r.Method != http.MethodGet {
		http.Error(w, "只许读", http.StatusMethodNotAllowed)
		return
	}
	path, rows := foodtalks.NewsPath, s.news
	flash := strings.HasPrefix(r.URL.Path, foodtalks.FlashPath+"/")
	if flash {
		path, rows = foodtalks.FlashPath, s.flashes
	}
	write := func(data any) { _ = json.NewEncoder(w).Encode(map[string]any{"code": 0, "data": data}) }
	if r.URL.Path != path+"/page" {
		id, err := strconv.ParseInt(strings.TrimPrefix(r.URL.Path, path+"/"), 10, 64)
		if flash {
			s.count.flashDetails++
		} else {
			s.count.newsDetails++
		}
		if err != nil || id <= 0 || id > rows[0].ID {
			http.Error(w, "编号不对", http.StatusNotFound)
			return
		}
		row := rows[rows[0].ID-id]
		if row.Content == "" {
			row.Content = "<p>这是一篇旧报道，讲述过去的行业发展情况。</p>"
		}
		write(row)
		return
	}
	params := r.URL.Query()
	page, err := strconv.Atoi(params.Get("current"))
	if err != nil || page < 1 || params.Get("size") != "100" || params.Get("publishStatus") != "1" {
		http.Error(w, "只允许每页100条已发布稿", http.StatusBadRequest)
		return
	}
	title := params.Get("title")
	switch {
	case title != "" && flash:
		s.count.titleFlash++
	case title != "":
		s.count.titleNews++
	case flash:
		s.count.recentFlash++
	default:
		s.count.recentNews++
		if page == 1 {
			s.count.firstNews++
		}
		if page == 2 && s.shift == "total" {
			rows = rows[:len(rows)-1]
		} else if page == 2 && s.shift != "" {
			s.insertLocked("分页时刚发的新稿")
			rows = s.news
			switch s.shift {
			case "once":
				s.shift = ""
			case "duplicate":
				rows = rows[:len(rows)-1]
			}
		}
	}
	if title != "" {
		var filtered []foodtalks.Flash
		for _, row := range rows {
			if strings.Contains(row.Title, title) {
				filtered = append(filtered, row)
			}
		}
		rows = filtered
	}
	if page > 50 {
		http.Error(w, "测试拒绝扫完全站", http.StatusBadRequest)
		return
	}
	start := min((page-1)*100, len(rows))
	records := append([]foodtalks.Flash{}, rows[start:min(start+100, len(rows))]...)
	for i := range records {
		records[i].Content = ""
	}
	write(map[string]any{"records": records, "total": len(rows)})
}

func TestOpsSiteReadBudget(t *testing.T) {
	want := opsReadCount{recentNews: 13, recentFlash: 19, titleNews: 1, titleFlash: 1, newsDetails: 6, flashDetails: 6, firstNews: 1}
	for _, scale := range []int{1, 2} {
		t.Run(fmt.Sprintf("%d万资讯%d万快讯", 6*scale, 3*scale), func(t *testing.T) {
			site, reader := newOpsTestSite(t, scale)
			c := &siteCatalog{}
			check := func(q siteCandidate, fresh bool, expect opsReadCount) {
				t.Helper()
				match, err := c.matchOps(t.Context(), reader, q, 1, site.now, fresh)
				got := site.takeCount()
				t.Logf("发布复查=%t，快讯=%t，近期资讯/快讯 %d/%d 页，标题 %d/%d 页，详情 %d/%d 篇", fresh, q.Flash, got.recentNews, got.recentFlash, got.titleNews, got.titleFlash, got.newsDetails, got.flashDetails)
				if err != nil || match.found() || got != expect {
					t.Fatalf("得到 %+v，预期 %+v，命中 %+v，错误 %v", got, expect, match, err)
				}
			}
			q := siteCandidate{title: "青苹果汁的新品上市计划", body: "全新配方将于明年面世", strict: newReprintMatcher(map[string]string{"示例食品": "示例食品"})}
			q.strict.prepare(q)
			check(q, false, want)
			check(q, true, want)
			q = siteCandidate{siteRef: siteRef{Flash: true}, title: "某公司发布财报", body: "本季度销售额增长"}
			c = &siteCatalog{}
			check(q, false, want)
			warm := want
			warm.recentNews, warm.recentFlash, warm.firstNews = 0, 0, 0
			for i := range 3 {
				q.title = fmt.Sprintf("同一分钟收到的稿件%d", i)
				check(q, false, warm)
			}
			check(q, true, want)
		})
	}
}

func TestOpsSiteHistoryAndFreshRelease(t *testing.T) {
	site, client := newOpsTestSite(t, 1)
	c := &siteCatalog{}
	lookup := func(q siteCandidate, fresh bool, kind siteMatchKind, suffix string) {
		t.Helper()
		m, err := c.matchOps(t.Context(), client, q, 1, site.now, fresh)
		if err != nil || m.Kind != kind || !strings.HasSuffix(m.Link, suffix) {
			t.Fatalf("%q %+v %v", q.title, m, err)
		}
	}
	lookup(siteCandidate{title: "历史资讯12345"}, false, siteMatchSameTitle, "/news/12345")
	lookup(siteCandidate{title: "历史快讯12345"}, false, siteMatchSameTitle, "/flash/12345")
	old := siteCandidate{siteRef: siteRef{ID: 2}, title: "很久以前的报道"}
	old.addSource("https://example.com/old/2")
	c.local = func(string) (map[siteRef]siteCandidate, error) {
		return map[siteRef]siteCandidate{old.siteRef: old}, nil
	}
	q := siteCandidate{title: "完全不同的标题", sources: old.sources}
	lookup(q, false, siteMatchSameSource, "/news/2")
	site.mu.Lock()
	site.news[len(site.news)-2].IsBanned = 1
	site.mu.Unlock()
	lookup(q, true, "", "")
	q = siteCandidate{siteRef: siteRef{Flash: true}, title: "另一条线刚发的新闻"}
	lookup(q, false, "", "")
	site.takeCount()
	site.insertNews(q.title)
	lookup(q, true, siteMatchSameTitle, "/news/60001")
	if got := site.takeCount(); got.recentNews != 13 || got.recentFlash != 19 || got.titleNews+got.titleFlash != 0 {
		t.Fatal("应通过重读近期列表找到刚公开的稿", got)
	}
}

func TestOpsSiteMissingBodyPrioritizesClues(t *testing.T) {
	site, client := newOpsTestSite(t, 1)
	const content = "<p>产线更新后，第一批新配方的果汁即将上市。</p>"
	site.mu.Lock()
	site.news[1000].Title = "青苹果汁工厂公布未来三年的新品上市计划（上）"
	site.news[1000].Content = content
	site.mu.Unlock()
	q := siteCandidate{title: "青苹果汁工厂公布未来三年的新品上市计划（下）", body: siteBody(content)}
	c := &siteCatalog{}
	m, err := c.matchOps(t.Context(), client, q, 1, site.now, false)
	got := site.takeCount()
	if err != nil || m.Kind != siteMatchSameBody || !strings.HasSuffix(m.Link, "/news/59000") || got.newsDetails != 1 || got.flashDetails != 0 {
		t.Fatal("不能让前面一千篇无关稿挤掉有线索的稿件", m, err, got)
	}
}

func TestOpsSitePagingRestart(t *testing.T) {
	for _, mode := range []string{"once", "always", "duplicate", "total"} {
		t.Run(mode, func(t *testing.T) {
			site, client := newOpsTestSite(t, 1)
			site.mu.Lock()
			site.shift = mode
			site.mu.Unlock()
			c := &siteCatalog{}
			m, err := c.matchOps(t.Context(), client, siteCandidate{title: "分页时刚发的新稿"}, 1, site.now, true)
			count := site.takeCount()
			if count.firstNews != 2 {
				t.Fatal("读取必须只重来一次", count, err)
			}
			if mode == "once" {
				if err != nil || m.Kind != siteMatchSameTitle || count.recentNews != 15 || count.recentFlash != 19 {
					t.Fatal("重来后没看见新稿", count, m, err)
				}
			} else if err == nil || count.recentNews != 4 || count.recentFlash != 0 || !c.opsLoaded.IsZero() {
				t.Fatal("连续错位不应放行或缓存", count, m, err)
			}
		})
	}
}

func TestOpsSiteLimitsFailClosed(t *testing.T) {
	t.Run("没有发布时间", func(t *testing.T) {
		site, reader := newOpsTestSite(t, 1)
		site.mu.Lock()
		for i := range 4100 {
			site.news[i].PublishTime = ""
		}
		site.mu.Unlock()
		c := &siteCatalog{}
		_, err := c.opsRows(t.Context(), reader, site.now, true)
		got := site.takeCount()
		if err == nil || !c.opsLoaded.IsZero() || got.recentNews != 40 || got.firstNews != 1 || got.recentFlash != 0 {
			t.Fatal("没有日期也不能扫全站或缓存不完整的结果", err, got)
		}
	})
	t.Run("标题筛选太宽", func(t *testing.T) {
		site, reader := newOpsTestSite(t, 1)
		c := &siteCatalog{}
		_, err := c.matchOps(t.Context(), reader, siteCandidate{title: "历史资讯"}, 1, site.now, true)
		got := site.takeCount()
		if err == nil || got.titleNews != 2 || got.newsDetails+got.flashDetails != 0 {
			t.Fatal("标题筛选超限不能继续翻页或放行", err, got)
		}
	})
	site, reader := newOpsTestSite(t, 1)
	q := siteCandidate{title: "本地记录指向旧稿"}
	q.addSource("https://example.com/story/1")
	known := map[siteRef]siteCandidate{}
	c := &siteCatalog{local: func(string) (map[siteRef]siteCandidate, error) { return known, nil }}
	t.Run("必须核实的旧稿过多", func(t *testing.T) {
		for i := int64(1); i <= 13; i++ {
			ref := siteRef{ID: i}
			known[ref] = siteCandidate{siteRef: ref, sources: q.sources}
		}
		_, err := c.matchOps(t.Context(), reader, q, 1, site.now, true)
		got := site.takeCount()
		if err == nil || got.newsDetails+got.flashDetails != 0 {
			t.Fatal("必须核实的旧稿过多，不能只查一部分", err, got)
		}
	})
	t.Run("旧稿详情查不到", func(t *testing.T) {
		clear(known)
		ref := siteRef{ID: 60001}
		known[ref] = siteCandidate{siteRef: ref, sources: q.sources}
		_, err := c.matchOps(t.Context(), reader, q, 1, site.now, true)
		got := site.takeCount()
		if err == nil || got.newsDetails != 1 || got.flashDetails != 0 {
			t.Fatal("优先核实有线索的稿件，详情失败不能放行", err, got)
		}
	})
}

func TestOpsSiteDetailCacheBounded(t *testing.T) {
	c := &siteCatalog{}
	reader := &reprintRevisionReader{}
	load := func(id int64) {
		t.Helper()
		item := siteCandidate{siteRef: siteRef{ID: id}, title: "甲", revision: "v1"}
		if _, ok, err := c.reprintDetail(t.Context(), reader, item, foodtalks.PublishStatusPublished, foodTalksSiteMain); err != nil || !ok {
			t.Fatal(id, err)
		}
	}
	for i := int64(1); i <= 257; i++ {
		load(i)
	}
	load(257)
	if len(c.reprintCache) != 256 || reader.calls != 257 {
		t.Fatal("应保留最近加入的详情且有上限", len(c.reprintCache), reader.calls)
	}
	load(1)
	if len(c.reprintCache) != 256 || reader.calls != 258 {
		t.Fatal("最早加入的详情应被淘汰", len(c.reprintCache), reader.calls)
	}
}
