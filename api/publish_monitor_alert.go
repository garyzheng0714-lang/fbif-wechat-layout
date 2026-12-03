package main

import (
	"fmt"
	"strings"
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
	elements := []any{map[string]any{"tag": "div", "text": feishuPlainText(summary)}}
	if len(details) > 0 {
		elements = append(elements,
			map[string]any{"tag": "hr"},
			map[string]any{"tag": "div", "text": feishuPlainText(strings.Join(details, "\n"))},
		)
	}
	return map[string]any{
		"schema": "2.0",
		"header": map[string]any{
			"template": statusInfo.color,
			"title":    feishuPlainText("公众号监控" + statusInfo.label),
			"subtitle": feishuPlainText(sourceLabel),
		},
		"body": map[string]any{"elements": elements},
	}, nil
}

func cleanPublishMonitorAlertField(value string, maxRunes int) string {
	return truncateRunes(strings.Join(strings.Fields(value), " "), maxRunes)
}
