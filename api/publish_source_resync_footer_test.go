package main

import (
	"context"
	"testing"
	"time"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestResyncUsesFreshWechatSourceName(t *testing.T) {
	current := publishJob{SourceName: "旧来源"}
	candidate := current
	applyWechatSourceMeta(&candidate, publishFetchedArticle{SourceName: "  FBIF 食品创新展 "})
	applyWechatSourceMeta(&candidate, publishFetchedArticle{SourceName: " "})
	ctx := publishRenderContext(context.Background(), foodTalksSiteRuleAccountID, candidate)
	if got := publishSourceNameFromContext(ctx); got != "FBIF 食品创新展" {
		t.Fatal(got)
	}
	applySourceResync(&current, candidate, foodtalks.News{}, time.Now())
	if current.SourceName != "FBIF 食品创新展" {
		t.Fatal(current.SourceName)
	}
}
