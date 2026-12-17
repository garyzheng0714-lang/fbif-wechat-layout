package main

import (
	"context"
	"errors"
	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"
)

// 客户快讯和自动快讯调用的是同一个接口。资讯和快讯分别编号，可以同号。
type fakeFlashStore struct {
	mu            sync.Mutex
	flashes       []foodtalks.Flash
	created       []foodtalks.NewFlash // 连没建成的也记，才能查出重复提交
	nextFlashID   int64
	flashFault    string // 下一次建稿时 lost 没建成也没回音，created 建成了但没回音，rejected 明确拒绝
	flashGetFails int    // 剩余读回失败次数，负数表示一直失败
}

func (s *fakeFlashStore) CreateFlash(_ context.Context, f foodtalks.NewFlash) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.created = append(s.created, f)
	fault := s.flashFault
	s.flashFault = ""
	switch fault {
	case "rejected":
		return 0, &foodtalks.APIError{Code: 500, Msg: "内容不合规"}
	case "lost":
		return 0, errors.New("read tcp: i/o timeout")
	}
	status := 0
	if f.Publish {
		status = 1
	}
	s.nextFlashID++
	id := s.nextFlashID
	s.flashes = append(s.flashes, foodtalks.Flash{ID: id, Title: f.Title, Language: "ZH", Content: f.Content, SourceURL: f.SourceURL,
		PublishStatus: status, PublishTime: time.Now().In(beijing.Zone).Format("2006-01-02 15:04:05")})
	if fault == "created" {
		return 0, errors.New("read tcp: i/o timeout")
	}
	return id, nil
}

func (s *fakeFlashStore) GetFlash(_ context.Context, id int64) (foodtalks.Flash, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.flashGetFails != 0 {
		if s.flashGetFails > 0 {
			s.flashGetFails--
		}
		return foodtalks.Flash{}, errors.New("读回超时")
	}
	for _, f := range s.flashes {
		if f.ID == id {
			return f, nil
		}
	}
	return foodtalks.Flash{}, &foodtalks.APIError{Code: 500, Msg: "快讯不存在"}
}

func (s *fakeFlashStore) SearchFlashes(_ context.Context, title string, _ int) ([]foodtalks.Flash, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []foodtalks.Flash
	for i := len(s.flashes) - 1; i >= 0; i-- { // 和真接口一样新的在前、标题模糊匹配
		if f := s.flashes[i]; title == "" || strings.Contains(f.Title, title) {
			out = append(out, f)
		}
	}
	return out, nil
}

func (s *fakeFlashStore) SearchPublishedFlashes(ctx context.Context, title string, size int) ([]foodtalks.Flash, error) {
	rows, err := s.SearchFlashes(ctx, title, size)
	return slices.DeleteFunc(rows, func(f foodtalks.Flash) bool { return f.PublishStatus != foodtalks.PublishStatusPublished }), err
}

func (s *fakeFlashStore) flashSnapshot() ([]foodtalks.Flash, []foodtalks.NewFlash) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]foodtalks.Flash(nil), s.flashes...), append([]foodtalks.NewFlash(nil), s.created...)
}

func (s *fakeFlashStore) BanFlash(_ context.Context, id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.flashes {
		if s.flashes[i].ID == id {
			s.flashes[i].IsBanned = 1
			return nil
		}
	}
	return errors.New("快讯不存在")
}

func (s *fakeFlashStore) readLive(_ context.Context, ref siteRef) (siteCandidate, bool, error) {
	return siteCandidate{siteRef: ref}, true, nil
}

type fakeFlashSite struct {
	fakeFlashStore
	news []foodtalks.NewsListItem
}

func (s *fakeFlashSite) reprintRows(ctx context.Context, title string, now time.Time) (siteListing, error) {
	rows, err := s.liveRows(ctx, title, now)
	return siteListing{rows: rows}, err
}
func (s *fakeFlashSite) readSiteRow(ctx context.Context, ref siteRef, status int) (siteCandidate, bool, error) {
	if status != foodtalks.PublishStatusPublished {
		return siteCandidate{}, false, errors.New("只能查已发布")
	}
	return s.readLive(ctx, ref)
}

func (s *fakeFlashSite) liveRows(ctx context.Context, _ string, _ time.Time) ([]siteCandidate, error) {
	fs, err := s.SearchFlashes(ctx, "", 0)
	if err != nil {
		return nil, err
	}
	var out []siteCandidate
	for _, f := range fs {
		if f.Live() {
			q := siteCandidate{siteRef: siteRef{true, f.ID}, publishedAt: f.PublishTime, title: f.Title, body: siteBody(f.Content)}
			q.addSource(f.SourceURL)
			out = append(out, q)
		}
	}
	for _, n := range s.news {
		if n.PublishStatus == 1 && n.IsBanned == 0 {
			out = append(out, siteCandidate{siteRef: siteRef{ID: n.ID}, publishedAt: n.PublishTime, title: n.Title})
		}
	}
	return out, nil
}

type fakeContribSite struct {
	fakeFlashStore
	news         map[int64]foodtalks.NewsDetail
	writes       []foodtalks.News
	nextID       int64
	newsRejected bool
}

func (s *fakeContribSite) CreateNews(_ context.Context, n foodtalks.News) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if n.ID != 0 {
		return 0, errors.New("新建不能带编号")
	}
	if s.newsRejected {
		s.newsRejected = false
		return 0, &foodtalks.APIError{Code: 500, Msg: "内容不合规"}
	}
	s.nextID++
	n.ID = s.nextID
	s.save(n)
	return n.ID, nil
}

func (s *fakeContribSite) UpdateNews(_ context.Context, n foodtalks.News) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.news[n.ID]; !ok {
		return fmt.Errorf("没有 %d", n.ID)
	}
	s.save(n)
	return nil
}

func (s *fakeContribSite) save(n foodtalks.News) {
	if s.news == nil {
		s.news = map[int64]foodtalks.NewsDetail{}
	}
	s.writes = append(s.writes, n)
	s.news[n.ID] = foodtalks.NewsDetail{ID: n.ID, Title: n.Title, Content: n.Content, PublishStatus: n.PublishStatus, CoverImg: n.CoverImg}
}

func (s *fakeContribSite) GetNews(_ context.Context, id int64) (foodtalks.NewsDetail, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, ok := s.news[id]
	if !ok {
		return d, fmt.Errorf("没有 %d", id)
	}
	return d, nil
}

func (s *fakeContribSite) PreviewToken(context.Context, int64) (string, error) { return "tok", nil }

func (s *fakeContribSite) snapshot() []foodtalks.News {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]foodtalks.News(nil), s.writes...)
}

func (s *fakeContribSite) liveRows(context.Context, string, time.Time) ([]siteCandidate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []siteCandidate
	for _, n := range s.news {
		if n.PublishStatus == 1 {
			out = append(out, siteCandidate{siteRef: siteRef{ID: n.ID}, publishedAt: n.PublishTime, title: n.Title, body: siteBody(n.Content)})
		}
	}
	for _, f := range s.flashes {
		if f.Live() {
			out = append(out, siteCandidate{siteRef: siteRef{Flash: true, ID: f.ID}, title: f.Title, body: siteBody(f.Content)})
		}
	}
	return out, nil
}

// directFoodTalksStub 不走 HTTP，用于精确模拟 CreateNews 已被对端执行但响应/本地落盘失败。
type directFoodTalksStub struct {
	create  func() (int64, error)
	update  func() error
	search  func() ([]foodtalks.NewsListItem, error)
	getNews func(int64) (foodtalks.NewsDetail, error)
}

func (s directFoodTalksStub) SearchNewsByTitle(context.Context, string) ([]foodtalks.NewsListItem, error) {
	if s.search != nil {
		return s.search()
	}
	return nil, nil
}

func (s directFoodTalksStub) SearchCompanies(context.Context, string) ([]foodtalks.Company, error) {
	return nil, nil
}

func (s directFoodTalksStub) CreateNews(context.Context, foodtalks.News) (int64, error) {
	return s.create()
}

func (s directFoodTalksStub) UpdateNews(context.Context, foodtalks.News) error {
	if s.update != nil {
		return s.update()
	}
	return nil
}

func (s directFoodTalksStub) ListTagsByType(context.Context, int64, string) ([]foodtalks.Tag, error) {
	return nil, nil
}

func (s directFoodTalksStub) CreateTagByName(context.Context, int64, string) (int64, error) {
	return 0, nil
}

func (s directFoodTalksStub) GetNews(_ context.Context, id int64) (foodtalks.NewsDetail, error) {
	if s.getNews != nil {
		return s.getNews(id)
	}
	return foodtalks.NewsDetail{}, errors.New("测试桩未提供资讯详情")
}

func (s directFoodTalksStub) liveRows(context.Context, string, time.Time) ([]siteCandidate, error) {
	return nil, nil
}
func (s directFoodTalksStub) readLive(context.Context, siteRef) (siteCandidate, bool, error) {
	return siteCandidate{}, false, errors.New("不应查详情")
}

type newsTagStub struct {
	directFoodTalksStub
	byKeyword map[string][]foodtalks.Tag
	created   []string
}

func (s *newsTagStub) CreateNews(context.Context, foodtalks.News) (int64, error) { return 0, nil }
func (s *newsTagStub) ListTagsByType(_ context.Context, tagTypeID int64, keywords string) ([]foodtalks.Tag, error) {
	if tagTypeID != foodTalksTagTypeNews {
		return nil, nil
	}
	return s.byKeyword[keywords], nil
}
func (s *newsTagStub) CreateTagByName(_ context.Context, _ int64, name string) (int64, error) {
	s.created = append(s.created, name)
	return 999, nil
}
