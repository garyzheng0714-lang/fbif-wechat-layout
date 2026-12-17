package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func exportCardFixture(t *testing.T, dir, name string, card any) {
	t.Helper()
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	raw, err := json.MarshalIndent(card, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name+".json"), append(raw, '\n'), 0644); err != nil {
		t.Fatal(err)
	}
}

// OPS_CARD_CONTROL_DIR 指定目录时才生成其他流程的对照卡，不重写仓库里的样卡。
func TestExportOpsCardControls(t *testing.T) {
	dir := os.Getenv("OPS_CARD_CONTROL_DIR")
	if dir == "" {
		t.Skip("未指定对照卡目录")
	}
	t.Setenv("AUTH_SESSION_SECRET", "offline-card-fixture")
	t.Setenv("WECHAT_UPLOAD_ORIGIN", "https://layout.example.com")
	for name, card := range cardGoldenCases() {
		if strings.HasPrefix(name, "article-") || strings.HasPrefix(name, "contrib-") || name == "ops-spotcheck" {
			exportCardFixture(t, dir, name, card)
		}
	}
	for _, stage := range []string{publishStagePublicizing, publishStageOffline, publishStageRejected, publishStageFailed, publishStageReconciliationRequired} {
		exportCardFixture(t, dir, "article-"+stage, buildReviewCardForCurrentState(cardGoldenArticle(106, stage)))
	}
	setTestExternalAccounts(t, testArticleAccount(testToutiaoAccountID, "toutiao", false), testArticleAccount(testBaijiaAccountID, "baijiahao", false))
	j := cardGoldenArticle(107, publishStagePublished)
	j.FoodTalksNewsID, j.PublicationAction = 7001, publishPublicationActionPublish
	exportCardFixture(t, dir, "article-distribution", buildReviewBatchCardWithIcons([]publishJob{j}, reviewCardTestIconKeys(t)))
}
