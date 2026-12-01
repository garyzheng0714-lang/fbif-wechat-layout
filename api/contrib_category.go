package main

// contrib_category.go — 客户投稿放进 FoodTalks 哪个栏目（2026-12-01 用户定）：按投稿时选的子类型对应，
// 不再借转载那一类。对照表只写这一处；缺了或对不上就报错，不退回转载那一类。
// 不放独家专栏（52）：2026-08-14 用户定独家专栏只放 FBIF 原创。
// 编号来自两个站网页自己用的公开接口（/basic/tag?type=8 取大栏目，/basic/tag/<编号>/related-tags 取小栏目），
// 两个站编号一样，两站共用这一张表（正式站 53 叫食品新闻，测试站叫食事新闻）。

import "fmt"

type contribCategory struct {
	Label   string // 页面上的字
	Primary int64  // 大栏目
	Sub     int64  // 小栏目；0 是不挂
}

var contribCategories = map[string]contribCategory{
	"industry_trend": {Label: "行业趋势分析", Primary: 55, Sub: 93},
	"exclusive":      {Label: "独家报道或专访", Primary: 55, Sub: 92},
	"hot_take":       {Label: "重大热点解读", Primary: 53, Sub: 74},
	"deep_dive":      {Label: "深度观察或产业复盘或数据报告", Primary: 53, Sub: 74},
	"other":          {Label: "其他", Primary: 53, Sub: 74},
}

// contribCategoryIDsFor 返回主分类和分类列表（大栏目加小栏目，写法同原创那组 52,58）。
func contribCategoryIDsFor(subtype string) (int64, []int64, error) {
	c, ok := contribCategories[subtype]
	if !ok {
		return 0, nil, fmt.Errorf("投稿子类型 %q 没有对应的 FoodTalks 栏目", subtype)
	}
	ids := []int64{c.Primary}
	if c.Sub != 0 {
		ids = append(ids, c.Sub)
	}
	return c.Primary, ids, nil
}
