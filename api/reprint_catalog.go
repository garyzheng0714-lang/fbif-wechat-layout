package main

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"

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

const opsPublishedTTL = time.Minute

// 缓存仅供正式站运营稿进卡使用。串行填充，失败不缓存，发布锁内每次强制刷新。
// 调用者只读快照，把本地来源并入行时须另开切片。
func (c *siteCatalog) opsRows(ctx context.Context, reader reprintReader, now time.Time, fresh bool) ([]siteCandidate, error) {
	if c == nil {
		return reader.reprintRows(ctx)
	}
	c.opsMu.Lock()
	defer c.opsMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if age := now.Sub(c.opsLoaded); !fresh && !c.opsLoaded.IsZero() && age >= 0 && age < opsPublishedTTL {
		return c.opsPublished, nil
	}
	rows, err := reader.reprintRows(ctx)
	if err != nil {
		c.opsLoaded = time.Time{}
		return nil, err
	}
	c.opsPublished, c.opsLoaded = rows, now
	return rows, nil
}

// 相同流水线同时到达的两份来稿让先到的优先。正在写官网的单子始终参与。
// 待审只给任务编号，不向另一条线泄露正文和后台链接。
func (p *publishPipeline) matchPendingOps(q siteCandidate, id int64, m *reprintMatches) error {
	jobs, err := p.store.All()
	if err != nil {
		return err
	}
	for _, other := range jobs {
		if other.FoodTalksSite != foodTalksSiteMain || other.retiredOps() || (!q.Flash && other.ID == id) {
			continue
		}
		switch other.Stage {
		case publishStageAwaitingReview, publishStageStaging, publishStagePublicizing:
			if !q.Flash && reprintOpsLine.owns(other) && other.ID > id {
				continue
			}
		case publishStageStagingCreating, publishStagePublicizingUpdating:
		default:
			continue
		}
		m.add(q.match(newsCandidate(other)), fmt.Sprintf("待发资讯任务 #%d", other.ID))
	}
	if p.flash != nil {
		flashes, err := p.flash.store.List()
		if err != nil {
			return err
		}
		for _, f := range flashes {
			if f.retiredOps() || (q.Flash && f.ID == id) {
				continue
			}
			switch f.Stage {
			case flashStageAwaitingReview, flashStageChecking:
				if q.Flash && f.ID > id {
					continue
				}
			case flashStagePublishing:
				if q.Flash && f.ID > id && f.PublishAttempts == 0 {
					continue
				}
			default:
				continue
			}
			m.add(q.match(flashCandidate(f)), fmt.Sprintf("待发快讯任务 #%d", f.ID))
		}
	}
	for _, cp := range p.contrib {
		if cp.line.site.key != foodTalksSiteMain {
			continue
		}
		entries, err := cp.store.List()
		if err != nil {
			return err
		}
		for _, entry := range entries {
			switch entry.Stage {
			case contribStageAwaitingReview, contribStagePublishing, contribStageStaging:
				m.add(q.match(contribCandidate(entry)), fmt.Sprintf("待发投稿任务 #%v", entry.ID))
			}
		}
	}
	return nil
}

func (c *siteCatalog) matchOps(ctx context.Context, reader reprintReader, q siteCandidate, id int64, now time.Time, fresh bool) (siteMatch, error) {
	if reader == nil || normalizeSiteTitle(q.title) == "" {
		return siteMatch{}, errors.New("没有可核对的稿件或站点")
	}
	rows, err := c.opsRows(ctx, reader, now, fresh)
	if err != nil {
		return siteMatch{}, err
	}
	var known map[siteRef]siteCandidate
	var matches reprintMatches
	if c != nil && c.local != nil {
		known, err = c.local(foodTalksSiteMain)
		if err != nil {
			return siteMatch{}, err
		}
	}
	if c != nil && c.pending != nil {
		if err := c.pending(q, id, &matches); err != nil {
			return siteMatch{}, err
		}
	}
	seen := map[siteRef]bool{}
	for _, row := range rows {
		if err := ctx.Err(); err != nil {
			return siteMatch{}, err
		}
		if row.siteRef == q.siteRef {
			continue
		}
		if seen[row.siteRef] {
			return siteMatch{}, errors.New("查重期间稿件状态发生变化")
		}
		seen[row.siteRef] = true
		stored := known[row.siteRef]
		row.event, row.followup, row.reports, row.reportTitles = stored.event, stored.followup, stored.reports, stored.reportTitles
		row.sources = append(slices.Clone(row.sources), stored.sources...)
		path := "/news/"
		if row.Flash {
			path = "/flash/"
		}
		link := foodTalksSiteFrontURL(foodTalksSiteMain) + path + strconv.FormatInt(row.ID, 10)
		kind := q.match(row)
		if kind == siteMatchSameTitle || kind == siteMatchSameSource || kind == siteMatchSameBody {
			return siteMatch{kind, link}, nil
		}
		if row.body == "" {
			detail, current, err := c.reprintDetail(ctx, reader, row, foodtalks.PublishStatusPublished, foodTalksSiteMain)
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
