package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/riskcheck"
)

// TestFlashCardFoldsConfirmedRiskItemsFourToTen 快讯卡和客户投稿卡一样照红线 35 收风险：首屏 3 条已证实的，
// 第 4 至 10 条已证实的和最多 6 条待核折叠起来（B4：原先第 4 条起的已证实问题直接丢了，只剩一句「另有 N 条待核」）。
func TestFlashCardFoldsConfirmedRiskItemsFourToTen(t *testing.T) {
	risk := riskcheck.Assessment{Level: riskcheck.LevelWarning, Headline: "数字对不上"}
	for i := 1; i <= 12; i++ {
		risk.Items = append(risk.Items, riskcheck.Item{Category: riskcheck.CategoryNumber, Level: riskcheck.LevelWarning,
			Certainty: riskcheck.CertaintyConfirmed, Evidence: "原句", Reason: "已证实问题" + itoa(int64(i)) + "号"})
	}
	for i := 1; i <= 8; i++ {
		risk.Items = append(risk.Items, riskcheck.Item{Category: riskcheck.CategoryDataSource, Level: riskcheck.LevelWarning,
			Evidence: "存疑句", Reason: "待核提示" + itoa(int64(i)) + "号"})
	}
	job := flashJob{ID: 3, FoodTalksSite: foodTalksMain.name, Stage: flashStageAwaitingReview, Version: 1,
		Draft:  &flashDraft{Title: "标题", Body: []string{"正文"}},
		Checks: &flashChecks{Version: 1, Risk: risk}}
	card := buildFlashCard(job, time.Now(), "FoodTalks 测试站")
	raw, _ := json.Marshal(card)

	var firstScreen string
	var fold map[string]any
	for _, el := range card["body"].(map[string]any)["elements"].([]any) {
		m := el.(map[string]any)
		if m["tag"] == "collapsible_panel" {
			fold = m
			continue
		}
		if text, ok := m["text"].(map[string]any); ok && strings.HasPrefix(text["content"].(string), "**风险检查**") {
			firstScreen = text["content"].(string)
		}
	}
	for i := 1; i <= 3; i++ {
		if !strings.Contains(firstScreen, "已证实问题"+itoa(int64(i))+"号") {
			t.Fatalf("首屏要写前 3 条已证实的，缺第 %d 条：%s", i, firstScreen)
		}
	}
	if strings.Contains(firstScreen, "已证实问题4号") || strings.Contains(firstScreen, "另有") {
		t.Fatalf("首屏只写 3 条，其余折叠：%s", firstScreen)
	}
	if fold == nil {
		t.Fatalf("第 4 条起的已证实问题和待核提示要折叠在卡上：%s", raw)
	}
	folded, _ := json.Marshal(fold)
	for i := 4; i <= 10; i++ {
		if !strings.Contains(string(folded), "已证实问题"+itoa(int64(i))+"号") {
			t.Fatalf("折叠区缺第 %d 条已证实问题：%s", i, folded)
		}
	}
	for i := 1; i <= 6; i++ {
		if !strings.Contains(string(folded), "待核提示"+itoa(int64(i))+"号") {
			t.Fatalf("折叠区缺第 %d 条待核提示：%s", i, folded)
		}
	}
	if strings.Contains(string(raw), "已证实问题11号") || strings.Contains(string(raw), "待核提示7号") {
		t.Fatalf("已证实的最多 10 条、待核最多 6 条：%s", raw)
	}
	if !strings.Contains(string(folded), "另有 13 条待核") {
		t.Fatalf("折叠条标题写折起来的条数：%s", folded)
	}
}
