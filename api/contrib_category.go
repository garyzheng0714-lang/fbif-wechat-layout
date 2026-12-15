package main

// contrib_category.go — 客户投稿的子类型只写这一张表：能选哪些（投稿系统 internal/blocks.Subtypes、
// 快讯的见它 docs/接口.md 2026-12-14）、卡上怎么叫、资讯放进 FoodTalks 哪个栏目。
//
// 栏目按投稿时选的子类型对应（2026-12-01 用户定），不再借转载那一类；缺了或对不上就报错，不退回转载那一类。
// 不放独家专栏（52）：2026-08-14 用户定独家专栏只放 FBIF 原创。
// 编号来自两个站网页自己用的公开接口（/basic/tag?type=8 取大栏目，/basic/tag/<编号>/related-tags 取小栏目），
// 两个站编号一样，两站共用这一张表（正式站 53 叫食品新闻，测试站叫食事新闻）。快讯不挂栏目。

import "fmt"

type contribSubtype struct {
	label   string // 卡上的短叫法
	primary int64  // 资讯的大栏目
	sub     int64  // 资讯的小栏目；0 是不挂
}

var contribSubtypes = map[string]contribSubtype{
	"industry_trend": {label: "行业趋势", primary: 55, sub: 93}, // 栏目页上叫「行业趋势分析」
	"exclusive":      {label: "独家报道", primary: 55, sub: 92}, // 独家报道或专访
	"hot_take":       {label: "热点解读", primary: 53, sub: 74}, // 重大热点解读
	"deep_dive":      {label: "深度观察", primary: 53, sub: 74}, // 深度观察或产业复盘或数据报告
	"other":          {label: "其他", primary: 53, sub: 74},
}

var contribFlashSubtypes = map[string]contribSubtype{
	"new_product":   {label: "食品新品"},
	"pop_up":        {label: "快闪活动"},
	"store_opening": {label: "门店开拓"},
	"company_news":  {label: "企业动向"},
	"other":         {label: "其他"},
}

// contribCategoryIDsFor 返回主分类和分类列表（大栏目加小栏目，写法同原创那组 52,58）。
func contribCategoryIDsFor(subtype string) (int64, []int64, error) {
	c, ok := contribSubtypes[subtype]
	if !ok {
		return 0, nil, fmt.Errorf("投稿子类型 %q 没有对应的 FoodTalks 栏目", subtype)
	}
	ids := []int64{c.primary}
	if c.sub != 0 {
		ids = append(ids, c.sub)
	}
	return c.primary, ids, nil
}
