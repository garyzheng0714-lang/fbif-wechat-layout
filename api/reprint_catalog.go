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
	reprintRows(context.Context, string, time.Time) (siteListing, error)
	readSiteRow(context.Context, siteRef, int) (siteCandidate, bool, error)
}

type reprintMatches struct {
	best       siteMatch
	eventCount int
}

func (m reprintMatches) blocked() bool {
	return m.best.found() && !m.best.Kind.needsReview()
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

const (
	opsPublishedTTL     = time.Minute
	opsDetailLimit      = 12
	opsDetailCacheLimit = 256
)

// 缓存仅供正式站运营稿进卡使用。串行填充，失败不缓存，发布锁内每次强制刷新。
// 调用者只读快照，把本地来源并入行时须另开切片。
func (c *siteCatalog) opsRows(ctx context.Context, reader reprintReader, now time.Time, fresh bool) (siteListing, error) {
	if c == nil {
		return reader.reprintRows(ctx, "", now)
	}
	c.opsMu.Lock()
	defer c.opsMu.Unlock()
	if err := ctx.Err(); err != nil {
		return siteListing{}, err
	}
	if age := now.Sub(c.opsLoaded); !fresh && !c.opsLoaded.IsZero() && age >= 0 && age < opsPublishedTTL {
		return c.opsPublished, nil
	}
	rows, err := reader.reprintRows(ctx, "", now)
	if err != nil {
		c.opsLoaded = time.Time{}
		return siteListing{}, err
	}
	c.opsPublished, c.opsLoaded = rows, now
	return rows, nil
}

// 相同流水线同时到达的两份来稿让先到的优先。正在写官网的单子始终参与。
// 待审只给任务编号，不向另一条线泄露正文和后台链接。
func (p *publishPipeline) matchPendingOps(q siteCandidate, id int64, m *reprintMatches) error {
	jobs, err := p.store.ReadOnlyJobs()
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

func (r siteRef) opsLink() string {
	path := "/news/"
	if r.Flash {
		path = "/flash/"
	}
	return foodTalksSiteFrontURL(foodTalksSiteMain) + path + strconv.FormatInt(r.ID, 10)
}

// 站点提供在架状态，本地补足原文、事件及跟进关系。两种缓存的切片均不可原地修改。
func (row siteCandidate) withOpsClues(known siteCandidate) siteCandidate {
	row.event, row.followup, row.reports, row.reportTitles = known.event, known.followup, known.reports, known.reportTitles
	if len(known.sources) > 0 {
		row.sources = append(slices.Clone(row.sources), known.sources...)
	}
	return row
}

// 有具体线索但缺正文的候选必须核实。其余名额从两类最新稿交替补查，
// 先扫完所有列表字段，不能让排在前面的无关稿占掉老稿查证的名额。
type opsDetails struct {
	required, news, flashes []siteCandidate
}

func (d *opsDetails) add(row siteCandidate, required bool) {
	if required {
		// 多留一条标记溢出，仍继续从列表找能直接判重的稿件。
		if len(d.required) <= opsDetailLimit {
			d.required = append(d.required, row)
		}
		return
	}
	recent := &d.news
	if row.Flash {
		recent = &d.flashes
	}
	if len(*recent) < opsDetailLimit/2 {
		*recent = append(*recent, row)
	}
}

func (d opsDetails) selectRows() ([]siteCandidate, error) {
	if len(d.required) > opsDetailLimit {
		return nil, errors.New("需核对的官网稿件超出详情上限，暂不公开")
	}
	rows := d.required
	for i := 0; i < opsDetailLimit/2 && len(rows) < opsDetailLimit; i++ {
		if i < len(d.news) {
			rows = append(rows, d.news[i])
		}
		if i < len(d.flashes) && len(rows) < opsDetailLimit {
			rows = append(rows, d.flashes[i])
		}
	}
	return rows, nil
}

func (c *siteCatalog) matchOps(ctx context.Context, reader reprintReader, q siteCandidate, id int64, now time.Time, fresh bool) (siteMatch, error) {
	if reader == nil || normalizeSiteTitle(q.title) == "" {
		return siteMatch{}, errors.New("没有可核对的稿件或站点")
	}
	list, err := c.opsRows(ctx, reader, now, fresh)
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
	seen := make(map[siteRef]bool, len(list.rows))
	var details opsDetails
	title := normalizeOriginalTitle(q.title)
	// 跨查询重复是正常的，同一次分页内的重复由读取端处理。
	scan := func(rows []siteCandidate) error {
		for _, row := range rows {
			if err := ctx.Err(); err != nil {
				return err
			}
			if row.siteRef == q.siteRef || seen[row.siteRef] {
				continue
			}
			seen[row.siteRef] = true
			local := known[row.siteRef]
			row = row.withOpsClues(local)
			kind := q.match(row)
			if row.body == "" && (kind == "" || kind.needsReview()) {
				required := kind != "" || row.title == "" || local.ID > 0 && q.match(local) != "" ||
					bodyOverlap(title, normalizeOriginalTitle(row.title)) != ""
				details.add(row, required)
				continue
			}
			if kind == "" {
				continue
			}
			matches.add(kind, row.opsLink())
			if matches.blocked() {
				break
			}
		}
		return nil
	}
	if err := scan(list.rows); err != nil {
		return siteMatch{}, err
	}
	if matches.blocked() {
		return matches.best, nil
	}
	if list.hasHistory {
		history, err := reader.reprintRows(ctx, q.title, now)
		if err != nil {
			return siteMatch{}, err
		}
		if err := scan(history.rows); err != nil {
			return siteMatch{}, err
		}
		if matches.blocked() {
			return matches.best, nil
		}
	}
	// 本地旧单可能早已在官网下线。只按线索取对应编号核实，不能凭本地状态直接判重。
	for ref, local := range known {
		if ref != q.siteRef && !seen[ref] && q.match(local) != "" {
			details.add(siteCandidate{siteRef: ref}, true)
		}
	}
	rows, err := details.selectRows()
	if err != nil {
		return siteMatch{}, err
	}
	type reply struct {
		detail  siteCandidate
		current bool
		err     error
	}
	var batch []reply
	for i, row := range rows {
		if err := ctx.Err(); err != nil {
			return siteMatch{}, err
		}
		if len(batch) == 0 {
			// 有线索的先逐篇确认。编辑器里余下的最新稿分组取回，仍按原顺序判定。
			n := 1
			if ctx.Value(editorResponseKey{}) != nil && i >= len(details.required) {
				n = min(siteReadBatch, len(rows)-i)
			}
			batch = siteReadGroup(n, func(k int) reply {
				item, live, err := c.reprintDetail(ctx, reader, rows[i+k], foodtalks.PublishStatusPublished, foodTalksSiteMain)
				return reply{item, live, err}
			})
		}
		detail, current, err := batch[0].detail, batch[0].current, batch[0].err
		batch = batch[1:]
		if err != nil {
			return siteMatch{}, err
		}
		if !current {
			if seen[row.siteRef] {
				return siteMatch{}, errors.New("核对期间站点状态发生变化")
			}
			continue
		}
		row.title, row.body, row.lead = detail.title, detail.body, detail.lead
		row.sources = append(slices.Clone(row.sources), detail.sources...)
		if !seen[row.siteRef] {
			row = row.withOpsClues(known[row.siteRef])
		}
		matches.add(q.match(row), row.opsLink())
		if matches.blocked() {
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
		if _, exists := c.reprintCache[key]; !exists {
			if len(c.reprintKeys) == opsDetailCacheLimit {
				delete(c.reprintCache, c.reprintKeys[0])
				c.reprintKeys = c.reprintKeys[1:]
			}
			c.reprintKeys = append(c.reprintKeys, key)
		}
		c.reprintCache[key] = detail
		c.mu.Unlock()
	}
	return detail, current, err
}
