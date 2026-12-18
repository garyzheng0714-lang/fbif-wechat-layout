package main

// site_feedback.go — 快讯、自动转载原卡和抽查清单上的「提意见」「补报漏稿」「看入选依据」。
// 2026-12-14 用户授权：编辑的意见只交给资讯订阅单独记账，和发布、不发、下线完全分开。这里不改任务库、
// 不回新卡、不发消息、不碰发稿链，只给点的人一句 toast：确实存上了才说存上，没存上明说、可以再点。
//
// 怎么交：同步签名 POST {FOODTALKS_FEED_BASE_URL}/api/internal/site-feedback，签名、同源规则和密钥
// 都沿用任务状态推送（publish_status_callback.go）。不跟重定向，不排异步队列，不加定时重试；
// 飞书 3 秒内要回 toast，只在 siteFeedbackBudget 里对短暂故障用同一个 webhook-id 有限次重试。
// webhook-id 由飞书事件编号（没有就用这次回调的 token）哈希得来，同一次事件重送得到同一个编号，
// 资讯订阅按它去重；明文编号和 token 都不出本进程。

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"fbif-wechat-layout/api/internal/feishu"
	"fbif-wechat-layout/api/internal/feishucard"
	"fbif-wechat-layout/api/internal/outbound"
)

const (
	siteFeedbackActionOpinion = "ops_feedback"
	siteFeedbackActionBasis   = "ops_basis"
	siteFeedbackActionMissed  = "ops_missed"
	siteFeedbackPreviewBasis  = "ops_preview_basis"
	siteFeedbackPreviewSubmit = "ops_preview_submit_flash"

	siteFeedbackPath          = "/api/internal/site-feedback"
	siteFeedbackNoteMaxRunes  = 300
	siteFeedbackURLMaxBytes   = 2048
	siteFeedbackBasisMaxRunes = 100
	siteFeedbackRespMaxBytes  = 4 << 10
)

var (
	// siteFeedbackBudget 一次点击从收到到回 toast 最多花多久（飞书 3 秒窗口，留出回包的路）。测试可缩短。
	siteFeedbackBudget = 2200 * time.Millisecond
	// reprintApproveFeedbackBudget 待审转载点发布并附带发布理由时，给选稿反馈预留的上限（为后续审批落盘留余量）。
	reprintApproveFeedbackBudget = 1200 * time.Millisecond
	// siteFeedbackRetryDelays 第 N 次失败后隔多久再试；剩下的时间不够就不再试，直接告诉人没存上。
	siteFeedbackRetryDelays = []time.Duration{150 * time.Millisecond, 400 * time.Millisecond}
	siteFeedbackClient      = &http.Client{
		// 3xx 一律算失败、不跟：签过名的请求不送到别处去。
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	// 原卡可选项和回调接受的选项只维护一份（opsLineInfo.opinions）。
	siteFeedbackOpinions       = opsLineOpinions()
	siteFeedbackMissedOpinions = siteFeedbackCodes(siteFeedbackMissedCardOptions)
)

func opsLineOpinions() map[string]map[string]bool {
	out := make(map[string]map[string]bool, len(opsLines))
	for _, line := range opsLines {
		out[line.info().name] = siteFeedbackCodes(line.info().opinions)
	}
	return out
}

func siteFeedbackCodes(options []siteFeedbackOption) map[string]bool {
	codes := make(map[string]bool, len(options))
	for _, opt := range options {
		codes[opt.code] = true
	}
	return codes
}

type siteFeedbackValue struct {
	Line    string      `json:"line"`
	JobID   json.Number `json:"job_id"`
	Version string      `json:"version"`
}

// siteFeedbackRequest 交给资讯订阅的请求体；可选的空字段不出现。不带标题、正文，那边按站点、线和任务号自己关联。
type siteFeedbackRequest struct {
	Action     string `json:"action"`
	Site       string `json:"site"`
	Line       string `json:"line"`
	JobID      int64  `json:"job_id"`
	Version    string `json:"version"`
	Actor      string `json:"actor"`
	Opinion    string `json:"opinion,omitempty"`
	Note       string `json:"note,omitempty"`
	URL        string `json:"url,omitempty"`
	OccurredAt string `json:"occurred_at"`
}

func siteFeedbackFieldName(kind, line string, id int64) string {
	return kind + "_" + line + "_" + strconv.FormatInt(id, 10)
}

// siteFeedbackAction 是不是反馈那几个按钮（提意见、看依据、补报、样卡看依据）。
func siteFeedbackAction(action string) bool {
	switch action {
	case siteFeedbackActionOpinion, siteFeedbackActionBasis, siteFeedbackActionMissed, siteFeedbackPreviewBasis:
		return true
	}
	return false
}

func siteFeedbackFail(text string) (reviewCardOutcome, bool) {
	return reviewCardOutcome{toastType: "error", toastContent: text}, true
}

// 样卡不指向任何任务。只用卡上已有的示例和用户选项给本人回提示，不查询或提交业务数据。
func siteFeedbackPreview(ev cardEvent) (reviewCardOutcome, bool) {
	if ev.name == siteFeedbackPreviewSubmit {
		req := siteFeedbackRequest{Line: opsFlash, Action: siteFeedbackActionOpinion}
		if why := fillSiteFeedbackForm(&req, ev.form); why != "" {
			return siteFeedbackFail(why)
		}
		for _, option := range siteFeedbackFlashCardOptions {
			if option.code == req.Opinion {
				return reviewCardOutcome{toastType: "success", toastContent: "你选了“" + option.label + "”。本次演示不计入统计。"}, true
			}
		}
		return siteFeedbackFail("请选择一项快讯反馈")
	}
	var example struct {
		Basis string `json:"basis"`
	}
	if json.Unmarshal(ev.value, &example) != nil || strings.TrimSpace(example.Basis) == "" || utf8.RuneCountInString(example.Basis) > siteFeedbackBasisMaxRunes {
		return siteFeedbackFail("样卡没有附上入选依据")
	}
	return reviewCardOutcome{toastType: "info", toastContent: "示例依据：" + example.Basis}, true
}

// siteFeedbackCardAction 反馈按钮的唯一入口，两种通路在进审核核心之前先问它。
// handled=false 表示不是反馈按钮，照旧交给审核卡；handled=true 时只回 toast，绝不带卡。
func (p *publishPipeline) siteFeedbackCardAction(ctx context.Context, ev cardEvent) (reviewCardOutcome, bool) {
	action := cardActionName(ev.value)
	if ev.name == siteFeedbackPreviewSubmit || action == siteFeedbackPreviewBasis {
		return siteFeedbackPreview(ev)
	}
	if !siteFeedbackAction(action) {
		return reviewCardOutcome{}, false
	}
	var v siteFeedbackValue
	if json.Unmarshal(ev.value, &v) != nil {
		return siteFeedbackFail("按钮数据看不懂，请在最新卡片上再点一次")
	}
	id, err := v.JobID.Int64()
	if err != nil || opsLineNamed(v.Line) == nil || id <= 0 || strings.TrimSpace(v.Version) == "" {
		return siteFeedbackFail("按钮数据不完整，请在最新卡片上再点一次")
	}
	if publishWorkersPaused() {
		return siteFeedbackFail("系统正在更新，意见没有保存，请稍后再点一次")
	}
	actor := strings.TrimSpace(ev.actor)
	if !feishu.OpenIDSafe(actor) {
		return siteFeedbackFail("认不出是谁点的，意见没有保存")
	}
	msgID, ok := siteFeedbackMessageID(ev)
	if !ok {
		return siteFeedbackFail("飞书没带这次点击的编号，意见没有保存，请再点一次")
	}
	ctx, cancel := context.WithTimeout(ctx, siteFeedbackBudget)
	defer cancel()
	site, why := p.siteFeedbackCheckTarget(v.Line, id, v.Version, actor, strings.TrimSpace(ev.chat), action)
	if why == retiredOpsMessage {
		return retiredOpsOutcome(), true
	}
	if why != "" {
		return siteFeedbackFail(why)
	}
	req := siteFeedbackRequest{Action: action, Site: site, Line: v.Line, JobID: id, Version: v.Version, Actor: actor,
		OccurredAt: siteFeedbackOccurredAt(ev.createTime, time.Now())}
	if action != siteFeedbackActionBasis {
		if why := fillSiteFeedbackForm(&req, ev.form); why != "" {
			return siteFeedbackFail(why)
		}
	}
	out := sendSiteFeedback(ctx, req, msgID)
	log.Printf("site-feedback: %s %s #%d → %s", action, v.Line, id, out.toastType)
	return out, true
}

// 反馈只能在原运营群内提交，历史任务仅允许查询依据。
func (p *publishPipeline) siteFeedbackCheckTarget(line string, id int64, version, actor, chat, action string) (string, string) {
	missed := action == siteFeedbackActionMissed
	const (
		noPermission = "只有运营群里有审核资格的人能在原卡上提意见"
		outOfScope   = "这篇稿不在运营稿的反馈范围内"
		stale        = "卡片已更新，请在最新卡片上提意见"
		notAnchor    = "补报要从抽查清单里已自动发布的稿上点"
	)
	l := opsLineNamed(line)
	if l == nil {
		return "", outOfScope
	}
	t, why := l.feedbackTarget(p, id, missed)
	if why != "" {
		return "", why
	}
	if t.eligible && t.site == foodTalksSiteTest && action != siteFeedbackActionBasis {
		return "", retiredOpsMessage
	}
	ops := foodTalksAutoOpsChatID()
	if chat == "" || ops == "" || chat != ops || chat != t.sentTo || !opsReviewAllowed(cardTarget{site: t.site, sentTo: t.sentTo, line: line}, actor, chat) {
		return "", noPermission
	}
	if !t.eligible {
		return "", outOfScope
	}
	if missed && !t.published {
		return "", notAnchor
	}
	if t.version == "" {
		return "", outOfScope
	}
	if !feishucard.TokenMatches(version, t.version) {
		return "", stale
	}
	return siteForDisplay(t.site).name, ""
}

// sanitizeSiteFeedbackNote 清理控制字符（保留换行和制表符）并校验 UTF-8 及 300 字上限。
func sanitizeSiteFeedbackNote(raw, label string) (string, string) {
	note := strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' || !unicode.IsControl(r) {
			return r
		}
		return -1
	}, raw))
	if !utf8.ValidString(note) || utf8.RuneCountInString(note) > siteFeedbackNoteMaxRunes {
		return "", label + "最多 300 字，请删短一点再提交"
	}
	return note, ""
}

// sendReprintApproveFeedback 待审转载上行填写了非空「发布理由」并确认发布时，在状态切离 awaiting_review 之前
// 以正面选稿理由 right 交给资讯订阅；留空时不调用，绝不自动投票。
func (p *publishPipeline) sendReprintApproveFeedback(ctx context.Context, job publishJob, ev cardEvent, version, note string) (bool, string) {
	actor := strings.TrimSpace(ev.actor)
	if !feishu.OpenIDSafe(actor) {
		return false, "认不出操作人"
	}
	msgID, ok := siteFeedbackMessageID(ev)
	if !ok {
		return false, "缺少飞书事件编号"
	}
	site, why := p.siteFeedbackCheckTarget(opsReprint, job.ID, version, actor, strings.TrimSpace(ev.chat), siteFeedbackActionOpinion)
	if why != "" {
		return false, why
	}
	budget := min(siteFeedbackBudget, reprintApproveFeedbackBudget)
	fbCtx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	req := siteFeedbackRequest{
		Action:     siteFeedbackActionOpinion,
		Site:       site,
		Line:       opsReprint,
		JobID:      job.ID,
		Version:    version,
		Actor:      actor,
		Opinion:    "right",
		Note:       note,
		OccurredAt: siteFeedbackOccurredAt(ev.createTime, time.Now()),
	}
	out := sendSiteFeedback(fbCtx, req, msgID)
	log.Printf("site-feedback: approve-note %s #%d → %s", opsReprint, job.ID, out.toastType)
	if out.toastType == "success" {
		return true, ""
	}
	return false, out.toastContent
}

// fillSiteFeedbackForm 读这一篇的表单字段。飞书一张卡有好几个表单时只交被提交的那个，所以按线和任务号取名字。
func fillSiteFeedbackForm(req *siteFeedbackRequest, form map[string]any) string {
	opinion, _ := feishuFormText(form, siteFeedbackFieldName("opinion", req.Line, req.JobID))
	rawNote, _ := feishuFormText(form, siteFeedbackFieldName("note", req.Line, req.JobID))
	link, _ := feishuFormText(form, siteFeedbackFieldName("url", req.Line, req.JobID))
	opinion, link = strings.TrimSpace(opinion), strings.TrimSpace(link)
	note, why := sanitizeSiteFeedbackNote(rawNote, "补充说明")
	if why != "" {
		return why
	}
	if opinion == "" {
		return "请先选一个意见再提交"
	}
	req.Opinion, req.Note = opinion, note
	if req.Action == siteFeedbackActionOpinion {
		if !siteFeedbackOpinions[req.Line][opinion] {
			if siteFeedbackMissedOpinions[opinion] {
				return "补报漏稿请点补报按钮"
			}
			return "这个选项已失效，请在最新卡片上重新选"
		}
		if link != "" {
			return "填了原文链接是补报漏稿，请点补报按钮"
		}
		return ""
	}
	if !siteFeedbackMissedOpinions[opinion] {
		return "补报请选值得关注、适合快讯或适合转载"
	}
	if link == "" {
		return "请贴上漏掉那篇的原文链接"
	}
	if why := siteFeedbackURLProblem(link); why != "" {
		return why
	}
	req.URL = link
	return ""
}

func siteFeedbackURLProblem(raw string) string {
	if len(raw) > siteFeedbackURLMaxBytes {
		return "原文链接太长了，请贴文章本身的链接"
	}
	for _, r := range raw {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return "原文链接里有空格或换行，请只贴一个链接"
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil || (!strings.EqualFold(u.Scheme, "http") && !strings.EqualFold(u.Scheme, "https")) {
		return "原文链接要以 http:// 或 https:// 开头"
	}
	return ""
}

// siteFeedbackMessageID webhook-id：同一次飞书事件（重送也一样）算出同一个，换一次点击就不同。只给哈希，不给明文。
func siteFeedbackMessageID(ev cardEvent) (string, bool) {
	kind, ref := "event", strings.TrimSpace(ev.eventID)
	if ref == "" {
		kind, ref = "token", strings.TrimSpace(ev.token)
	}
	if ref == "" {
		return "", false
	}
	sum := sha256.Sum256([]byte(strings.Join([]string{"fbif-layout-site-feedback/v1", kind, ref}, "\x00")))
	return "layout-feedback-" + hex.EncodeToString(sum[:16]), true
}

// siteFeedbackOccurredAt 飞书事件的产生时间（秒、毫秒、微秒都认）；读不出或离谱（一天前、五分钟后）就用现在。
func siteFeedbackOccurredAt(raw string, now time.Time) string {
	if n, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64); err == nil && n > 0 {
		var at time.Time
		switch {
		case n >= 1e17:
			at = time.Unix(0, n)
		case n >= 1e14:
			at = time.UnixMicro(n)
		case n >= 1e11:
			at = time.UnixMilli(n)
		default:
			at = time.Unix(n, 0)
		}
		if !at.After(now.Add(5*time.Minute)) && now.Sub(at) <= 24*time.Hour {
			return at.UTC().Format(time.RFC3339Nano)
		}
	}
	return now.UTC().Format(time.RFC3339Nano)
}

// sendSiteFeedback 在限时内签名交给资讯订阅：意见、补报要 204 才算存上；入选依据要 200 和 {"basis":...}。
// 网络错误、429、5xx 用同一个 webhook-id、同一份请求体再试，时间不够就停；4xx、3xx 不重试。
func sendSiteFeedback(ctx context.Context, req siteFeedbackRequest, msgID string) reviewCardOutcome {
	const retryLater = "暂时没保存上，请稍后再点一次"
	failText := retryLater
	if req.Action == siteFeedbackActionBasis {
		failText = "暂时读不到入选依据，请稍后再点一次"
	}
	target, err := publishStatusCallbackTarget(foodTalksFeedBaseURL() + siteFeedbackPath)
	if err != nil || target == "" {
		log.Printf("site-feedback: 资讯订阅地址或签名钥匙没配好：%v", err)
		return reviewCardOutcome{toastType: "error", toastContent: "反馈服务没配置好，请联系管理员"}
	}
	key := publishSyncServiceToken()
	body, err := json.Marshal(req)
	if err != nil {
		return reviewCardOutcome{toastType: "error", toastContent: failText}
	}
	deadline, _ := ctx.Deadline()
	var status int
	var resp []byte
	for attempt := 1; ; attempt++ {
		status, resp, err = postSiteFeedback(ctx, target, key, msgID, body)
		retryable := err != nil || status == http.StatusTooManyRequests || status >= 500
		if !retryable || attempt > len(siteFeedbackRetryDelays) {
			break
		}
		delay := siteFeedbackRetryDelays[attempt-1]
		// 等完至少还要留 100 毫秒给下一次，不然没必要再试。
		if time.Until(deadline) < delay+100*time.Millisecond {
			break
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
		if ctx.Err() != nil {
			break
		}
	}
	if err != nil {
		log.Printf("site-feedback: %s %s #%d 未确认回执：%v", req.Action, req.Line, req.JobID, err)
		if req.Action != siteFeedbackActionBasis {
			failText = "暂时无法确认是否已保存，请稍后再点一次"
		}
		return reviewCardOutcome{toastType: "error", toastContent: failText}
	}
	if req.Action == siteFeedbackActionBasis {
		if status != http.StatusOK {
			return siteFeedbackStatusOutcome(status, failText)
		}
		var got struct {
			Basis *string `json:"basis"`
		}
		if json.Unmarshal(resp, &got) != nil || got.Basis == nil {
			return reviewCardOutcome{toastType: "error", toastContent: failText}
		}
		basis := strings.Join(strings.FieldsFunc(*got.Basis, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
		if basis == "" {
			basis = "暂无说明"
		}
		if utf8.RuneCountInString(basis) > siteFeedbackBasisMaxRunes {
			basis = string([]rune(basis)[:siteFeedbackBasisMaxRunes])
		}
		return reviewCardOutcome{toastType: "info", toastContent: "入选依据：" + basis}
	}
	if status != http.StatusNoContent {
		return siteFeedbackStatusOutcome(status, failText)
	}
	if req.Action == siteFeedbackActionMissed {
		return reviewCardOutcome{toastType: "success", toastContent: "补报已保存"}
	}
	return reviewCardOutcome{toastType: "success", toastContent: "意见已保存"}
}

func siteFeedbackStatusOutcome(status int, failText string) reviewCardOutcome {
	text := failText
	switch status {
	case http.StatusBadRequest, http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity:
		text = "提交的内容没通过检查，请改一下再提交"
	case http.StatusUnauthorized, http.StatusForbidden:
		text = "反馈服务验签没通过，请联系管理员"
	case http.StatusNotFound:
		text = "反馈服务找不到这篇稿，请联系管理员"
	case http.StatusConflict:
		text = "这篇稿的状态变了，请看最新卡片"
	default:
		if status >= 300 && status < 400 {
			text = "反馈服务地址不对，请联系管理员"
		}
	}
	return reviewCardOutcome{toastType: "error", toastContent: text}
}

// postSiteFeedback 发一次。每次重新签时间戳；回包只读前 4KB，不回显给人。
func postSiteFeedback(ctx context.Context, target, key, msgID string, body []byte) (int, []byte, error) {
	req, err := outbound.NewSignedWebhookRequest(ctx, target, "FBIF-layout-site-feedback/1", []byte(key), msgID, time.Now().Unix(), body)
	if err != nil {
		return 0, nil, err
	}
	resp, err := siteFeedbackClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, siteFeedbackRespMaxBytes+1))
	if err != nil || len(data) > siteFeedbackRespMaxBytes {
		return resp.StatusCode, nil, err
	}
	return resp.StatusCode, data, nil
}
