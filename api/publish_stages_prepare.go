package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"regexp"
	"strings"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/plaintext"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func publishStageStopsWorker(stage string) bool {
	switch stage {
	case publishStageAwaitingReview, publishStageFailed,
		publishStageStagingCreating, publishStageReconciliationRequired,
		publishStagePublicizingUpdating, publishStagePublicizeReconciliationRequired,
		publishStageUnpublishingUpdating, publishStageUnpublishReconciliationRequired,
		publishStageRepublishingUpdating, publishStageRepublishReconciliationRequired:
		return true
	default:
		return false
	}
}

func isPublishUncertainError(err error) bool {
	return errors.Is(err, errStagingOutcomeUncertain) ||
		errors.Is(err, errPublicizeOutcomeUncertain) ||
		errors.Is(err, errUnpublishOutcomeUncertain) ||
		errors.Is(err, errRepublishOutcomeUncertain)
}

func (p *publishPipeline) runJob(jobID int64) {
	p.runJobContext(context.Background(), jobID)
}

func (p *publishPipeline) runJobContext(ctx context.Context, jobID int64) {
	var early reprintRiskWork
	defer early.stop()
	for {
		job, err := p.store.ByID(jobID)
		if err != nil {
			log.Printf("publish: load job %d failed: %v", jobID, err)
			return
		}
		if job.retiredOps() || job.terminal() || publishStageStopsWorker(job.Stage) {
			p.notifyGroupClosure(job)
			return
		}
		if job.Group != nil && reprintOpsLine.owns(job) {
			if job.Stage == publishStageEnriching && job.EarlyPolicyState == "" {
				if st, note := p.earlyReprintPolicyCheck(ctx, job); st != "" {
					if updated, uErr := p.store.Update(job.ID, func(cur *publishJob) {
						if cur.EarlyPolicyState == "" {
							cur.EarlyPolicyState, cur.EarlyPolicyNote = st, note
						}
					}); uErr == nil {
						job = updated
					}
				}
			}
			switch job.Stage {
			case publishStageEnriching, publishStageAssessing, publishStageStaging, publishStagePublicizing:
				p.pushGroupReprintProgress(ctx, job.ID)
			}
		}
		early.start(ctx, p, job)
		stageErr, pause := p.runJobStage(ctx, job, &early)
		if pause {
			return
		}
		if stageErr != nil {
			if errors.Is(stageErr, errPublishContentSuperseded) {
				continue
			}
			p.handleJobStageError(job, stageErr)
			if job.Group != nil && job.ReviewedAt == "" {
				if latest, readErr := p.store.ByID(jobID); readErr == nil {
					p.notifyGroupClosure(latest)
				}
			}
			return
		}
	}
}

func (p *publishPipeline) runJobStage(ctx context.Context, job publishJob, early *reprintRiskWork) (error, bool) {
	switch job.Stage {
	case publishStageCreated:
		_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
			return current.Stage == publishStageCreated && current.ContentVersion == job.ContentVersion
		}, func(current *publishJob) {
			current.Stage = publishStageFetching
			current.FailedStage = ""
			current.Error = ""
		})
		if err == nil && !swapped {
			return errPublishContentSuperseded, false
		}
		return err, false
	case publishStageFetching:
		return p.stageFetch(ctx, job), false
	case publishStageRendering:
		return p.stageRender(ctx, job), false
	case publishStageMirroring:
		return p.stageMirror(ctx, job), false
	case publishStageEnriching:
		return p.stageEnrich(ctx, job), false
	case publishStageAssessing, publishStageAssessingReview:
		if early.matches(job) {
			return p.recordRiskAssessment(job, <-early.result), false
		}
		early.stop()
		return p.stageAssessRisk(ctx, job), false
	case publishStageStaging:
		return p.stageStage(ctx, job), false
	case publishStagePublicizing:
		if job.CheckRetryAt != "" {
			return nil, true // 自动审批的外层推进器不能跳过等待时间
		}
		return p.stagePublicize(ctx, job), false
	case publishStageUnpublishing:
		return p.stageUnpublish(ctx, job), false
	case publishStageRepublishing:
		return p.stageRepublish(ctx, job), false
	default:
		return fmt.Errorf("未知任务阶段 %q", job.Stage), false
	}
}

func (p *publishPipeline) handleJobStageError(job publishJob, stageErr error) {
	if errors.Is(stageErr, errPublishDuplicateSuperseded) ||
		errors.Is(stageErr, errPublishAwaitingCredential) ||
		errors.Is(stageErr, errReprintRefused) ||
		errors.Is(stageErr, errReprintMediaRollback) {
		return // 已退让、安全退回待审或已撤回外调意图、落盘等凭证
	}
	if isPublishUncertainError(stageErr) {
		// 已经进入持久 intent 窗口；Create 盲重放会建重文，
		// publicize 盲重放则会掩盖不可逆动作的真实结果。
		log.Printf("publish: job %d stage %s outcome uncertain: %v", job.ID, job.Stage, stageErr)
		return
	}
	log.Printf("publish: job %d stage %s failed: %v", job.ID, job.Stage, stageErr)
	switch job.Stage {
	case publishStagePublicizing:
		if p.schedulePublishCheck(job, stageErr) {
			return
		}
		// 另一 worker 已认领 PUT intent 时由它负责最终结果，不得覆写其 updating/reconciliation 状态。
		p.recordLifecycleStageFailure(job, stageErr, publishNotificationPublicizeFailed, job.publicizeAttempt().matches)
		return
	case publishStageUnpublishing, publishStageRepublishing:
		kind := publishNotificationUnpublishFailed
		if job.Stage == publishStageRepublishing {
			kind = publishNotificationRepublishFailed
		}
		p.recordLifecycleStageFailure(job, stageErr, kind, func(current publishJob) bool {
			return current.Stage == job.Stage &&
				current.UnpublishIntentKey == "" && current.RepublishIntentKey == ""
		})
		return
	}
	failMsg := stageErr.Error()
	if publishStageRetryLabel(job.Stage, stageErr) != "" {
		if p.scheduleStageRetry(job, stageErr) {
			return
		}
		if job.StageRetries >= len(publishStageRetryDelays) {
			failMsg = fmt.Sprintf("已自动重试 %d 次仍没成功：%s", len(publishStageRetryDelays), failMsg)
		}
	}
	var err error
	if foodTalksRejectedBeforeWrite(stageErr) {
		_, err = p.markWaitingCredential(job.ID, job.Stage, stageErr)
	} else {
		_, err = p.store.setFailed(job.ID, job.Stage, failMsg)
	}
	if err != nil {
		log.Printf("publish: record job %d failure failed: %v", job.ID, err)
	}
}

func (p *publishPipeline) recordLifecycleStageFailure(
	job publishJob,
	stageErr error,
	notifyKind string,
	guard func(publishJob) bool,
) {
	failed, swapped, persistErr := p.store.UpdateIf(job.ID, guard, func(j *publishJob) {
		j.Stage = publishStageFailed
		j.FailedStage = job.Stage
		j.Error = stageErr.Error()
		var refused *foodtalks.APIError
		if reprintOpsLine.owns(*j) && errors.As(stageErr, &refused) {
			j.Error = reprintRefusalMessage(refused)
		}
		if foodTalksRejectedBeforeWrite(stageErr) {
			j.Error = publishAwaitingCredentialMessage(stageErr)
			j.WaitingFoodTalksCredential = true
		}
		enqueuePublishNotification(j, notifyKind)
	})
	if persistErr != nil {
		log.Printf("publish: record job %d %s failure failed: %v", job.ID, job.Stage, persistErr)
		return
	}
	if !swapped {
		return
	}
	p.schedulePublishNotification(failed.ID)
}

// stageFetch 抓公众号文章 → 标题 + 公众号名 + 结构化作者署名 + Block[] 落库。
// blocks 必须先落库再推进：公众号临时链接（含 chksm）会过期，后续阶段失败重试不再回源。
func (p *publishPipeline) stageFetch(ctx context.Context, job publishJob) error {
	rulePackID, err := publishRulePackIDForJob(job)
	if err != nil {
		return err
	}
	fetched, err := p.fetch(withPublishRulePackID(ctx, rulePackID), job.SourceURL)
	if err != nil {
		return err
	}
	title, canonicalURL, originalSourceURL := fetched.Title, fetched.CanonicalURL, fetched.OriginalSourceURL
	if strings.TrimSpace(title) == "" {
		title = job.Title // 抓取无标题时保留任务上已有标题（人工补填路径）
	}
	if strings.TrimSpace(canonicalURL) != "" {
		canonicalKey, keyErr := normalizeSiteSourceKey(canonicalURL)
		if keyErr == nil {
			_, conflictingID, claimErr := p.store.claimSourceAlias(job.ID, canonicalKey)
			if claimErr != nil {
				return fmt.Errorf("持久化文章规范身份失败: %w", claimErr)
			}
			if conflictingID > 0 {
				_, swapped, markErr := p.store.UpdateIf(job.ID, func(current publishJob) bool {
					return current.Stage == publishStageFetching && current.FoodTalksNewsID == 0
				}, func(current *publishJob) {
					current.Stage = publishStageSupersededDuplicate
					current.SupersededByJobID = conflictingID
					current.Error = fmt.Sprintf("同一篇公众号文章已由发布任务 #%d 处理", conflictingID)
					current.FailedStage = ""
				})
				if markErr != nil {
					return fmt.Errorf("标记重复任务失败: %w", markErr)
				}
				if !swapped {
					return errPublishContentSuperseded
				}
				return fmt.Errorf("%w: winner job #%d", errPublishDuplicateSuperseded, conflictingID)
			}
		}
	}
	if strings.TrimSpace(title) == "" {
		return errors.New("未能从文章解析出标题：请确认链接是公众号文章页，或稍后重试")
	}
	seed := newPublishContentSeed(publishContentWebFetch, title, fetched.SourceName, fetched.Byline, fetched.BlocksJSON,
		plaintext.FirstNonEmpty(job.CoverURL, fetched.CoverURL))
	_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageFetching && current.ContentVersion == job.ContentVersion
	}, func(current *publishJob) {
		applyPublishContentSeed(current, seed)
		current.OriginalSourceURL = preferOriginalSourceURL(originalSourceURL, current.OriginalSourceURL)
		applyWechatSourceMeta(current, fetched)
	})
	if err == nil && !swapped {
		return errPublishContentSuperseded
	}
	return err
}

// applyWechatSourceMeta 记下本次成功抓取到的公众号原封面与摘要（空也如实记录，抓取
// 失败的调用方不会走到这里）；enriching 据此让网站封面/摘要与公众号保持一致，AI 只在
// 缺值时兜底。空值必须覆盖：否则旧的错误摘要（#5 图片消息全文）会一直残留。
func applyWechatSourceMeta(job *publishJob, fetched publishFetchedArticle) {
	if name := strings.TrimSpace(fetched.SourceName); name != "" {
		job.SourceName = name
	}
	job.SourceCoverURL = strings.TrimSpace(fetched.CoverURL)
	job.SourceDigest = strings.TrimSpace(fetched.Digest)
	job.SourceDeclaredOriginal = fetched.DeclaredOriginal
	job.SourceRepostedFrom = strings.TrimSpace(fetched.RepostedFrom)
}

var publishRuleConfigHashPattern = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

func validatePublishRenderResultForPack(result publishRenderResult, rulePackID string) error {
	if strings.TrimSpace(result.HTML) == "" {
		return errors.New("渲染服务返回空 HTML")
	}
	meta, ok := accountMetaByID(rulePackID)
	if !ok {
		return fmt.Errorf("未知网站规则包 %q", rulePackID)
	}
	resolved := result.ResolvedRule
	if resolved.AccountID != meta.ID || strings.TrimSpace(resolved.PresetID) == "" ||
		resolved.Revision < 1 || !publishRuleConfigHashPattern.MatchString(resolved.ConfigHash) || resolved.Source != "server" {
		return fmt.Errorf("渲染服务没有返回规则包 %q 本次请求实际使用的最新激活规则", rulePackID)
	}
	if strings.TrimSpace(result.RendererBuildSHA) == "" {
		return errors.New("渲染服务未返回 renderer build SHA")
	}
	wantOutputHash := publishRenderOutputHash(result.HTML)
	if result.OutputHash != wantOutputHash {
		return fmt.Errorf("渲染输出指纹不匹配：want %s, got %s", wantOutputHash, result.OutputHash)
	}
	return nil
}

// publishRenderSourceURL 渲染用的「原文链接」（转载声明《标题》超链接）。
// 转载稿优先用公众号「阅读原文」；自家号转发且阅读原文为空时不回退提交链接
// （那是自家转载页，不是出处原文——2026-08-18 猪油渣稿）。外号原文或自家原创
// 仍用提交链接。
func publishRenderSourceURL(job publishJob) string {
	original, _, _ := publishArticleProvenance(job)
	if !original {
		if u := strings.TrimSpace(job.OriginalSourceURL); isHTTPURL(u) {
			return u
		}
		name := strings.TrimSpace(job.SourceName)
		if name != "" && !siteOwnAccounts()[name] {
			return job.SourceURL
		}
		return ""
	}
	return job.SourceURL
}

// stageRender blocks → 选定网站规则包内联 HTML（与网站人工排版同源）。
// 每次调用 renderer 都读取最新激活规则；失败重试同样追随重试时的最新规则。
func (p *publishPipeline) stageRender(ctx context.Context, job publishJob) error {
	if strings.TrimSpace(job.BlocksJSON) == "" {
		return errors.New("任务缺少已抓取的内容块（blocks），无法排版；请重试从抓取阶段续跑")
	}
	rulePackID, err := publishRulePackIDForJob(job)
	if err != nil {
		return err
	}
	// 网站排版一律按转载切尾，与编辑器 URL 导入一致。publishArticleProvenance 只决定
	// CMS 来源类型（原创/转载）和提示文案，不得再关掉切尾。
	p.ensureRepostOriginalURL(ctx, &job)
	result, err := p.renderSiteBody(ctx, rulePackID, job, "排版结果仍含公众号导流尾（%s），禁止发布到网站")
	if err != nil {
		return err
	}
	_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageRendering && current.ContentVersion == job.ContentVersion
	}, func(j *publishJob) {
		j.ContentHTML = result.HTML
		if reprintOpsLine.owns(*j) {
			// 转载稿的作者取自同一次排版识别的署名，公众号页面的 byline 可能是一句宣传语。
			j.Author = strings.TrimSpace(result.OriginalAuthor)
		}
		recordSiteRender(j, result, result.OutputHash)
		j.RuleSnapshotJSON = ""
		j.Stage = publishStageMirroring
		j.StageRetries = 0
		j.FailedStage = ""
		j.Error = ""
	})
	if err == nil && !swapped {
		return errPublishContentSuperseded
	}
	return err
}

// stageMirror 图片整批转存 OSS + 重写 src：一次整批 + 缺失单次重试，任一图仍失败即
// fail loud 列出 URL——mmbiz 图有防盗链，外链裸奔进站等于发布后丢图，不允许半成品继续
// 推进。封面同通道：抓取阶段已带公众号原封面；没有时用原文自带的第一张图兜底
// （网站页脚名片/二维码来自规则素材，绝不当封面），再无则显式失败给出路。
func (p *publishPipeline) stageMirror(ctx context.Context, job publishJob) error {
	imageMap := map[string]string{}
	if strings.TrimSpace(job.ImageMap) != "" {
		if err := json.Unmarshal([]byte(job.ImageMap), &imageMap); err != nil {
			imageMap = map[string]string{}
		}
	}
	srcs := extractImgSrcs(job.ContentHTML)
	cover := strings.TrimSpace(job.CoverURL)
	article := publishArticleImageSet(job)
	if cover == "" || strings.HasPrefix(cover, "data:") || publishCoverIsTemplateImage(cover, srcs, article) {
		cover = ""
		for _, src := range srcs {
			if !strings.HasPrefix(src, "data:") && article.has(src) {
				cover = src
				break
			}
		}
	}
	if cover == "" {
		return errors.New("文章无可用封面图：原文没有封面和配图（页脚名片/二维码不能当封面），请补充封面后重试")
	}

	// 待转存集合 = 正文外链图 + 封面；跳过 data: 内联图与已有锚点的（重试不重传）。
	pending := pendingImageSources(append(append([]string{}, srcs...), cover), func(src string) bool {
		_, done := imageMap[src]
		return done
	})

	// 一次整批（上游服务器内网并发）；响应缺失的 URL 重试一批一次；仍缺 → 显式失败。
	pending, err := imageMirror{
		upload: p.ossUpload, attempts: 2,
		failed: func(err error) error { return publishMirrorTransient("图片批量转存失败: %w", err) },
		// 成功的先落库（幂等锚点：即使后续失败，重试也不重传这批）。
		saved: func(imageMap map[string]string) error {
			mapJSON, _ := json.Marshal(imageMap)
			_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
				return current.Stage == publishStageMirroring && current.ContentVersion == job.ContentVersion
			}, func(j *publishJob) { j.ImageMap = string(mapJSON) })
			if err != nil {
				return err
			}
			if !swapped {
				return errPublishContentSuperseded
			}
			return nil
		},
	}.run(ctx, pending, imageMap)
	if err != nil {
		return err
	}
	if len(pending) > 0 {
		return publishMirrorTransient("以下图片重试后仍转存失败，不允许外链图裸奔进站：%s", strings.Join(pending, "、"))
	}

	finalHTML := rewriteImgSrcs(job.ContentHTML, imageMap)
	ossCover := imageMap[cover]
	if ossCover == "" {
		return publishMirrorTransient("封面图转存结果缺失（%s）", cover)
	}
	_, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageMirroring && current.ContentVersion == job.ContentVersion
	}, func(j *publishJob) {
		j.ContentHTML = finalHTML
		j.CoverURL = ossCover
		j.StageRetries = 0
		j.Stage = publishStageEnriching
		j.FailedStage = ""
		j.Error = ""
	})
	if err == nil && !swapped {
		return errPublishContentSuperseded
	}
	return err
}

// stageEnrich AI 预填发布参数（M5）：产元数据（summary/tags/author/ai_notes +
// 可能覆盖 cover_url），并按标签把公司库链接写入 ContentHTML，预览与草稿一致。
// AI 未装配 / 调用失败 / 解析失败 →
// fallbackEnrichment 规则兜底 + WARN，阶段照常推进——AI 是加速器不是闸门，
// 本函数只会因存储写失败而让任务落 failed。
func (p *publishPipeline) stageEnrich(ctx context.Context, job publishJob) error {
	var result publishEnrichment
	var err error
	if p.enrich == nil {
		err = errors.New("AI 预填未装配")
	} else {
		result, err = p.enrich(ctx, job)
	}
	if err != nil {
		log.Printf("publish: WARN job %d AI 预填失败，走规则兜底: %v", job.ID, err)
		result = fallbackEnrichment(job, err)
	}
	tagged := job
	tagged.Tags = result.Tags
	if reprintOpsLine.owns(job) {
		tagged.CompanyOptions = p.findCompanyOptionsWithFallback(ctx, tagged, result.CompanySubjects, result.CompanyMentions, result.Fallback)
	}
	linkedHTML, _ := p.applySiteCompanyLinks(ctx, tagged)
	_, swapped, uerr := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageEnriching && current.ContentVersion == job.ContentVersion
	}, func(j *publishJob) {
		// 与公众号保持一致（2026-10-07 用户裁定）：有公众号原封面就不让 AI 改选；
		// 有公众号摘要就直接用，AI 摘要只在原文没填摘要时兜底。
		if result.CoverURL != "" && strings.TrimSpace(j.SourceCoverURL) == "" {
			j.CoverURL = result.CoverURL
		}
		j.Summary = result.Summary
		if digest := strings.TrimSpace(j.SourceDigest); digest != "" {
			j.Summary = digest
		}
		j.Tags = result.Tags
		j.CompanyOptions = tagged.CompanyOptions
		if strings.TrimSpace(linkedHTML) != "" {
			j.ContentHTML = linkedHTML
		}
		if !reprintOpsLine.owns(*j) && strings.TrimSpace(j.Author) == "" {
			// 普通文章的结构化署名（fetching 从页面 meta/var author 直取）优先；AI 从正文
			// 识别只做兜底——发布者自己填的字段永远比模型猜的准（M7 用户裁定）。
			j.Author = result.Author
		}
		j.AISource = result.SourceName
		j.flow().onEnriched(j, result.SourceChecked)
		j.AINotes = result.Notes
		j.Stage = publishStageAssessing
		j.FailedStage = ""
		j.Error = ""
	})
	if uerr == nil && !swapped {
		return errPublishContentSuperseded
	}
	return uerr
}

// aiAssessPublishRisk 风险检查走 MiMo Pro（ai_models.go）：不看图，但它是公开前的
// 高价值把关（2026-10-07 用户裁定 Pro 承担高价值任务）。返回的 Raw 仅在解析失败时供
// fallback 留痕，成功结果不保存整段模型响应。
func aiAssessPublishRisk(ctx context.Context, job publishJob) (riskcheck.Assessment, error) {
	return aiAssessRiskForTier(ctx, job.flow().modelTier(aiTierRisk), job.Title, riskcheck.BodyText(job.ContentHTML), fmt.Sprintf("job %d", job.ID))
}

// checkRisk 文章线查一篇的风险，查不成怎么办同快讯、投稿（riskcheck.OrFallback）。
func (p *publishPipeline) checkRisk(ctx context.Context, job publishJob) riskcheck.Assessment {
	if p.assessRisk == nil {
		return riskcheck.Fallback("", errors.New("风险审核未装配"))
	}
	return riskcheck.OrFallback(p.assessRisk(ctx, job))
}

// stageAssessRisk 产出发布风险提示并持久化。模型/解析失败统一 fallback warning，
// 任务继续到 staging；正文只读，写库时只触碰 Risk* 与 stage 字段。
func (p *publishPipeline) stageAssessRisk(ctx context.Context, job publishJob) error {
	return p.recordRiskAssessment(job, p.checkRisk(ctx, job))
}

func (p *publishPipeline) recordRiskAssessment(job publishJob, result riskcheck.Assessment) error {
	nextStage := publishStageStaging
	if job.Stage == publishStageAssessingReview {
		nextStage = publishStageAwaitingReview
	}
	proofread := false
	updated, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == job.Stage && current.ContentVersion == job.ContentVersion
	}, func(j *publishJob) {
		j.RiskLevel = result.Level
		j.RiskItems = append([]riskcheck.Item(nil), result.Items...)
		j.RiskHeadline = result.Headline
		j.RiskNotes = result.Notes
		j.RiskRaw = result.Raw
		proofread = notePublishProofread(j)
		j.Stage = nextStage
		j.FailedStage = ""
		j.Error = ""
		if nextStage == publishStageAwaitingReview {
			p.enqueueReviewNotification(j)
		}
	})
	if err == nil && !swapped {
		return errPublishContentSuperseded
	}
	if err == nil && proofread {
		// 审核卡还没发时先挂着，卡片发出后（dispatchPublishNotification）再复核、再提醒。
		p.scheduleProofreadReminder(updated.ID)
	}
	if err == nil && nextStage == publishStageAwaitingReview {
		// 历史卡没有 risk 字段，也没有可更新的 message_id；补检后发一张新卡取代旧卡。
		// 不再走 stageStage/PUT，避免已待审草稿因外部更新失败丢审核态。
		p.schedulePublishNotification(updated.ID)
	}
	return err
}

// stageStage 草稿进站：已有 news id 走幂等 PUT；无 id 时必须先持久化
// staging_creating intent 再 POST。FoodTalks 没有服务端幂等键，因此 POST 返回错误、
// 或成功后本地 id 落盘失败，都属于结果不确定态，只能人工核对，绝不自动 POST 第二次。
func (p *publishPipeline) stageStage(ctx context.Context, job publishJob) error {
	ft, err := p.siteAPI(job)
	if err != nil {
		return err
	}
	if err := p.closeRecentSiteDuplicate(ctx, job); err != nil {
		return err
	}
	frozen, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
		return current.Stage == publishStageStaging && current.ContentVersion == job.ContentVersion
	}, func(current *publishJob) {
		freezePublishContent(current, p.now())
	})
	if err != nil {
		return err
	}
	if !swapped {
		return errPublishContentSuperseded
	}
	job = frozen
	news, err := p.buildSiteNews(ctx, job, foodtalks.PublishStatusDraft)
	if err != nil {
		return err
	}
	evidence, reject := job.flow().stageEvidence(ctx, p, job, ft)
	if reject {
		_, swapped, err := p.store.UpdateIf(job.ID, func(cur publishJob) bool {
			return cur.Stage == publishStageStaging && cur.ContentVersion == job.ContentVersion && cur.ContentFrozenVersion == job.ContentVersion && cur.FoodTalksNewsID == 0 && cur.RiskLevel == job.RiskLevel
		}, func(cur *publishJob) {
			cur.flow().gradeAtEntry(cur, evidence, pipelineNow(p))
			cur.Stage = publishStageRejected
			if cur.CrossDuplicate != nil {
				cur.Stage = publishStageSupersededDuplicate
			}
		})
		if err != nil {
			return err
		}
		if !swapped {
			return errPublishContentSuperseded
		}
		return nil
	}
	if reprintOpsLine.owns(job) {
		// 发卡前只保存本地快照。此后预览和首次进站均不再解析链接或重排。
		return p.stageReprint(ctx, job, news, evidence)
	}
	newsID := job.FoodTalksNewsID
	if newsID > 0 {
		// 幂等锚点已回填：全量覆盖更新既有草稿，绝不重复 CreateNews
		//（网站无删除接口，重复创建即垃圾数据）。
		if guardErr := publishStagingTargetMismatch(job); guardErr != nil {
			return guardErr
		}
		// 红线 26：CMS 手工稿为准。锚点文章已在网站公开时，禁止再 PUT 草稿/正文。
		if _, published, err := p.findOwnPublishedCMSNews(ctx, job); err != nil {
			return fmt.Errorf("核对网站是否已发布失败，未覆盖正文: %w", err)
		} else if published {
			if _, ackErr := p.ackManualCMSPublication(ctx, job.ID); ackErr != nil {
				return ackErr
			}
			return nil
		}
		news.ID = newsID
		if err := ft.UpdateNews(ctx, news); err != nil {
			if foodTalksAlreadyPublishedDraftError(err) {
				if _, ackErr := p.ackManualCMSPublication(ctx, job.ID); ackErr != nil {
					return ackErr
				}
				return nil
			}
			return err
		}
		stagedTarget := foodTalksSiteTarget(job.FoodTalksSite)
		updated, swapped, err := p.store.UpdateIf(job.ID, func(current publishJob) bool {
			return current.Stage == publishStageStaging && current.ContentVersion == job.ContentVersion &&
				current.ContentFrozenVersion == job.ContentVersion
		}, func(j *publishJob) {
			j.flow().gradeAtEntry(j, evidence, pipelineNow(p))
			j.Stage = publishStageAwaitingReview
			j.StagingTarget = stagedTarget
			j.DraftContentHash = publishRenderOutputHash(news.Content)
			j.FailedStage = ""
			j.Error = ""
			p.enqueueReviewNotification(j)
		})
		if err != nil {
			return err
		}
		if !swapped {
			return errPublishContentSuperseded
		}
		updated.flow().firstReviewCard(p, updated)
		return nil
	}

	updated, err := p.createHiddenNews(ctx, ft, job, news, evidence)
	if err != nil {
		return err
	}
	updated.flow().firstReviewCard(p, updated)
	return nil
}

// 两条线共用建稿的意图和结果判定。转载已有人批准，拿到编号后直接进入公开步骤。
