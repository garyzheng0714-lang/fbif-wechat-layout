package main

import (
	"cmp"
	"fmt"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/beijing"
)

// 只从进过正式站运营群审核的任务取值。稿件可以改标题，转载和快讯的任务号也会撞号。
type reviewTableRow struct {
	key, kind, title, original, source string
	entered, published, link           string
	result, reason                     string
}

const (
	approvedWithoutNote = "审核通过，未记录理由"
	manualWithoutNote   = "后台手动发布，未记录理由"
	notRecorded         = "未记录理由"
)

func (j publishJob) reviewTableRow(chat string) reviewTableRow {
	if chat == "" || !reprintOpsLine.owns(j) || j.retiredOps() ||
		j.ReviewEnteredAt == "" || j.cardTarget().sentTo != chat || reviewCardMessageID(j, chat) == "" {
		return reviewTableRow{}
	}
	row := reviewTableRow{
		key: fmt.Sprintf("转载-%d", j.ID), kind: "转载", title: j.Title, original: j.SourceURL, source: j.SourceName,
		entered: j.ReviewEnteredAt, published: j.PublishedAt, link: j.ArticleURL,
	}
	row.decide(j.reprintCardState(), j.opsRecord, j.ReviewedBy, j.ReviewedAt, j.PublicationAction == publishPublicationActionManualCMS)
	if j.Stage == publishStageSupersededDuplicate || j.Stage == publishStageAbandoned {
		row.reason = reprintClosedText(j)
	}
	return row
}

func (j flashJob) reviewTableRow(chat string) reviewTableRow {
	if chat == "" || j.retiredOps() || j.CardChatID != chat || j.CardMessageID == "" || j.ReviewEnteredAt == "" || j.Draft == nil {
		return reviewTableRow{}
	}
	row := reviewTableRow{
		key: fmt.Sprintf("快讯-%d", j.ID), kind: "快讯", title: j.Draft.Title, original: cmp.Or(j.SourceURL, j.Draft.Source.URL), source: j.Draft.Source.Name,
		entered: j.ReviewEnteredAt, published: j.PublishedAt, link: j.FlashURL,
	}
	row.decide(j.flashCardState(), j.opsRecord, j.ReviewedBy, j.ReviewedAt, false)
	if j.Stage == flashStageSkipped && j.SkipReason != "" {
		row.reason = j.SkipReason
	}
	return row
}

// 发稿与卡片仍用同一套状态判定。只有本次审核留下的意见才算理由，不能拿选稿依据或风险检查来补。
func (r *reviewTableRow) decide(state opsCardState, record opsRecord, by, at string, manual bool) {
	var note string
	action := publishReviewApprove
	if state == opsClosed || state == opsRejected {
		action = publishReviewReject
	}
	for i := len(record.History) - 1; i >= 0; i-- {
		a := record.History[i]
		if by != "" && at != "" && a.By == by && a.At == at && a.Action == action {
			note = a.Reason
			break
		}
	}
	r.result = "待核实"
	switch state {
	case opsAwaiting:
		r.result = "待审核"
	case opsCardPublished:
		if r.link == "" || r.published == "" {
			r.reason, r.published, r.link = note, "", ""
			return
		}
		r.result = "已发布"
		switch {
		case note != "":
			r.reason = note
		case manual:
			r.reason = manualWithoutNote
		case record.AutoPublished:
			r.reason = "系统自动发布"
		default:
			r.reason = approvedWithoutNote
		}
		return
	case opsRejected:
		if by != "" && !strings.HasPrefix(by, "system:") {
			r.result = "决定不发"
			label := reasonLabel(record.RejectReason)
			r.reason = cmp.Or(record.RejectNote, label, notRecorded)
			if record.RejectNote != "" && label != "" && label != "其他" && !strings.Contains(r.reason, label) {
				r.reason = label + "，" + record.RejectNote
			}
		}
	case opsClosed:
		r.result, r.reason = "系统关闭", notRecorded
		if by == publishStaleCleanupActor {
			r.reason = cmp.Or(note, staleReviewReason)
			if r.reason == timedOutReviewReason() {
				r.result = "超时关闭"
			}
		}
	case opsOffline:
		r.result, r.reason = "已下线", cmp.Or(reasonLabel(record.UnpublishReason), notRecorded)
	case opsProgress:
		r.result, r.reason = "发布中", note
	case opsFailed, opsRepublishFailed:
		r.result, r.reason = "发布失败", note
	case opsUncertain:
		r.reason = note
	}
	r.published, r.link = "", ""
}

type tableLink struct {
	Text string `json:"text"`
	Link string `json:"link"`
}

func (r reviewTableRow) fields() (map[string]any, error) {
	entered, err := time.Parse(time.RFC3339, r.entered)
	if err != nil || r.title == "" || r.original == "" {
		return nil, fmt.Errorf("%s 缺少送审时间、标题或原文链接", r.key)
	}
	fields := map[string]any{
		"审核编号": r.key, "标题": tableLink{r.title, r.original}, "类型": r.kind, "来源": r.source, "送审时间": entered.UnixMilli(),
		"结果": r.result, "理由": r.reason, "发布稿": nil,
	}
	if r.result == "已发布" {
		published, err := time.Parse(time.RFC3339, r.published)
		if err != nil {
			return nil, fmt.Errorf("%s 发布时间无效", r.key)
		}
		fields["发布稿"] = tableLink{published.In(beijing.Zone).Format("2006-01-02 15:04"), r.link}
	}
	return fields, nil
}
