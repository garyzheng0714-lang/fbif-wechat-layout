package foodtalks

// banner.go — FoodTalks 官网轮播图的后台接口（群硕 2026-11-23 文档，2026-11-27 测试环境实测）。
// 用法和坑见 docs/foodtalks-home-banner.md，要点：
//   - 新建 POST /basic/admin/advertisement，建好立刻上线，没有草稿，也没有幂等键；
//   - 上下架 PUT /basic/admin/advertisement/banned?id=&bannedStatus=（1 下架），参数只认网址里的；
//   - 排序 PUT /basic/admin/advertisement/sort?id=&sort=，sort 大的排前面（文档写反了），默认 sort 等于 id；
//   - 没有删除接口（DELETE 回 500），不要的只能下架；
//   - 后台列表 GET /basic/admin/advertisement/page 的 title 是模糊查，position、isBanned 是精确筛。
// 请求头、凭证、出错分类与发资讯同一个客户端（client.go）。

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

const (
	bannerPath       = "/basic/admin/advertisement"
	bannerPagePath   = "/basic/admin/advertisement/page"
	bannerBannedPath = "/basic/admin/advertisement/banned"
	bannerSortPath   = "/basic/admin/advertisement/sort"
)

// Banner 后台列表、详情里的一张轮播图（2026-11-28 正式环境 5874 的字段）。
type Banner struct {
	ID          int64  `json:"id"`
	Title       string `json:"title"`
	Img         string `json:"img"`
	ImgMobile   string `json:"imgMobile"`
	URL         string `json:"url"`
	Position    string `json:"position"`
	Sort        int64  `json:"sort"`
	IsBanned    int    `json:"isBanned"`
	IsActive    int    `json:"isActive"`
	CreatedTime string `json:"createdTime"` // 2026-11-25 08:55:02，北京时间
}

// Live 在首页上看得见：没下架、启用着。
func (b Banner) Live() bool {
	return b.IsBanned == 0 && b.IsActive == 1
}

// NewBanner 新建一张轮播图要填的。人工放的那几张 tagId 都是空，这里不传。
type NewBanner struct {
	Img       string `json:"img"`
	ImgMobile string `json:"imgMobile"`
	Position  string `json:"position"`
	Title     string `json:"title"`
	URL       string `json:"url"`
}

// BannerQuery 后台列表的筛选。Title 是模糊查；OnlyLive 只要没下架的。
type BannerQuery struct {
	Position string
	Title    string
	OnlyLive bool
	Size     int
}

func (c *Client) CreateBanner(ctx context.Context, b NewBanner) (int64, error) {
	raw, err := json.Marshal(b)
	if err != nil {
		return 0, fmt.Errorf("foodtalks: 序列化轮播图: %w", err)
	}
	data, err := c.AdminCall(ctx, "轮播图", http.MethodPost, bannerPath, bytes.NewReader(raw))
	if err != nil {
		return 0, err
	}
	var id int64
	if err := json.Unmarshal(data, &id); err != nil || id <= 0 {
		return 0, fmt.Errorf("FoodTalks 新建轮播图成功但没回编号（响应 data：%s）", c.snippet(data))
	}
	return id, nil
}

func (c *Client) ListBanners(ctx context.Context, q BannerQuery) ([]Banner, error) {
	query := url.Values{}
	query.Set("current", "1")
	size := q.Size
	if size <= 0 {
		size = 50
	}
	query.Set("size", strconv.Itoa(size))
	if q.Position != "" {
		query.Set("position", q.Position)
	}
	if strings.TrimSpace(q.Title) != "" {
		query.Set("title", strings.TrimSpace(q.Title))
	}
	if q.OnlyLive {
		query.Set("isBanned", "0")
	}
	data, err := c.AdminCall(ctx, "轮播图", http.MethodGet, bannerPagePath+"?"+query.Encode(), nil)
	if err != nil {
		return nil, err
	}
	var page struct {
		Records []Banner `json:"records"`
	}
	if err := json.Unmarshal(data, &page); err != nil {
		return nil, fmt.Errorf("FoodTalks 轮播图列表读不懂（响应片段：%s）: %w", c.snippet(data), err)
	}
	// 网址里的筛选万一被后台忽略，这里再筛一遍，免得把不相干的图当成首页上的。
	out := make([]Banner, 0, len(page.Records))
	for _, b := range page.Records {
		if q.Position != "" && b.Position != q.Position {
			continue
		}
		if q.OnlyLive && !b.Live() {
			continue
		}
		out = append(out, b)
	}
	return out, nil
}

func (c *Client) BanBanner(ctx context.Context, id int64) error {
	if id <= 0 {
		return fmt.Errorf("下架轮播图要编号，收到 %d", id)
	}
	query := url.Values{"id": {strconv.FormatInt(id, 10)}, "bannedStatus": {"1"}}
	_, err := c.AdminCall(ctx, "轮播图", http.MethodPut, bannerBannedPath+"?"+query.Encode(), nil)
	return err
}

func (c *Client) SortBanner(ctx context.Context, id, sort int64) error {
	if id <= 0 {
		return fmt.Errorf("轮播图排序要编号，收到 %d", id)
	}
	query := url.Values{"id": {strconv.FormatInt(id, 10)}, "sort": {strconv.FormatInt(sort, 10)}}
	_, err := c.AdminCall(ctx, "轮播图", http.MethodPut, bannerSortPath+"?"+query.Encode(), nil)
	return err
}
