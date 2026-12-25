package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// TestOpsReprintTransfersCoverAndBodyImagesToFoodTalksBeforeHiddenDraft 回归守卫：
// 正式站 auto_reprint 人工审核通过后、建隐藏稿前，必须把最终选定的封面和正文配图转存到
// FoodTalks 自家图床（static.foodtalks.cn），页尾（提示段之后的二维码、名片、logo 等）保持原样，
// 隐藏稿 POST 与公开 PUT 使用同一套图床地址；待审期间不得提前调签名或上传接口；
// 同图只传一次，已有 static.foodtalks.cn 与 fb-prod.oss-cn-shanghai.aliyuncs.com 直链均原样保留，
// 正文普通“提示：”不误切。
func TestOpsReprintTransfersCoverAndBodyImagesToFoodTalksBeforeHiddenDraft(t *testing.T) {
	opsEnv(t)
	e := opsReprintEnv(t, riskcheck.LevelPass)
	e.ft.forbidPublish = false

	const (
		coverOSS      = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/reprint-cover.jpg"
		bodyOSS       = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/reprint-body-1.png"
		alreadyCDN    = "https://static.foodtalks.cn/image/news/already-on-foodtalks.jpg"
		alreadyOSS    = "https://fb-prod.oss-cn-shanghai.aliyuncs.com/image/news/already-on-fb-prod.png"
		footerBoboOSS = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/bobo-card.webp"
		footerGroupQR = "https://static.foodtalks.cn/image/news/6e309987660da9af009b89be08c4aa74ed78.png"
		footerMPQR    = "https://static.foodtalks.cn/image/post/b5b448f324a538209eb53379bef8dea9a7bf.jpg"
		footerLogo    = "https://static.foodtalks.cn/uploads/images/202007/e155b7852c10a72f7b73157fdf9c4bf0.png"
	)

	footerHTML := `<p style="text-align: justify;"><strong><span style="color: #01396a;"><em><span style="font-size: 14px;">提示：</span></em></span></strong></p>` +
		`<p style="text-align: justify;"><em><span style="font-size: 14px; color: #7f7f7f;">*本文为测试公众号原创，转载请联系出处。</span></em></p>` +
		`<p><img class="mc-img" src="` + footerBoboOSS + `" alt="Bobo二维码" width="600" /></p>` +
		`<p><img class="mc-img" src="` + footerGroupQR + `" alt="00" width="600" height="267" /></p>` +
		`<p><img class="mc-img" src="` + footerMPQR + `" alt="" width="600" height="221" /></p>` +
		`<p><img src="` + footerLogo + `" alt="FoodTalks logo" width="130" height="27" /></p>` +
		`<p><img class="mc-img" src="` + coverOSS + `" alt="页尾同图" width="600" /></p>`

	bodyHTML := `<p style="text-align: justify;">导语段落。</p>` +
		`<p style="text-align: justify;">提示：正文里的普通提示段不能误切成页尾。</p>` +
		`<figure class="image"><img class="mc-img" src="` + bodyOSS + `"></figure>` +
		`<figure class="image"><img class="mc-img" src="` + coverOSS + `"></figure>` +
		`<figure class="image"><img class="mc-img" src="` + alreadyCDN + `"></figure>` +
		`<figure class="image"><img class="mc-img" src="` + alreadyOSS + `"></figure>`

	fullRendered := bodyHTML + `<p style="text-align: justify;"><br></p>` + footerHTML

	e.pipeline.render = func(ctx context.Context, title, source, blocksJSON string, isRepost bool) (publishRenderResult, error) {
		return successfulPublishRenderResult(fullRendered, testPublishResolvedRule()), nil
	}
	e.pipeline.ossUpload = func(ctx context.Context, urls []string) (map[string]string, error) {
		out := map[string]string{}
		for _, u := range urls {
			out[u] = u
		}
		return out, nil
	}
	e.pipeline.fetch = func(ctx context.Context, articleURL string) (publishFetchedArticle, error) {
		return publishFetchedArticle{
			Title:        "转载转存回归标题",
			SourceName:   "测试公众号",
			CoverURL:     coverOSS,
			CanonicalURL: articleURL,
			BlocksJSON:   `[{"k":"p","text":"导语段落。"},{"k":"img","src":"` + bodyOSS + `"},{"k":"img","src":"` + coverOSS + `"}]`,
		}, nil
	}

	var signCalls int
	var postNews, putNews *foodtalks.News
	e.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == http.MethodGet && r.URL.Path == foodtalks.AliyunSignPath {
			signCalls++
			return false
		}
		if r.URL.Path == foodtalks.NewsPath && (r.Method == http.MethodPost || r.Method == http.MethodPut) {
			raw, _ := io.ReadAll(r.Body)
			r.Body = io.NopCloser(bytes.NewReader(raw))
			var body struct {
				ID json.RawMessage `json:"id"`
				foodtalks.News
			}
			_ = json.Unmarshal(raw, &body)
			n := body.News
			if r.Method == http.MethodPost {
				postNews = &n
			} else {
				putNews = &n
			}
		}
		return false
	}

	// 1. 进待审：绝不提前调 /basic/aliyun/sign 或写官网
	j := opsSubmitReprint(t, e)
	if j.Stage != publishStageAwaitingReview || j.FoodTalksNewsID != 0 {
		t.Fatalf("待审阶段不对: stage=%s newsID=%d", j.Stage, j.FoodTalksNewsID)
	}
	if signCalls != 0 || e.ft.uploadCalls != 0 {
		t.Fatalf("待审阶段不应调签名或上传接口，实际 sign=%d upload=%d", signCalls, e.ft.uploadCalls)
	}

	// 2. 人工审核通过后，建隐藏稿前转存封面与正文配图到 FoodTalks 自家图床
	out := reprintClick(e.pipeline, j, "ou_reviewer", "approve")
	done := mustJob(t, e, j.ID)
	if out.toastType != "success" || done.Stage != publishStagePublished {
		t.Fatalf("人工通过发布失败: toast=%s stage=%s err=%s", out.toastContent, done.Stage, done.Error)
	}
	if signCalls != 1 {
		t.Fatalf("人审通过后应调用 1 次 /basic/aliyun/sign，实际 %d 次", signCalls)
	}
	if e.ft.uploadCalls != 2 {
		t.Fatalf("封面与正文同图应去重且已有目标图床图和页尾图不传，期望上传 2 次，实际 %d 次", e.ft.uploadCalls)
	}
	if postNews == nil || putNews == nil {
		t.Fatalf("缺少隐藏稿 POST 或公开 PUT: post=%v put=%v", postNews != nil, putNews != nil)
	}
	if !strings.HasPrefix(postNews.CoverImg, "https://static.foodtalks.cn/image/news/") {
		t.Fatalf("隐藏稿封面未转存到 FoodTalks 图床: %s", postNews.CoverImg)
	}
	if putNews.CoverImg != postNews.CoverImg {
		t.Fatalf("隐藏稿与公开 PUT 封面不一致: post=%s put=%s", postNews.CoverImg, putNews.CoverImg)
	}
	if postNews.Content != putNews.Content {
		t.Fatalf("隐藏稿与公开 PUT 正文不一致")
	}

	postBody, postFooter := splitSiteBodyAndFooter(postNews.Content)
	if strings.Contains(postBody, "fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com") {
		t.Fatalf("正文仍残留排版工具 OSS 图片地址: %s", postBody)
	}
	if !strings.Contains(postBody, postNews.CoverImg) {
		t.Fatalf("正文与封面同图应复用同一 FoodTalks 地址: cover=%s body=%s", postNews.CoverImg, postBody)
	}
	if !strings.Contains(postBody, alreadyCDN) || !strings.Contains(postBody, alreadyOSS) {
		t.Fatalf("正文已有的 static.foodtalks.cn 与 fb-prod 直链应原样保留: %s", postBody)
	}
	if !strings.Contains(postFooter, footerBoboOSS) || !strings.Contains(postFooter, coverOSS) || !strings.Contains(postFooter, footerLogo) {
		t.Fatalf("页尾（含名片与同图）必须保持原样: %s", postFooter)
	}
	if !validPersistedPublishApproval(done) {
		t.Fatalf("转存不得破坏原审核版本校验")
	}
}

func TestSplitReprintTransferBodyAndFooterNoTipAndBodyFalsePositiveGuard(t *testing.T) {
	const (
		bodyImg1  = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/body-1.jpg"
		bodyImg2  = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/body-2.jpg"
		boboOSS   = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/bobo-card.webp"
		expoQROSS = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/fbif-expo-qr.jpg"
		mpQROSS   = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/fbif-mp-qr.jpg"
		logoURL   = "https://static.foodtalks.cn/uploads/images/202007/e155b7852c10a72f7b73157fdf9c4bf0.png"
	)

	// 1. 正文出现“关注”“logo”“提示：”且后面仍有正文配图/小标题时，绝不能提前误切正文，也不能改变全局 splitSiteBodyAndFooter 行为。
	trickyBody := `<p style="text-align: justify;">品牌升级了全新 FoodTalks logo 与视觉规范。</p>` +
		`<p><img src="` + bodyImg1 + `" alt="FoodTalks logo" /></p>` +
		`<p style="color: #01396a; font-size: 20px;"><strong>关注公众号</strong></p>` +
		`<p style="text-align: justify;">提示：下文展示新品包装图。</p>` +
		`<h2>二、包装升级</h2>` +
		`<figure class="image"><img src="` + bodyImg2 + `"></figure>`
	gotBody, gotFooter := splitReprintTransferBodyAndFooter(trickyBody)
	if gotFooter != "" || !strings.Contains(gotBody, bodyImg1) || !strings.Contains(gotBody, bodyImg2) {
		t.Fatalf("正文含 logo/关注/提示 字样时被误切: body=%q footer=%q", gotBody, gotFooter)
	}

	// 2. 全局 splitSiteBodyAndFooter 保持原行为，不受无提示段页尾兜底影响（手工稿等不变）。
	noTipFooter := `<p style="text-align: left;"><em><span style="color: #7f7f7f; font-size: 14px;"><a style="text-decoration: underline; color: #105b89;" href="https://mp.foodtalks.cn/" target="_blank" rel="noopener">资讯投稿</a>欢迎点击提交，商务合作请查看，并联系Bobo。</span></em></p>` +
		`<p><img class="mc-img" src="` + boboOSS + `" alt="Bobo二维码" width="600" /></p>` +
		`<p><img src="` + logoURL + `" alt="FoodTalks logo" width="130" height="27" /></p>`
	noTipArticle := `<p style="text-align: justify;">正文段落。</p><figure class="image"><img src="` + bodyImg1 + `"></figure><p style="text-align: justify;"><br></p>` + noTipFooter
	if _, globalFooter := splitSiteBodyAndFooter(noTipArticle); globalFooter != "" {
		t.Fatalf("全局 splitSiteBodyAndFooter 不应被改动以切分无提示段内容，实际 footer=%q", globalFooter)
	}

	// 3. 转存专用切分识别无版权提示的常规商务合作页尾与项目推文页尾，绝不转存页尾二维码/名片。
	cases := []struct {
		name   string
		footer string
	}{
		{name: "旧版无星号商务合作页尾", footer: noTipFooter},
		{name: "无版权提示的常规商务合作页尾", footer: strings.Replace(noTipFooter, "><a ", ">*<a ", 1)},
		{name: "全角星号商务合作页尾", footer: strings.Replace(noTipFooter, "><a ", ">＊ <a ", 1)},
		{
			name: "无版权提示的项目推文二维码页尾",
			footer: `<p style="color: #01396a; font-size: 20px;"><strong>关注FBIF食品创新展</strong></p>` +
				`<p><img class="mc-img" src="` + expoQROSS + `" alt="关注FBIF食品创新展" width="600" /></p>` +
				`<p style="color: #01396a; font-size: 20px;"><strong>关注FBIF食品饮料创新公众号</strong></p>` +
				`<p><img class="mc-img" src="` + mpQROSS + `" alt="关注FBIF食品饮料创新公众号" width="600" /></p>`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			opsEnv(t)
			e := opsReprintEnv(t, riskcheck.LevelPass)
			e.ft.forbidPublish = false
			rendered := `<p style="text-align: justify;">正文段落。</p><figure class="image"><img src="` + bodyImg1 + `"></figure><p style="text-align: justify;"><br></p>` + tc.footer
			e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
				return successfulPublishRenderResult(rendered, testPublishResolvedRule()), nil
			}
			e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
				out := map[string]string{}
				for _, u := range urls {
					out[u] = u
				}
				return out, nil
			}
			e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
				return publishFetchedArticle{
					Title:        "无版权页尾测试",
					SourceName:   "测试公众号",
					CoverURL:     bodyImg1,
					CanonicalURL: articleURL,
					BlocksJSON:   `[{"k":"p","text":"正文段落。"},{"k":"img","src":"` + bodyImg1 + `"}]`,
				}, nil
			}

			j := opsSubmitReprint(t, e)
			out := reprintClick(e.pipeline, j, "ou_reviewer", "approve")
			done := mustJob(t, e, j.ID)
			if out.toastType != "success" || done.Stage != publishStagePublished {
				t.Fatalf("发布失败: %s %s", done.Stage, done.Error)
			}
			if e.ft.uploadCalls != 1 {
				t.Fatalf("无版权提示页尾图不应被转存，期望仅上传正文/封面 1 张，实际 %d 次", e.ft.uploadCalls)
			}
			putBody, putFooter := splitReprintTransferBodyAndFooter(e.ft.lastPut.Content)
			if strings.Contains(putBody, bodyImg1) {
				t.Fatalf("正文图未转存: %s", putBody)
			}
			if !strings.Contains(putFooter, tc.footer) {
				t.Fatalf("无版权提示页尾应原样保留，实际: %s", putFooter)
			}
		})
	}
}

func TestOpsReprintMediaBoundedConcurrencyMidFlightFailureTimeoutAndGatesFirst(t *testing.T) {
	t.Run("超过4张图(9图)中途失败不卡死且保已传映射供重试", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false

		const base = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/batch-"
		imgs := make([]string, 9)
		var bodyHTML strings.Builder
		bodyHTML.WriteString("<p>长图文正文</p>")
		for i := range imgs {
			imgs[i] = fmt.Sprintf("%s%d.png", base, i)
			bodyHTML.WriteString(`<figure class="image"><img src="` + imgs[i] + `"></figure>`)
		}

		e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
			return successfulPublishRenderResult(bodyHTML.String(), testPublishResolvedRule()), nil
		}
		e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
			out := map[string]string{}
			for _, u := range urls {
				out[u] = u
			}
			return out, nil
		}
		e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
			return publishFetchedArticle{
				Title:        "长图文并发转存测试",
				SourceName:   "测试公众号",
				CoverURL:     imgs[0],
				CanonicalURL: articleURL,
				BlocksJSON:   `[{"k":"p","text":"长图文正文"},{"k":"img","src":"` + imgs[0] + `"}]`,
			}, nil
		}

		var inFlight, maxInFlight int32
		failURL := imgs[4]
		failTarget := true

		e.pipeline.reprintMediaFetch = func(ctx context.Context, rawURL string) ([]byte, error) {
			cur := atomic.AddInt32(&inFlight, 1)
			for {
				prev := atomic.LoadInt32(&maxInFlight)
				if cur <= prev || atomic.CompareAndSwapInt32(&maxInFlight, prev, cur) {
					break
				}
			}
			defer atomic.AddInt32(&inFlight, -1)

			if rawURL == failURL && failTarget {
				return nil, errors.New("模拟中途下载失败")
			}
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-time.After(15 * time.Millisecond):
			}
			return testPNGBytesForSeed(rawURL), nil
		}

		j := opsSubmitReprint(t, e)
		doneCh := make(chan struct{})
		go func() {
			reprintClick(e.pipeline, j, "ou_reviewer", "approve")
			close(doneCh)
		}()
		select {
		case <-doneCh:
		case <-time.After(3 * time.Second):
			t.Fatal("9 图并发转存中途失败出现阻塞/死锁")
		}

		failed := mustJob(t, e, j.ID)
		if maxInFlight > reprintMediaConcurrency {
			t.Fatalf("并发转存超过上限 %d，实际峰值 %d", reprintMediaConcurrency, maxInFlight)
		}
		if failed.Stage != publishStageFailed || failed.FailedStage != publishStagePublicizing {
			t.Fatalf("部分失败应停在 failed/publicizing: stage=%s failedStage=%s err=%s", failed.Stage, failed.FailedStage, failed.Error)
		}
		if failed.FoodTalksNewsID != 0 || failed.StagingIntentKey != "" {
			t.Fatalf("转存失败不可建隐藏稿或落建稿意图: newsID=%d intent=%q", failed.FoodTalksNewsID, failed.StagingIntentKey)
		}
		if creates, updates := e.ft.counts(); creates != 0 || updates != 0 {
			t.Fatalf("转存失败不可写官网: creates=%d updates=%d", creates, updates)
		}
		if !validPersistedPublishApproval(failed) {
			t.Fatal("转存失败必须保留原审核授权有效性")
		}
		persistedCount := len(failed.ReprintSiteMedia)
		uploadsBeforeRetry := e.ft.uploadCalls

		// 修复后重试：只补传未落盘的剩余图片，绝不重复上传已落盘的图片
		failTarget = false
		if _, err := e.pipeline.retry(failed.ID); err != nil {
			t.Fatalf("重试失败: %v", err)
		}
		done := mustJob(t, e, j.ID)
		if done.Stage != publishStagePublished {
			t.Fatalf("重试后应发布成功: stage=%s err=%s", done.Stage, done.Error)
		}
		expectedAdded := len(imgs) - persistedCount
		if gotAdded := e.ft.uploadCalls - uploadsBeforeRetry; gotAdded != expectedAdded {
			t.Fatalf("重试应仅补传剩余 %d 张图，实际补传 %d 张", expectedAdded, gotAdded)
		}
		if creates, updates := e.ft.counts(); creates != 1 || updates != 1 {
			t.Fatalf("期望 1 次 POST + 1 次 PUT，实际 creates=%d updates=%d", creates, updates)
		}
		if strings.Contains(e.ft.lastPut.Content, base) || strings.Contains(e.ft.lastPut.CoverImg, base) {
			t.Fatalf("最终发布稿仍含旧 OSS 地址: cover=%s", e.ft.lastPut.CoverImg)
		}
	})

	t.Run("超过4张图上下文超时快速退出不卡死", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false

		const base = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/timeout-"
		imgs := make([]string, 7)
		var bodyHTML strings.Builder
		for i := range imgs {
			imgs[i] = fmt.Sprintf("%s%d.png", base, i)
			bodyHTML.WriteString(`<figure class="image"><img src="` + imgs[i] + `"></figure>`)
		}
		e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
			return successfulPublishRenderResult(bodyHTML.String(), testPublishResolvedRule()), nil
		}
		e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
			out := map[string]string{}
			for _, u := range urls {
				out[u] = u
			}
			return out, nil
		}
		e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
			return publishFetchedArticle{
				Title:        "超时不卡死测试",
				SourceName:   "测试公众号",
				CoverURL:     imgs[0],
				CanonicalURL: articleURL,
				BlocksJSON:   `[{"k":"img","src":"` + imgs[0] + `"}]`,
			}, nil
		}
		e.pipeline.reprintMediaFetch = func(ctx context.Context, rawURL string) ([]byte, error) {
			<-ctx.Done()
			return nil, ctx.Err()
		}

		j := opsSubmitReprint(t, e)
		j, err := e.store.Update(j.ID, func(cur *publishJob) {
			cur.Stage = publishStagePublicizing
			cur.ReviewedBy = "ou_reviewer"
			cur.ReviewedByName = "张三"
			cur.ReviewedAt = "2026-12-24T00:00:00Z"
			cur.ReviewAction = publishReviewApprove
			cur.ApprovedRiskVersion = publishReviewCardVersion(*cur)
		})
		if err != nil {
			t.Fatal(err)
		}
		ft, err := e.pipeline.siteAPI(j)
		if err != nil {
			t.Fatal(err)
		}
		news, err := e.pipeline.buildSiteNews(context.Background(), j, foodtalks.PublishStatusPublished)
		if err != nil {
			t.Fatal(err)
		}
		shortCtx, cancel := context.WithTimeout(context.Background(), 60*time.Millisecond)
		defer cancel()

		doneCh := make(chan error, 1)
		go func() {
			_, runErr := e.pipeline.prepareReprintSiteMedia(shortCtx, ft, j, &news)
			doneCh <- runErr
		}()
		select {
		case runErr := <-doneCh:
			if runErr == nil {
				t.Fatal("超时必须返回错误")
			}
		case <-time.After(2 * time.Second):
			t.Fatal("超时情况下 worker 池未及时退出")
		}
	})

	t.Run("公开前授权撤回或查重拦下时绝不提前传图进正式图床", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false
		j := opsSubmitReprint(t, e)

		// 待审期间授权被撤回（block）：点发布后 checkPublicizeGates 拦下，必须 0 次签名、0 次上传
		e.pipeline.checkReprint = func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
			return reprintPermission{Action: "block", Reason: "来源已撤回转载授权"}, nil
		}
		reprintClick(e.pipeline, j, "ou_reviewer", "approve")
		if e.ft.signCalls != 0 || e.ft.uploadCalls != 0 {
			t.Fatalf("授权撤回被拦下时不应调签名或上传图床: sign=%d upload=%d", e.ft.signCalls, e.ft.uploadCalls)
		}
		if creates, updates := e.ft.counts(); creates != 0 || updates != 0 {
			t.Fatalf("授权撤回被拦下时不应写官网: creates=%d updates=%d", creates, updates)
		}
	})
}

func TestOpsReprintMediaSign401WaitsForCredentialAndRecovers(t *testing.T) {
	opsEnv(t)
	e := opsReprintEnv(t, riskcheck.LevelPass)
	e.ft.forbidPublish = false
	j := opsSubmitReprint(t, e)

	e.ft.writeAuthFail = true
	reprintClick(e.pipeline, j, "ou_reviewer", "approve")
	waiting := mustJob(t, e, j.ID)
	if waiting.Stage != publishStageFailed || !waiting.WaitingFoodTalksCredential || waiting.FoodTalksNewsID != 0 {
		t.Fatalf("签名接口 401 应进入等凭证失败态且不建稿: %+v", waiting)
	}
	if !validPersistedPublishApproval(waiting) {
		t.Fatalf("签名 401 等凭证后原审核必须保持有效")
	}

	e.ft.writeAuthFail = false
	if _, err := e.pipeline.retry(waiting.ID); err != nil {
		t.Fatalf("凭证恢复后重试失败: %v", err)
	}
	done := mustJob(t, e, j.ID)
	if done.Stage != publishStagePublished {
		t.Fatalf("凭证恢复后应发布成功: stage=%s err=%s", done.Stage, done.Error)
	}
}

func TestOpsReprintRecoveryAfterHiddenDraftKeepsFoodTalksURLsAndPassesVerify(t *testing.T) {
	opsEnv(t)
	e := opsReprintEnv(t, riskcheck.LevelPass)
	e.ft.forbidPublish = false
	e.ft.keepTestDraft = true

	const (
		coverOSS = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/rec-cover.jpg"
		bodyOSS  = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/rec-body.png"
	)
	e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
		return successfulPublishRenderResult(`<p>恢复正文</p><img src="`+bodyOSS+`">`, testPublishResolvedRule()), nil
	}
	e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
		out := map[string]string{}
		for _, u := range urls {
			out[u] = u
		}
		return out, nil
	}
	e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
		return publishFetchedArticle{
			Title:        "建稿后公开恢复测试",
			SourceName:   "测试公众号",
			CoverURL:     coverOSS,
			CanonicalURL: articleURL,
			BlocksJSON:   `[{"k":"p","text":"恢复正文"},{"k":"img","src":"` + bodyOSS + `"}]`,
		}, nil
	}

	failPutOnce := true
	e.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
		if r.URL.Path == foodtalks.NewsPath && r.Method == http.MethodPut && failPutOnce {
			failPutOnce = false
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			fmt.Fprint(w, `{"code":401,"msg":"error","data":"test-token"}`)
			return true
		}
		return false
	}

	j := opsSubmitReprint(t, e)
	reprintClick(e.pipeline, j, "ou_reviewer", "approve")
	mid := mustJob(t, e, j.ID)
	if mid.Stage != publishStageFailed || mid.FailedStage != publishStagePublicizing || mid.FoodTalksNewsID != 7240 {
		t.Fatalf("期望建稿后公开失败停在 failed/publicizing 且记下 newsID=7240: stage=%s failedStage=%s id=%d err=%s",
			mid.Stage, mid.FailedStage, mid.FoodTalksNewsID, mid.Error)
	}
	if !validPersistedPublishApproval(mid) {
		t.Fatalf("建稿后公开失败必须保留原审核有效性")
	}
	uploadsBeforeRetry := e.ft.uploadCalls
	draftBeforeRetry := e.ft.newsByID[7240]

	if _, err := e.pipeline.retry(mid.ID); err != nil {
		t.Fatalf("公开恢复重试失败: %v", err)
	}
	done := mustJob(t, e, j.ID)
	if done.Stage != publishStagePublished {
		t.Fatalf("公开恢复后应发布成功: stage=%s err=%s", done.Stage, done.Error)
	}
	if creates, updates := e.ft.counts(); creates != 1 || updates != 1 {
		t.Fatalf("恢复公开不可重复建稿: creates=%d updates=%d", creates, updates)
	}
	if e.ft.uploadCalls != uploadsBeforeRetry {
		t.Fatalf("恢复公开不应重复传图: before=%d after=%d", uploadsBeforeRetry, e.ft.uploadCalls)
	}
	if e.ft.lastPut.CoverImg != draftBeforeRetry.CoverImg || e.ft.lastPut.Content != draftBeforeRetry.Content {
		t.Fatalf("恢复公开 PUT 图片地址漂移或写回旧地址: draftCover=%s putCover=%s", draftBeforeRetry.CoverImg, e.ft.lastPut.CoverImg)
	}
}

func doSiteEditorNDJSONReq(t *testing.T, mux http.Handler, method, path, userID string, body any) ([]string, int, json.RawMessage) {
	t.Helper()
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(raw)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Accept", "application/x-ndjson")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if userID != "" {
		req = req.WithContext(withLayoutUser(req.Context(), userID))
	}
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		return nil, rec.Code, bytes.TrimSpace(rec.Body.Bytes())
	}
	var (
		steps       []string
		finalStatus int
		finalBody   json.RawMessage
	)
	for _, line := range strings.Split(rec.Body.String(), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var frame struct {
			Step   string          `json:"step"`
			Status int             `json:"status"`
			Result json.RawMessage `json:"result"`
		}
		if err := json.Unmarshal([]byte(line), &frame); err != nil {
			t.Fatalf("解析 NDJSON 帧失败: %v line=%q", err, line)
		}
		if frame.Step != "" {
			steps = append(steps, frame.Step)
		}
		if frame.Status != 0 {
			finalStatus = frame.Status
			finalBody = frame.Result
		}
	}
	if finalStatus == 0 {
		t.Fatalf("NDJSON 响应缺少最终 status 帧: %q", rec.Body.String())
	}
	return steps, finalStatus, finalBody
}

func TestSiteEditorReprintPublishFailureRetryAndManualDirectUnaffected(t *testing.T) {
	t.Setenv("FOODTALKS_PUBLISH_OPEN_IDS", "ou_editor_003")

	t.Run("NDJSON多图部分503退回待审后原对话框再点确认只补剩余图且不误记改稿", func(t *testing.T) {
		opsEnv(t)
		auth, _ := newSiteEditorAuthFixture(t)
		env := opsReprintEnv(t, riskcheck.LevelPass)
		env.ft.forbidPublish = false
		var newCardCalls atomic.Int32
		env.pipeline.notifyCardWithID = func(context.Context, map[string]any) (string, error) {
			newCardCalls.Add(1)
			return "om_unexpected", nil
		}
		mux := http.NewServeMux()
		registerPublishRoutes(mux, env.pipeline, auth)

		const (
			coverOSS      = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/ndjson-cover.png"
			footerBoboOSS = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/ndjson-footer-bobo.png"
		)
		var bodyParts []string
		bodyURLs := make([]string, 5)
		for i := range bodyURLs {
			u := fmt.Sprintf("https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/ndjson-body-%d.png", i+1)
			bodyURLs[i] = u
			bodyParts = append(bodyParts, `<figure class="image"><img src="`+u+`"></figure>`)
		}
		footerHTML := `<p style="text-align: justify;"><strong><span style="color: #01396a;"><em><span style="font-size: 14px;">提示：</span></em></span></strong></p>` +
			`<p style="text-align: center;"><img src="` + footerBoboOSS + `"></p>`
		fullHTML := `<p>多图转载正文</p>` + strings.Join(bodyParts, "") + footerHTML

		job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/editor-ndjson-retry", "https://mp.weixin.qq.com/s/editor-ndjson-retry", func(j *publishJob) {
			j.Flow = publishFlowAutoReprint
			j.AutoIntake = true
			j.FoodTalksSite = foodTalksSiteMain
			j.Stage = publishStageAwaitingReview
			j.ReviewCardMsgID = "om_test"
			j.NotificationAttempts = 1
			j.NotificationSentAt = "2026-12-20T00:00:00Z"
			j.MachineReview = reviewHold
			j.MachineReviewReason = "需人工确认来源"
			j.Title = "编辑器NDJSON多图部分失败重试"
			j.SourceName = "测试公众号"
			j.CoverURL = coverOSS
			j.ContentHTML = fullHTML
			j.ContentVersion = 1
			j.ContentFrozenVersion = 1
			j.ContentHash = publishRenderOutputHash(j.ContentHTML)
			j.RiskLevel = riskcheck.LevelPass
			j.ReprintNews = &foodtalks.News{
				Title:       j.Title,
				CoverImg:    coverOSS,
				SourceName:  j.SourceName,
				SourceType:  1,
				CategoryIDs: []int64{53},
				Content:     j.ContentHTML,
			}
		})
		if err != nil {
			t.Fatal(err)
		}
		origVersion := publishReviewCardVersion(job)

		// 前 2 张（coverOSS、bodyURLs[0]）先上传成功，其余 4 张随后触发 503（响应体含敏感词），
		// 用无竞态同步保证前 2 张稳定落入映射后再返回 503，验证退回、部分映射保留与报错脱敏。
		var succeededFirstTwo atomic.Int32
		firstTwoDone := make(chan struct{})
		var closeFirstTwo sync.Once
		origFetch := env.pipeline.reprintMediaFetch
		env.pipeline.reprintMediaFetch = func(ctx context.Context, rawURL string) ([]byte, error) {
			if rawURL != coverOSS && rawURL != bodyURLs[0] {
				select {
				case <-firstTwoDone:
					// 给前两张完成 UploadNewsImage 返回并写入 media 的极短窗口
					time.Sleep(10 * time.Millisecond)
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			return origFetch(ctx, rawURL)
		}
		env.ft.uploadIntercept = func(r *http.Request) (*http.Response, error) {
			n := succeededFirstTwo.Add(1)
			if n <= 2 {
				if n == 2 {
					closeFirstTwo.Do(func() { close(firstTwoDone) })
				}
				return nil, nil
			}
			return &http.Response{
				StatusCode: http.StatusServiceUnavailable,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("oss-secret-leaked-body 503")),
				Request:    r,
			}, nil
		}

		path := "/api/foodtalks/reprints/" + strconv.FormatInt(job.ID, 10) + "/publish"
		payload := siteEditorDraftPayload{
			ReviewVersion: origVersion,
			Title:         job.Title,
			CoverURL:      coverOSS,
			SourceName:    job.SourceName,
			SourceType:    1,
			CategoryKey:   "53",
			ContentHTML:   job.ContentHTML,
			Confirmed:     true,
		}
		steps1, status1, body1 := doSiteEditorNDJSONReq(t, mux, http.MethodPost, path, "feishu:fbif:ou_pub_editor", payload)
		if status1 != http.StatusBadGateway {
			t.Fatalf("部分503应返回 502: status=%d steps=%v body=%s", status1, steps1, string(body1))
		}
		var errResp struct {
			Error string                `json:"error"`
			Job   reprintEditorResponse `json:"job"`
		}
		if err := json.Unmarshal(body1, &errResp); err != nil {
			t.Fatalf("解析首次错误响应失败: %v body=%s", err, string(body1))
		}
		if errResp.Error != "图片转存失败，尚未建稿，请稍后重新确认发布" {
			t.Fatalf("报错应简洁明确且不重复、不被旧 MachineReviewReason 遮盖: got=%q", errResp.Error)
		}
		if strings.Contains(errResp.Error, "图床失败：") || strings.Contains(errResp.Error, "oss-secret-leaked-body") {
			t.Fatalf("报错重复或泄露敏感信息: %q", errResp.Error)
		}
		if errResp.Job.Stage != publishStageAwaitingReview || !errResp.Job.CanPublish || errResp.Job.ReviewVersion != origVersion || errResp.Job.FoodTalksNewsID != 0 {
			t.Fatalf("返回任务应安全退回可再确认的待审态: stage=%s canPublish=%v ver=%s/%s newsID=%d",
				errResp.Job.Stage, errResp.Job.CanPublish, errResp.Job.ReviewVersion, origVersion, errResp.Job.FoodTalksNewsID)
		}

		rolledBack := mustJob(t, env, job.ID)
		if rolledBack.Stage != publishStageAwaitingReview || rolledBack.FoodTalksNewsID != 0 ||
			rolledBack.StagingIntentKey != "" || rolledBack.PublicizeIntentKey != "" ||
			rolledBack.ReviewedBy != "" || rolledBack.ReviewedByName != "" || rolledBack.ApprovedRiskVersion != "" ||
			rolledBack.AutoPublishEligible || !rolledBack.Retried {
			t.Fatalf("退回待审状态字段不对: stage=%s newsID=%d staging=%q pub=%q by=%q auto=%v retried=%v",
				rolledBack.Stage, rolledBack.FoodTalksNewsID, rolledBack.StagingIntentKey, rolledBack.PublicizeIntentKey,
				rolledBack.ReviewedBy, rolledBack.AutoPublishEligible, rolledBack.Retried)
		}
		if len(rolledBack.ReprintSiteMedia) != 2 {
			t.Fatalf("应保留已成功的 2 张图片映射: got=%d", len(rolledBack.ReprintSiteMedia))
		}
		if creates, updates := env.ft.counts(); creates != 0 || updates != 0 {
			t.Fatalf("转存失败前严禁建稿或公开: creates=%d updates=%d", creates, updates)
		}
		if newCardCalls.Load() != 0 {
			t.Fatalf("退回待审不应新发飞书卡: got=%d", newCardCalls.Load())
		}
		if reprintOpsLine.mayReview(env.pipeline, rolledBack, publishAutoPublishActor, origVersion) {
			t.Fatal("退回待审后的稿件严禁再触发机审自动发布")
		}

		// 第二次在原弹窗直接再点“确认发布”（带同一 review_version、不改稿）：只补传剩余 4 张图并成功公开
		env.ft.uploadIntercept = nil
		env.pipeline.reprintMediaFetch = origFetch
		uploadsBeforeRetry := env.ft.uploadCalls
		steps2, status2, body2 := doSiteEditorNDJSONReq(t, mux, http.MethodPost, path, "feishu:fbif:ou_pub_editor", payload)
		if status2 != http.StatusOK {
			t.Fatalf("第二次确认应发布成功: status=%d steps=%v body=%s", status2, steps2, string(body2))
		}
		if uploadsDelta := env.ft.uploadCalls - uploadsBeforeRetry; uploadsDelta != 4 {
			t.Fatalf("第二次确认应只补传剩余 4 张图，不应重传已成功的 2 张: delta=%d", uploadsDelta)
		}
		done := mustJob(t, env, job.ID)
		if done.Stage != publishStagePublished || done.EditedBy != "" || done.EditedByName != "" {
			t.Fatalf("未改稿二次确认不应误记 edited_by: stage=%s editedBy=%q editedByName=%q", done.Stage, done.EditedBy, done.EditedByName)
		}
		if done.ReviewedBy != "ou_editor_003" || done.ReviewedByName != "发稿编辑丙" {
			t.Fatalf("二次确认应重新核对并记录审批人和审核人真名: by=%q name=%q", done.ReviewedBy, done.ReviewedByName)
		}
		if !strings.HasPrefix(env.ft.lastPut.CoverImg, "https://static.foodtalks.cn/image/news/") {
			t.Fatalf("公开封面应使用 FoodTalks 图床地址: %s", env.ft.lastPut.CoverImg)
		}
		for _, u := range bodyURLs {
			if strings.Contains(env.ft.lastPut.Content, u) {
				t.Fatalf("公开正文仍残留旧 OSS 地址: %s", u)
			}
		}
		if !strings.Contains(env.ft.lastPut.Content, footerBoboOSS) {
			t.Fatal("页尾图片必须保持原样")
		}
		assertReviewerPrivate(t, env.ft, "发稿编辑丙")
	})

	t.Run("退回待审后换封面再确认复用正文映射并仅补新封面和剩余图", func(t *testing.T) {
		opsEnv(t)
		auth, _ := newSiteEditorAuthFixture(t)
		env := opsReprintEnv(t, riskcheck.LevelPass)
		env.ft.forbidPublish = false
		mux := http.NewServeMux()
		registerPublishRoutes(mux, env.pipeline, auth)

		const (
			oldCover = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/swap-old-cover.png"
			newCover = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/swap-new-cover.png"
			body1    = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/swap-body-1.png"
			body2    = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/swap-body-2.png"
		)
		htmlBody := `<p>换封面正文</p><figure class="image"><img src="` + body1 + `"></figure><figure class="image"><img src="` + body2 + `"></figure>`
		job, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/editor-swap-cover", "https://mp.weixin.qq.com/s/editor-swap-cover", func(j *publishJob) {
			j.Flow = publishFlowAutoReprint
			j.FoodTalksSite = foodTalksSiteMain
			j.Stage = publishStageAwaitingReview
			j.Title = "退回待审后换封面再发"
			j.SourceName = "测试公众号"
			j.CoverURL = oldCover
			j.ContentHTML = htmlBody
			j.ContentVersion = 1
			j.ContentFrozenVersion = 1
			j.ContentHash = publishRenderOutputHash(htmlBody)
			j.RiskLevel = riskcheck.LevelPass
			j.ReprintNews = &foodtalks.News{
				Title:       j.Title,
				CoverImg:    oldCover,
				SourceName:  j.SourceName,
				SourceType:  1,
				CategoryIDs: []int64{53},
				Content:     htmlBody,
			}
		})
		if err != nil {
			t.Fatal(err)
		}

		// 首次转存只让 body1 先成功，其余 2 张随后触发 503。
		body1Uploaded := make(chan struct{})
		var closeBody1 sync.Once
		origFetch := env.pipeline.reprintMediaFetch
		env.pipeline.reprintMediaFetch = func(ctx context.Context, rawURL string) ([]byte, error) {
			if rawURL != body1 {
				select {
				case <-body1Uploaded:
					time.Sleep(10 * time.Millisecond)
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			return origFetch(ctx, rawURL)
		}
		var body1Done atomic.Bool
		env.ft.uploadIntercept = func(r *http.Request) (*http.Response, error) {
			if body1Done.CompareAndSwap(false, true) {
				closeBody1.Do(func() { close(body1Uploaded) })
				return nil, nil
			}
			return &http.Response{
				StatusCode: http.StatusServiceUnavailable,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("oss 503")),
				Request:    r,
			}, nil
		}

		path := "/api/foodtalks/reprints/" + strconv.FormatInt(job.ID, 10) + "/publish"
		rec1 := doSiteEditorReq(t, mux, http.MethodPost, path, "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
			ReviewVersion: publishReviewCardVersion(job),
			Title:         job.Title,
			CoverURL:      oldCover,
			SourceName:    job.SourceName,
			SourceType:    1,
			CategoryKey:   "53",
			ContentHTML:   htmlBody,
			Confirmed:     true,
		})
		if rec1.Code != http.StatusBadGateway {
			t.Fatalf("首次转存失败应返回 502: code=%d body=%s", rec1.Code, rec1.Body.String())
		}
		mid := mustJob(t, env, job.ID)
		if mid.Stage != publishStageAwaitingReview || len(mid.ReprintSiteMedia) != 1 {
			t.Fatalf("首次失败后应退回待审且保留 1 张已传映射: stage=%s media=%v", mid.Stage, mid.ReprintSiteMedia)
		}

		// 换封面后第二次确认：复用已传的 body1，只上传 newCover + body2 共 2 张。
		env.ft.uploadIntercept = nil
		env.pipeline.reprintMediaFetch = origFetch
		uploadsBefore := env.ft.uploadCalls
		rec2 := doSiteEditorReq(t, mux, http.MethodPost, path, "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
			ReviewVersion: publishReviewCardVersion(mid),
			Title:         job.Title,
			CoverURL:      newCover,
			SourceName:    job.SourceName,
			SourceType:    1,
			CategoryKey:   "53",
			ContentHTML:   htmlBody,
			Confirmed:     true,
		})
		if rec2.Code != http.StatusOK {
			t.Fatalf("换封面后二次确认应发布成功: code=%d body=%s", rec2.Code, rec2.Body.String())
		}
		done := mustJob(t, env, job.ID)
		if done.Stage != publishStagePublished || done.EditedBy != "ou_editor_003" {
			t.Fatalf("换封面后应发布并记录改稿人: stage=%s editedBy=%q", done.Stage, done.EditedBy)
		}
		// 若首轮成功的是 oldCover（非正文图），新封面 + body1 + body2 为 3；若是 body1/body2，则为 2。
		wantDelta := 2
		if _, hadOldCover := mid.ReprintSiteMedia[oldCover]; hadOldCover {
			wantDelta = 3
		}
		if gotDelta := env.ft.uploadCalls - uploadsBefore; gotDelta != wantDelta {
			t.Fatalf("换封面后上传张数不对: got=%d want=%d prevMedia=%v", gotDelta, wantDelta, mid.ReprintSiteMedia)
		}
		if !strings.HasPrefix(env.ft.lastPut.CoverImg, "https://static.foodtalks.cn/image/news/") ||
			done.ReprintSiteMedia[newCover] != env.ft.lastPut.CoverImg {
			t.Fatalf("最终封面应使用新封面转存后的图床地址: cover=%s mapped=%s", env.ft.lastPut.CoverImg, done.ReprintSiteMedia[newCover])
		}
	})

	t.Run("退回待审后权限版本撤授权并发与非图片失败保护", func(t *testing.T) {
		opsEnv(t)
		auth, _ := newSiteEditorAuthFixture(t)
		env := opsReprintEnv(t, riskcheck.LevelPass)
		env.ft.forbidPublish = false
		mux := http.NewServeMux()
		registerPublishRoutes(mux, env.pipeline, auth)

		seedEditorJob := func(slug, title string) publishJob {
			t.Helper()
			cover := "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/" + slug + "-cover.png"
			bodyImg := "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/" + slug + "-body.png"
			htmlBody := `<p>` + title + `独立正文内容（` + slug + `）</p><figure class="image"><img src="` + bodyImg + `"></figure>`
			j, _, err := env.store.createSeeded("site:https://mp.weixin.qq.com/s/"+slug, "https://mp.weixin.qq.com/s/"+slug, func(cur *publishJob) {
				cur.Flow = publishFlowAutoReprint
				cur.FoodTalksSite = foodTalksSiteMain
				cur.Stage = publishStageAwaitingReview
				cur.Title = title
				cur.SourceName = "测试公众号"
				cur.CoverURL = cover
				cur.ContentHTML = htmlBody
				cur.ContentVersion = 1
				cur.ContentFrozenVersion = 1
				cur.ContentHash = publishRenderOutputHash(htmlBody)
				cur.RiskLevel = riskcheck.LevelPass
				cur.ReprintNews = &foodtalks.News{
					Title:       title,
					CoverImg:    cover,
					SourceName:  "测试公众号",
					SourceType:  1,
					CategoryIDs: []int64{53},
					Content:     htmlBody,
				}
			})
			if err != nil {
				t.Fatal(err)
			}
			return j
		}
		makePayload := func(j publishJob, ver string) siteEditorDraftPayload {
			return siteEditorDraftPayload{
				ReviewVersion: ver,
				Title:         j.Title,
				CoverURL:      j.CoverURL,
				SourceName:    j.SourceName,
				SourceType:    1,
				CategoryKey:   "53",
				ContentHTML:   j.ContentHTML,
				Confirmed:     true,
			}
		}

		// (a) 退回待审后：未登录 401、无权同事 403、过期 review_version 409，均不触发上传。
		jGuard := seedEditorJob("guard-1", "保护校验稿")
		pathGuard := "/api/foodtalks/reprints/" + strconv.FormatInt(jGuard.ID, 10) + "/publish"
		env.ft.uploadIntercept = func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: http.StatusServiceUnavailable, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("503")), Request: r}, nil
		}
		if rec := doSiteEditorReq(t, mux, http.MethodPost, pathGuard, "feishu:fbif:ou_pub_editor", makePayload(jGuard, publishReviewCardVersion(jGuard))); rec.Code != http.StatusBadGateway {
			t.Fatalf("应先因 503 退回待审: code=%d", rec.Code)
		}
		env.ft.uploadIntercept = nil
		uploadsBeforeGuards := env.ft.uploadCalls
		if rec := doSiteEditorReq(t, mux, http.MethodPost, pathGuard, "", makePayload(jGuard, publishReviewCardVersion(jGuard))); rec.Code != http.StatusUnauthorized {
			t.Fatalf("未登录应 401: got=%d", rec.Code)
		}
		if rec := doSiteEditorReq(t, mux, http.MethodPost, pathGuard, "feishu:fbif:ou_ordinary", makePayload(jGuard, publishReviewCardVersion(jGuard))); rec.Code != http.StatusForbidden {
			t.Fatalf("无发稿权限用户应 403: got=%d", rec.Code)
		}
		if rec := doSiteEditorReq(t, mux, http.MethodPost, pathGuard, "feishu:fbif:ou_pub_editor", makePayload(jGuard, "stale-version")); rec.Code != http.StatusConflict {
			t.Fatalf("过期 review_version 应 409: got=%d", rec.Code)
		}
		if env.ft.uploadCalls != uploadsBeforeGuards {
			t.Fatalf("被拦截的请求不应触发上传: before=%d after=%d", uploadsBeforeGuards, env.ft.uploadCalls)
		}

		// (b) 退回待审后若授权被撤回（禁转），再点确认必须拦截且 0 上传、0 建稿。
		origCheckReprint := env.pipeline.checkReprint
		env.pipeline.checkReprint = func(context.Context, reprintPolicyRequest) (reprintPermission, error) {
			return reprintPermission{Action: "prohibit", Reason: "原号已撤回转载授权"}, nil
		}
		createsBeforeRevoke, _ := env.ft.counts()
		recRevoked := doSiteEditorReq(t, mux, http.MethodPost, pathGuard, "feishu:fbif:ou_pub_editor", makePayload(jGuard, publishReviewCardVersion(jGuard)))
		if recRevoked.Code == http.StatusOK {
			t.Fatalf("撤授权后不应允许发布: body=%s", recRevoked.Body.String())
		}
		if createsAfterRevoke, _ := env.ft.counts(); createsAfterRevoke != createsBeforeRevoke || env.ft.uploadCalls != uploadsBeforeGuards {
			t.Fatalf("撤授权后严禁上传或建稿: creates=%d->%d uploads=%d->%d", createsBeforeRevoke, createsAfterRevoke, uploadsBeforeGuards, env.ft.uploadCalls)
		}
		env.pipeline.checkReprint = origCheckReprint

		// (c) 退回待审后并发两次确认：只能 1 次成功、1 次 409，绝不重复建稿。
		jConc := seedEditorJob("guard-conc", "并发双点确认稿")
		pathConc := "/api/foodtalks/reprints/" + strconv.FormatInt(jConc.ID, 10) + "/publish"
		inUpload := make(chan struct{}, 4)
		releaseUpload := make(chan struct{})
		env.ft.uploadIntercept = func(r *http.Request) (*http.Response, error) {
			select {
			case inUpload <- struct{}{}:
			default:
			}
			<-releaseUpload
			return nil, nil
		}
		createsBeforeConc, _ := env.ft.counts()
		concPayload := makePayload(jConc, publishReviewCardVersion(jConc))
		firstDone := make(chan *httptest.ResponseRecorder, 1)
		go func() {
			firstDone <- doSiteEditorReq(t, mux, http.MethodPost, pathConc, "feishu:fbif:ou_pub_editor", concPayload)
		}()
		select {
		case <-inUpload:
		case early := <-firstDone:
			close(releaseUpload)
			t.Fatalf("首个并发确认未进入图床上传便提前结束: code=%d body=%s", early.Code, early.Body.String())
		case <-time.After(5 * time.Second):
			close(releaseUpload)
			t.Fatal("等待首个并发确认进入图床上传超时")
		}
		recSecond := doSiteEditorReq(t, mux, http.MethodPost, pathConc, "feishu:fbif:ou_pub_editor", concPayload)
		close(releaseUpload)
		recFirst := <-firstDone
		env.ft.uploadIntercept = nil
		if recFirst.Code != http.StatusOK || recSecond.Code != http.StatusConflict {
			t.Fatalf("并发双点确认应一成一拒: first=%d (%s) second=%d (%s)", recFirst.Code, recFirst.Body.String(), recSecond.Code, recSecond.Body.String())
		}
		if createsAfterConc, _ := env.ft.counts(); createsAfterConc-createsBeforeConc != 1 {
			t.Fatalf("并发双点确认绝不可建两篇稿: delta=%d", createsAfterConc-createsBeforeConc)
		}

		// (d) 401 凭证失效：必须走原有凭证恢复（failed + WaitingFoodTalksCredential），不退回待审，二次确认返回 409。
		jAuth := seedEditorJob("guard-401", "凭证失效不退回")
		pathAuth := "/api/foodtalks/reprints/" + strconv.FormatInt(jAuth.ID, 10) + "/publish"
		env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
			if r.URL.Path == "/basic/aliyun/sign" {
				w.WriteHeader(http.StatusUnauthorized)
				return true
			}
			return false
		}
		recAuth1 := doSiteEditorReq(t, mux, http.MethodPost, pathAuth, "feishu:fbif:ou_pub_editor", makePayload(jAuth, publishReviewCardVersion(jAuth)))
		if recAuth1.Code == http.StatusOK {
			t.Fatalf("401 不应成功: %s", recAuth1.Body.String())
		}
		afterAuth := mustJob(t, env, jAuth.ID)
		if afterAuth.Stage != publishStageFailed || !afterAuth.WaitingFoodTalksCredential {
			t.Fatalf("401 应进入凭证恢复而非退回待审: stage=%s waiting=%v", afterAuth.Stage, afterAuth.WaitingFoodTalksCredential)
		}
		env.ft.intercept = nil
		if recAuth2 := doSiteEditorReq(t, mux, http.MethodPost, pathAuth, "feishu:fbif:ou_pub_editor", makePayload(jAuth, publishReviewCardVersion(jAuth))); recAuth2.Code != http.StatusConflict {
			t.Fatalf("处于凭证等待 failed 态时二次确认必须 409 拒绝: got=%d body=%s", recAuth2.Code, recAuth2.Body.String())
		}

		// (e) 非图片失败（建隐藏稿 502 进入对账）：严禁退回待审，二次确认返回 409。
		jRecon := seedEditorJob("guard-recon", "建稿不确定不退回")
		pathRecon := "/api/foodtalks/reprints/" + strconv.FormatInt(jRecon.ID, 10) + "/publish"
		env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
			if r.Method == http.MethodPost && r.URL.Path == "/news/admin/news" {
				w.WriteHeader(http.StatusBadGateway)
				return true
			}
			return false
		}
		recRecon1 := doSiteEditorReq(t, mux, http.MethodPost, pathRecon, "feishu:fbif:ou_pub_editor", makePayload(jRecon, publishReviewCardVersion(jRecon)))
		if recRecon1.Code != http.StatusConflict {
			t.Fatalf("建稿 502 对账应返回 409: got=%d body=%s", recRecon1.Code, recRecon1.Body.String())
		}
		afterRecon := mustJob(t, env, jRecon.ID)
		if afterRecon.Stage != publishStageReconciliationRequired {
			t.Fatalf("建稿 502 应停在 reconciliation_required: got=%s", afterRecon.Stage)
		}
		env.ft.intercept = nil
		if recRecon2 := doSiteEditorReq(t, mux, http.MethodPost, pathRecon, "feishu:fbif:ou_pub_editor", makePayload(jRecon, publishReviewCardVersion(jRecon))); recRecon2.Code != http.StatusConflict {
			t.Fatalf("对账态二次确认必须 409 拒绝: got=%d body=%s", recRecon2.Code, recRecon2.Body.String())
		}
	})

	t.Run("手动贴链接直发不受影响", func(t *testing.T) {
		opsEnv(t)
		auth, _ := newSiteEditorAuthFixture(t)
		env := opsReprintEnv(t, riskcheck.LevelPass)
		env.ft.forbidPublish = false
		mux := http.NewServeMux()
		registerPublishRoutes(mux, env.pipeline, auth)

		signBeforeManual := env.ft.signCalls
		uploadBeforeManual := env.ft.uploadCalls
		const manualCover = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/manual-only-cover.png"
		const manualBody = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/manual-only-body.png"
		env.ft.keepTestDraft = true
		env.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
			if r.Method == http.MethodGet && r.URL.Path == "/news/admin/news/7240" {
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprintf(w, `{"code":0,"msg":"success","data":{"id":7240,"title":"手动直发不触发转载图床转存","coverImg":%q,"publishStatus":1,"isBanned":0}}`, manualCover)
				return true
			}
			return false
		}
		manualRec := doSiteEditorReq(t, mux, http.MethodPost, "/api/foodtalks/manual/publish", "feishu:fbif:ou_pub_editor", siteEditorDraftPayload{
			Title:       "手动直发不触发转载图床转存",
			CoverURL:    manualCover,
			SourceType:  0,
			CategoryKey: "52,58",
			ContentHTML: `<p>手动正文</p><figure class="image"><img src="` + manualBody + `"></figure>`,
			Confirmed:   true,
		})
		if manualRec.Code != http.StatusOK {
			t.Fatalf("手动直发失败: status=%d body=%s", manualRec.Code, manualRec.Body.String())
		}
		if env.ft.signCalls != signBeforeManual || env.ft.uploadCalls != uploadBeforeManual {
			t.Fatalf("手动直发不应触发 FoodTalks 图床签名/上传: sign=%d->%d upload=%d->%d",
				signBeforeManual, env.ft.signCalls, uploadBeforeManual, env.ft.uploadCalls)
		}
		if env.ft.lastPut.CoverImg != manualCover || !strings.Contains(env.ft.lastPut.Content, manualBody) {
			t.Fatalf("手动直发不应改写原有图片地址: cover=%s content=%s", env.ft.lastPut.CoverImg, env.ft.lastPut.Content)
		}
	})
}

func TestNonReprintAndHistoricalOfflineRepublishDoNotTriggerFoodTalksUpload(t *testing.T) {
	t.Run("普通文章不触发转存", func(t *testing.T) {
		env, published := newPublishedTestJob(t)
		if published.Stage != publishStagePublished {
			t.Fatalf("普通文章发布失败: %s", published.Stage)
		}
		if env.ft.signCalls != 0 || env.ft.uploadCalls != 0 {
			t.Fatalf("普通文章不应调 FoodTalks 图床签名/上传: sign=%d upload=%d", env.ft.signCalls, env.ft.uploadCalls)
		}
	})

	t.Run("历史已下线转载重新发布不触发转存", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false
		const oldOSS = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/legacy.jpg"
		j, _, err := e.store.createSeeded("site:https://mp.weixin.qq.com/s/legacy-offline", "https://mp.weixin.qq.com/s/legacy-offline", func(cur *publishJob) {
			cur.Flow = publishFlowAutoReprint
			cur.FoodTalksSite = foodTalksSiteMain
			cur.FoodTalksNewsID = 8801
			cur.StagingTarget = foodTalksMain.name
			cur.Stage = publishStageRepublishing
			cur.Title = "历史下线转载"
			cur.SourceName = "测试公众号"
			cur.CoverURL = oldOSS
			cur.ContentHTML = `<p>历史正文</p><img src="` + oldOSS + `">`
			cur.ContentVersion = 1
			cur.ContentFrozenVersion = 1
			cur.ContentHash = publishRenderOutputHash(cur.ContentHTML)
			cur.RiskLevel = riskcheck.LevelPass
			cur.ReviewedBy = "ou_reviewer"
			cur.ReviewedByName = "张三"
			cur.ReviewedAt = "2026-12-20T00:00:00Z"
			cur.ReviewAction = publishReviewApprove
			cur.ReprintNews = &foodtalks.News{
				Title:      "历史下线转载",
				CoverImg:   oldOSS,
				SourceName: "测试公众号",
				SourceType: 1,
				Content:    `<p>历史正文</p><img src="` + oldOSS + `">`,
			}
			cur.ReprintSourceID = 99001
			cur.ApprovedRiskVersion = publishReviewCardVersion(*cur)
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := e.pipeline.stageRepublish(context.Background(), j); err != nil {
			t.Fatalf("历史下线转载重新发布失败: %v", err)
		}
		if e.ft.signCalls != 0 || e.ft.uploadCalls != 0 {
			t.Fatalf("历史下线再发布不应触发 FoodTalks 图床转存: sign=%d upload=%d", e.ft.signCalls, e.ft.uploadCalls)
		}
		if e.ft.lastPut.CoverImg != oldOSS {
			t.Fatalf("历史下线再发布应保持原图地址: %s", e.ft.lastPut.CoverImg)
		}
	})

	t.Run("所有图已在static与fb-prod图床时跳过签名", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false
		const (
			siteCDNImg = "https://static.foodtalks.cn/image/news/existing-asset.jpg"
			siteOSSImg = "https://fb-prod.oss-cn-shanghai.aliyuncs.com/image/news/existing-direct.png"
		)
		e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
			return successfulPublishRenderResult(`<p>正文</p><img src="`+siteOSSImg+`">`, testPublishResolvedRule()), nil
		}
		e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
			out := map[string]string{}
			for _, u := range urls {
				out[u] = u
			}
			return out, nil
		}
		e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
			return publishFetchedArticle{
				Title:        "已在图床跳过签名测试",
				SourceName:   "测试公众号",
				CoverURL:     siteCDNImg,
				CanonicalURL: articleURL,
				BlocksJSON:   `[{"k":"p","text":"正文"},{"k":"img","src":"` + siteOSSImg + `"}]`,
			}, nil
		}
		j := opsSubmitReprint(t, e)
		out := reprintClick(e.pipeline, j, "ou_reviewer", "approve")
		done := mustJob(t, e, j.ID)
		if out.toastType != "success" || done.Stage != publishStagePublished {
			t.Fatalf("发布失败: %s %s", done.Stage, done.Error)
		}
		if e.ft.signCalls != 0 || e.ft.uploadCalls != 0 {
			t.Fatalf("所有封面与正文图已在目标图床时不应调签名/上传: sign=%d upload=%d", e.ft.signCalls, e.ft.uploadCalls)
		}
		if e.ft.lastPut.CoverImg != siteCDNImg || !strings.Contains(e.ft.lastPut.Content, siteOSSImg) {
			t.Fatalf("已有目标图地址应原样保留: cover=%s content=%s", e.ft.lastPut.CoverImg, e.ft.lastPut.Content)
		}
	})
}

func TestFetchApprovedReprintImageSecurityPolicy(t *testing.T) {
	disallowed := []string{
		"http://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/a.jpg",
		"https://evil.example.com/secret?token=abc",
		"https://127.0.0.1/internal.png",
		"https://169.254.169.254/latest/meta-data/",
		"https://user:pass@fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/a.jpg",
		"https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com:8443/a.jpg",
		"file:///etc/passwd",
	}
	for _, raw := range disallowed {
		u, err := url.Parse(raw)
		if err == nil {
			err = reprintImageSourceURLPolicy(u)
		}
		if err == nil {
			t.Fatalf("必须拒绝非获准来源地址: %s", raw)
		}
		if strings.Contains(err.Error(), "evil.example.com") || strings.Contains(err.Error(), "127.0.0.1") || strings.Contains(err.Error(), "pass") || strings.Contains(err.Error(), "token=abc") {
			t.Fatalf("错误信息不应回显任意域名或敏感参数: %v", err)
		}
	}

	allowed := []string{
		"https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/demo.png",
		"https://fbif-feishu-base.oss-cn-shanghai.aliyuncs.com/asset/demo.jpg",
		"https://static.foodtalks.cn/image/news/demo.webp",
		"https://mmbiz.qpic.cn/mmbiz_jpg/demo/640",
	}
	for _, raw := range allowed {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		if err := reprintImageSourceURLPolicy(u); err != nil {
			t.Fatalf("应放行获准来源 %s，但报错: %v", raw, err)
		}
	}
}

func TestOpsReprintMediaShortLivedSignRefreshDownloadFirstAndPersistError(t *testing.T) {
	t.Run("并发4worker单飞共享30秒签名并在余量不足时按需续签", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false

		var clockMu sync.Mutex
		now := time.Date(2026, 12, 24, 6, 45, 0, 0, time.UTC)
		e.pipeline.now = func() time.Time {
			clockMu.Lock()
			defer clockMu.Unlock()
			return now
		}

		const base = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/ttl-"
		imgs := make([]string, 8)
		var bodyHTML strings.Builder
		for i := range imgs {
			imgs[i] = fmt.Sprintf("%s%d.png", base, i)
			bodyHTML.WriteString(`<figure class="image"><img src="` + imgs[i] + `"></figure>`)
		}
		e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
			return successfulPublishRenderResult(bodyHTML.String(), testPublishResolvedRule()), nil
		}
		e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
			out := map[string]string{}
			for _, u := range urls {
				out[u] = u
			}
			return out, nil
		}
		e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
			return publishFetchedArticle{
				Title:        "30秒签名续签测试",
				SourceName:   "测试公众号",
				CoverURL:     imgs[0],
				CanonicalURL: articleURL,
				BlocksJSON:   `[{"k":"img","src":"` + imgs[0] + `"}]`,
			}, nil
		}

		// 签名接口返回 30 秒 expire（10 位 Unix 秒字符串），每次续签给出新的 signature 编号
		var signSeq int32
		e.ft.intercept = func(w http.ResponseWriter, r *http.Request) bool {
			if r.URL.Path == foodtalks.AliyunSignPath {
				n := atomic.AddInt32(&signSeq, 1)
				clockMu.Lock()
				exp := now.Add(30 * time.Second).Unix()
				clockMu.Unlock()
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprintf(w, `{"code":0,"msg":"success","data":{"uploadHost":"%s","fileHost":"%s","signature":"sig-v%d","policy":"test-policy","accessKeyId":"test-ak","expire":"%d"}}`,
					foodtalks.DefaultUploadHost, foodtalks.DefaultFileHost, n, exp)
				return true
			}
			return false
		}

		// 前 4 张同时完成下载后同步推进，确认单飞只取 1 次签名；第 4 张上传完成后把可控时钟推进 25 秒（余量 5s < 8s），
		// 触发后半批按需续签 1 次，且全程不使用已过期签名。
		var firstWaveReady int32
		firstWaveGate := make(chan struct{})
		var uploadedCount int32
		var sigMu sync.Mutex
		usedSigs := map[string]int{}

		e.pipeline.reprintMediaFetch = func(_ context.Context, rawURL string) ([]byte, error) {
			if atomic.AddInt32(&firstWaveReady, 1) == 4 {
				close(firstWaveGate)
			}
			if rawURL == imgs[0] || rawURL == imgs[1] || rawURL == imgs[2] || rawURL == imgs[3] {
				<-firstWaveGate
			}
			return testPNGBytesForSeed(rawURL), nil
		}
		e.ft.uploadIntercept = func(r *http.Request) (*http.Response, error) {
			rawBody, _ := io.ReadAll(r.Body)
			sig := "unknown"
			if strings.Contains(string(rawBody), "sig-v2") {
				sig = "sig-v2"
			} else if strings.Contains(string(rawBody), "sig-v1") {
				sig = "sig-v1"
			}
			sigMu.Lock()
			usedSigs[sig]++
			sigMu.Unlock()
			if atomic.AddInt32(&uploadedCount, 1) == 4 {
				clockMu.Lock()
				now = now.Add(25 * time.Second)
				clockMu.Unlock()
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    r,
			}, nil
		}

		j := opsSubmitReprint(t, e)
		out := reprintClick(e.pipeline, j, "ou_reviewer", "approve")
		done := mustJob(t, e, j.ID)
		if out.toastType != "success" || done.Stage != publishStagePublished {
			t.Fatalf("续签发布失败: stage=%s err=%s", done.Stage, done.Error)
		}
		if got := atomic.LoadInt32(&signSeq); got != 2 {
			t.Fatalf("8 图分两波（推进 25 秒）应按需单飞取签 2 次，实际 %d 次", got)
		}
		if usedSigs["sig-v1"] == 0 || usedSigs["sig-v2"] == 0 {
			t.Fatalf("应使用前后两版签名，实际分布: %+v", usedSigs)
		}
	})

	t.Run("先下载后取签：全部下载失败时不浪费签名请求", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false
		e.pipeline.reprintMediaFetch = func(context.Context, string) ([]byte, error) {
			return nil, errors.New("模拟源图不可达")
		}
		j := opsSubmitReprint(t, e)
		reprintClick(e.pipeline, j, "ou_reviewer", "approve")
		failed := mustJob(t, e, j.ID)
		if failed.Stage != publishStageFailed || failed.FoodTalksNewsID != 0 {
			t.Fatalf("应失败且不建稿: stage=%s newsID=%d", failed.Stage, failed.FoodTalksNewsID)
		}
		if e.ft.signCalls != 0 {
			t.Fatalf("下载全部失败前不应提前调签名接口，实际调用 %d 次", e.ft.signCalls)
		}
	})

	t.Run("部分成功映射落盘失败时显式上报不吞错", func(t *testing.T) {
		opsEnv(t)
		e := opsReprintEnv(t, riskcheck.LevelPass)
		e.ft.forbidPublish = false
		const (
			img1 = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/p1.png"
			img2 = "https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/p2.png"
		)
		e.pipeline.render = func(context.Context, string, string, string, bool) (publishRenderResult, error) {
			return successfulPublishRenderResult(`<p>正文</p><img src="`+img1+`"><img src="`+img2+`">`, testPublishResolvedRule()), nil
		}
		e.pipeline.ossUpload = func(_ context.Context, urls []string) (map[string]string, error) {
			out := map[string]string{}
			for _, u := range urls {
				out[u] = u
			}
			return out, nil
		}
		e.pipeline.fetch = func(_ context.Context, articleURL string) (publishFetchedArticle, error) {
			return publishFetchedArticle{
				Title:        "落盘错误不吞测试",
				SourceName:   "测试公众号",
				CoverURL:     img1,
				CanonicalURL: articleURL,
				BlocksJSON:   `[{"k":"img","src":"` + img1 + `"},{"k":"img","src":"` + img2 + `"}]`,
			}, nil
		}
		j := opsSubmitReprint(t, e)
		j, err := e.store.Update(j.ID, func(cur *publishJob) {
			cur.Stage = publishStagePublicizing
			cur.ReviewedBy = "ou_reviewer"
			cur.ReviewedByName = "张三"
			cur.ReviewedAt = "2026-12-24T00:00:00Z"
			cur.ReviewAction = publishReviewApprove
			cur.ApprovedRiskVersion = publishReviewCardVersion(*cur)
		})
		if err != nil {
			t.Fatal(err)
		}
		ft, err := e.pipeline.siteAPI(j)
		if err != nil {
			t.Fatal(err)
		}
		news, err := e.pipeline.buildSiteNews(context.Background(), j, foodtalks.PublishStatusPublished)
		if err != nil {
			t.Fatal(err)
		}

		img1Done := make(chan struct{})
		e.pipeline.reprintMediaFetch = func(_ context.Context, rawURL string) ([]byte, error) {
			if rawURL == img2 {
				<-img1Done
				// 在第二张失败前把任务状态改走，触发 persistMedia 的 CAS 失败，验证错误被显式上报而非吞掉
				_, _ = e.store.Update(j.ID, func(cur *publishJob) { cur.ContentVersion++ })
				return nil, errors.New("第二张下载失败")
			}
			return testPNGBytesForSeed(rawURL), nil
		}
		e.ft.uploadIntercept = func(r *http.Request) (*http.Response, error) {
			select {
			case <-img1Done:
			default:
				close(img1Done)
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader("")),
				Request:    r,
			}, nil
		}

		_, runErr := e.pipeline.prepareReprintSiteMedia(context.Background(), ft, j, &news)
		if runErr == nil || !strings.Contains(runErr.Error(), "已传映射落盘失败") {
			t.Fatalf("部分失败后映射落盘出错必须显式回报，实际 err=%v", runErr)
		}
	})
}
