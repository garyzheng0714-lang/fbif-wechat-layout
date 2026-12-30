package main

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
	"fbif-wechat-layout/api/internal/riskcheck"
)

// 按历史文件格式生成真实的旧值，不调用当前版本的指纹函数。
func historicalDraftFingerprint(d foodtalks.NewsDetail, format string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d\x00%s\x00%s", d.PublishStatus, d.Title, d.Content)))
	if format == "hex" {
		return hex.EncodeToString(sum[:])
	}
	return fmt.Sprintf("nd1:%016x:", d.ID) + base64.RawURLEncoding.EncodeToString(sum[:])
}

// 旧任务把写后读回的改稿当成基准。先写旧文件，再让任务库重新读取，不能依赖新建稿逻辑。
func historicalDraftFile(t *testing.T, env *contribTestEnv, format, path, edit string) contribJob {
	t.Helper()
	p := env.p
	sub := env.sub(t, 1, " 投稿原题 ")
	j := contribJob{
		ID: 1, DraftID: sub.DraftID, Version: sub.Version, Hash: sub.Hash, Member: sub.Member,
		Content: sub.Content, Images: sub.Images, Videos: sub.Videos, CreatedAt: p.store.stamp(),
		StagedVersion: 1, Stage: contribStagePublishing, CardBatch: 1, CardVersion: 1,
		HTML: "<p>投稿原文</p>", Risk: &riskcheck.Assessment{},
	}
	j.FinalHash = contribFinalHash(j)
	n, err := p.buildNews(j, foodtalks.PublishStatusDraft, contribReviewURLs(j))
	if err != nil {
		t.Fatal(err)
	}
	switch edit {
	case "title":
		n.Title = "编辑改题"
	case "body":
		n.Content = "<p>编辑改稿</p>"
	case "missing":
		j.HTML, j.FinalHash = "", ""
	case "same":
	default:
		t.Fatal(edit)
	}
	j.NewsID, err = env.site.CreateNews(context.Background(), n)
	if err != nil {
		t.Fatal(err)
	}
	d, err := env.site.GetNews(context.Background(), j.NewsID)
	if err != nil {
		t.Fatal(err)
	}
	j.StagedFingerprint = historicalDraftFingerprint(d, format)
	switch path {
	case "approval":
		j.Stage = contribStageAwaitingReview
	case "resume":
		j.ReviewedBy, j.ReviewedAt = "editor", p.store.stamp()
	case "revision":
		j.Stage = contribStageReturned
	case "swapped":
		// 老进程已换成第二版，恰好与后台改稿相同。它不能证明第一版写过什么。
		j.Version, j.Stage = 2, contribStageStaging
		j.Content.Title, j.HTML = d.Title, d.Content
		j.FinalHash = contribFinalHash(j)
	default:
		t.Fatal(path)
	}
	raw, err := json.Marshal(contribJobDocument{NextID: 2, Jobs: []contribJob{j}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p.store.Path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	got, err := p.store.byID(j.ID)
	if err != nil || got.StagedFingerprint != j.StagedFingerprint || got.Stage != j.Stage || got.NewsID != j.NewsID {
		t.Fatalf("未读回历史文件，阶段 %s，错误 %v", got.Stage, err)
	}
	return got
}

func TestContribHistoricalDraft(t *testing.T) {
	for _, format := range []string{"hex", "nd1"} {
		for _, path := range []string{"approval", "resume", "revision", "swapped"} {
			for _, edit := range []string{"title", "body", "missing", "same"} {
				t.Run(format+"/"+path+"/"+edit, func(t *testing.T) {
					env := newContribTestEnv(t)
					p := env.p
					// 只在本测试手动推进，避免审批后异步推进与断言竞争。
					p.Stop()
					p.cards = nil
					old := historicalDraftFile(t, env, format, path, edit)
					switch path {
					case "approval":
						if _, err := p.approveWithName(old.ID, old.Version, old.CardBatch, "editor", ""); err != nil {
							t.Fatal(err)
						}
					case "revision":
						if _, changed, err := p.store.submit(env.sub(t, 2, "投稿第二版")); err != nil || !changed {
							t.Fatalf("未收下新版，错误 %v", err)
						}
					}
					p.Advance(old.ID)
					got, err := p.store.byID(old.ID)
					if err != nil {
						t.Fatal(err)
					}
					writes := env.site.snapshot()
					if edit == "same" && path != "swapped" {
						want := contribStagePublished
						if path == "revision" {
							want = contribStageAwaitingReview
						}
						if got.Stage != want || len(writes) != 2 || writes[1].ID != old.NewsID ||
							(path == "revision" && (got.StagedVersion != 2 || writes[1].Title != "投稿第二版")) {
							t.Fatalf("原稿应沿用同号继续，阶段 %s，写入 %d 次，错误 %s", got.Stage, len(writes), got.Error)
						}
						return
					}
					if got.Stage != contribStageFailed || got.RetryAt != "" || !strings.Contains(got.Error, "核对") ||
						got.NewsID != old.NewsID || got.StagedFingerprint != old.StagedFingerprint || got.PublishIntent != "" ||
						len(writes) != 1 {
						t.Fatalf("应保留历史草稿并提示人工核对，阶段 %s，额外写入 %d 次，提示 %q", got.Stage, len(writes)-1, got.Error)
					}
				})
			}
		}
	}
}
