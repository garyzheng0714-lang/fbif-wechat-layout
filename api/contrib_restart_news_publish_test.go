package main

import (
	"context"
	"errors"
	"testing"

	"fbif-wechat-layout/api/internal/foodtalks"
)

func TestRestartContribNewsPublishKeepsDraftAndIntent(t *testing.T) {
	draft := foodtalks.NewsDetail{PublishStatus: foodtalks.PublishStatusDraft, Title: "资讯", Content: "草稿"}
	draft.ID = 73
	fingerprint := contribNewsDraftFingerprint(draft)
	var j contribJob
	j.Stage, j.FailedStage = contribStageFailed, contribStagePublishing
	j.NewsID, j.Version, j.StagedVersion = 73, 2, 2
	j.StagedFingerprint = fingerprint
	if j.flash() {
		t.Fatal("测试需要资讯投稿")
	}
	t.Run("公开前失败", func(t *testing.T) {
		retry := j
		restartContrib(&retry)
		if retry.Stage != contribStagePublishing || retry.NewsID != j.NewsID ||
			retry.StagedFingerprint != fingerprint || retry.PublishIntent != "" {
			t.Fatalf("重跑丢失了草稿基准或改变了公开意图，阶段 %s，编号 %d，指纹 %q，意图 %q", retry.Stage, retry.NewsID, retry.StagedFingerprint, retry.PublishIntent)
		}
	})
	t.Run("上次公开结果待确认", func(t *testing.T) {
		retry := j
		fingerprint := contribNewsFingerprint(draft) // 旧草稿没有来源标记，仍要按原公开意图认回。
		retry.StagedFingerprint = fingerprint
		published := draft
		published.PublishStatus = foodtalks.PublishStatusPublished
		intent := contribNewsFingerprint(published)
		retry.PublishIntent = intent
		restartContrib(&retry)
		if retry.Stage != contribStagePublishing || retry.NewsID != j.NewsID ||
			retry.StagedFingerprint != fingerprint || retry.PublishIntent != intent {
			t.Fatalf("认回前必须保留草稿基准和公开意图，阶段 %s，编号 %d，指纹 %q，意图 %q", retry.Stage, retry.NewsID, retry.StagedFingerprint, retry.PublishIntent)
		}
	})
}

type restartDraftReader struct {
	contribSiteAPI
	detail foodtalks.NewsDetail
}

func (r restartDraftReader) GetNews(context.Context, int64) (foodtalks.NewsDetail, error) {
	return r.detail, nil
}

func TestCheckUntouchedRequiresRequestedNewsID(t *testing.T) {
	var reader restartDraftReader
	reader.detail.ID = 73
	reader.detail.PublishStatus = foodtalks.PublishStatusDraft
	reader.detail.Title = "相同标题"
	reader.detail.Content = "相同正文"
	var j contribJob
	j.NewsID = 73
	j.Stage = contribStagePublishing
	j.StagedFingerprint = contribNewsDraftFingerprint(reader.detail)
	var pipeline contribPipeline
	if err := pipeline.checkUntouched(context.Background(), reader, j); err != nil {
		t.Fatal(err)
	}
	reader.detail.ID = 74
	if err := pipeline.checkUntouched(context.Background(), reader, j); !errors.Is(err, errContribNeedsPerson) {
		t.Fatalf("读回另一篇同内容资讯，应停止写入并转人工核对，得到 %v", err)
	}
}

func TestContribNewsDraftProvenance(t *testing.T) {
	var reader restartDraftReader
	reader.detail.ID = 73
	reader.detail.PublishStatus = foodtalks.PublishStatusDraft
	reader.detail.Title, reader.detail.Content = "同标题", "后台改成另一篇的正文"
	legacy := contribNewsFingerprint(reader.detail)
	verified := contribNewsDraftFingerprint(reader.detail)
	other := reader.detail
	other.ID++
	if len(verified) != 64 || verified == legacy || verified == contribNewsDraftFingerprint(other) {
		t.Fatal("新草稿基准必须保留长度、区分旧值和同内容的另一稿")
	}
	var j contribJob
	j.NewsID, j.Version, j.StagedVersion = reader.detail.ID, 1, 1
	j.Stage, j.FailedStage = contribStageFailed, contribStagePublishing
	var p contribPipeline
	for _, fp := range []string{contribNewsFingerprint(other), contribNewsDraftFingerprint(other), verified[:len(verified)-1]} {
		retry := j
		retry.StagedFingerprint = fp
		restartContrib(&retry)
		if retry.StagedFingerprint == "" {
			continue
		}
		if err := p.checkUntouched(context.Background(), reader, retry); !errors.Is(err, errContribNeedsPerson) {
			t.Fatalf("无来源、错号或不完整的基准不得允许公开，得到 %v", err)
		}
	}
	j.StagedFingerprint = legacy
	retry := j
	restartContrib(&retry)
	if retry.StagedFingerprint != "" {
		t.Fatal("没有公开意图时，不应凭旧记录重新开放写入")
	}
	j.Stage = contribStagePublishing
	if err := p.checkUntouched(context.Background(), reader, j); err != nil {
		t.Fatalf("未经过重跑的在途旧稿仍须按原规则比对，得到 %v", err)
	}
	j.Stage = contribStageStaging
	if err := p.checkUntouched(context.Background(), reader, j); err != nil {
		t.Fatalf("写下一版草稿仍应核对旧值，得到 %v", err)
	}
	reader.detail.Content = "又改过"
	if err := p.checkUntouched(context.Background(), reader, j); !errors.Is(err, errContribNeedsPerson) {
		t.Fatalf("旧稿已变也不能更新，得到 %v", err)
	}
}

func TestContribDraftBindsReadbackID(t *testing.T) {
	env := newContribTestEnv(t)
	site := restartDraftReader{contribSiteAPI: env.site}
	site.detail.ID = 1
	site.detail.PublishStatus = foodtalks.PublishStatusDraft
	site.detail.Title, site.detail.Content = "资讯", "读回正文"
	env.p.site = func() (contribSiteAPI, error) { return site, nil }
	job, _, err := env.p.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageAwaitingReview)
	if job.NewsID != site.detail.ID || job.StagedFingerprint != contribNewsDraftFingerprint(site.detail) {
		t.Fatalf("核号读回后没有绑定草稿编号，编号 %d，指纹 %q", job.NewsID, job.StagedFingerprint)
	}
}

func TestContribDraftRejectsWrongNewsBeforeFingerprint(t *testing.T) {
	env := newContribTestEnv(t)
	site := restartDraftReader{contribSiteAPI: env.site}
	site.detail.ID = 74
	site.detail.PublishStatus = foodtalks.PublishStatusDraft
	env.p.site = func() (contribSiteAPI, error) { return site, nil }
	job, _, err := env.p.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	job = waitContribStage(t, env.p, job.ID, contribStageFailed)
	if job.NewsID != 1 || job.StagedFingerprint != "" || job.StagedVersion != 0 || env.cards.sentCount() != 0 {
		t.Fatalf("不得用另一篇的读回结果送审，编号 %d，版本 %d，指纹 %q，卡片 %d", job.NewsID, job.StagedVersion, job.StagedFingerprint, env.cards.sentCount())
	}
}

func TestLegacyContribDraftRetryRequiresEvidence(t *testing.T) {
	var j contribJob
	j.Stage, j.FailedStage = contribStageFailed, contribStagePublishing
	j.NewsID, j.Version, j.StagedVersion = 73, 2, 2
	j.StagedFingerprint = contribNewsFingerprint(foodtalks.NewsDetail{ID: 74, Title: "资讯", Content: "草稿", PublishStatus: foodtalks.PublishStatusDraft})
	retry := j
	restartContrib(&retry)
	if retry.StagedFingerprint != "" {
		t.Fatal("没有记录读回稿件编号，重跑不能放行公开")
	}
	j.PublishIntent = "already-attempted"
	retry = j
	restartContrib(&retry)
	if retry.PublishIntent != j.PublishIntent || retry.StagedFingerprint != j.StagedFingerprint {
		t.Fatal("上次公开结果待确认，意图和基准必须保留")
	}
}

type restartPublishSite struct {
	restartDraftReader
	written foodtalks.NewsDetail
	writes  int
}

func (s *restartPublishSite) UpdateNews(_ context.Context, n foodtalks.News) error {
	s.writes++
	s.written = foodtalks.NewsDetail{ID: n.ID, PublishStatus: n.PublishStatus, Title: n.Title, Content: n.Content}
	s.detail = s.written
	s.detail.Content += "（后台已改）"
	return nil
}

func TestRestartContribNewsPublishChecksFirstRead(t *testing.T) {
	env := newContribTestEnv(t)
	site := &restartPublishSite{}
	site.contribSiteAPI = env.site
	env.p.site = func() (contribSiteAPI, error) { return site, nil }
	// 直接入库，手动推进每一步，避免后台调度与测试同时发布。
	job, _, err := env.p.store.submit(env.sub(t, 1, ""))
	if err != nil {
		t.Fatal(err)
	}
	site.detail = foodtalks.NewsDetail{ID: 73, PublishStatus: foodtalks.PublishStatusDraft, Title: job.Content.Title, Content: "<p>A</p>"}
	draft := contribNewsDraftFingerprint(site.detail)
	restart := func(j *contribJob) {
		j.Stage, j.FailedStage = contribStageFailed, contribStagePublishing
		restartContrib(j)
	}
	job, err = env.p.store.Update(job.ID, func(j *contribJob) {
		j.NewsID, j.StagedVersion, j.StagedFingerprint = site.detail.ID, j.Version, draft
		j.HTML = site.detail.Content
		restart(j)
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range []string{"写后首读", "按原意图回查"} {
		if err := env.p.stepPublish(job); !errors.Is(err, errContribNeedsPerson) || site.writes != 1 {
			t.Fatalf("%s发现同号已公开的改稿，应转人工且累计只写一次，得到 %v，写入 %d 次", step, err, site.writes)
		}
		job, err = env.p.store.Update(job.ID, restart)
		if err != nil {
			t.Fatal(err)
		}
		if job.PublishIntent != contribNewsFingerprint(site.written) || job.StagedFingerprint != draft || job.ArticleURL != "" || job.PublishedAt != "" {
			t.Fatalf("%s不能确认改稿或丢失本次公开意图和草稿基准", step)
		}
	}
	site.detail = site.written
	if err := env.p.stepPublish(job); err != nil || site.writes != 1 {
		t.Fatalf("读回原稿应按意图认回且不重写，得到 %v，写入 %d 次", err, site.writes)
	}
	job, err = env.p.store.byID(job.ID)
	if err != nil {
		t.Fatal(err)
	}
	if job.Stage != contribStagePublished || job.StagedFingerprint != job.PublishIntent || job.PublishIntent != contribNewsFingerprint(site.written) {
		t.Fatal("读回原稿后，发布回执必须与原公开意图一致")
	}
}
