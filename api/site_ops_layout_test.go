package main

import (
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

const (
	opsExampleName      = "郑梽煌"
	opsExamplePublished = "2026-12-17T09:02:00Z"
	opsExampleReviewed  = "2026-12-17T09:03:00Z"
	opsExampleRejected  = "2026-12-17T09:04:00Z"
	opsExampleOffline   = "2026-12-17T09:18:00Z"
)

func opsExampleNow() time.Time { return time.Date(2026, 12, 17, 9, 20, 0, 0, time.UTC) }

// 只造任务数据，布局、时间、链接、确认框、回调和表单均由线上同一套函数生成。
func opsExampleReprint(stage string) publishJob {
	j := cardGoldenReprint(764, stage)
	j.Title = "行业观察｜零售业“山姆化”，美团们越变越“重”"
	j.Summary, j.SourceName = "外卖起家的美团，正变得越来越像一家实体零售公司", "财经杂志"
	j.SourceURL = "https://mp.weixin.qq.com/s/foodtalks-reprint-example"
	j.ReviewCoverImgKey = "img_v3_0218f_8273ca45-c856-429b-a2fa-7e4268d5015g"
	j.RiskLevel, j.RiskItems, j.RiskHeadline, j.RiskNotes = riskcheck.LevelPass, nil, "", ""
	j.machineReview = machineReview{}
	j.ProofreadReminder.Findings = []publishProofreadFinding{
		{Wrong: "品牌可能商给不了", Correct: "品牌商可能给不了", Evidence: "现在是“消费者想买的东西，品牌可能商给不了”。"},
		{Wrong: "先上线融合", Correct: "线上线下融合", Evidence: "还是美团们开始把关注点放在先上线融合，试图激活更多本地实体消费。"},
	}
	j.ContentFrozenVersion = j.ContentVersion
	j.FoodTalksNewsID, j.ArticleURL, j.PublishedAt = 0, "", ""
	j.UnpublishWindowHours = defaultPublishUnpublishWindowHours
	j.UnpublishWindowUntil = ""
	j.ReviewAction, j.ReviewedAt, j.ReviewedByName = publishReviewApprove, opsExampleReviewed, opsExampleName
	// 这些样例已经过审核，发布出错或待核对时仍有 stageReprint 当时保存的成稿。
	switch stage {
	case publishStageFailed, publishStageReconciliationRequired, publishStagePublicizeReconciliationRequired,
		publishStageRepublishing, publishStageRepublishReconciliationRequired:
		j.ReprintNews = &foodtalks.News{Title: j.Title, Content: "<p>" + j.Summary + "</p>"}
	}
	j.ApprovedRiskVersion = publishReviewCardVersion(j)
	switch stage {
	case publishStageAwaitingReview:
		j.ReviewedBy, j.ReviewedByName, j.ReviewedAt, j.ReviewAction, j.ApprovedRiskVersion = "", "", "", "", ""
	case publishStagePublished, publishStageOffline, publishStageUnpublishing, publishStageUnpublishingUpdating, publishStageUnpublishReconciliationRequired, publishStageRepublishing, publishStageRepublishingUpdating, publishStageRepublishReconciliationRequired:
		j.FoodTalksNewsID, j.ArticleURL, j.PublishedAt = 7659, "https://www.foodtalks.cn/news/7659", opsExamplePublished
		j.ReviewedAt = opsExamplePublished
		j.PublicationActor, j.PublicationActionAt = j.ReviewedBy, opsExampleOffline
		switch stage {
		case publishStagePublished:
			j.PublicationAction, j.PublicationActionAt = publishPublicationActionPublish, opsExamplePublished
		case publishStageRepublishing, publishStageRepublishingUpdating, publishStageRepublishReconciliationRequired:
			j.PublicationAction = publishPublicationActionRepublish
		default:
			j.PublicationAction = publishPublicationActionUnpublish
		}
		if stage == publishStageOffline {
			j.UnpublishedAt = opsExampleOffline
		}
	case publishStageRejected:
		j.ReviewedAt, j.ReviewAction = opsExampleRejected, publishReviewReject
		j.RejectReason, j.RejectNote = "unsuitable", "偏财经行业综述，缺少食品饮料具体案例和供应链数据，暂不适合转载。"
	case publishStageFailed:
		j.FailedStage, j.Error = publishStagePublicizing, "FoodTalks 退回：封面图尺寸不合要求（需要横图且宽度不少于 600 像素），分类和标签也没通过核验。"
	}
	return j
}

func opsExampleFlash(stage string) flashJob {
	j := flashJob{ID: 41, Version: 1, Stage: stage, FoodTalksSite: foodTalksMain.name,
		Draft: &flashDraft{
			Title:  "元气森林宣布在湖北咸宁投建新生产基地，预计明年下半年投产",
			Body:   []string{"12 月 17 日，元气森林宣布与湖北咸宁高新区签约，计划投资 6 亿元建设华中地区第二座自建工厂，主要规划无菌碳酸饮料及即饮茶产线，设计年产能约 4.5 亿瓶。", "元气森林方面表示，新基地预计于 2027 年下半年陆续投产，建成后将覆盖华中及华南部分区域配送，进一步缩短旺季补货周期并降低跨省运输成本。"},
			Source: flashDraftSource{Name: "36氪", PublishedAt: "2026-12-17", URL: "https://36kr.com/p/foodtalks-flash-example"},
			Hints:  []string{"6 亿元投资额是否包含二期用地，原文未作区分。"},
		},
		Checks: &flashChecks{Version: 1, Risk: riskcheck.Assessment{Level: riskcheck.LevelPass},
			Unsupported: []string{"「设计年产能约 4.5 亿瓶」：原文只提到规划 4 条无菌产线，未写明具体年产能。"},
			Avoid:       []string{"「华中地区第二座」（规范的改法：涉及排序表述，建议核对披露口径或改写。）"}},
		ReviewedBy: "ou_reviewer", ReviewedAt: opsExampleReviewed,
	}
	j.AutoIntake = true
	switch stage {
	case flashStagePublished, flashStageOffline, flashStageUnpublishing:
		j.FlashURL, j.FlashID, j.PublishedAt = "https://www.foodtalks.cn/flash/902", 902, opsExamplePublished
		j.ReviewedAt = opsExamplePublished
		if stage != flashStagePublished {
			j.UnpublishActor = "ou_editor"
		}
		if stage == flashStageOffline {
			j.UnpublishedAt, j.UnpublishReason = opsExampleOffline, "duplicate"
		}
	case flashStageAwaitingReview:
		j.ReviewedBy, j.ReviewedAt = "", ""
	case flashStageFailed:
		j.Error, j.FailedStage = "官网暂时没收下这条快讯，请稍等几秒后点下面重试。", flashStagePublishing
	case flashStageRejected:
		j.ReviewedAt = opsExampleRejected
	}
	return j
}

// 让粗体标题、红字校对、风险区和纯文本用同一段原文，方便在飞书里直接对照。
const opsExampleSymbols = "独家 | 可口可乐*新品*[首发] R&D <b>尖</b> a_b_c ~~波~~ :DONE: C:\\path &lt; `码` \\* (US) $5 A+B !"

func opsSpecialExamples() (publishJob, flashJob) {
	const s = opsExampleSymbols
	risk := riskcheck.Assessment{
		Level: riskcheck.LevelWarning, Headline: "请核对 " + s,
		Items: []riskcheck.Item{
			{Category: riskcheck.CategoryNaming, Level: riskcheck.LevelWarning, Certainty: riskcheck.CertaintyConfirmed, Reason: "产品名 " + s, Evidence: s},
			{Category: riskcheck.CategoryNumber, Level: riskcheck.LevelWarning, Certainty: riskcheck.CertaintyConfirmed, Reason: "请核对标价", Evidence: "$5"},
			{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning, Evidence: "来源引文 " + s},
		},
	}
	j := opsExampleReprint(publishStageAwaitingReview)
	j.Title, j.Summary = s, s
	j.ProofreadReminder.Findings = []publishProofreadFinding{{Wrong: s, Correct: "请保留原文中的 * 和 _", Evidence: s}}
	j.RiskLevel, j.RiskHeadline, j.RiskItems = risk.Level, risk.Headline, risk.Items

	f := opsExampleFlash(flashStageAwaitingReview)
	f.Draft.Title, f.Draft.Body = s, []string{s}
	f.Draft.Hints = []string{s}
	f.Checks.Unsupported = []string{"「" + s + "」：请核实 R&D 的名称"}
	f.Checks.Avoid = []string{"「" + s + "」（规范的改法：保留原文中的 :DONE:）"}
	f.Checks.Risk = risk
	return j, f
}

type opsExample struct {
	file, title, color string
	card               map[string]any
	ids                []string
	reprint            *publishJob
}

func opsExamples(t *testing.T) []opsExample {
	t.Helper()
	return opsExamplesWithNames(t, true)
}

func opsExamplesWithNames(t *testing.T, names bool) []opsExample {
	t.Helper()
	t.Setenv("AUTH_SESSION_SECRET", "ops-card-example-only")
	t.Setenv(siteFrontURLEnv, "https://www.foodtalks.cn")
	t.Setenv("WECHAT_UPLOAD_ORIGIN", "https://fbifmp-layout.foodtalks.cn")
	now := opsExampleNow()
	p := &publishPipeline{now: opsExampleNow}
	if names {
		p.opsMembers.current.Store(&opsCardMembers{chat: "oc_ops", at: now, names: map[string]string{
			"ou_reviewer": opsExampleName, "ou_editor": opsExampleName,
		}})
	}
	fp := &flashPipeline{now: opsExampleNow, cards: p.opsChatCards("oc_ops")}
	var examples []opsExample
	reprint := func(file, title, color string, j publishJob) {
		if !names {
			j.ReviewedByName = ""
		}
		state := j.reprintCardState()
		if file == "2-填写不发原因" {
			state = opsRejectForm
		}
		ids := []string{itoa(j.ID), itoa(j.FoodTalksNewsID), itoa(j.SiteDuplicateNewsID)}
		if j.CrossDuplicate != nil {
			if _, id, ok := strings.Cut(j.CrossDuplicate.Link, "#"); ok {
				ids = append(ids, id)
			}
		}
		examples = append(examples, opsExample{
			file: "转载-" + file, title: title, color: color, card: p.reprintCard(j, state), ids: ids, reprint: &j,
		})
	}
	flash := func(file, title, color string, j flashJob) {
		j.CardChatID = "oc_ops"
		var card map[string]any
		switch file {
		case "9-修改":
			card = buildFlashEditCard(j, j.siteName())
		case "补-填写不发原因":
			card = renderFlashCard(j, opsRejectForm, now, j.siteName(), "")
		default:
			card = fp.card(j)
		}
		examples = append(examples, opsExample{
			file: "快讯-" + file, title: title, color: color, card: card, ids: []string{itoa(j.ID), itoa(j.FlashID)},
		})
	}

	pending := opsExampleReprint(publishStageAwaitingReview)
	published := opsExampleReprint(publishStagePublished)
	failed := opsExampleReprint(publishStageFailed)
	closed := opsExampleReprint(publishStageRejected)
	closed.ReviewedBy = publishStaleCleanupActor
	closed.History = []opsAction{{Action: publishReviewReject, By: publishStaleCleanupActor, Reason: "满 30 小时无人处理，系统已关闭"}}
	reprint("1-待审", "待审转载", "wathet", pending)
	reprint("2-填写不发原因", "待审转载", "wathet", pending)
	reprint("3-已发布", "转载已发布", "green", published)
	reprint("4-没发成", "转载没发成", "red", failed)
	reprint("5-已不发", "转载已不发", "grey", opsExampleReprint(publishStageRejected))
	reprint("6-超时关闭", "转载已关闭", "grey", closed)
	reprint("7-已下线", "转载已下线", "grey", opsExampleReprint(publishStageOffline))
	reprint("8-发布中", "转载发布中", "blue", opsExampleReprint(publishStagePublicizing))
	auto := opsExampleReprint(publishStagePublicizing)
	auto.ReviewedBy, auto.ReviewedByName = publishAutoPublishActor, ""
	reprint("补-自动发布中", "转载发布中", "blue", auto)

	for label, stage := range map[string]string{
		"建隐藏稿": publishStageReconciliationRequired, "翻公开": publishStagePublicizeReconciliationRequired,
		"下线": publishStageUnpublishReconciliationRequired, "重新发布": publishStageRepublishReconciliationRequired,
	} {
		reprint("补-待核对-"+label, "转载待核对", "orange", opsExampleReprint(stage))
	}
	for label, stage := range map[string]string{
		"收稿": publishStageCreated, "抓取": publishStageFetching, "排版": publishStageRendering, "搬图": publishStageMirroring,
		"预填": publishStageEnriching, "查风险": publishStageAssessing, "复核": publishStageAssessingReview, "准备成稿": publishStageStaging,
		"建隐藏稿中": publishStageStagingCreating, "翻公开中": publishStagePublicizingUpdating,
		"重新发布中": publishStageRepublishing, "重新发布写入中": publishStageRepublishingUpdating,
	} {
		j := opsExampleReprint(stage)
		title := "转载发布中"
		if stage != publishStageStagingCreating && stage != publishStagePublicizingUpdating && j.PublicationAction == "" {
			j.ReviewedBy, j.ReviewedAt, j.ReviewedByName = "", "", ""
			title = "转载准备中"
		}
		reprint("补-"+label, title, "blue", j)
	}
	preparing := opsExampleReprint(publishStageFetching)
	preparing.Stage, preparing.FailedStage = publishStageFailed, publishStageFetching
	preparing.ReviewedBy, preparing.ReviewedAt, preparing.ReviewAction = "", "", ""
	preparing.Error, preparing.ApprovedRiskVersion = "取原文失败", ""
	reprint("补-准备失败", "转载准备没成功", "red", preparing)
	reprint("补-下线中", "转载下线中", "blue", opsExampleReprint(publishStageUnpublishing))
	reprint("补-下线写入中", "转载下线中", "blue", opsExampleReprint(publishStageUnpublishingUpdating))
	reprint("补-重复关闭", "转载已关闭", "grey", opsExampleReprint(publishStageSupersededDuplicate))
	reprint("补-已终止", "转载已关闭", "grey", opsExampleReprint(publishStageAbandoned))
	closed.History[0].Reason = staleReviewReason
	reprint("补-系统清理关闭", "转载已关闭", "grey", closed)
	j := published
	j.SourceURL = ""
	reprint("补-已发布-无更新入口", "转载已发布", "green", j)
	for label, state := range map[string]string{"更新排队": publishSourceResyncQueued, "准备更新": publishSourceResyncPreparing, "更新中": publishSourceResyncUpdating, "更新成功": publishSourceResyncSucceeded, "更新失败": publishSourceResyncFailed, "更新待核对": publishSourceResyncReconciliationRequired} {
		j := published
		j.SourceResyncState, j.SourceResyncCompletedAt, j.SourceResyncError = state, opsExampleOffline, "原文暂时无法读取"
		reprint("补-"+label, "转载已发布", "green", j)
	}
	j = published
	j.UnpublishWindowUntil = "2026-12-17T09:15:00Z"
	reprint("补-下线窗口已过", "转载已发布", "green", j)
	j = published
	j.AutoPublished, j.UnpublishWindowHours = true, autoReprintUnpublishHours
	reprint("补-自动发布下线表单", "转载已发布", "green", j)
	j.PublicationAction, j.PublicationActor = publishPublicationActionRepublish, "ou_editor"
	j.ReviewedBy = publishAutoPublishActor
	reprint("补-自动稿重新发布成功", "转载已发布", "green", j)
	j = opsExampleReprint(publishStageOffline)
	j.AutoPublished, j.UnpublishReason, j.PausedAt = true, "duplicate", opsExampleOffline
	reprint("补-自动发布暂停", "转载已下线", "grey", j)
	j = failed
	j.FoodTalksNewsID = 7659
	reprint("补-已有隐藏稿可重试", "转载没发成", "red", j)
	j.ApprovedRiskVersion, j.Error = "", "版本不一致"
	reprint("补-不可重试", "转载没发成", "red", j)
	for label, stage := range map[string]string{"下线失败": publishStageUnpublishing, "重新发布失败": publishStageRepublishing} {
		j := opsExampleReprint(stage)
		j.Stage, j.FailedStage = publishStageFailed, stage
		title := "转载重新发布没成功"
		if stage == publishStageUnpublishing {
			title = "转载下线没成功"
		}
		reprint("补-"+label, title, "red", j)
	}
	for label, reason := range map[string]string{"姓名读取失败": "审核人姓名", "来源未确认": "来源", "凭证失效": "凭证", "发布前核对失败": "核对未完成"} {
		j := failed
		j.Error, j.WaitingFoodTalksCredential = reason, label == "凭证失效"
		reprint("补-"+label, "转载没发成", "red", j)
	}
	j = pending
	j.RiskLevel = riskcheck.LevelBlock
	reprint("补-风险阻断", "待审转载", "red", j)
	j.RiskLevel = ""
	reprint("补-检查未完成", "待审转载", "wathet", j)
	j = pending
	j.ReviewCoverImgKey, j.ProofreadReminder.Findings = "", nil
	reprint("补-无封面无校对", "待审转载", "wathet", j)
	j = pending
	j.FoodTalksSite = foodTalksSiteTest
	reprint("补-旧测试站只读", "待审转载", "wathet", j)
	j = pending
	j.CrossDuplicate = &siteMatch{Kind: siteMatchSameSource, Link: "待发快讯任务 #893"}
	j.SiteDuplicateNewsID = 121
	j.MachineReview, j.MachineReviewReason, j.AutoIntake = reviewHold, j.CrossDuplicate.reason(), true
	reprint("补-待审重复提示", "待审转载", "wathet", j)
	j = pending
	for range 200 {
		j.ProofreadReminder.Findings = append(j.ProofreadReminder.Findings, publishProofreadFinding{Wrong: "旧字", Correct: "新字", Evidence: "超长校对清单"})
	}
	reprint("补-收缩版", "待审转载", "wathet", j)
	j.ProofreadReminder.Findings = j.ProofreadReminder.Findings[:11]
	reprint("补-校对十一处", "待审转载", "wathet", j)
	long, _ := opsProofExamples(202, strings.Repeat("文", 191))
	reprint("补-校对超长", "待审转载", "wathet", long)

	f := opsExampleFlash(flashStageAwaitingReview)
	flash("1-待审", "待审快讯", "default", f)
	flash("2-已发布", "快讯已发布", "green", opsExampleFlash(flashStagePublished))
	flash("3-已下线", "快讯已下线", "grey", opsExampleFlash(flashStageOffline))
	flash("4-没发成", "快讯没发成", "red", opsExampleFlash(flashStageFailed))
	uncertain := opsExampleFlash(flashStageFailed)
	uncertain.PublishAttempts = 1
	flash("5-结果待核对", "快讯待核对", "orange", uncertain)
	rejected := opsExampleFlash(flashStageRejected)
	flash("6-已不发", "快讯已不发", "grey", rejected)
	rejected.ReviewedBy = publishStaleCleanupActor
	flash("7-系统清理关闭", "快讯已关闭", "grey", rejected)
	flash("8-发布中", "快讯发布中", "blue", opsExampleFlash(flashStagePublishing))
	retry := opsExampleFlash(flashStagePublishing)
	retry.Retried, retry.FailedStage = true, flashStagePublishing
	flash("补-重新发布中", "快讯发布中", "blue", retry)
	autoFlash := opsExampleFlash(flashStagePublishing)
	autoFlash.ReviewedBy = publishAutoPublishActor
	flash("补-自动发布中", "快讯发布中", "blue", autoFlash)
	flash("9-修改", "待审快讯", "default", f)
	f.AutoIntake = false
	flash("补-人工来稿", "待审快讯", "default", f)
	flash("补-填写不发原因", "待审快讯", "default", f)
	f.Checks.Risk.Level = riskcheck.LevelBlock
	flash("补-人工稿风险阻断", "待审快讯", "default", f)
	f.AutoIntake = true
	flash("补-自动稿风险阻断", "待审快讯", "default", f)
	f.Checks = nil
	flash("补-检查未完成", "待审快讯", "default", f)
	f.AutoIntake = false
	flash("补-人工稿检查未完成", "待审快讯", "default", f)
	f = opsExampleFlash(flashStagePublished)
	f.PublishedAt = "2026-12-16T01:00:00Z"
	flash("补-下线窗口已过", "快讯已发布", "green", f)
	f.AutoPublished = true
	flash("补-自动发布下线表单", "快讯已发布", "green", f)
	f = opsExampleFlash(flashStageOffline)
	f.AutoPublished, f.PausedAt = true, opsExampleOffline
	flash("补-自动发布暂停", "快讯已下线", "grey", f)
	flash("补-下线中", "快讯下线中", "blue", opsExampleFlash(flashStageUnpublishing))
	f = opsExampleFlash(flashStageUnpublishing)
	f.Stage, f.FailedStage, f.Error, f.UnpublishIntentAt = flashStageFailed, flashStageUnpublishing, "下线没有成功，请核对官网状态。", opsExampleOffline
	flash("补-下线失败", "快讯下线没成功", "red", f)
	f.AutoPublished = true
	flash("补-自动稿下线失败不可重试", "快讯下线没成功", "red", f)
	f = opsExampleFlash(flashStageFailed)
	f.FlashID, f.PublishAttempts, f.Error = 902, 1, "建好了 902，读回没成：连接超时"
	flash("补-建好后读回失败", "快讯待核对", "orange", f)
	f.Error = "FoodTalks 快讯 902 读回不是公开状态（发布 0、下架 0）"
	flash("补-官网未公开", "快讯没发成", "red", f)
	f = opsExampleFlash(flashStageFailed)
	f.FailedStage, f.Error, f.ReviewedBy, f.ReviewedAt = flashStageChecking, "检查未能完成，请稍后重试。", "", ""
	flash("补-重新检查失败", "快讯检查没成功", "red", f)
	f = opsExampleFlash(flashStageSkipped)
	f.SkipReason = "已有同题报道"
	flash("补-跳过", "快讯已关闭", "grey", f)
	f = opsExampleFlash(flashStageChecking)
	flash("补-重新检查", "快讯检查中", "blue", f)
	f.PublishAfterCheck = "ou_editor"
	flash("补-改好后检查", "快讯发布中", "blue", f)
	f = flashJob{ID: 41, FoodTalksSite: foodTalksMain.name, Stage: flashStageQueued}
	flash("补-排队无草稿", "快讯写稿中", "blue", f)
	f.Stage = flashStageWriting
	f.Source = &flashSourceDoc{Article: flashSourceArticle{Title: "元气森林宣布投建新生产基地", SourceName: "36氪"}}
	flash("补-写稿无草稿", "快讯写稿中", "blue", f)
	f.Stage, f.FailedStage, f.Error, f.Source = flashStageFailed, flashStageWriting, "取原文：原稿暂时无法读取", nil
	flash("补-无草稿不可重试", "快讯原稿读不到", "red", f)
	f.Error = "写稿模型返回空结果"
	flash("补-写稿失败", "快讯写稿没成功", "red", f)
	f = opsExampleFlash(flashStageAwaitingReview)
	f.FoodTalksSite = foodTalksSiteTest
	flash("补-旧测试站只读", "待审快讯", "default", f)
	f = opsExampleFlash(flashStageAwaitingReview)
	for range 100 {
		f.Draft.Body = append(f.Draft.Body, "检查长正文能否完整收进一张卡。")
	}
	_, many := opsProofExamples(202, "请核对原文中的说法")
	f.ID = 941 // 避免校对提示的自然序号与样例任务号重合。
	f.Draft.Hints = many.Draft.Hints[:200]
	flash("补-收缩版", "待审快讯", "default", f)
	f = opsExampleFlash(flashStageAwaitingReview)
	f.Draft.Hints = many.Draft.Hints[:9]
	flash("补-校对十一处", "待审快讯", "default", f)

	specialArticle, specialFlash := opsSpecialExamples()
	reprint("补-特殊符号", "待审转载", "wathet", specialArticle)
	flash("补-特殊符号", "待审快讯", "default", specialFlash)

	// 模拟群成员缓存和任务里都没有可用姓名。
	p.opsMembers.current.Store(nil)
	for _, tc := range []struct{ caption, color, article, flash string }{
		{"发布中", "blue", publishStagePublicizing, flashStagePublishing},
		{"已发布", "green", publishStagePublished, flashStagePublished},
		{"已不发", "grey", publishStageRejected, flashStageRejected},
		{"没发成", "red", publishStageFailed, flashStageFailed},
	} {
		j := opsExampleReprint(tc.article)
		j.ReviewedByName = ""
		reprint("补-无姓名-"+tc.caption, "转载"+tc.caption, tc.color, j)
		flash("补-无姓名-"+tc.caption, "快讯"+tc.caption, tc.color, opsExampleFlash(tc.flash))
	}
	return examples
}

// 导出和日常回归执行同一组请求大小及站点检查，不依赖有没有设置导出目录。
func checkOpsCardExport(t *testing.T, sample opsExample) {
	t.Helper()
	content := opsTestContent(t, sample.card)
	if n := len(content); n > 28*1024 || n != opsCardBytes(sample.card) {
		t.Errorf("%s 的 content 实测 %d 字节，代码计为 %d", sample.file, n, opsCardBytes(sample.card))
	}
	if !strings.HasSuffix(sample.file, "-旧测试站只读") && strings.Contains(content, "test.foodtalks.cn") {
		t.Errorf("%s 包含测试站地址", sample.file)
	}
	switch sample.file {
	case "快讯-补-建好后读回失败":
		if strings.Count(content, "https://www.foodtalks.cn/flash/902") != 2 {
			t.Error("快讯标题和打开官网快讯均应指向正式站")
		}
	case "转载-补-待审重复提示":
		if !strings.Contains(content, "[查看原稿](https://www.foodtalks.cn/news/121)") {
			t.Error("转载重复提示应指向正式站原稿")
		}
	}
}

// OPS_CARD_EXPORT_DIR 指定目录才落盘。只生成本地 JSON，不读样卡、不发消息。
func TestExportOpsCards(t *testing.T) {
	dir := os.Getenv("OPS_CARD_EXPORT_DIR")
	if dir == "" {
		t.Skip("未指定导出目录")
	}
	for _, sample := range opsExamples(t) {
		checkOpsCardExport(t, sample)
		exportCardFixture(t, dir, sample.file, sample.card)
	}
}

func TestOpsCardsAllStates(t *testing.T) {
	at := regexp.MustCompile(`(?i)<\s*/?at(?:\s|/?>)`)
	tags := regexp.MustCompile(`(?i)</?font\b[^>]*>|<br\s*/?>`)
	links := regexp.MustCompile(`url='[^']*'|\]\(https?://[^)]*\)`)
	numbers := regexp.MustCompile(`[0-9]+`)
	// 只查任务样例里使用的标识。标题里的排名、销售任务和产品名不属于内部编号。
	internal := regexp.MustCompile(`ou_reviewer|ou_editor`)
	for _, sample := range opsExamples(t) {
		t.Run(sample.file, func(t *testing.T) {
			card := sample.card
			if n := feishucard.ElementCount(card); n > feishucard.ElementLimit {
				t.Fatalf("组件超限 %d", n)
			}
			assertCardFormsValidAndUnique(t, card)
			header := card["header"].(map[string]any)
			title := header["title"].(map[string]any)["content"].(string)
			if strings.Contains(title, "没发成") && strings.Contains(opsCardBodyText(card), "可能已经在官网") {
				t.Error("正文提示可能已经公开，卡头不能写没发成")
			}
			if title != sample.title || header["template"] != sample.color {
				t.Fatalf("卡头 %v 应为 %s %s", header, sample.title, sample.color)
			}
			isReprintAwaiting := strings.HasPrefix(sample.file, "转载-") && sample.title == "待审转载"
			if sample.color != "default" && !isReprintAwaiting {
				summary := card["config"].(map[string]any)["summary"].(map[string]any)["content"].(string)
				if summary != sample.title && !strings.HasPrefix(summary, sample.title+"：") {
					t.Errorf("摘要与状态不一致 %q", summary)
				}
			}
			if isReprintAwaiting {
				if header["icon"] != nil {
					t.Fatal("待审转载卡无图标缓存时不应带假图标", header["icon"])
				}
			} else {
				icon := header["icon"].(map[string]any)
				if sample.color != "default" && icon["color"] != sample.color || sample.color == "default" && icon["token"] != "approval_colorful" {
					t.Fatal("图标颜色不对", icon)
				}
			}
			walkCardNodes(card, func(m map[string]any) {
				if m["tag"] == "at" {
					t.Error("卡片不能艾特人")
				}
				if m["tag"] == "column" && m["corner_radius"] != nil {
					t.Error("列不能写圆角")
				}
				for k, v := range m {
					s, ok := v.(string)
					if !ok {
						continue
					}
					if at.MatchString(s) {
						t.Fatalf("出现艾特标签 %s", s)
					}
					depth := 0
					for _, tag := range tags.FindAllString(strings.ToLower(s), -1) {
						switch {
						case strings.HasPrefix(tag, "<font"):
							depth++
						case tag == "</font>":
							depth--
						case depth > 0:
							t.Fatalf("font 里不能放 br %s", s)
						}
					}
					if depth != 0 {
						t.Errorf("font 没有成对出现 %s", s)
					}
					if k == "content" || k == "default_value" {
						visible := opsDecodedText(m["tag"], links.ReplaceAllString(s, ""))
						if strings.Contains(visible, "读回") {
							t.Errorf("卡面仍有内部说法 %q", visible)
						}
						if internal.MatchString(visible) {
							t.Errorf("卡面泄露内部身份 %q", visible)
						}
						for _, id := range numbers.FindAllString(visible, -1) {
							if id != "0" && slices.Contains(sample.ids, id) {
								t.Errorf("卡面泄露内部编号 %s", id)
							}
						}
					}
				}
				if strings.Contains(sample.file, "旧测试站") && (m["tag"] == "button" || m["tag"] == "form") {
					t.Error("旧测试站只能看")
				}
			})
			raw := cardJSON(t, card)
			checkOpsCardExport(t, sample)
			if strings.Contains(raw, reviewCardIconField) {
				t.Error("卡面残留内部图标标记")
			}
			if strings.Contains(raw, "ops_feedback_form_") && !(strings.HasSuffix(sample.title, "已发布") || strings.HasPrefix(sample.title, "待审") && !strings.Contains(sample.file, "修改") && !strings.Contains(sample.file, "填写不发")) {
				t.Error("不该有反馈表单")
			}
			if sample.color == "orange" {
				recheck := sample.file == "快讯-补-建好后读回失败"
				if strings.Contains(raw, "retry") != recheck || strings.Contains(raw, "重新核对") != recheck {
					t.Error("待核对卡只有能按已记编号查询的快讯才可重新核对")
				}
			}
		})
	}
}

func TestOpsCardNamesFollowActorAndDeliveryChat(t *testing.T) {
	p := &publishPipeline{now: opsExampleNow}
	p.opsMembers.current.Store(&opsCardMembers{chat: "oc_ops", at: opsExampleNow(), names: map[string]string{
		"ou_reviewer": "张编辑", "ou_editor": "李运营",
	}})
	flash := &flashPipeline{now: opsExampleNow, cards: p.opsChatCards("oc_ops")}
	j := opsExampleReprint(publishStageOffline)
	j.PublicationActor = "ou_editor"
	f := opsExampleFlash(flashStageOffline)
	f.CardChatID = "oc_ops"
	check := func(card map[string]any, want bool) {
		t.Helper()
		raw := cardJSON(t, card)
		if strings.Contains(raw, "李运营") != want || strings.Contains(raw, "张编辑") || strings.Contains(raw, opsExampleName) || strings.Contains(raw, "ou_editor") {
			t.Fatalf("下线人或重发人错误，卡头 %v", card["header"])
		}
	}
	check(p.reprintCard(j, j.reprintCardState()), true)
	check(flash.card(f), true)
	j.Stage, j.PublicationAction = publishStagePublished, publishPublicationActionRepublish
	j.AutoPublished, j.UnpublishWindowHours = true, autoReprintUnpublishHours
	check(p.reprintCard(j, j.reprintCardState()), true)
	j.ReviewDeliveryChatIDs, f.CardChatID = []string{"oc_other"}, "oc_other"
	check(p.reprintCard(j, j.reprintCardState()), false)
	check(flash.card(f), false)
	f.CardChatID, f.Stage, f.FailedStage = "oc_ops", flashStageRejected, flashStageUnpublishing
	raw := cardJSON(t, flash.card(f))
	if !strings.Contains(raw, "张编辑") || strings.Contains(raw, "李运营") {
		t.Error("历史已不发记录应显示点不发的人")
	}
}

func TestOpsCardWindowsAndButtons(t *testing.T) {
	j := opsExampleReprint(publishStagePublished)
	f := opsExampleFlash(flashStagePublished)
	published, err := time.Parse(time.RFC3339, opsExamplePublished)
	if err != nil {
		t.Fatal(err)
	}
	check := func(card map[string]any, action, hint string) {
		t.Helper()
		raw := cardJSON(t, card)
		if strings.Contains(raw, `"action":"`+action+`"`) != (hint != "") || !strings.Contains(raw, hint) || strings.Contains(raw, "小时内可下线") != strings.Contains(hint, "小时内可下线") {
			t.Fatalf("%v 下线按钮与实际窗口不符，应为 %q", card["header"], hint)
		}
	}
	for _, hours := range []int{defaultPublishUnpublishWindowHours, 12} {
		j.UnpublishWindowHours = hours
		end := published.Add(time.Duration(hours) * time.Hour)
		check(renderReprintCard(j, opsCardPublished, end.Add(-time.Second), ""), feishuCardActionUnpublish, fmt.Sprintf("%d 小时内可下线", hours))
		check(renderReprintCard(j, opsCardPublished, end, ""), feishuCardActionUnpublish, "")
	}
	end := published.Add(defaultPublishUnpublishWindowHours * time.Hour)
	check(buildFlashCard(f, end.Add(-time.Second), f.siteName()), flashCardActionUnpublish, fmt.Sprintf("%d 小时内可下线", defaultPublishUnpublishWindowHours))
	check(buildFlashCard(f, end, f.siteName()), flashCardActionUnpublish, "")
	j.AutoPublished, j.UnpublishWindowHours, f.AutoPublished = true, autoReprintUnpublishHours, true
	check(renderReprintCard(j, opsCardPublished, end.Add(24*time.Hour), ""), feishuCardActionUnpublish, "下线不限时间")
	check(buildFlashCard(f, end.Add(24*time.Hour), f.siteName()), flashCardActionUnpublish, "下线不限时间")
}

func TestOpsCardControls(t *testing.T) {
	want := map[string][]string{
		"转载-1-待审":       {`"action":"approve"`, `"action":"reject"`, "review_version", "校对提示", "ops_approve_form_764", "ops_approve_note_764", "ops_approve_submit_764", "ops_form_764", "ops_reject_note_764", "ops_submit_764", `"max_length":300`},
		"转载-2-填写不发原因":   {"ops_approve_form_764", "ops_approve_note_764", "ops_form_764", "ops_reject_note_764", "ops_submit_764", `"action":"approve"`, `"action":"reject"`, `"max_length":300`, "review_version"},
		"转载-3-已发布":      {`"action":"update_latest"`, "update_latest_version", "更新到最新？", "lifecycle_version", "ops_basis"},
		"转载-4-没发成":      {`"action":"retry"`, "封面图尺寸不合要求"},
		"转载-7-已下线":      {`"action":"republish"`, "lifecycle_version"},
		"转载-补-已有隐藏稿可重试": {`"action":"retry"`},
		"转载-补-风险阻断":     {"force_approve", "无视风险阻断，强制发布？"},
		"快讯-1-待审":       {"flash_approve", "flash_edit", "ops_reason_41", "flash_reject", "ops_basis", "ops_feedback"},
		"快讯-2-已发布":      {"flash_unpublish", "https://www.foodtalks.cn/flash/902"},
		"快讯-4-没发成":      {"flash_retry", "flash_reject"},
		"快讯-补-官网未公开":    {"flash_retry", "重新核对"},
		"快讯-9-修改":       {"flash_title", "flash_body", "flash_form_41", "flash_save_41", "flash_cancel_41"},
		"快讯-补-改好后检查":    {opsExampleName, "改好了"},
	}
	for _, sample := range opsExamples(t) {
		raw := cardJSON(t, sample.card)
		for _, part := range want[sample.file] {
			if !strings.Contains(raw, part) {
				t.Errorf("%s 缺少 %s", sample.file, part)
			}
		}
		delete(want, sample.file)
		switch sample.file {
		case "转载-1-待审":
			if !strings.Contains(raw, publishPreviewURL(764)) || strings.Contains(raw, "ops_basis") || strings.Contains(raw, "查看依据") || strings.Contains(raw, "ops_feedback_form_") || strings.Contains(raw, "reject_open") {
				t.Error("待审应直接展示双行发布/不发输入框、去掉查看依据与独立折叠反馈")
			}
		case "转载-2-填写不发原因":
			if strings.Contains(raw, "ops_basis") || strings.Contains(raw, "查看依据") || strings.Contains(raw, "reject_open") {
				t.Error("不发原因视图已合并为常显双行，不应带查看依据或旧切换按钮")
			}
		case "转载-补-已发布-无更新入口":
			if strings.Contains(raw, "update_latest") {
				t.Error("无原文不应有更新入口")
			}
		case "快讯-补-官网未公开":
			assertFlashNotPublicCard(t, sample.card, true)
		case "快讯-补-下线失败", "快讯-补-重新检查失败":
			if !strings.Contains(raw, "flash_retry") || strings.Contains(raw, "重试发布") {
				t.Error("非发布步骤失败要显示原有的重试操作")
			}
		case "快讯-补-人工来稿":
			if strings.Contains(raw, "ops_reason_") || !strings.Contains(raw, "flash_reject") || !strings.Contains(raw, "flash_approve") {
				t.Error("人工稿直接显示发布和不发")
			}
		}
	}
	if len(want) != 0 {
		t.Fatalf("少了应核对控件的卡片 %v", want)
	}
}

func TestOpsCardFullTitleAndCover(t *testing.T) {
	j := opsExampleReprint(publishStageAwaitingReview)
	j.Title = strings.Repeat("长标题", 60) + "完整的末尾"
	for _, cover := range []string{"", "img_v3_cover"} {
		j.ReviewCoverImgKey = cover
		card := buildReprintCard(j, opsAwaiting)
		hero := card["body"].(map[string]any)["elements"].([]any)[0].(map[string]any)
		if hero["tag"] != "interactive_container" || hero["has_border"] != true || hero["corner_radius"] != "10px" {
			t.Fatalf("待审转载首块应为圆角细外框稿件卡片：%v", hero)
		}
		items := hero["elements"].([]any)
		topCols := items[0].(map[string]any)["columns"].([]any)
		if cover == "" && len(topCols) != 1 || cover != "" && (len(topCols) != 2 || !strings.Contains(cardJSON(t, items[0].(map[string]any)), "72px 72px")) {
			t.Fatal("封面尺寸或占位不对")
		}
		if !strings.Contains(cardJSON(t, items[0].(map[string]any)), j.Title) {
			t.Fatal("标题被截短或未完整展示")
		}
		footerRaw := cardJSON(t, items[len(items)-1].(map[string]any))
		if !strings.Contains(footerRaw, "预览成稿") || !strings.Contains(footerRaw, "查看原文") {
			t.Fatal("预览成稿与查看原文应排在稿件卡底栏")
		}
	}
}
