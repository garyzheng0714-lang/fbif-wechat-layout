package main

import (
	"context"
	"errors"
	"fmt"
	"html"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/atom"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/outbound"
)

type foodTalksImageUploader interface {
	GetAliyunUploadSign(ctx context.Context) (foodtalks.AliyunUploadSign, error)
	UploadNewsImage(ctx context.Context, sign foodtalks.AliyunUploadSign, data []byte) (string, error)
}

var _ foodTalksImageUploader = (*foodTalksClient)(nil)

type editorReprintPublishKey struct{}

// withEditorReprintPublish 标记当前发布由编辑器「确认发布」同步发起，仅用于在确认尚未建稿的
// 纯图片转存失败时安全退回 awaiting_review，供有权编辑在原页面重新确认（不触发自动发布或新发卡）。
func withEditorReprintPublish(ctx context.Context) context.Context {
	return context.WithValue(ctx, editorReprintPublishKey{}, true)
}

func isEditorReprintPublish(ctx context.Context) bool {
	v, _ := ctx.Value(editorReprintPublishKey{}).(bool)
	return v
}

// errReprintMediaRollback 表示编辑器发起的自动转载在建隐藏稿前因图片转存失败已安全退回待审；
// handleJobStageError 见到它不再把任务覆写为 failed 或发失败通知。
var errReprintMediaRollback = errors.New("reprint media transfer rolled back to awaiting_review")

func formatReprintMediaError(err error, forEditorRetry bool) string {
	suffix := "尚未建稿，可稍后重试"
	if forEditorRetry {
		suffix = "尚未建稿，请稍后重新确认发布"
	}
	if err == nil {
		return "图片转存失败，" + suffix
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "图片转存超时，" + suffix
	}
	msg := strings.TrimSpace(err.Error())
	switch {
	case strings.Contains(msg, "大小限制"):
		return "图片超过大小限制，" + suffix
	case strings.Contains(msg, "不支持的图片格式"):
		return "图片格式不支持（仅支持 JPG、PNG、GIF、WebP），" + suffix
	case strings.Contains(msg, "允许的来源域名") || strings.Contains(msg, "合法公网地址") || strings.Contains(msg, "HTTPS 绝对地址"):
		return "图片地址不在允许来源内，" + suffix
	case strings.Contains(msg, "图床上传签名"):
		return "图床上传服务暂不可用，" + suffix
	default:
		return "图片转存失败，" + suffix
	}
}

func (p *publishPipeline) rollbackReprintMediaToAwaitingReview(job publishJob, media map[string]string, reason string) error {
	var snapshot map[string]string
	if len(media) > 0 {
		snapshot = make(map[string]string, len(media))
		for k, v := range media {
			snapshot[k] = v
		}
	}
	_, swapped, err := p.store.UpdateIf(job.ID, func(cur publishJob) bool {
		return cur.Stage == publishStagePublicizing &&
			cur.FoodTalksNewsID == 0 &&
			cur.StagingIntentKey == "" &&
			cur.PublicizeIntentKey == "" &&
			cur.ApprovedRiskVersion == job.ApprovedRiskVersion &&
			cur.ContentVersion == job.ContentVersion &&
			cur.ContentFrozenVersion == job.ContentFrozenVersion
	}, func(cur *publishJob) {
		if len(snapshot) > 0 {
			cur.ReprintSiteMedia = snapshot
		}
		cur.Stage = publishStageAwaitingReview
		cur.FailedStage = ""
		cur.Error = reason
		cur.AutoPublishEligible = false
		cur.Retried = true
		cur.ReviewedBy = ""
		cur.ReviewedByName = ""
		cur.ReviewedAt = ""
		cur.ApprovedRiskVersion = ""
		cur.ReviewAction = ""
		cur.ReviewForced = false
		cur.GroupApproved = false
		if cur.Group != nil {
			cur.MachineReview = reviewHold
			cur.MachineReviewReason = reason
			p.enqueueReviewNotification(cur)
		}
	})
	if err != nil {
		return fmt.Errorf("退回待审并保存已传映射失败：%w", err)
	}
	if !swapped {
		return errPublishContentSuperseded
	}
	if job.Group != nil {
		p.schedulePublishNotification(job.ID)
	}
	return nil
}

const (
	reprintMediaDownloadTimeout   = 20 * time.Second
	reprintMediaBatchTimeout      = 90 * time.Second
	reprintMediaConcurrency       = 4
	reprintMediaSignRefreshMargin = 8 * time.Second
)

// reprintUploadSignCache 同批转存共享的按需签名器（单飞并发保护，不启定时轮询）：
// 优先等图片下载成功真正要上传时才取签；当 30 秒短期签名余量不足 reprintMediaSignRefreshMargin 时，
// 仅由一个 worker 按需续签，其余并发 worker 等待并复用这份新签名。
type reprintUploadSignCache struct {
	uploader foodTalksImageUploader
	now      func() time.Time
	margin   time.Duration

	mu         sync.Mutex
	sign       foodtalks.AliyunUploadSign
	refreshing chan struct{}
	lastErr    error
}

func (c *reprintUploadSignCache) currentNow() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

func (c *reprintUploadSignCache) get(ctx context.Context) (foodtalks.AliyunUploadSign, error) {
	for {
		if ctx.Err() != nil {
			return foodtalks.AliyunUploadSign{}, ctx.Err()
		}
		c.mu.Lock()
		if !c.sign.NeedsRefresh(c.currentNow(), c.margin) {
			sign := c.sign
			c.mu.Unlock()
			return sign, nil
		}
		if wait := c.refreshing; wait != nil {
			c.mu.Unlock()
			select {
			case <-wait:
				c.mu.Lock()
				sign, err := c.sign, c.lastErr
				c.mu.Unlock()
				if err != nil {
					return foodtalks.AliyunUploadSign{}, err
				}
				if !sign.NeedsRefresh(c.currentNow(), c.margin) {
					return sign, nil
				}
				continue
			case <-ctx.Done():
				return foodtalks.AliyunUploadSign{}, ctx.Err()
			}
		}
		done := make(chan struct{})
		c.refreshing = done
		c.lastErr = nil
		c.mu.Unlock()

		fresh, err := c.uploader.GetAliyunUploadSign(ctx)

		c.mu.Lock()
		if err == nil {
			c.sign = fresh
			c.lastErr = nil
		} else {
			c.lastErr = err
		}
		c.refreshing = nil
		close(done)
		c.mu.Unlock()

		if err != nil {
			return foodtalks.AliyunUploadSign{}, err
		}
		return fresh, nil
	}
}

// reprintWechatImageHosts 兜底放行的微信官方图片域名（不含文章页主域）。
var reprintWechatImageHosts = map[string]bool{
	"mmbiz.qpic.cn":  true,
	"mmecoa.qpic.cn": true,
	"mmbiz.qlogo.cn": true,
	"wx.qlogo.cn":    true,
}

func reprintImageSourceURLPolicy(u *url.URL) error {
	if u == nil || !strings.EqualFold(u.Scheme, "https") || u.Hostname() == "" || u.Opaque != "" {
		return errors.New("待转存图片必须为 HTTPS 绝对地址")
	}
	if u.User != nil {
		return errors.New("待转存图片地址不能包含账号凭据")
	}
	if port := u.Port(); port != "" && port != "443" {
		return errors.New("待转存图片端口不在允许范围")
	}
	if err := outbound.PublicWebURLPolicy(u); err != nil {
		return errors.New("待转存图片地址不是合法公网地址")
	}
	host := strings.ToLower(strings.TrimSuffix(u.Hostname(), "."))
	if layoutOwnImageHosts()[host] || reprintWechatImageHosts[host] {
		return nil
	}
	return errors.New("待转存图片不在允许的来源域名内")
}

var reprintMediaDownloadClient = outbound.NewClient(reprintMediaDownloadTimeout, reprintImageSourceURLPolicy)

// fetchApprovedReprintImage 从获准的图片来源安全下载原图：限 HTTPS 白名单域名、连时验公网 IP、
// 每跳重定向重验白名单（最多 3 跳）、限 20MB 与 20 秒超时、真实魔数验格式，错误信息不回显任意域名或敏感参数。
func fetchApprovedReprintImage(ctx context.Context, rawURL string) ([]byte, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, errors.New("待转存图片地址格式非法")
	}
	if err := reprintImageSourceURLPolicy(u); err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, errors.New("构造待转存图片下载请求失败")
	}
	resp, err := outbound.Do(reprintMediaDownloadClient, req, reprintImageSourceURLPolicy)
	if err != nil {
		return nil, errors.New("下载待转存图片失败：来源不可达、重定向被拒或请求超时")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("下载待转存图片失败（HTTP %d）", resp.StatusCode)
	}
	data, err := outbound.ReadBounded(resp.Body, foodtalks.MaxNewsImageBytes)
	if err != nil {
		if errors.Is(err, outbound.ErrResponseTooLarge) {
			return nil, fmt.Errorf("待转存图片超过 %dMB 大小限制", foodtalks.MaxNewsImageBytes>>20)
		}
		return nil, errors.New("读取待转存图片失败")
	}
	if _, _, err := foodtalks.DetectNewsImageFormat(data); err != nil {
		return nil, err
	}
	return data, nil
}

func (p *publishPipeline) fetchReprintMedia(ctx context.Context, rawURL string) ([]byte, error) {
	if p != nil && p.reprintMediaFetch != nil {
		return p.reprintMediaFetch(ctx, rawURL)
	}
	return fetchApprovedReprintImage(ctx, rawURL)
}

// 仅用于正式站 auto_reprint 转存时的无提示段页尾兜底识别，不动全局 splitSiteBodyAndFooter。
// 优先采用既有明确边界（reprintTipParagraphRe / data-block-id）；仅当全文不含这两个边界时，
// 才识别模板固定的文末页尾块，并确认其后不再出现正文结构（<figure> / <h2> / <h3>），防止正文提及
// “关注”“logo”等词时被误切。
var (
	reprintNoTipFooterBlockRe = regexp.MustCompile(`(?is)` +
		`<p style="text-align:\s*left;"><em><span style="color:\s*#7f7f7f;\s*font-size:\s*14px;">[*＊]?\s*<a[^>]*href="https://mp\.foodtalks\.cn/"[^>]*>资讯投稿</a>` +
		`|<p style="color:\s*#01396a;\s*font-size:\s*20px;"><strong>(?:加入微信群|关注公众号|关注FBIF食品创新展|关注FBIF食品饮料创新公众号)</strong></p>` +
		`|<p><img\b[^>]*alt="Bobo二维码"[^>]*></p>` +
		`|<p>点击获取更多<a[^>]*href="https://www\.foodtalks\.cn/"[^>]*>全球食品资讯</a></p>`)
	reprintBodyStructureRe = regexp.MustCompile(`(?is)<(?:figure\b|h[23]\b)`)
)

func splitReprintTransferBodyAndFooter(contentHTML string) (body, footer string) {
	if body, footer := splitSiteBodyAndFooter(contentHTML); footer != "" {
		return body, footer
	}
	for _, loc := range reprintNoTipFooterBlockRe.FindAllStringIndex(contentHTML, -1) {
		at := loc[0]
		tail := contentHTML[at:]
		// 若命中位置后面仍有正文配图容器或正文小标题，说明该片段出现在正文中，绝不误切。
		if reprintBodyStructureRe.MatchString(tail) {
			continue
		}
		if strings.HasSuffix(contentHTML[:at], reprintBlankLine) {
			at -= len(reprintBlankLine)
		}
		return contentHTML[:at], contentHTML[at:]
	}
	return contentHTML, ""
}

// collectHTMLImgSrcs 用 HTML 解析器按出现顺序收集片段里所有 <img src>（空地址一并标出）。
func collectHTMLImgSrcs(rawHTML string) ([]string, bool) {
	var out []string
	hasEmpty := false
	tokenizer := xhtml.NewTokenizer(strings.NewReader(rawHTML))
	for {
		switch tokenizer.Next() {
		case xhtml.ErrorToken:
			return out, hasEmpty
		case xhtml.StartTagToken, xhtml.SelfClosingTagToken:
			token := tokenizer.Token()
			if token.DataAtom != atom.Img {
				continue
			}
			src := ""
			for _, attr := range token.Attr {
				if strings.EqualFold(attr.Key, "src") {
					src = strings.TrimSpace(attr.Val)
					break
				}
			}
			if src == "" {
				hasEmpty = true
				continue
			}
			out = append(out, src)
		}
	}
}

// reprintImgSrcAttr 匹配 <img> 中的 src 属性（支持双引号、单引号与无引号形式），仅用于就地替换属性值，不动其余字节。
var reprintImgSrcAttr = regexp.MustCompile(`(?is)<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>` + "`" + `]+))`)

func rewriteHTMLImgSrcs(rawHTML string, mapping map[string]string) string {
	if len(mapping) == 0 || rawHTML == "" {
		return rawHTML
	}
	matches := reprintImgSrcAttr.FindAllStringSubmatchIndex(rawHTML, -1)
	if len(matches) == 0 {
		return rawHTML
	}
	var b strings.Builder
	b.Grow(len(rawHTML))
	last := 0
	for _, m := range matches {
		valStart, valEnd := -1, -1
		switch {
		case m[2] >= 0:
			valStart, valEnd = m[2], m[3]
		case m[4] >= 0:
			valStart, valEnd = m[4], m[5]
		case m[6] >= 0:
			valStart, valEnd = m[6], m[7]
		}
		if valStart < 0 {
			continue
		}
		orig := strings.TrimSpace(html.UnescapeString(rawHTML[valStart:valEnd]))
		target, ok := mapping[orig]
		if !ok || strings.TrimSpace(target) == "" {
			continue
		}
		b.WriteString(rawHTML[last:valStart])
		b.WriteString(html.EscapeString(target))
		last = valEnd
	}
	b.WriteString(rawHTML[last:])
	return b.String()
}

// applyReprintSiteMedia 仅把转存映射应用到封面和正文配图；页尾（二维码、名片、logo 等）按原字节保留，
// 即使封面/正文与页尾出现相同 URL，也只替换前两处。
func applyReprintSiteMedia(news foodtalks.News, media map[string]string) foodtalks.News {
	if len(media) == 0 {
		return news
	}
	if cover := strings.TrimSpace(news.CoverImg); cover != "" {
		if mapped, ok := media[cover]; ok && strings.TrimSpace(mapped) != "" {
			news.CoverImg = mapped
		}
	}
	body, footer := splitReprintTransferBodyAndFooter(news.Content)
	news.Content = rewriteHTMLImgSrcs(body, media) + footer
	return news
}

// reprintExpectedCover 恢复前核对隐藏稿封面时使用的预期地址：优先取已持久化的 FoodTalks 图床地址。
func reprintExpectedCover(job publishJob) string {
	cover := strings.TrimSpace(job.CoverURL)
	if reprintOpsLine.owns(job) && job.ReprintNews != nil && strings.TrimSpace(job.ReprintNews.CoverImg) != "" {
		cover = strings.TrimSpace(job.ReprintNews.CoverImg)
	}
	if cover != "" && len(job.ReprintSiteMedia) > 0 {
		if mapped, ok := job.ReprintSiteMedia[cover]; ok && strings.TrimSpace(mapped) != "" {
			return mapped
		}
	}
	return cover
}

func verifyReprintNewsMediaOnHost(news foodtalks.News, fileHost, uploadHost string) error {
	if cover := strings.TrimSpace(news.CoverImg); cover != "" {
		if !foodtalks.IsTargetMediaURL(cover, fileHost, uploadHost) {
			return errors.New("封面图尚未转存到 FoodTalks 图床，已中止建稿")
		}
	}
	body, _ := splitReprintTransferBodyAndFooter(news.Content)
	srcs, hasEmpty := collectHTMLImgSrcs(body)
	if hasEmpty {
		return errors.New("正文存在缺少地址的图片，已中止建稿")
	}
	for _, src := range srcs {
		if !foodtalks.IsTargetMediaURL(src, fileHost, uploadHost) {
			return errors.New("正文仍有图片未转存到 FoodTalks 图床，已中止建稿")
		}
	}
	return nil
}

// prepareReprintSiteMedia 仅用于正式站人工审核通过的 auto_reprint，在复核授权与查重后、建隐藏稿前，
// 将最终选定的封面和正文配图（不含页尾）按定长并发池限流转存到 FoodTalks 自家图床并持久化到 job.ReprintSiteMedia
// （不改 ReprintNews，保留审核版本校验）。
// 同图只传一次；已在 static.foodtalks.cn 或 fb-prod.oss-cn-shanghai.aliyuncs.com 的合法地址原样保留；
// 任一张失败或整批超时会先落盘已成功的部分映射供重试复用，再中止建稿，绝不漏图或混用原图。
func (p *publishPipeline) prepareReprintSiteMedia(
	ctx context.Context,
	ft foodTalksAPI,
	job publishJob,
	news *foodtalks.News,
) (publishJob, error) {
	if !reprintOpsLine.owns(job) || !publishJobOnMainSite(job) || job.ReviewedBy == publishAutoPublishActor || job.FoodTalksNewsID != 0 {
		return job, nil
	}
	if publishWorkersPaused() {
		return job, errPublishWorkersPaused
	}
	current, err := p.store.ByID(job.ID)
	if err != nil {
		return job, err
	}
	if !job.canCreateReprint(current) {
		return job, errPublishContentSuperseded
	}

	media := make(map[string]string, len(job.ReprintSiteMedia))
	for k, v := range job.ReprintSiteMedia {
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if k != "" && v != "" {
			media[k] = v
		}
	}

	// 收集封面与正文（不含页尾）所有去重后的图片地址。
	var allSrcs []string
	seen := map[string]bool{}
	addSrc := func(src string) {
		src = strings.TrimSpace(src)
		if src == "" || seen[src] {
			return
		}
		seen[src] = true
		allSrcs = append(allSrcs, src)
	}
	if cover := strings.TrimSpace(news.CoverImg); cover != "" {
		addSrc(cover)
	}
	body, _ := splitReprintTransferBodyAndFooter(news.Content)
	bodySrcs, hasEmpty := collectHTMLImgSrcs(body)
	if hasEmpty {
		if isEditorReprintPublish(ctx) {
			reason := "正文存在缺少地址的图片，尚未建稿，请修改后重新确认发布"
			if rbErr := p.rollbackReprintMediaToAwaitingReview(job, media, reason); rbErr != nil {
				log.Printf("publish: job %d 空图片地址退回待审失败: %v", job.ID, rbErr)
				return job, fmt.Errorf("正文存在缺少地址的图片，尚未建稿（且退回待审失败：%v）", rbErr)
			}
			return job, fmt.Errorf("%w：%s", errReprintMediaRollback, reason)
		}
		return job, errors.New("正文存在缺少地址的图片，尚未建稿")
	}
	for _, src := range bodySrcs {
		addSrc(src)
	}

	pendingForHosts := func(fileHost, uploadHost string) []string {
		var pending []string
		for _, src := range allSrcs {
			if foodtalks.IsTargetMediaURL(src, fileHost, uploadHost) {
				continue
			}
			if mapped, ok := media[src]; ok && foodtalks.IsTargetMediaURL(mapped, fileHost, uploadHost) {
				continue
			}
			pending = append(pending, src)
		}
		return pending
	}

	targetFileHost := foodtalks.DefaultFileHost
	targetUploadHost := foodtalks.DefaultUploadHost
	pending := pendingForHosts(targetFileHost, targetUploadHost)
	if len(pending) == 0 {
		*news = applyReprintSiteMedia(*news, media)
		if err := verifyReprintNewsMediaOnHost(*news, targetFileHost, targetUploadHost); err != nil {
			return job, err
		}
		return job, nil
	}

	uploader, ok := ft.(foodTalksImageUploader)
	if !ok {
		return job, errors.New("FoodTalks 图床上传接口未装配，暂不建稿")
	}
	batchCtx, batchCancel := context.WithTimeout(ctx, reprintMediaBatchTimeout)
	defer batchCancel()

	signCache := &reprintUploadSignCache{
		uploader: uploader,
		now:      p.now,
		margin:   reprintMediaSignRefreshMargin,
	}

	persistMedia := func(m map[string]string) (publishJob, error) {
		if len(m) == 0 {
			return job, nil
		}
		snapshot := make(map[string]string, len(m))
		for k, v := range m {
			snapshot[k] = v
		}
		updated, swapped, err := p.store.UpdateIf(job.ID, func(cur publishJob) bool {
			return job.canCreateReprint(cur)
		}, func(j *publishJob) {
			j.ReprintSiteMedia = snapshot
		})
		if err != nil {
			return job, fmt.Errorf("保存 FoodTalks 图片转存映射失败：%w", err)
		}
		if !swapped {
			return job, errPublishContentSuperseded
		}
		return updated, nil
	}

	if len(pending) > 0 {
		workCtx, workCancel := context.WithCancel(batchCtx)
		defer workCancel()

		tasks := make(chan string, len(pending))
		for _, src := range pending {
			tasks <- src
		}
		close(tasks)

		var (
			mu          sync.Mutex
			wg          sync.WaitGroup
			firstErr    error
			uploadedAny bool
		)
		recordErr := func(err error) {
			mu.Lock()
			if firstErr == nil {
				firstErr = err
				workCancel()
			}
			mu.Unlock()
		}
		workerCount := min(reprintMediaConcurrency, len(pending))
		for range workerCount {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for imgURL := range tasks {
					if workCtx.Err() != nil {
						return
					}
					// 先下载成功再按需取短期签名，避免慢来源白耗 30 秒签名有效期。
					data, fetchErr := p.fetchReprintMedia(workCtx, imgURL)
					if fetchErr != nil {
						recordErr(fetchErr)
						return
					}
					sign, signErr := signCache.get(workCtx)
					if signErr != nil {
						recordErr(signErr)
						return
					}
					mu.Lock()
					targetFileHost = sign.FileHost
					targetUploadHost = sign.UploadHost
					mu.Unlock()
					if foodtalks.IsTargetMediaURL(imgURL, sign.FileHost, sign.UploadHost) {
						continue
					}
					uploadedURL, upErr := uploader.UploadNewsImage(workCtx, sign, data)
					if upErr != nil {
						recordErr(upErr)
						return
					}
					mu.Lock()
					media[imgURL] = uploadedURL
					uploadedAny = true
					mu.Unlock()
				}
			}()
		}
		wg.Wait()

		if firstErr == nil && batchCtx.Err() != nil {
			firstErr = context.DeadlineExceeded
		}
		if firstErr != nil {
			// 401 / JSON 403 / 网关 403 沿用现有凭证恢复通道，不退回待审。
			if foodTalksRejectedBeforeWrite(firstErr) {
				if uploadedAny {
					if _, persistErr := persistMedia(media); persistErr != nil {
						log.Printf("publish: job %d 凭证拒收前落盘已传映射失败: %v", job.ID, persistErr)
					}
				}
				return job, firstErr
			}
			// 编辑器同步确认或群内直发确认，且尚未建稿、无写稿意图的纯图片转存失败：
			// 安全退回 awaiting_review 并保留已传映射（清除审批、禁自动发布、不新发卡），供有权编辑重新确认。
			if (isEditorReprintPublish(ctx) || job.GroupApproved) && !errors.Is(firstErr, errPublishContentSuperseded) && !errors.Is(firstErr, errPublishWorkersPaused) {
				reason := formatReprintMediaError(firstErr, true)
				if rbErr := p.rollbackReprintMediaToAwaitingReview(job, media, reason); rbErr != nil {
					log.Printf("publish: job %d 图片转存失败后退回待审失败: %v", job.ID, rbErr)
					return job, fmt.Errorf("%s（且已传映射落盘失败：%v）", formatReprintMediaError(firstErr, false), rbErr)
				}
				return job, fmt.Errorf("%w：%s", errReprintMediaRollback, reason)
			}
			msg := formatReprintMediaError(firstErr, false)
			if uploadedAny {
				if _, persistErr := persistMedia(media); persistErr != nil {
					log.Printf("publish: job %d 转存部分失败后落盘已传映射失败: %v", job.ID, persistErr)
					return job, fmt.Errorf("%s（且已传映射落盘失败：%v）", msg, persistErr)
				}
			}
			return job, errors.New(msg)
		}
		if uploadedAny {
			job, err = persistMedia(media)
			if err != nil {
				return job, err
			}
		}
	}

	*news = applyReprintSiteMedia(*news, media)
	if err := verifyReprintNewsMediaOnHost(*news, targetFileHost, targetUploadHost); err != nil {
		return job, err
	}
	return job, nil
}
