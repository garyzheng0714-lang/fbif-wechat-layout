package main

// contrib_http.go — 客户投稿的接口。每条线一个投稿系统专用入口，只听本机（框架方案 9.2：单独的钥匙、单独的回环端口）：
// 测试线 127.0.0.1:9011、口令 CONTRIB_L_TOKEN，正式线 127.0.0.1:9012、口令 CONTRIB_PROD_L_TOKEN（contrib_line.go），
// 鉴权头 X-Contrib-Token。约定以投稿系统仓库 docs/接口.md「S 和 L 之间」为准：
//
//	POST /api/contrib/v1/render                       {content,member} → {html,hash}，只排版、不建单
//	POST /api/contrib/v1/submissions                  交冻结的一版 → {status}
//	GET  /api/contrib/v1/submissions/{draftId}        对账：和状态回调同一份
//	GET  /api/contrib/v1/submissions/{draftId}/final  最终稿 {html,version,hash}
//
// 这是红线 33 的第四个例外：只收结构化正文块（白名单，contrib_content.go），不收 HTML；原来两个机器入口一字不动。
// 资讯和客户快讯（content.kind 为 flash，2026-12-14）走同样四个接口；快讯换成资讯或反过来交新版本回 409 kind_changed。
// 主服务上另有两条给人用的：GET /preview/contrib/{line}/{id}（卡片上的预览，签名绑线名和版本）、
// GET|POST /api/publish/contrib-jobs/{line}/{id}[/retry]（管理员看、重跑）。

import (
	"context"
	"crypto/hmac"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	contribTokenHeader = "X-Contrib-Token"
	contribMaxBody     = 4 << 20 // 投稿系统一篇稿内容 2 兆以内
)

var contribDraftIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// newContribPipelineFromEnv 装一条线（口令、回调钥匙由 installContribLines 先核过）。
func newContribPipelineFromEnv(p *publishPipeline, line contribLine, publishPath string) *contribPipeline {
	cp := newContribPipeline(line, newContribJobStore(line, line.jobsPath(publishPath)))
	if chat := foodTalksAutoOpsChatID(); chat != "" {
		cp.cards = flashCardSender{chat: chat, notifier: func() (*feishuNotifier, error) {
			settings, apps, err := p.deliverySettings.resolve()
			if err != nil {
				return nil, err
			}
			return p.configuredReviewNotifier(settings, apps, chat)
		}}
	} else {
		cp.logf("没配 %s，投稿不发审核卡，稿子停在待审核", foodTalksAutoOpsChatEnv)
	}
	if _, err := cp.site(); err != nil {
		cp.logf("%v；收稿、排版照做，到写草稿那步会失败", err)
	}
	cp.logf("客户投稿这条线已开，发到 %s，任务库 %s，投稿系统入口 %s", line.label, cp.store.path, line.listenAddr)
	return cp
}

func contribError(w http.ResponseWriter, status int, code, message string) {
	body := map[string]string{"error": code}
	if message != "" {
		body["message"] = message
	}
	writeJSON(w, status, body)
}

// contribHandler 一条线的投稿系统专用入口（只挂在这条线的本机端口上），只认这条线的口令。
func contribHandler(cp *contribPipeline) http.Handler {
	mux := http.NewServeMux()
	auth := func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			want := cp.line.token()
			got := strings.TrimSpace(r.Header.Get(contribTokenHeader))
			if want == "" || len(got) != len(want) || subtle.ConstantTimeCompare([]byte(got), []byte(want)) != 1 {
				contribError(w, http.StatusUnauthorized, "unauthorized", "")
				return
			}
			next(w, r)
		}
	}
	mux.HandleFunc("POST /api/contrib/v1/render", auth(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Content json.RawMessage `json:"content"`
			Member  contribMember   `json:"member"`
		}
		if !contribDecode(w, r, &req) {
			return
		}
		c, err := parseContribContent(req.Content, contribRefPlaceholder)
		if err != nil {
			contribError(w, http.StatusBadRequest, "invalid_content", err.Error())
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		out, err := cp.render(ctx, c, req.Member, contribRefPlaceholder)
		if err != nil {
			cp.logf("排版预览失败：%v", err)
			contribError(w, http.StatusServiceUnavailable, "render_failed", "")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"html": out.HTML, "hash": out.OutputHash})
	}))
	mux.HandleFunc("POST /api/contrib/v1/submissions", auth(func(w http.ResponseWriter, r *http.Request) {
		if publishWorkersPaused() {
			contribError(w, http.StatusServiceUnavailable, "paused", "排版工具正在部署，稍后再交")
			return
		}
		var req struct {
			DraftID string                  `json:"draftId"`
			Version int                     `json:"version"`
			Hash    string                  `json:"hash"`
			Member  contribMember           `json:"member"`
			Content json.RawMessage         `json:"content"`
			Images  map[string]contribImage `json:"images"`
			Videos  map[string]contribVideo `json:"videos"`
		}
		if !contribDecode(w, r, &req) {
			return
		}
		if !contribDraftIDRe.MatchString(req.DraftID) || req.Version < 1 || strings.TrimSpace(req.Member.ID) == "" ||
			strings.TrimSpace(req.Member.Company) == "" {
			contribError(w, http.StatusBadRequest, "bad_request", "draftId、version、member.id、member.company 都要有")
			return
		}
		c, err := parseContribContent(req.Content, contribRefStored)
		if err != nil {
			contribError(w, http.StatusBadRequest, "invalid_content", err.Error())
			return
		}
		if c.hash() != req.Hash {
			contribError(w, http.StatusBadRequest, "hash_mismatch", "")
			return
		}
		if msg := contribImagesMismatch(cp.line, c, req.Images); msg != "" {
			contribError(w, http.StatusBadRequest, "images_mismatch", msg)
			return
		}
		if msg := contribVideosMismatch(cp.line, c, req.Videos); msg != "" {
			contribError(w, http.StatusBadRequest, "videos_mismatch", msg)
			return
		}
		if reason := c.missing(); reason != "" {
			contribError(w, http.StatusBadRequest, "incomplete", reason)
			return
		}
		job, _, err := cp.submit(contribSubmission{DraftID: req.DraftID, Version: req.Version, Hash: req.Hash,
			Member: req.Member, Content: c, Images: req.Images, Videos: req.Videos})
		switch {
		case errors.Is(err, errContribVersionConflict), errors.Is(err, errContribStaleVersion), errors.Is(err, errContribNotReturned),
			errors.Is(err, errContribKindChanged):
			contribError(w, http.StatusConflict, err.Error(), "")
			return
		case err != nil:
			cp.logf("收稿 %s 第 %d 版存不上：%v", req.DraftID, req.Version, err)
			contribError(w, http.StatusInternalServerError, "internal", "")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": contribStatus(job)})
	}))
	mux.HandleFunc("GET /api/contrib/v1/submissions/{draftId}", auth(func(w http.ResponseWriter, r *http.Request) {
		job, ok := contribLookup(w, cp, r.PathValue("draftId"))
		if ok {
			writeJSON(w, http.StatusOK, newContribState(job))
		}
	}))
	mux.HandleFunc("GET /api/contrib/v1/submissions/{draftId}/final", auth(func(w http.ResponseWriter, r *http.Request) {
		job, ok := contribLookup(w, cp, r.PathValue("draftId"))
		if !ok {
			return
		}
		if job.FinalHash == "" {
			contribError(w, http.StatusConflict, "not_ready", "")
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"html": job.HTML, "version": job.Version, "hash": job.FinalHash})
	}))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { contribError(w, http.StatusNotFound, "not_found", "") })
	return mux
}

func contribDecode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, contribMaxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		contribError(w, http.StatusBadRequest, "bad_request", err.Error())
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		contribError(w, http.StatusBadRequest, "bad_request", "请求体只能有一个 JSON 对象")
		return false
	}
	return true
}

func contribLookup(w http.ResponseWriter, cp *contribPipeline, draftID string) (contribJob, bool) {
	if !contribDraftIDRe.MatchString(draftID) {
		contribError(w, http.StatusNotFound, "not_found", "")
		return contribJob{}, false
	}
	job, err := cp.store.byDraft(draftID)
	if errors.Is(err, errContribNotFound) {
		contribError(w, http.StatusNotFound, "not_found", "")
		return contribJob{}, false
	}
	if err != nil {
		contribError(w, http.StatusInternalServerError, "internal", "")
		return contribJob{}, false
	}
	return job, true
}

// contribImagesMismatch images 必须正好是封面和正文用到的那些图，一张不多一张不少，每张地址是这条线投稿站的审稿图、摘要是 64 位十六进制。
func contribImagesMismatch(line contribLine, c contribContent, images map[string]contribImage) string {
	ids := c.imageIDs()
	if len(ids) != len(images) {
		return "图片清单和正文、封面用到的图数量不一样"
	}
	for _, id := range ids {
		img, ok := images[id]
		switch {
		case !ok:
			return "缺图 " + id
		case !line.reviewImageURLAllowed(img.URL):
			return "图 " + id + " 的地址不是投稿系统的审稿图"
		case !contribSHA256Re.MatchString(img.SHA256):
			return "图 " + id + " 的 sha256 不对"
		case img.Width < 1 || img.Height < 1:
			return "图 " + id + " 没有尺寸"
		}
	}
	return ""
}

// contribVideosMismatch videos 必须正好是正文里的那些视频，一个不多一个不少；地址取法同图（这条线投稿站的审稿地址），
// 大小在投稿系统的上限以内。
func contribVideosMismatch(line contribLine, c contribContent, videos map[string]contribVideo) string {
	ids := c.videoIDs()
	if len(ids) != len(videos) {
		return "视频清单和正文用到的视频数量不一样"
	}
	for _, id := range ids {
		v, ok := videos[id]
		switch {
		case !ok:
			return "缺视频 " + id
		case !line.reviewImageURLAllowed(v.URL):
			return "视频 " + id + " 的地址不是投稿系统的审稿地址"
		case !contribSHA256Re.MatchString(v.SHA256):
			return "视频 " + id + " 的 sha256 不对"
		case v.Size < 1 || v.Size > contribVideoMaxBytes:
			return "视频 " + id + " 的大小不对（200 兆以内）"
		case v.Width < 1 || v.Height < 1:
			return "视频 " + id + " 没有尺寸"
		}
	}
	return ""
}

var contribSHA256Re = regexp.MustCompile(`^[0-9a-f]{64}$`)

// serve 每条装上的线开它的本机端口：只给投稿系统。起不来只记日志，不拖主服务。
func (ls contribLines) serve() []*http.Server {
	var servers []*http.Server
	for _, cp := range ls {
		servers = append(servers, serveContribListener(cp))
	}
	return servers
}

func serveContribListener(cp *contribPipeline) *http.Server {
	srv := newHTTPServer(cp.line.listenAddr, contribHandler(cp))
	go func() {
		// 端口一时被占（上一个进程还没退干净）就退避再试，不让入口一直不开；关服务后 ErrServerClosed 退出。
		for delay := time.Second; ; delay = min(delay*2, time.Minute) {
			err := srv.ListenAndServe()
			if err == nil || errors.Is(err, http.ErrServerClosed) {
				return
			}
			cp.logf("WARN 投稿系统入口 %s 起不来，%s 后再试：%v", cp.line.listenAddr, delay, err)
			time.Sleep(delay)
		}
	}()
	return srv
}

func registerContribRoutes(mux *http.ServeMux, p *publishPipeline, auth *authService) {
	mux.HandleFunc("GET /preview/contrib/{line}/{id}", func(w http.ResponseWriter, r *http.Request) {
		cp := p.contrib.byName(r.PathValue("line"))
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		version, verr := strconv.Atoi(r.URL.Query().Get("v"))
		if cp == nil || err != nil || verr != nil || id <= 0 {
			http.NotFound(w, r)
			return
		}
		want := contribPreviewSig(cp.line.name, id, version)
		got := r.URL.Query().Get("t")
		if want == "" || got == "" || !hmac.Equal([]byte(got), []byte(want)) {
			http.NotFound(w, r)
			return
		}
		job, err := cp.store.byID(id)
		if err != nil || job.Version != version || job.HTML == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		if job.NewsID > 0 && job.StagedVersion == job.Version {
			if site, serr := cp.site(); serr == nil {
				if tok, terr := site.PreviewToken(r.Context(), job.NewsID); terr == nil {
					if target, uerr := officialPublishPreviewURL(cp.frontURL(), job.NewsID, tok); uerr == nil {
						http.Redirect(w, r, target, http.StatusFound)
						return
					}
				} else {
					cp.logf("WARN #%d 官方预览 token 铸造失败，回落本地预览页：%v", id, terr)
				}
			}
		}
		body, err := withContribMediaURLs(job.HTML, contribReviewURLs(job))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src https: data:; media-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = io.WriteString(w, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>`+
			html.EscapeString(job.Content.Title)+`</title></head><body style="margin:0;background:#fff"><main style="max-width:680px;margin:0 auto;padding:24px 16px"><h1 style="font-size:24px;line-height:1.4">`+
			html.EscapeString(job.Content.Title)+`</h1>`+body+`</main></body></html>`)
	})
	mux.HandleFunc("GET /api/publish/contrib-jobs/{line}/{id}", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublishAdmin(w, r, auth) {
			return
		}
		cp, id, ok := contribAdminTarget(w, r, p)
		if !ok {
			return
		}
		job, err := cp.store.byID(id)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	})
	mux.HandleFunc("POST /api/publish/contrib-jobs/{line}/{id}/retry", func(w http.ResponseWriter, r *http.Request) {
		if !requirePublishAdmin(w, r, auth) || !requireDeploymentWritesActive(w) {
			return
		}
		cp, id, ok := contribAdminTarget(w, r, p)
		if !ok {
			return
		}
		job, err := cp.retry(id)
		if err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": job})
	})
}

func contribAdminTarget(w http.ResponseWriter, r *http.Request, p *publishPipeline) (*contribPipeline, int64, bool) {
	cp := p.contrib.byName(r.PathValue("line"))
	if cp == nil {
		writeError(w, http.StatusNotFound, "没有这条投稿线，或它没开（中台没下发这条线的口令和回调钥匙）")
		return nil, 0, false
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "编号不对")
		return nil, 0, false
	}
	return cp, id, true
}
