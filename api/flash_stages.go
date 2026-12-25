package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"strconv"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

func flashGiveUpFrom(job flashJob, now time.Time) time.Time {
	started := now
	if t, err := time.Parse(time.RFC3339, job.CreatedAt); err == nil {
		started = t
	}
	if job.PublishIntentAt != "" {
		if t, err := time.Parse(time.RFC3339, job.PublishIntentAt); err == nil {
			started = t
		}
	}
	for _, stamp := range []string{job.UnpublishIntentAt, job.RetryStartedAt} {
		if t, err := time.Parse(time.RFC3339, stamp); err == nil && t.After(started) {
			started = t
		}
	}
	return started
}

const flashSourceErrorPrefix = "取原文："

// stepWrite 取原文 → 判该不该写 → 照规范写。
func (p *flashPipeline) stepWrite(job flashJob) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()
	if job.Stage == flashStageQueued {
		if _, err := p.store.Update(job.ID, func(j *flashJob) { j.Stage = flashStageWriting }); err != nil {
			return err
		}
	}
	src, err := p.source(ctx, job.ArticleID)
	if err != nil {
		return fmt.Errorf(flashSourceErrorPrefix+"%w", err)
	}
	if job.Group != nil && !job.sameGroupSource(src) {
		return p.skip(job.ID, flashSourceDoc{}, "", "资讯编号、原文链接或正文核对失败，没有写稿。", "")
	}
	eventID := ""
	if src.Event != nil {
		eventID = src.Event.ID
	}
	if reason := flashSkipReason(src); reason != "" {
		return p.skip(job.ID, src, eventID, reason, "")
	}
	if dup, ok := p.sameEventJob(job, eventID); ok {
		return p.skip(job.ID, src, eventID, "同一件事已经有快讯任务 #"+strconv.FormatInt(dup, 10), "")
	}
	var earliest *flashSourceDoc
	if r, ok := src.earliestOtherReport(); ok {
		if doc, err := p.source(ctx, r.ArticleID); err == nil {
			earliest = &doc
		} else {
			log.Printf("flash: #%d 取更早的那篇（%s）没成，只照这篇写：%v", job.ID, r.SourceName, err)
		}
	}
	spec, err := p.spec(ctx)
	if err != nil {
		return err
	}
	recent := p.siteRecent(ctx, job)
	usage := &aiUsage{}
	result, err := p.writer.write(withAIUsage(ctx, usage), spec, src, earliest, recent)
	spent := usage.Snapshot()
	if err != nil {
		p.addUsage(job.ID, spent)
		return err
	}
	if result.Skip != "" || result.DuplicateOf != "" {
		reason := result.Skip
		if result.DuplicateOf != "" {
			reason = "FoodTalks 已经发过同一件事"
		}
		p.addUsage(job.ID, spent)
		return p.skip(job.ID, src, eventID, reason, result.DuplicateOf)
	}
	if src.hasFlag("verify") || src.hasFlag("controversy") {
		if len(result.Draft.Hints) == 0 {
			result.Draft.Hints = []string{"资讯订阅判这篇的说法有待核实或有争议，发布前请对一下原文"}
		}
	}
	_, err = p.store.Update(job.ID, func(j *flashJob) {
		j.Source = &src
		j.Earliest = earliest
		j.EventID = eventID
		j.SpecRevision = spec.Revision
		j.SpecNote = spec.Stale
		j.Version = 1
		j.Draft = &result.Draft
		j.Checks = &flashChecks{Version: 1, Unsupported: result.Unsupported, Avoid: result.Avoid}
		j.Usage = addTokenUsage(j.Usage, spent)
		j.Stage = flashStageChecking
		j.clearFailure()
	})
	return err
}

// flashSkipReason 资讯订阅已经判了不该写的。
func flashSkipReason(src flashSourceDoc) string {
	if src.Judgment != nil && strings.TrimSpace(src.Judgment.HardFilter) != "" {
		return "资讯订阅判定不写：" + src.Judgment.HardFilter
	}
	if src.hasFlag("sponsored") {
		return "资讯订阅判定是推广稿，不写"
	}
	return ""
}

func (p *flashPipeline) skip(id int64, src flashSourceDoc, eventID, reason, duplicateOf string) error {
	job, err := p.store.Update(id, func(j *flashJob) {
		j.Source = &src
		j.EventID = eventID
		j.Stage = flashStageSkipped
		j.machineReview = machineReview{reviewBlock, reason}
		j.SkipReason = reason
		j.DuplicateOf = duplicateOf
		j.clearFailure()
	})
	if err == nil {
		log.Printf("flash: #%d 不写：%s %s", job.ID, reason, duplicateOf)
	}
	return err
}

// sameEventJob 同一件事（资讯订阅的事件编号）已有一条没被驳回、没失败的快讯任务。
func (p *flashPipeline) sameEventJob(job flashJob, eventID string) (int64, bool) {
	if eventID == "" {
		return 0, false
	}
	jobs, err := p.store.List()
	if err != nil {
		return 0, false
	}
	for _, j := range jobs {
		if j.target() != job.target() || j.ID == job.ID || j.EventID != eventID {
			continue
		}
		switch j.Stage {
		case flashStageRejected, flashStageFailed, flashStageSkipped, flashStageOffline:
			continue
		}
		if j.ID < job.ID {
			return j.ID, true
		}
	}
	return 0, false
}

// siteRecent 网站最近的快讯和资讯标题，给模型判同一件事。读不到就不给（发布前还会按标题查一次）。
func (p *flashPipeline) siteRecent(ctx context.Context, job flashJob) []string {
	if p.site == nil {
		return nil
	}
	site, err := p.site(job.siteKey())
	if err != nil {
		return nil
	}
	list, err := p.catalog.opsRows(ctx, site, p.now(), false)
	if err != nil {
		log.Printf("flash: 读网站最近标题没成：%v", err)
		return nil
	}
	var out []string
	for _, flash := range []bool{true, false} {
		label := "资讯 "
		if flash {
			label = "快讯 "
		}
		count := 0
		for _, r := range list.rows {
			if r.Flash != flash {
				continue
			}
			out = append(out, label+flashDay(r.publishedAt)+" "+r.title)
			count++
			if count >= flashSiteRecent {
				break
			}
		}
	}
	return out
}

func flashDay(raw string) string {
	if len(raw) >= 10 {
		return raw[:10]
	}
	return raw
}

func addTokenUsage(a, b aiTokenUsage) aiTokenUsage {
	return aiTokenUsage{Calls: a.Calls + b.Calls, InputTokens: a.InputTokens + b.InputTokens,
		CachedInputTokens: a.CachedInputTokens + b.CachedInputTokens, OutputTokens: a.OutputTokens + b.OutputTokens,
		ReasoningTokens: a.ReasoningTokens + b.ReasoningTokens}
}

func (p *flashPipeline) addUsage(id int64, spent aiTokenUsage) {
	if spent.Calls == 0 {
		return
	}
	_, _ = p.store.Update(id, func(j *flashJob) { j.Usage = addTokenUsage(j.Usage, spent) })
}

// stepCheck 对当前这一版查：人改过的重新对原文、查不推荐说法；每一版都查风险（发布线同一套）。
func (p *flashPipeline) stepCheck(job flashJob) error {
	if job.Draft == nil || job.Source == nil {
		return errors.New("没有稿子可查")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	usage := &aiUsage{}
	ctx = withAIUsage(ctx, usage)
	checks := flashChecks{Version: job.Version}
	if job.Checks != nil && job.Checks.Version == job.Version {
		checks = *job.Checks
	} else {
		spec, err := p.spec(ctx)
		if err != nil {
			return err
		}
		unsupported, err := p.writer.verify(ctx, spec, *job.Draft, *job.Source, job.Earliest)
		if err != nil {
			p.addUsage(job.ID, usage.Snapshot())
			return fmt.Errorf("对原文：%w", err)
		}
		checks.Unsupported = unsupported
		checks.Avoid = flashAvoidHits(*job.Draft, spec)
	}
	who := "快讯 #" + strconv.FormatInt(job.ID, 10)
	checks.Risk = riskcheck.OrFallback(p.risk(ctx, job.Draft.Title, strings.Join(job.Draft.Body, "\n\n"), who))
	now := p.now().UTC().Format(time.RFC3339)
	checks.CheckedAt = now
	spent := usage.Snapshot()
	version := job.Version
	job.Checks = &checks
	evidence := flashReviewEvidence(job)
	if site, readErr := p.site(job.siteKey()); readErr != nil {
		evidence.lookupErr = readErr
	} else {
		evidence.duplicate, evidence.lookupErr = p.catalog.matchOps(ctx, site, flashCandidate(job), job.ID, p.now(), false)
	}
	grade := evidence.grade(p.now())
	enabled := job.AutoIntake && flashOpsLine.policy().enabled
	updated, swapped, err := p.store.UpdateIf(job.ID, func(j flashJob) bool {
		return j.Stage == flashStageChecking && j.Version == version
	}, func(j *flashJob) {
		j.Checks = &checks
		j.machineReview = grade
		j.Usage = addTokenUsage(j.Usage, spent)
		j.Stage = flashStageAwaitingReview
		j.clearFailure()
		exactDup := evidence.duplicate.found() && !evidence.duplicate.Kind.needsReview()
		if ((enabled && grade.MachineReview == reviewBlock) || (j.Group != nil && evidence.first && exactDup)) && j.PublishAfterCheck == "" {
			j.Stage = flashStageSkipped
			j.SkipReason = grade.MachineReviewReason
			j.DuplicateOf = evidence.duplicate.Link
			return
		}
		if j.groupMayPublish(opsFlash, p.now()) && j.siteKey() == foodTalksSiteMain && flashApproveBlocked(*j, 1) == "" {
			j.GroupApproved = true
			j.startPublication(j.Group.Actor, now)
			return
		}
		// 改好并发布：这一版查完能发就直接发（和点发布同一道关），不能发就留在待审核，卡上照常显示风险。
		if operator := j.PublishAfterCheck; operator != "" {
			j.PublishAfterCheck = ""
			if flashApproveBlocked(*j, j.Version) == "" {
				j.startPublication(operator, now)
			}
		}
	})
	if err == nil && swapped && updated.Stage == flashStageSkipped && updated.CardMessageID != "" && updated.Group == nil {
		p.refreshCard(updated)
	}
	if err == nil && !swapped {
		p.addUsage(job.ID, spent) // 查的时候人又改了一版：这一轮作废，下一轮查新的
	}
	return err
}

// cardInReviewChat 这一篇的卡就在现在的审核群里（没记群的老卡算不在）。

func flashesCreatedSince(ctx context.Context, site interface {
	SearchFlashes(context.Context, string, int) ([]foodtalks.Flash, error)
}, title, since string) ([]foodtalks.Flash, error) {
	found, err := site.SearchFlashes(ctx, title, 20)
	if err != nil {
		return nil, err
	}
	return matchingFlashesSince(found, title, since), nil
}

func matchingFlashesSince(found []foodtalks.Flash, title, since string) []foodtalks.Flash {
	var out []foodtalks.Flash
	for _, f := range found {
		if strings.TrimSpace(f.Title) == strings.TrimSpace(title) && flashCreatedSince(f, since) {
			out = append(out, f)
		}
	}
	return out
}

// flashCreatedSince 给两边时钟差留 2 分钟余量，读不出时间的不认。
func flashCreatedSince(f foodtalks.Flash, intent string) bool {
	at, err := time.ParseInLocation("2006-01-02 15:04:05", strings.TrimSpace(f.PublishTime), beijing.Zone)
	if err != nil {
		return false
	}
	since, err := time.Parse(time.RFC3339, intent)
	if err != nil {
		return false
	}
	return !at.Before(since.Add(-2 * time.Minute))
}

// stepPublish 发到 FoodTalks：先找再建，建了马上记编号，再读回确认看得见。
func (p *flashPipeline) stepPublish(job flashJob) error {
	if job.Draft == nil {
		return errors.New("没有稿子可发")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	site, err := p.site(job.siteKey())
	if err != nil {
		return fmt.Errorf("FoodTalks 没配：%w", err)
	}
	unlock := flashOpsLine.lockRelease(job.siteKey(), job.ReviewedBy == publishAutoPublishActor)
	defer unlock()
	id := job.FlashID
	if id == 0 && job.PublishAttempts > 0 {
		found, err := site.SearchPublishedFlashes(ctx, job.Draft.Title, 20)
		if err != nil {
			return fmt.Errorf("发之前按标题查 FoodTalks 快讯：%w", err)
		}
		for _, f := range matchingFlashesSince(found, job.Draft.Title, job.PublishIntentAt) {
			if job.ReviewedBy == publishAutoPublishActor || job.Group != nil {
				detail, err := site.GetFlash(ctx, f.ID)
				if err != nil {
					return err
				}
				if detail.ID != f.ID || !job.samePublishedFlash(detail) {
					continue
				}
			}
			id = f.ID
			break
		}
	}
	if id == 0 {
		if job.Group != nil && job.PublishAttempts > 0 {
			// 已经发出过一次创建请求。读回仍认不出原稿就把结果交给人核对，不能再创建或让群里等一天。
			_, _, err := p.store.UpdateIf(job.ID, func(cur flashJob) bool {
				return cur.Stage == flashStagePublishing && cur.Version == job.Version && cur.publishOutcomeUnknown() && cur.PublishIntentAt == job.PublishIntentAt
			}, func(j *flashJob) {
				j.Stage, j.FailedStage, j.RetryAt = flashStageFailed, flashStagePublishing, ""
				j.Error = "上次建快讯结果不明，未找到正文和来源都匹配的原稿，请核对，不会再次创建"
				j.Retried = true
			})
			return err
		}
		match, err := p.catalog.matchOps(ctx, site, flashCandidate(job), job.ID, p.now(), true)
		if err != nil {
			if (job.ReviewedBy == publishAutoPublishActor || job.GroupApproved) && job.PublishAttempts == 0 {
				return p.holdFlash(job, "FoodTalks 查重没完成，请人工核实")
			}
			return fmt.Errorf("FoodTalks 查重没完成：%w", err)
		}
		if match.found() {
			updated, err := p.store.Update(job.ID, func(j *flashJob) {
				j.Stage = flashStageSkipped
				j.SkipReason = match.reason()
				j.machineReview = machineReview{reviewBlock, j.SkipReason}
				j.DuplicateOf = match.Link
			})
			if err == nil && updated.Group == nil {
				p.refreshCard(updated)
			}
			return err
		}
		if job.ReviewedBy == publishAutoPublishActor {
			if job.PublishAttempts != 0 {
				return fmt.Errorf("上次自动建快讯结果不明，未认回原稿，请核对，不会再次创建")
			}
			if reason := p.flashReleaseProblem(job); reason != "" {
				return p.holdFlash(job, reason)
			}
		}
		if job.GroupApproved {
			if reason := p.groupFlashReleaseProblem(job); reason != "" {
				return p.holdFlash(job, reason)
			}
			if sender, ok := p.cards.(opsChatCards); !ok || !sender.verifyGroupRelease(ctx, job.Group, opsFlash) {
				return p.holdFlash(job, "未能核实发稿群或发稿人当前权限，请人工确认")
			}
		}
		_, claimed, err := p.store.UpdateIf(job.ID, func(cur flashJob) bool {
			return cur.Stage == flashStagePublishing && cur.Version == job.Version && cur.ReviewedBy == job.ReviewedBy && cur.PublishIntentAt == job.PublishIntentAt && cur.PublishAttempts == job.PublishAttempts && cur.FlashID == 0 &&
				cur.GroupApproved == job.GroupApproved && (!cur.GroupApproved || p.groupFlashReleaseProblem(cur) == "")
		}, func(j *flashJob) { j.PublishAttempts++ })
		if err != nil || !claimed {
			return err
		}
		created, err := site.CreateFlash(ctx, foodtalks.NewFlash{
			Title:     job.Draft.Title,
			Content:   foodtalks.FlashHTML(job.publishedBody()),
			SourceURL: job.Draft.Source.URL,
			Publish:   true,
		})
		if err != nil {
			if job.Group != nil {
				return fmt.Errorf("FoodTalks 建快讯：%w（只核对原稿，不会再次创建）", err)
			}
			return fmt.Errorf("FoodTalks 建快讯：%w（%s）", err, flashCreateOutcome(err))
		}
		id = created
		if _, err := p.store.Update(job.ID, func(j *flashJob) { j.FlashID = id }); err != nil {
			return err
		}
	}
	got, err := site.GetFlash(ctx, id)
	if err != nil {
		if _, uerr := p.store.Update(job.ID, func(j *flashJob) { j.FlashID = id }); uerr != nil {
			return uerr
		}
		return fmt.Errorf("建好了 %d，读回没成：%w", id, err)
	}
	if got.ID != id {
		return errors.New("快讯读回编号不符")
	}
	if job.Group != nil && !job.samePublishedFlash(got) {
		return errors.New("快讯读回的正文或来源与提交稿不一致，请核对")
	}
	if !got.Live() {
		return fmt.Errorf("FoodTalks 快讯 %d 读回不是公开状态（发布 %d、下架 %d）", id, got.PublishStatus, got.IsBanned)
	}
	published, err := p.store.Update(job.ID, func(j *flashJob) {
		j.FlashID = id
		j.FlashURL = job.flashURL(id)
		j.PublishedAt = p.now().UTC().Format(time.RFC3339)
		if j.ReviewedBy == publishAutoPublishActor {
			j.published(j.PublishedAt)
		}
		j.Stage = flashStagePublished
		j.clearFailure()
	})
	if err != nil {
		return err
	}
	log.Printf("flash: #%d 已发到 FoodTalks 快讯 %d", job.ID, id)
	if published.Group == nil {
		p.refreshCard(published)
	}
	return nil
}

// publishedBody 不改卡上原稿。编辑把旧说明一起粘进正文，发送时也只保留一行。
func (j flashJob) generatedNote() string {
	if j.ReviewedBy == publishAutoPublishActor || j.GroupApproved {
		return flashAutoAINote
	}
	return flashAINote
}

func (j flashJob) samePublishedFlash(f foodtalks.Flash) bool {
	return siteBody(f.Content) == siteBody(foodtalks.FlashHTML(j.publishedBody())) &&
		strings.Contains(f.Content, j.generatedNote()) && f.SourceURL == j.Draft.Source.URL
}

func (j flashJob) publishedBody() []string {
	body := make([]string, 0, len(j.Draft.Body)+1)
	for _, paragraph := range j.Draft.Body {
		if s := strings.TrimSpace(paragraph); s != flashAINote && s != flashAutoAINote {
			body = append(body, paragraph)
		}
	}
	return append(body, j.generatedNote())
}

// flashCreateOutcome 建快讯失败时说清楚建没建上：网络断在中间的不知道，下次先找再建。
func flashCreateOutcome(err error) string {
	if classifyFoodTalksWrite(err) == foodTalksBusinessError {
		return "FoodTalks 拒了，没建上"
	}
	var netErr net.Error
	if errors.As(err, &netErr) || errors.Is(err, context.DeadlineExceeded) {
		return "不知道建没建上，下次先按标题找"
	}
	return "下次先按标题找再建"
}

// restart 人点重跑：回到没成的那一步。发布那一步还没调过新建的，重记发布意图；别的步重新给 24 小时，保留首次收稿时间。
