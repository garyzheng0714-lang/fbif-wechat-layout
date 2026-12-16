package main

import (
	"context"
	"errors"
	"fmt"
	"strconv"

	"fbif-wechat-layout/api/internal/foodtalks"
)

type reprintReader interface {
	reprintRows(context.Context) ([]siteCandidate, error)
	readSiteRow(context.Context, siteRef, int) (siteCandidate, bool, error)
}

type reprintMatches struct {
	best       siteMatch
	eventCount int
}

func (m *reprintMatches) add(kind siteMatchKind, link string) {
	if kind == "" {
		return
	}
	if kind == siteMatchSupplement {
		m.eventCount++
		if m.eventCount > 1 {
			kind = siteMatchSameEvent
		}
	}
	if !m.best.found() || (m.best.Kind.needsReview() && !kind.needsReview()) || (m.best.Kind == siteMatchSuspect && kind == siteMatchSupplement) {
		m.best = siteMatch{kind, link}
	}
}

// 比较只在当前站点内进行。待发稿只显示站内编号，不能把未公开内容或后台链接带进审核卡。
func (p *publishPipeline) matchReprint(ctx context.Context, j publishJob, ft foodTalksAPI, q siteCandidate) (siteMatch, error) {
	reader, ok := ft.(reprintReader)
	if !ok {
		return siteMatch{}, errors.New("站点无法核对历史和待发稿")
	}
	known := map[siteRef]siteCandidate{}
	jobs, err := p.store.All()
	if err != nil {
		return siteMatch{}, err
	}
	var matches reprintMatches
	ignore := map[siteRef]bool{}
	for _, other := range jobs {
		if other.FoodTalksSite != j.FoodTalksSite || other.ID == j.ID {
			continue
		}
		ref := siteRef{ID: other.FoodTalksNewsID}
		switch other.Stage {
		case publishStagePublished:
			if ref.ID > 0 {
				known[ref] = newsCandidate(other)
			}
		case publishStageRejected, publishStageSupersededDuplicate, publishStageAbandoned:
			ignore[ref] = true
		case publishStageAwaitingReview, publishStagePublicizing, publishStagePublicizingUpdating, publishStageStaging:
			// 两个并发到站的转载只让较早的一篇占先，人工稿始终参与。
			if reprintOpsLine.owns(other) && other.ID > j.ID && other.Stage != publishStagePublicizingUpdating {
				ignore[ref] = true
				continue
			}
			candidate := newsCandidate(other)
			if ref.ID > 0 {
				candidate.pending = true
				known[ref] = candidate
			} else {
				matches.add(q.match(candidate), fmt.Sprintf("待发资讯任务 #%d", other.ID))
			}
		}
	}
	if p.flash != nil {
		flashes, err := p.flash.store.List()
		if err != nil {
			return siteMatch{}, err
		}
		for _, f := range flashes {
			if f.siteKey() != j.FoodTalksSite || (f.Stage != flashStageAwaitingReview && f.Stage != flashStagePublishing && f.Stage != flashStagePublished) {
				continue
			}
			candidate := flashCandidate(f)
			if candidate.ID > 0 {
				candidate.pending = f.Stage != flashStagePublished
				known[candidate.siteRef] = candidate
			} else {
				matches.add(q.match(candidate), fmt.Sprintf("待发快讯任务 #%d", f.ID))
			}
		}
	}
	for _, cp := range p.contrib {
		if cp.line.site.key != j.FoodTalksSite {
			continue
		}
		entries, err := cp.store.List()
		if err != nil {
			return siteMatch{}, err
		}
		for _, entry := range entries {
			candidate := contribCandidate(entry)
			switch entry.Stage {
			case contribStageReturned:
				ignore[candidate.siteRef] = true
			case contribStageAwaitingReview, contribStagePublishing, contribStageStaging, contribStagePublished:
				if candidate.ID > 0 {
					candidate.pending = entry.Stage != contribStagePublished
					known[candidate.siteRef] = candidate
				} else {
					matches.add(q.match(candidate), fmt.Sprintf("待发投稿任务 #%v", entry.ID))
				}
			}
		}
	}
	rows, err := reader.reprintRows(ctx)
	if err != nil {
		return siteMatch{}, err
	}
	seen := map[siteRef]bool{}
	for _, row := range rows {
		if err := ctx.Err(); err != nil {
			return siteMatch{}, err
		}
		if row.siteRef == q.siteRef || (row.pending && ignore[row.siteRef]) {
			continue
		}
		if seen[row.siteRef] {
			return siteMatch{}, errors.New("查重期间稿件状态发生变化")
		}
		seen[row.siteRef] = true
		stored := known[row.siteRef]
		row.event, row.followup, row.reports, row.reportTitles = stored.event, stored.followup, stored.reports, stored.reportTitles
		row.sources = append(row.sources, stored.sources...)
		path, label, status := "/news/", "资讯", foodtalks.PublishStatusPublished
		if row.Flash {
			path, label = "/flash/", "快讯"
		}
		link := foodTalksSiteFrontURL(j.FoodTalksSite) + path + strconv.FormatInt(row.ID, 10)
		if row.pending {
			link = fmt.Sprintf("待发%s #%d", label, row.ID)
			status = foodtalks.PublishStatusDraft
		}
		kind := q.match(row)
		if kind == siteMatchSameTitle || kind == siteMatchSameSource || kind == siteMatchSameBody {
			return siteMatch{kind, link}, nil
		}
		if row.body == "" {
			detail, current, err := p.catalog.reprintDetail(ctx, reader, row, status, j.FoodTalksSite)
			if err != nil {
				return siteMatch{}, err
			}
			if !current {
				return siteMatch{}, errors.New("核对期间站点状态发生变化")
			}
			row.title, row.body, row.lead = detail.title, detail.body, detail.lead
			row.sources = append(row.sources, detail.sources...)
			kind = q.match(row)
		}
		matches.add(kind, link)
		if matches.best.found() && !matches.best.Kind.needsReview() {
			return matches.best, nil
		}
	}
	// 本地任务已进入待发、CMS 列表尚未刷新时，不能遗漏这篇稿。
	for ref, other := range known {
		if !seen[ref] && other.pending && ref != q.siteRef && !ignore[ref] {
			label := "资讯"
			if ref.Flash {
				label = "快讯"
			}
			matches.add(q.match(other), fmt.Sprintf("待发%s #%d", label, ref.ID))
		}
	}
	return matches.best, nil
}

// 只复用站点确认未修改的已发正文。草稿可能仍在编辑，缺少更新时间也必须重读。
func (c *siteCatalog) reprintDetail(ctx context.Context, client reprintReader, row siteCandidate, status int, site string) (siteCandidate, bool, error) {
	if c == nil || row.pending || row.revision == "" {
		return client.readSiteRow(ctx, row.siteRef, status)
	}
	key := fmt.Sprintf("%s|%t|%d", site, row.Flash, row.ID)
	c.mu.Lock()
	cached, ok := c.reprintCache[key]
	c.mu.Unlock()
	if ok && cached.revision == row.revision && cached.title == row.title {
		return cached, true, nil
	}
	detail, current, err := client.readSiteRow(ctx, row.siteRef, status)
	if err == nil && current && detail.title == row.title {
		detail.revision = row.revision
		c.mu.Lock()
		if c.reprintCache == nil {
			c.reprintCache = make(map[string]siteCandidate)
		}
		c.reprintCache[key] = detail
		c.mu.Unlock()
	}
	return detail, current, err
}
