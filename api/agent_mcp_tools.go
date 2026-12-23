package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"fbif-wechat-layout/api/internal/mcpauth"
	"fbif-wechat-layout/api/internal/plaintext"
)

func agentPerson(req *mcp.CallToolRequest) (mcpauth.Person, error) {
	if req == nil || req.Extra == nil || req.Extra.TokenInfo == nil || req.Extra.TokenInfo.UserID == "" {
		return mcpauth.Person{}, errors.New("没认出是谁：请在智能体里重新连接排版工具")
	}
	name, _ := req.Extra.TokenInfo.Extra["name"].(string)
	return mcpauth.Person{ID: req.Extra.TokenInfo.UserID, Name: name}, nil
}

func agentCaller(personID string) string { return "agent:" + personID }

// toolLayout 收一篇：认输入 → 记交接记录 → 拿限额 → 和排版接口同一条路后台排 → 最多等 agentToolWait。
func (h *agentHub) toolLayout(ctx context.Context, req *mcp.CallToolRequest, in agentLayoutInput) (*mcp.CallToolResult, agentLayoutOutput, error) {
	person, err := agentPerson(req)
	if err != nil {
		return nil, agentLayoutOutput{}, err
	}
	if h.layout.paused() {
		return nil, agentLayoutOutput{}, errors.New("排版工具正在重启，过一分钟再试")
	}
	lreq, rec, err := h.parseLayoutInput(person.ID, in)
	if err != nil {
		return nil, agentLayoutOutput{}, err
	}
	caller := agentCaller(person.ID)
	release, lerr := h.layout.limits.acquireRender(caller)
	if lerr != nil {
		return nil, agentLayoutOutput{}, errors.New(agentLimitMessage(lerr))
	}
	id := newAgentID()
	rec.ID, lreq.RequestID = id, id
	lreq.Caller = layoutCaller{Code: caller, Name: person.Name}
	op, lerr := h.layout.submit(lreq, release, id)
	if lerr != nil {
		return nil, agentLayoutOutput{}, errors.New(agentLimitMessage(lerr))
	}
	if lreq.Kind == layoutInputFeishuDoc {
		lreq.FeishuAsPerson = h.feishuTokenFor(person.ID)
	}
	if err := h.records.save(rec, lreq.File); err != nil {
		release()
		h.layout.ops.deliver(op, layoutResultJSON{}, layoutErr(layoutErrRenderFailed).withCause(err))
		log.Printf("agent-mcp: %s 交接记录没存下来：%v", id, err)
		return nil, agentLayoutOutput{}, errors.New("排版工具这边没存下来，再试一次")
	}
	entry := layoutRequestLog{RequestID: id, Caller: caller, Account: lreq.Account.ID, Kind: string(lreq.Kind), Started: op.created}
	h.layout.launch(op, entry, lreq, release, func(result layoutResultJSON, lerr *layoutError) {
		h.finish(id, person.ID, result, lerr)
	})
	return nil, h.waitLayout(ctx, op, false), nil
}

// parseLayoutInput 认输入，同时写好交接记录（编辑器按它重新导入）。输入种类和编辑器上的操作一一对应：
// 链接 = 粘贴链接，markdown = 上传 .md，text = 粘贴文字，Word = 上传 Word。repost 不让选，和编辑器一样按操作定。
func (h *agentHub) parseLayoutInput(personID string, in agentLayoutInput) (layoutRequest, agentRecord, error) {
	lreq, lerr := layoutRequestBase(in.Account, "", nil)
	if lerr != nil {
		return layoutRequest{}, agentRecord{}, errors.New(lerr.message())
	}
	text := in.Text
	if isSingleHTTPURL(text) {
		// 编辑器框里粘一个链接就是抓链接。
		in.URL, text = strings.TrimSpace(text), ""
	}
	given := 0
	for _, v := range []string{in.URL, in.Markdown, text, in.UploadID} {
		if strings.TrimSpace(v) != "" {
			given++
		}
	}
	if given != 1 {
		return layoutRequest{}, agentRecord{}, errors.New("url、markdown、text、upload_id 要给且只给一个")
	}
	rec := agentRecord{PersonID: personID, Account: lreq.Account.ID, CreatedAt: h.now()}
	switch {
	case strings.TrimSpace(in.URL) != "":
		out, lerr := layoutRequestForURL(lreq, in.URL)
		if lerr != nil {
			return layoutRequest{}, agentRecord{}, errors.New(lerr.message())
		}
		rec.Kind, rec.URL = agentKindURL, out.URL
		return out, rec, nil
	case strings.TrimSpace(in.Markdown) != "":
		if len(in.Markdown) > agentTextMaxBytes {
			return layoutRequest{}, agentRecord{}, fmt.Errorf("markdown 超过 %d MB", agentTextMaxBytes>>20)
		}
		// 编辑器上传 .md 时标题兜底取文件名：交接时就用这个文件名，两边的标题一样。
		lreq.Kind, lreq.Body, lreq.FileName = layoutInputMarkdown, in.Markdown, agentMarkdownFileName(in.Title)
		rec.Kind, rec.Text, rec.FileName = agentKindMarkdown, in.Markdown, lreq.FileName
		return lreq, rec, nil
	case strings.TrimSpace(text) != "":
		if len(text) > agentTextMaxBytes {
			return layoutRequest{}, agentRecord{}, fmt.Errorf("text 超过 %d MB", agentTextMaxBytes>>20)
		}
		lreq.Kind, lreq.Body = layoutInputText, text
		rec.Kind, rec.Text = agentKindText, text
		return lreq, rec, nil
	}
	name, data, err := h.takeUpload(personID, strings.TrimSpace(in.UploadID))
	if err != nil {
		return layoutRequest{}, agentRecord{}, err
	}
	lreq.Kind, lreq.FileName, lreq.File = layoutInputWord, name, data
	rec.Kind, rec.FileName = agentKindWord, name
	return lreq, rec, nil
}

func isSingleHTTPURL(text string) bool {
	text = strings.TrimSpace(text)
	if text == "" || strings.ContainsAny(text, " \t\r\n") {
		return false
	}
	lower := strings.ToLower(text)
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")
}

// agentMarkdownFileName 交接给编辑器的 .md 文件名：标题去掉路径符号、控制字符，最多 80 个字；没给标题叫「文章」。
func agentMarkdownFileName(title string) string {
	clean := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(`/\:*?"<>|`, r) {
			return -1
		}
		return r
	}, strings.TrimSpace(title))
	if r := []rune(clean); len(r) > 80 {
		clean = string(r[:80])
	}
	clean = strings.Trim(clean, ". ")
	if clean == "" {
		clean = "文章"
	}
	return clean + ".md"
}

func (h *agentHub) feishuTokenFor(personID string) func(context.Context) (string, error) {
	return func(ctx context.Context) (string, error) {
		user, ok, err := h.auth.users.Get(personID)
		if err != nil {
			return "", err
		}
		if !ok {
			return "", errAuthenticationRequired
		}
		return h.auth.userAccessToken(ctx, user)
	}
}

func agentLimitMessage(lerr *layoutError) string {
	switch lerr.Code {
	case layoutErrBusy:
		return fmt.Sprintf("你已经有 %d 篇在排，等排完再交", layoutPerKeyConcurrent)
	case layoutErrRateLimited:
		if lerr.retryAfterSeconds() > 0 {
			return fmt.Sprintf("交得太快了，%d 秒后再试", lerr.retryAfterSeconds())
		}
		return "交得太快了，过一分钟再试"
	}
	return lerr.message()
}

// finish 排完、存进操作库之前：记下校对原文，排好就开查。
func (h *agentHub) finish(id, personID string, result layoutResultJSON, lerr *layoutError) {
	if lerr == nil {
		title := result.Title
		if err := h.records.update(id, func(rec *agentRecord) {
			rec.Title, rec.CheckTitle, rec.CheckText = title, result.check.Title, result.check.Text
		}); err != nil {
			log.Printf("agent-mcp: %s 校对原文没记下：%v", id, err)
		}
		// 和编辑器一样，一排好就开查：智能体再来问、人打开编辑器，接上的都是这一次。
		if result.check.Text != "" {
			go func(personID string, source articleCheckSource) {
				_, _ = h.checker.check(context.Background(), personID, source.Title, source.Text, "", false)
			}(personID, result.check)
		}
	}
}

// waitLayout 等到排完或 agentToolWait 到点、调用方断开。
func (h *agentHub) waitLayout(ctx context.Context, op *layoutOperation, includeHTML bool) agentLayoutOutput {
	timer := time.NewTimer(h.wait)
	defer timer.Stop()
	select {
	case <-op.done:
	case <-timer.C:
	case <-ctx.Done():
	}
	view := layoutAccountView(op.account)
	out := agentLayoutOutput{ResultID: op.id, Account: view.Name, PasteInto: view.PasteInto}
	select {
	case <-op.done:
	default:
		out.Status = "running"
		out.Next = "还在排：用这个 result_id 调 get_layout_result 接着等"
		return out
	}
	result, lerr := op.outcome()
	if lerr != nil {
		out.Status, out.Error = "failed", agentLayoutErrorMessage(lerr)
		out.Next = "没排成：按 error 说的改了再调 layout_article"
		return out
	}
	repost := result.Repost
	out.Status = "done"
	out.EditorURL = h.editorURL(op.account, op.id)
	out.Title, out.Summary, out.Repost = result.Title, result.Summary, &repost
	out.Images, out.Headings = result.Stats.Images, result.Stats.Headings
	for _, w := range result.Warnings {
		out.Warnings = append(out.Warnings, w.Message)
	}
	if includeHTML {
		out.HTML = result.HTML
	}
	out.Next = "把 editor_url 原样交给用户，用户在排版工具里打开、接着改、复制到" + view.PasteInto + "；要校对调 check_article"
	return out
}

func agentLayoutErrorMessage(lerr *layoutError) string {
	if lerr.Code == layoutErrFeishuNotShared {
		return "这篇飞书文档你本人没有权限读，排版工具的飞书应用也没加进文档：请确认链接对、你能打开这篇文档"
	}
	return lerr.message()
}

// lookupJob 这个人刚交的那篇（还在操作库里的）。
func (h *agentHub) lookupJob(personID, id string) (*layoutOperation, bool) {
	return h.layout.ops.get(agentCaller(personID), id)
}

func (h *agentHub) toolResult(ctx context.Context, req *mcp.CallToolRequest, in agentResultInput) (*mcp.CallToolResult, agentLayoutOutput, error) {
	person, err := agentPerson(req)
	if err != nil {
		return nil, agentLayoutOutput{}, err
	}
	id := strings.TrimSpace(in.ResultID)
	if op, ok := h.lookupJob(person.ID, id); ok {
		return nil, h.waitLayout(ctx, op, in.IncludeHTML), nil
	}
	// 内存里没了（过了 15 分钟或重启过），编辑器链接还能用：它按记下的输入重新导入。
	rec, ok, err := h.records.load(id)
	if err != nil || !ok || rec.PersonID != person.ID {
		return nil, agentLayoutOutput{}, errors.New("没有这一篇，或已超过 7 天：请重新调 layout_article")
	}
	meta, _ := accountMetaByID(rec.Account)
	view := layoutAccountView(meta)
	out := agentLayoutOutput{ResultID: id, Status: "done", EditorURL: h.editorURL(meta, id), Account: view.Name, PasteInto: view.PasteInto, Title: rec.Title,
		Next: "排好的成品已过期，editor_url 照样能打开（编辑器会按原输入重新排）；要 HTML 就重新调 layout_article"}
	if rec.CheckText == "" {
		out.Status, out.EditorURL = "failed", ""
		out.Error = "这一篇没排成或排的时候服务重启了"
		out.Next = "重新调 layout_article"
	}
	return nil, out, nil
}

// toolCheck 校对：和编辑器「AI 校对」卡送一样的标题、正文，同一篇只查一次；最多等 agentToolWait。
func (h *agentHub) toolCheck(ctx context.Context, req *mcp.CallToolRequest, in agentCheckInput) (*mcp.CallToolResult, agentCheckOutput, error) {
	person, err := agentPerson(req)
	if err != nil {
		return nil, agentCheckOutput{}, err
	}
	id := strings.TrimSpace(in.ResultID)
	source, account, err := h.checkSource(ctx, person.ID, id)
	if err != nil {
		return nil, agentCheckOutput{}, err
	}
	if strings.TrimSpace(source.Text) == "" {
		return nil, agentCheckOutput{}, errors.New("这一篇没有正文可校对")
	}
	if len(source.Text)+len(source.Title) > articleCheckMaxBody {
		return nil, agentCheckOutput{}, errors.New("正文太长，校对不了")
	}
	waitCtx, cancel := context.WithTimeout(ctx, h.wait)
	defer cancel()
	have, retry := "", true
	var view articleCheckView
	for {
		view, err = h.checker.check(waitCtx, person.ID, source.Title, source.Text, have, retry)
		if errors.Is(err, errArticleCheckTooFrequent) {
			return nil, agentCheckOutput{}, errors.New("校对太频繁，过几分钟再试")
		}
		if err != nil {
			return nil, agentCheckOutput{}, err
		}
		retry = false
		if articleCheckRank(view.Status) >= articleCheckRank(articleCheckDone) || view.Status == articleCheckOff || waitCtx.Err() != nil {
			break
		}
		have = view.Status
	}
	log.Printf("agent-mcp: check person=%s result=%s status=%s fixes=%d issues=%d", person.ID, id, view.Status, len(view.Fixes), len(view.Issues))
	out := agentCheckOutput{ResultID: id, Status: view.Status, Fixes: []agentCheckFix{}, Issues: []agentCheckIssue{}, Notes: []agentCheckIssue{}}
	if meta, ok := accountMetaByID(account); ok {
		out.EditorURL = h.editorURL(meta, id)
	}
	for _, f := range view.Fixes {
		out.Fixes = append(out.Fixes, agentCheckFix(f))
	}
	for _, item := range view.Issues {
		out.Issues = append(out.Issues, agentCheckIssue(item))
	}
	for _, item := range view.Notes {
		out.Notes = append(out.Notes, agentCheckIssue(item))
	}
	switch view.Status {
	case articleCheckChecking, articleCheckVerifying:
		out.Next = "还在查（模型要想两三分钟）：用同一个 result_id 再调 check_article 接着等"
	case articleCheckDone:
		out.Next = "把 fixes、issues 告诉用户；用户打开 editor_url，在左边「AI 校对」卡上点「改正」，预览和复制都跟着改"
	case articleCheckFailed:
		out.Error = plaintext.FirstNonEmpty(view.Error, "校对没完成")
		out.Next = "过一会儿再调 check_article 重查"
	case articleCheckOff:
		out.Next = "这个环境没接校对模型，查不了"
	}
	return nil, out, nil
}

// checkSource 送去校对的标题和正文：刚排好的在内存里，过了 15 分钟从交接记录取。
func (h *agentHub) checkSource(ctx context.Context, personID, id string) (articleCheckSource, string, error) {
	if op, ok := h.lookupJob(personID, id); ok {
		timer := time.NewTimer(h.wait)
		defer timer.Stop()
		select {
		case <-op.done:
		case <-timer.C:
			return articleCheckSource{}, "", errors.New("还没排完：先用 get_layout_result 等排好")
		case <-ctx.Done():
			return articleCheckSource{}, "", ctx.Err()
		}
		result, lerr := op.outcome()
		if lerr != nil {
			return articleCheckSource{}, "", errors.New("这一篇没排成，没法校对")
		}
		return result.check, op.account.ID, nil
	}
	rec, ok, err := h.records.load(id)
	if err != nil || !ok || rec.PersonID != personID {
		return articleCheckSource{}, "", errors.New("没有这一篇，或已超过 7 天：请重新调 layout_article")
	}
	if rec.CheckText == "" {
		return articleCheckSource{}, "", errors.New("这一篇没排成，没法校对")
	}
	return articleCheckSource{Title: rec.CheckTitle, Text: rec.CheckText}, rec.Account, nil
}

func (h *agentHub) toolPrepareUpload(_ context.Context, req *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, agentUploadOutput, error) {
	person, err := agentPerson(req)
	if err != nil {
		return nil, agentUploadOutput{}, err
	}
	id := newAgentID()
	h.mu.Lock()
	h.dropExpiredLocked()
	mine := 0
	for _, up := range h.uploads {
		if up.personID == person.ID && !up.ready {
			mine++
		}
	}
	if len(h.uploads) >= agentMaxUploads || mine >= agentUploadsPerPerson {
		h.mu.Unlock()
		return nil, agentUploadOutput{}, errors.New("等着传的 Word 太多了，先把拿到的地址用掉或等 " + layoutDurationLabel(agentUploadTTL))
	}
	h.uploads[id] = &agentUpload{personID: person.ID, expires: h.now().Add(agentUploadTTL)}
	h.mu.Unlock()
	url := h.base + "/api/agent/uploads/" + id
	return nil, agentUploadOutput{
		UploadID:  id,
		UploadURL: url,
		Command:   "curl -sS -F 'file=@<本地文件路径>' '" + url + "'",
		ExpiresIn: int(agentUploadTTL / time.Second),
	}, nil
}

// takeUpload 用掉一个传好的 Word：只认本人、10 分钟内、传过的；用一次就作废。
func (h *agentHub) takeUpload(personID, id string) (string, []byte, error) {
	if !agentIDPattern.MatchString(id) {
		return "", nil, errors.New("upload_id 不对：先调 prepare_upload")
	}
	h.mu.Lock()
	h.dropExpiredLocked()
	up := h.uploads[id]
	if up == nil || up.personID != personID {
		h.mu.Unlock()
		return "", nil, errors.New("upload_id 不对或已过期：重新调 prepare_upload")
	}
	if !up.ready {
		h.mu.Unlock()
		return "", nil, errors.New("还没传上来：先运行 prepare_upload 给的 command")
	}
	delete(h.uploads, id)
	h.mu.Unlock()
	file := h.records.uploadPath(id)
	data, err := os.ReadFile(file)
	_ = os.Remove(file)
	if err != nil {
		return "", nil, errors.New("传上来的文件没找到：重新调 prepare_upload 再传一次")
	}
	return up.fileName, data, nil
}

// ---- 传 Word（一次性地址，不用登录：地址本身就是凭证，10 分钟、只能传一次）----

func (h *agentHub) handleUpload(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	id := r.PathValue("id")
	if !agentIDPattern.MatchString(id) {
		writeError(w, http.StatusNotFound, "上传地址不对：回到智能体重新调 prepare_upload")
		return
	}
	h.mu.Lock()
	h.dropExpiredLocked()
	up := h.uploads[id]
	switch {
	case up == nil:
		h.mu.Unlock()
		writeError(w, http.StatusNotFound, "上传地址不对或已过期：回到智能体重新调 prepare_upload")
		return
	case up.busy || up.ready:
		h.mu.Unlock()
		writeError(w, http.StatusConflict, "这个地址已经传过一次：回到智能体重新调 prepare_upload")
		return
	}
	// 先占住，传完之前同一个地址再来一次进不来，也不会被 layout_article 取走半个文件。
	up.busy = true
	h.mu.Unlock()
	name, size, err := h.receiveUpload(w, r, id)
	h.mu.Lock()
	up.busy = false
	up.ready, up.fileName = err == nil, name
	h.mu.Unlock()
	if err != nil {
		var ue agentUploadError
		if errors.As(err, &ue) {
			writeError(w, ue.status, ue.message)
			return
		}
		log.Printf("agent-mcp: 上传 %s 没存下来：%v", id, err)
		writeError(w, http.StatusInternalServerError, "没存下来，再传一次")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"upload_id": id, "file_name": name, "bytes": size, "next": "回到智能体，把 upload_id 交给 layout_article"})
}

type agentUploadError struct {
	status  int
	message string
}

func (e agentUploadError) Error() string { return e.message }

// receiveUpload 和排版接口传 Word 一样：只放宽这一个请求的读写超时，边读边限大小。
func (h *agentHub) receiveUpload(w http.ResponseWriter, r *http.Request, id string) (string, int64, error) {
	reader, err := openUploadForm(w, r, "agent-mcp", 30*time.Second)
	if err != nil {
		return "", 0, agentUploadError{http.StatusBadRequest, "要用 multipart/form-data 传，文件放在 file 字段：curl -F 'file=@文件路径' 地址"}
	}
	tooLarge := agentUploadError{http.StatusRequestEntityTooLarge, fmt.Sprintf("文件超过 %d MB", layoutFileMaxBytes>>20)}
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			return "", 0, agentUploadError{http.StatusBadRequest, "表单里没有 file 字段：curl -F 'file=@文件路径' 地址"}
		}
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				return "", 0, tooLarge
			}
			return "", 0, agentUploadError{http.StatusBadRequest, "上传中断，再传一次"}
		}
		if part.FormName() != layoutFileField {
			_ = part.Close()
			continue
		}
		// 这里按扩展名挡，排版接口按文件头认；真不是 Word 的，排版时 prepareLayoutWord 照样按文件头挡下。
		name := uploadFileName(part)
		ext := strings.ToLower(path.Ext(name))
		if ext != ".docx" && ext != ".doc" {
			_ = part.Close()
			return "", 0, agentUploadError{http.StatusUnsupportedMediaType, "只收 Word（.docx、.doc）"}
		}
		size, err := h.records.writeUpload(id, io.LimitReader(part, layoutFileMaxBytes+1))
		_ = part.Close()
		if err != nil {
			var mbe *http.MaxBytesError
			if errors.As(err, &mbe) {
				return "", 0, tooLarge
			}
			return "", 0, err
		}
		if size > layoutFileMaxBytes {
			_ = os.Remove(h.records.uploadPath(id))
			return "", 0, tooLarge
		}
		if size == 0 {
			_ = os.Remove(h.records.uploadPath(id))
			return "", 0, agentUploadError{http.StatusBadRequest, "文件是空的"}
		}
		return name, size, nil
	}
}

// ---- 编辑器取回输入（登录的同事都能打开：链接常被转给同事接着改）----

type agentHandoffJSON struct {
	Account  string `json:"account"`
	Channel  string `json:"channel"`
	Kind     string `json:"kind"`
	URL      string `json:"url,omitempty"`
	Text     string `json:"text,omitempty"`
	FileName string `json:"file_name,omitempty"`
}

func (h *agentHub) recordForEditor(w http.ResponseWriter, r *http.Request) (agentRecord, bool) {
	if _, err := h.auth.currentUser(r); err != nil {
		if errors.Is(err, errLoginUnavailable) {
			writeAuthError(w, http.StatusServiceUnavailable, "auth_unavailable", "账号服务暂不可用，请稍后重试")
			return agentRecord{}, false
		}
		writeAuthError(w, http.StatusUnauthorized, "authentication_required", "请先登录")
		return agentRecord{}, false
	}
	id := r.PathValue("id")
	rec, ok, err := h.records.load(id)
	if err != nil {
		log.Printf("agent-mcp: 读交接记录 %s 失败：%v", id, err)
		writeError(w, http.StatusInternalServerError, "读不出来，刷新再试")
		return agentRecord{}, false
	}
	if !ok {
		writeError(w, http.StatusNotFound, "这一篇已超过 7 天，请在智能体里重新排")
		return agentRecord{}, false
	}
	return rec, true
}

func (h *agentHub) handleRecord(w http.ResponseWriter, r *http.Request) {
	rec, ok := h.recordForEditor(w, r)
	if !ok {
		return
	}
	meta, _ := accountMetaByID(rec.Account)
	writeJSON(w, http.StatusOK, agentHandoffJSON{Account: rec.Account, Channel: meta.Channel, Kind: rec.Kind, URL: rec.URL, Text: rec.Text, FileName: rec.FileName})
}

func (h *agentHub) handleRecordFile(w http.ResponseWriter, r *http.Request) {
	rec, ok := h.recordForEditor(w, r)
	if !ok {
		return
	}
	if rec.Kind != agentKindWord {
		writeError(w, http.StatusNotFound, "这一篇不是 Word")
		return
	}
	f, err := os.Open(h.records.filePath(rec.ID))
	if err != nil {
		writeError(w, http.StatusNotFound, "Word 原件没找到，请在智能体里重新排")
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = io.Copy(w, f)
}

// ---- 交接记录 ----

const (
	agentKindURL      = "url"
	agentKindMarkdown = "markdown"
	agentKindText     = "text"
	agentKindWord     = "word"
)

// agentRecord 一篇交来的输入（编辑器按它重新导入）和送去校对的原文。不存成品：成品随时能按输入重排。
type agentRecord struct {
	ID        string    `json:"id"`
	PersonID  string    `json:"person_id"`
	Account   string    `json:"account"`
	Kind      string    `json:"kind"`
	URL       string    `json:"url,omitempty"`
	Text      string    `json:"text,omitempty"`
	FileName  string    `json:"file_name,omitempty"`
	CreatedAt time.Time `json:"created_at"`

	Title      string `json:"title,omitempty"`
	CheckTitle string `json:"check_title,omitempty"`
	CheckText  string `json:"check_text,omitempty"`
}

// agentRecordStore 一篇一个 JSON（Word 另存原件），写盘先写临时文件再改名。过期的在新存一篇时顺手清掉，不另设定时。
