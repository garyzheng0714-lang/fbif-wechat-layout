package main

// flash_source.go — 快讯从资讯订阅取原文事实：POST {FOODTALKS_FEED_BASE_URL}/api/internal/flash-source，
// 请求体 {"article_id":"..."}，口令和取原创文章同一把（X-Publish-Sync-Token / PUBLISH_SYNC_SERVICE_TOKEN）。
// 字段与报错码以资讯订阅那边的约定为准（FoodTalks-资讯订阅 internal/api/flash_source.go，2026-11-29 上线）：
// 没口令或不对 401、没配口令 503、没给编号 400、没这篇 404、库出错 503。

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/groupintake"
	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/plaintext"
)

const flashSourcePath = "/api/internal/flash-source"

// 群消息不含可信的正文或编号。先在资讯订阅认回这篇，之后和常规快讯一样按编号取事实。
func (p *publishPipeline) submitGroupFlash(ctx context.Context, r groupintake.Request) map[string]any {
	unavailable := func() map[string]any {
		return groupintake.Notice("快讯没有提交", "暂时无法收录原文，请稍后重新发送链接。", "")
	}
	if p.flash == nil || p.flash.cards == nil || p.flash.cards.ChatID() != r.ReviewChat() {
		return groupintake.Notice("快讯没有提交", "当前群还没有配置快讯发布。", "")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := newFeedRequest(ctx, "/api/internal/flash-intake", map[string]string{"url": r.URL})
	if err != nil {
		return unavailable()
	}
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return unavailable()
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnprocessableEntity || resp.StatusCode == http.StatusBadRequest {
		return groupintake.Notice("快讯没有提交", "没能核实公众号原文、发布号或发布时间，请检查链接是否完整，是否为图文文章。", "")
	}
	var source struct {
		ID  string `json:"article_id"`
		URL string `json:"url"`
	}
	raw, err := outbound.ReadBounded(resp.Body, 16<<10)
	if resp.StatusCode != http.StatusOK || err != nil || json.Unmarshal(raw, &source) != nil || strings.TrimSpace(source.ID) == "" || len(source.ID) > 128 {
		return unavailable()
	}
	requested, err := normalizeSiteSourceKey(r.URL)
	resolved, linkErr := normalizeSiteSourceKey(source.URL)
	if err != nil || linkErr != nil || requested != resolved && (!publishSourceKeyIsShort(requested) || publishSourceKeyIsShort(resolved)) {
		return groupintake.Notice("快讯没有提交", "返回的原文与这条链接不一致，请核对原文。", "")
	}
	job, existing, err := p.flash.store.createWithGroup(source.ID, source.URL, "", &r.Origin)
	switch {
	case err != nil:
		return unavailable()
	case !existing:
		p.flash.Kick(job.ID)
		return nil
	case job.Group != nil && job.Group.MessageID == r.MessageID:
		return nil
	case job.Stage == flashStagePublished:
		return groupintake.Notice("快讯已发布", newFlashJobSummary(job).Title, job.FlashURL)
	case r.CrossChat():
		return groupintake.Notice("已有快讯", "这篇原文已经交过，没有重复提交。", publicIntakeLink(job.DuplicateOf))
	case job.Stage == flashStageAwaitingReview:
		return groupintake.Notice("快讯已在审核中", "请在原审核卡上处理，没有重复提交。", "")
	case job.Stage == flashStageSkipped:
		return groupintake.Notice("快讯没有发布", job.SkipReason, job.DuplicateOf)
	default:
		return groupintake.Notice("已有快讯任务", "这篇原文已经交过，当前状态为"+flashStageLabel(job.Stage)+"。", "")
	}
}

// errFlashSourceNotFound 资讯订阅库里没有这篇：重试也没用。
var errFlashSourceNotFound = errors.New("资讯订阅库里没有这篇文章")

type flashSourceArticle struct {
	ID          string `json:"id"`
	URL         string `json:"url"`
	Title       string `json:"title"`
	Lang        string `json:"lang,omitempty"`
	Author      string `json:"author,omitempty"`
	PublishedAt string `json:"published_at"`
	SourceID    string `json:"source_id,omitempty"`
	SourceName  string `json:"source_name"`
	Lead        string `json:"lead,omitempty"`
	Text        string `json:"text"`
}

type flashSourceTranslation struct {
	Title string `json:"title"`
	Text  string `json:"text"`
}

type flashSourceJudgment struct {
	Genre      string   `json:"genre,omitempty"`
	Flags      []string `json:"flags,omitempty"`
	HardFilter string   `json:"hard_filter,omitempty"`
	SiteTier   string   `json:"site_tier,omitempty"`
}

type flashSourceReport struct {
	ArticleID   string `json:"article_id"`
	Title       string `json:"title"`
	SourceName  string `json:"source_name"`
	URL         string `json:"url"`
	Lang        string `json:"lang,omitempty"`
	PublishedAt string `json:"published_at"`
}

// flashFact comes only from the authenticated feed's native article evidence.
type flashFact struct {
	Origin      string `json:"origin"`
	LinkSource  string `json:"link_source"`
	URL         string `json:"source_url"`
	Title       string `json:"source_title"`
	Date        string `json:"date"`
	Stage       string `json:"stage_label"`
	Quote       string `json:"quote"`
	Attribution string `json:"attribution"`
	ImpactQuote string `json:"impact_quote"`
}

type flashSourceEvent struct {
	Fact        *flashFact          `json:"fact,omitempty"`
	ID          string              `json:"id"`
	Title       string              `json:"title"`
	Tier        string              `json:"tier,omitempty"`
	SourceCount int                 `json:"source_count"`
	Reports     []flashSourceReport `json:"reports"`
}

// flashSourceDoc 资讯订阅给的一篇：原文、机器译文（外文且译好才有）、价值判定、同一件事的其他报道。
type flashSourceDoc struct {
	Article     flashSourceArticle      `json:"article"`
	Translation *flashSourceTranslation `json:"translation,omitempty"`
	Judgment    *flashSourceJudgment    `json:"judgment,omitempty"`
	Event       *flashSourceEvent       `json:"event,omitempty"`
}

func (d flashSourceDoc) hasFlag(flag string) bool {
	if d.Judgment == nil {
		return false
	}
	for _, f := range d.Judgment.Flags {
		if f == flag {
			return true
		}
	}
	return false
}

// earliestOtherReport 同一件事里比这篇早、而且不是同一家来源的最早那篇（规范：多家主流媒体都报了，援引最早的）。
func (d flashSourceDoc) earliestOtherReport() (flashSourceReport, bool) {
	if d.Event == nil {
		return flashSourceReport{}, false
	}
	own, ownOK := parseFlashTime(d.Article.PublishedAt)
	for _, r := range d.Event.Reports { // 早的在前
		if r.ArticleID == "" || r.ArticleID == d.Article.ID || strings.TrimSpace(r.SourceName) == strings.TrimSpace(d.Article.SourceName) {
			continue
		}
		at, ok := parseFlashTime(r.PublishedAt)
		if ownOK && (!ok || !at.Before(own)) {
			return flashSourceReport{}, false
		}
		return r, true
	}
	return flashSourceReport{}, false
}

func parseFlashTime(raw string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(raw))
	return t, err == nil
}

// fetchFlashSource 取一篇。404 回 errFlashSourceNotFound（不重试），其余失败都可以过会儿再试。
func fetchFlashSource(ctx context.Context, articleID string) (flashSourceDoc, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := newFeedRequest(ctx, flashSourcePath, map[string]string{"article_id": articleID})
	if errors.Is(err, errFeedTokenMissing) {
		return flashSourceDoc{}, errors.New("没配资讯订阅的服务口令（" + publishSyncServiceTokenEnv + "）")
	}
	if err != nil {
		return flashSourceDoc{}, err
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return flashSourceDoc{}, fmt.Errorf("连不上资讯订阅：%w", err)
	}
	defer resp.Body.Close()
	raw, err := outbound.ReadBounded(resp.Body, outbound.MaxPageBytes)
	if err != nil {
		return flashSourceDoc{}, fmt.Errorf("读资讯订阅回复失败：%w", err)
	}
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		return flashSourceDoc{}, errFlashSourceNotFound
	default:
		return flashSourceDoc{}, fmt.Errorf("资讯订阅回 HTTP %d：%s", resp.StatusCode, plaintext.TruncateRunes(strings.TrimSpace(string(raw)), 200))
	}
	var doc flashSourceDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		return flashSourceDoc{}, fmt.Errorf("资讯订阅回复读不懂：%w", err)
	}
	if strings.TrimSpace(doc.Article.Text) == "" && strings.TrimSpace(doc.Article.Lead) == "" {
		return flashSourceDoc{}, errors.New("资讯订阅给的这篇没有正文")
	}
	return doc, nil
}
