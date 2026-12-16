package main

// publish_site_body.go — 按任务存的原文块、用现在的规则重排 FoodTalks 正文。流水线排版、已公开稿切导流尾
// （repair-wechat-trailer）、更新到最新（source-resync）和手改周报四处都走 renderSiteBody：规则包、渲染参数、
// 发出去之前的两道检查（规则包对得上、不含公众号导流尾，红线 38）只写这一处。
//
// 各处不同、照旧由调用方定的：导流尾报错原文（管理接口和卡片原样显示）；补原文链接（ensureRepostOriginalURL，
// 可能调付费检索，手改周报只算不补）；图片转存（流水线逐批落库、挑封面；切导流尾传一次；更新到最新传两次）；
// 记哪个排版结果哈希（切导流尾记转存后的正文）。

import (
	"context"
	"fmt"
)

// renderSiteBody leakFormat 是发出去之前拦导流尾的报错，%s 填漏出的那段；手改周报只算不发，传 "" 不验。
func (p *publishPipeline) renderSiteBody(ctx context.Context, rulePackID string, job publishJob, leakFormat string) (publishRenderResult, error) {
	result, err := p.render(publishRenderContext(ctx, rulePackID, job), job.Title, publishRenderSourceURL(job), job.BlocksJSON, true)
	if err != nil || leakFormat == "" {
		return result, err
	}
	if err := validatePublishRenderResultForPack(result, rulePackID); err != nil {
		return result, err
	}
	if leak := publishHTMLWechatTrailerLeak(result.HTML); leak != "" {
		return result, fmt.Errorf(leakFormat, leak)
	}
	return result, nil
}

// recordSiteRender 记下这次排版用的规则与渲染器。
func recordSiteRender(j *publishJob, result publishRenderResult, outputHash string) {
	j.RulePresetID = result.ResolvedRule.PresetID
	j.RuleRevision = result.ResolvedRule.Revision
	j.RuleConfigHash = result.ResolvedRule.ConfigHash
	j.RendererBuildSHA = result.RendererBuildSHA
	j.RenderOutputHash = outputHash
	j.LayoutNotice = result.LayoutNotice
}
