package main

import (
	"context"
	"strings"
	"testing"
)

func TestUploadExternalCoverRejectsInvalidReplacementTitle(t *testing.T) {
	setTestDistributionAccounts(t)
	stubDistributionImageSize(t, map[string][2]int{"https://cdn.example.com/a.jpg": {300, 200}})
	env := newPublishTestEnv(t)
	robot := useFakeRobot(env)
	uploads := 0
	env.pipeline.externalCoverStore = func(_ context.Context, name string, body []byte) (string, error) {
		uploads++
		return "https://cdn.example.com/uploaded/" + name, nil
	}
	job := createLongTitleDistributionJob(t, env, "site:cover-invalid-edit")
	const actor = "ou_reviewer_1"
	if _, err := env.pipeline.requestExternalDistribution(job.ID, actor, publishExternalDistributionCardVersion(job)); err != nil {
		t.Fatal(err)
	}
	fixed := "这是已经修订并保存的合规标题"
	updated, err := env.pipeline.submitExternalDraftEdit(job.ID, testToutiaoAccountID, externalDraftEdit{Title: &fixed}, actor)
	if err != nil {
		t.Fatal(err)
	}
	before := mustDraft(t, updated, testToutiaoAccountID)
	if len(before.Issues) != 1 || before.Issues[0].Field != publishExternalIssueCover || before.Title != fixed {
		t.Fatalf("预期只剩封面待改：%+v", before)
	}

	saves := len(robot.saves)
	bad, summary := strings.Repeat("超", 40), "本次新摘要"
	for _, edit := range []externalDraftEdit{{Title: &bad}, {Title: &bad, Summary: &summary}} {
		_, _, err := env.pipeline.uploadExternalCover(t.Context(), job.ID, testToutiaoAccountID, testPNG(t, 900, 600), edit, actor)
		if err == nil || !strings.Contains(err.Error(), "标题最多") {
			t.Fatalf("应当返回本次标题错误，得到 %v", err)
		}
		after := mustDraft(t, mustJob(t, env, job.ID), testToutiaoAccountID)
		if uploads != 0 || len(robot.saves) != saves || after.Title != fixed || after.Summary != before.Summary ||
			after.CoverURL != before.CoverURL || len(after.Issues) != 1 || after.Issues[0].Field != publishExternalIssueCover {
			t.Fatalf("不应转存、改稿或同步：uploads=%d saves=%d draft=%+v", uploads, len(robot.saves), after)
		}
	}
}
