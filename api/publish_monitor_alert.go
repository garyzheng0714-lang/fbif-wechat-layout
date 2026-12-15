package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/plaintext"
)

type publishMonitorAlertRequest struct {
	Source  string   `json:"source"`
	Status  string   `json:"status"`
	Summary string   `json:"summary"`
	Details []string `json:"details,omitempty"`
}

var publishMonitorAlertSources = map[string]string{
	"watchdog":        "独立看门狗",
	"wechat-official": "微信官方数据服务",
	"github-watchdog": "GitHub 外部看门狗",
}

var publishMonitorAlertStatuses = map[string]struct{ label, color string }{
	"critical":  {"异常", "red"},
	"recovery":  {"恢复", "green"},
	"heartbeat": {"每日心跳", "blue"},
	"drill":     {"故障演练", "orange"},
}

// publishMonitorAlertCard 把监控端交来的结构化告警排成飞书卡片（告警一律发卡片）。
// 摘要和明细来自别的服务，只当纯文字显示，不按 Markdown 解释。
func publishMonitorAlertCard(input publishMonitorAlertRequest) (map[string]any, error) {
	source := cleanPublishMonitorAlertField(input.Source, 64)
	status := cleanPublishMonitorAlertField(input.Status, 64)
	summary := cleanPublishMonitorAlertField(input.Summary, 500)
	sourceLabel, sourceOK := publishMonitorAlertSources[source]
	statusInfo, statusOK := publishMonitorAlertStatuses[status]
	if !sourceOK || !statusOK || summary == "" {
		return nil, fmt.Errorf("invalid monitoring alert")
	}
	details := make([]string, 0, 20)
	for _, detail := range input.Details {
		if len(details) == 20 {
			break
		}
		if cleaned := cleanPublishMonitorAlertField(detail, 300); cleaned != "" {
			details = append(details, cleaned)
		}
	}
	card := publishMonitorAlertCardWith(statusInfo.label, statusInfo.color, sourceLabel, summary, details, 0)
	// 飞书一条消息的请求体最多 30 KB；按真正发出去的大小算，放不下就从后往前少放明细，标题和摘要一定保住。
	for omitted := 1; publishMonitorAlertWireBytes(card) > publishMonitorAlertMaxBytes && omitted <= len(details); omitted++ {
		card = publishMonitorAlertCardWith(statusInfo.label, statusInfo.color, sourceLabel, summary, details[:len(details)-omitted], omitted)
	}
	return card, nil
}

// 留出收件人、消息类型等字段的余量，卡片本身按 25 KB 算。
const publishMonitorAlertMaxBytes = 25 << 10

// publishMonitorAlertWireBytes 卡片放进消息请求体后的大小：卡片先序列化成字符串，再作为 content 字段序列化一次。
func publishMonitorAlertWireBytes(card map[string]any) int {
	inner, _ := json.Marshal(card)
	outer, _ := json.Marshal(string(inner))
	return len(outer)
}

func publishMonitorAlertCardWith(label, color, sourceLabel, summary string, details []string, omitted int) map[string]any {
	lines := append([]string{}, details...)
	if omitted > 0 {
		lines = append(lines, fmt.Sprintf("还有 %d 条明细太长没放下", omitted))
	}
	elements := []any{map[string]any{"tag": "div", "text": feishucard.PlainText(summary)}}
	if len(lines) > 0 {
		elements = append(elements,
			map[string]any{"tag": "hr"},
			map[string]any{"tag": "div", "text": feishucard.PlainText(strings.Join(lines, "\n"))},
		)
	}
	return map[string]any{
		"schema": "2.0",
		"header": map[string]any{
			"template": color,
			"title":    feishucard.PlainText("公众号监控" + label),
			"subtitle": feishucard.PlainText(sourceLabel),
		},
		"body": map[string]any{"elements": elements},
	}
}

func cleanPublishMonitorAlertField(value string, maxRunes int) string {
	return plaintext.TruncateRunes(strings.Join(strings.Fields(value), " "), maxRunes)
}

func registerPublishMonitorAlertRoutes(mux *http.ServeMux, p *publishPipeline) {
	mux.HandleFunc("POST /api/publish/monitor-alert", withServiceToken(func(w http.ResponseWriter, r *http.Request) {
		var req publishMonitorAlertRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid monitoring alert")
			return
		}
		card, err := publishMonitorAlertCard(req)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if p.monitorNotify == nil {
			writeError(w, http.StatusServiceUnavailable, "monitoring private reporter is not configured")
			return
		}
		if err := p.monitorNotify(r.Context(), card); err != nil {
			writeError(w, http.StatusBadGateway, "monitoring alert delivery failed")
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"delivered": true})
	}))
}
