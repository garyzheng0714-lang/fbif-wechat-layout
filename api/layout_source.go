package main

// layout_source.go — 排版接口的输入：请求怎么解析、每种输入怎么变成交给排版程序（Node）的载体。
//
// 每个分支调的都是网页版已在用的 Go 函数，这里不写新的解析：
//   - 公众号/普通网页链接：和 POST /api/fetch-article 同一套抓取（fetchDirectBlocksWithOptions，参数按账号取），
//     普通网页直抓没正文时同样退到 Jina 阅读模式（只回 Markdown，载体 markdown，加提醒 reader_fallback）。
//   - html：网页抓取同一套 HTML→块（extractArticleBlocksWithOptions + extractWechatArticleMeta）。
//   - Word：.doc 先走自建 LibreOffice（convertViaLibreOffice，绝不走付费 CloudConvert），然后和网页上传 Word 一样
//     拆图（stripImagesFromDocxWithProgress）、整批转存 OSS（mirrorCachedDocxImagesToOSS）；拆不出、转不成就整篇失败，
//     排版程序碰不到带图的 Word。
//   - 飞书文档：layout_feishu.go。
//   - markdown、text：原样交给排版程序，由它用网页同一个函数分流。

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"path"
	"slices"
	"strings"
	"time"

	"fbif-wechat-layout/api/internal/outbound"
	"fbif-wechat-layout/api/internal/plaintext"
)

type layoutInputKind string

const (
	layoutInputWechatURL layoutInputKind = "wechat_url"
	layoutInputWebURL    layoutInputKind = "web_url"
	layoutInputFeishuDoc layoutInputKind = "feishu_doc"
	layoutInputWord      layoutInputKind = "word"
	layoutInputHTML      layoutInputKind = "html"
	layoutInputMarkdown  layoutInputKind = "markdown"
	layoutInputText      layoutInputKind = "text"
)

// layoutCarrierKind 交给排版程序的载体：blocks、docx、markdown 就是浏览器交给渲染器的三种，text 是「粘贴文字」。
type layoutCarrierKind string

const (
	layoutCarrierBlocks   layoutCarrierKind = "blocks"
	layoutCarrierDocx     layoutCarrierKind = "docx"
	layoutCarrierMarkdown layoutCarrierKind = "markdown"
	layoutCarrierText     layoutCarrierKind = "text"
)

// layoutInputSpec 一种输入。说明书「能交什么」就是这张表。
type layoutInputSpec struct {
	Kind          layoutInputKind
	Name          string
	Field         string
	Carrier       layoutCarrierKind
	WebAction     string // 等于网页上的哪个操作
	DefaultRepost string // 不传 repost 时按什么排（网页上同样操作的默认）
	Note          string
}

var layoutInputSpecs = []layoutInputSpec{
	{layoutInputWechatURL, "公众号文章链接", "url", layoutCarrierBlocks, "粘贴公众号链接", "转载",
		"mp.weixin.qq.com/s 开头的文章链接"},
	{layoutInputWebURL, "普通网页链接", "url", layoutCarrierBlocks, "粘贴网页链接", "转载",
		"直接抓不到正文时改用阅读模式（返回里带提醒 reader_fallback）；FoodTalks 文章链接（foodtalks.cn/news/编号）直接取 FoodTalks 后台存的正文，读不到回 fetch_failed"},
	{layoutInputFeishuDoc, "飞书云文档链接", "url", layoutCarrierDocx, "粘贴飞书链接", "原创",
		"docx、知识库文档链接；文档要先加「" + layoutFeishuAppName + "」应用，见「飞书文档」"},
	{layoutInputWord, "Word（.docx、.doc）", "file", layoutCarrierDocx, "上传 Word", "原创",
		"multipart/form-data 上传；文档里的图片会转存到 FBIF 的 OSS"},
	{layoutInputHTML, "文章 HTML", "html", layoutCarrierBlocks, "（网页上没有这一项，按抓到的网页正文排）", "原创",
		"图片写公开的 https 绝对地址"},
	{layoutInputMarkdown, "Markdown", "markdown", layoutCarrierMarkdown, "上传 .md 文件", "原创",
		"开头一行 # 标题 是文章标题，## 起是小标题，- 列表、> 引用照常写；图片用 ![](https://…) 写公开的绝对地址"},
	{layoutInputText, "纯文本", "text", layoutCarrierText, "粘贴文字", "原创",
		"没有图片链接时逐行排正文，页脚和网页上粘贴文字一样（FBIF食品饮料创新、Wow Food、什么是系列不加）；有图片链接时按 Markdown 排"},
}

// layoutBodyFields 正文放在 JSON 的哪几个字段里，正好给一个；Word 走表单的 layoutFileField。
// JSON 解析、表单解析、出错提示（layoutErrTooManyInputs）和说明书的字段表都读这两样。
var layoutBodyFields = []string{"url", "html", "markdown", "text"}

const layoutFileField = "file"

// layoutFormFields 表单上传收的字段，说明书和出错提示按这个顺序列。
var layoutFormFields = []string{"account", layoutFileField, "title", "repost", "wait_seconds"}

// layoutInputFieldList「url、html、markdown、text、file」。
func layoutInputFieldList() string {
	return strings.Join(append(append([]string{}, layoutBodyFields...), layoutFileField), "、")
}

func layoutInputSpecFor(kind layoutInputKind) layoutInputSpec {
	for _, spec := range layoutInputSpecs {
		if spec.Kind == kind {
			return spec
		}
	}
	panic("排版接口输入种类不在 layoutInputSpecs 表里：" + string(kind))
}

// ---- 交给排版程序的请求与回答（Go ↔ Node 合同，Node 那边是 render-service 的 POST /layout）----

type layoutNodeRequest struct {
	Account string          `json:"account"`
	Title   string          `json:"title"`  // 调用方给的标题，空串表示不覆盖
	Repost  *bool           `json:"repost"` // null 表示按网页同样操作的默认
	Input   layoutNodeInput `json:"input"`
}

// layoutFetchMeta /api/fetch-article 回给网页的块外字段里排版程序要读的两样：有 source 才算导入的链接，
// provenance 用网页同一个函数判原创/转载。标题、来源名、署名在载体顶层。
type layoutFetchMeta struct {
	Source     string             `json:"source,omitempty"`
	Provenance *articleProvenance `json:"provenance,omitempty"`
}

// layoutNodeInput 载体。字段一律都写出来（没有就是空），排版程序按 kind 读。
type layoutNodeInput struct {
	Kind       layoutCarrierKind `json:"kind"`
	Title      string            `json:"title"`
	Source     string            `json:"source"`
	SourceName string            `json:"source_name"`
	Byline     string            `json:"byline"`
	Blocks     []Block           `json:"blocks"`
	FetchMeta  layoutFetchMeta   `json:"fetch_meta"`
	DocxBase64 string            `json:"docx_base64"`
	FileName   string            `json:"file_name"`
	Text       string            `json:"text"`
}

// layoutPrepared 一篇准备好交给排版程序的东西，加上回给调用方的输入说明和这一步转存的图数。
type layoutPrepared struct {
	Input          layoutNodeInput
	View           layoutInputJSON
	Warnings       []layoutWarningJSON
	ImagesMirrored int
}

// ---- 解析请求 ----

func parseLayoutRenderRequest(w http.ResponseWriter, r *http.Request) (layoutRequest, *layoutError) {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		mediaType = ""
	}
	switch strings.ToLower(mediaType) {
	case "application/json":
		return parseLayoutJSONRequest(w, r)
	case "multipart/form-data":
		return parseLayoutFormRequest(w, r)
	default:
		return layoutRequest{}, newLayoutError(layoutErrBadRequest,
			"Content-Type 要是 application/json（链接、HTML、Markdown、文字）或 multipart/form-data（上传 Word）")
	}
}

func parseLayoutJSONRequest(w http.ResponseWriter, r *http.Request) (layoutRequest, *layoutError) {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, layoutJSONMaxBytes))
	decoder.DisallowUnknownFields()
	var body layoutRenderRequestJSON
	if err := decoder.Decode(&body); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return layoutRequest{}, newLayoutError(layoutErrRequestTooLarge,
				fmt.Sprintf("JSON 请求体超过 %d MB", layoutJSONMaxBytes>>20))
		}
		if field, ok := strings.CutPrefix(err.Error(), "json: unknown field "); ok {
			return layoutRequest{}, newLayoutError(layoutErrBadRequest,
				"不认识的字段 "+field+"；能写的字段见说明书「请求」一节")
		}
		return layoutRequest{}, newLayoutError(layoutErrBadRequest, "请求体不是合法的 JSON 对象："+err.Error())
	}
	if decoder.More() {
		return layoutRequest{}, newLayoutError(layoutErrBadRequest, "请求体只能是一个 JSON 对象")
	}
	req, lerr := layoutRequestBase(body.Account, body.Title, body.Repost)
	if lerr != nil {
		return layoutRequest{}, lerr
	}
	wait := layoutDefaultWait
	if body.WaitSeconds != nil {
		if *body.WaitSeconds < 0 || time.Duration(*body.WaitSeconds)*time.Second > layoutMaxWait {
			return layoutRequest{}, newLayoutError(layoutErrBadRequest,
				fmt.Sprintf("wait_seconds 要是 0 到 %d 的整数", int(layoutMaxWait/time.Second)))
		}
		wait = time.Duration(*body.WaitSeconds) * time.Second
	}
	req.Wait = wait

	values := map[string]string{"url": body.URL, "html": body.HTML, "markdown": body.Markdown, "text": body.Text}
	var given []string
	for _, name := range layoutBodyFields {
		if strings.TrimSpace(values[name]) != "" {
			given = append(given, name)
		}
	}
	if len(given) > 1 {
		return layoutRequest{}, newLayoutError(layoutErrTooManyInputs,
			layoutInputFieldList()+" 只能给一个，这次给了 "+strings.Join(given, "、"))
	}
	if len(given) == 0 {
		return layoutRequest{}, newLayoutError(layoutErrBadRequest,
			"没给要排的内容："+strings.Join(layoutBodyFields, "、")+" 给一个；Word 用 multipart/form-data 上传 "+layoutFileField)
	}
	switch given[0] {
	case "url":
		return layoutRequestForURL(req, body.URL)
	case "html":
		req.Kind, req.Body = layoutInputHTML, body.HTML
	case "markdown":
		req.Kind, req.Body = layoutInputMarkdown, body.Markdown
	case "text":
		req.Kind, req.Body = layoutInputText, body.Text
	}
	return req, nil
}

func layoutRequestBase(account, title string, repost *bool) (layoutRequest, *layoutError) {
	meta, lerr := layoutAccountFor(account)
	if lerr != nil {
		return layoutRequest{}, lerr
	}
	cleanTitle, lerr := layoutRequestTitle(title)
	if lerr != nil {
		return layoutRequest{}, lerr
	}
	return layoutRequest{Account: meta, Title: cleanTitle, Repost: repost}, nil
}

// layoutRequestForURL 一个链接是飞书、公众号还是普通网页，只在这里判断。
func layoutRequestForURL(req layoutRequest, raw string) (layoutRequest, *layoutError) {
	raw = strings.TrimSpace(raw)
	if ref, err := parseFeishuDocumentURL(raw); err == nil {
		req.Kind, req.URL, req.Feishu = layoutInputFeishuDoc, ref.URL, ref
		return req, nil
	}
	parsed, err := outbound.ParsePublicWebURL(raw)
	if err != nil {
		return layoutRequest{}, layoutErr(layoutErrInvalidURL)
	}
	if officialFeishuDocumentHost(parsed.Hostname()) {
		return layoutRequest{}, layoutErr(layoutErrFeishuNotDocument)
	}
	req.URL = parsed.String()
	req.Kind = layoutInputWebURL
	if isSafeWeChatArticleURL(req.URL) {
		req.Kind = layoutInputWechatURL
	}
	return req, nil
}

// openUploadForm 放宽这一个上传请求的读写超时（全局 ReadTimeout 30 秒不动）、限住整张表单的大小，
// 排版接口和智能体上传共用。写超时从读完请求头起算（全局 150 秒），慢上传会把它吃掉，所以给读和
// 之后的等待（writeSlack）各留够时间。整张表单最多比文件上限多 1 MB（放其余字段和分隔行）。
func openUploadForm(w http.ResponseWriter, r *http.Request, logPrefix string, writeSlack time.Duration) (*multipart.Reader, error) {
	controller := http.NewResponseController(w)
	if err := controller.SetReadDeadline(time.Now().Add(layoutUploadReadTimeout)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		log.Printf("%s: 放宽上传读超时失败：%v", logPrefix, err)
	}
	if err := controller.SetWriteDeadline(time.Now().Add(layoutUploadReadTimeout + writeSlack)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		log.Printf("%s: 放宽上传写超时失败：%v", logPrefix, err)
	}
	r.Body = http.MaxBytesReader(w, r.Body, layoutFileMaxBytes+1<<20)
	return r.MultipartReader()
}

// uploadFileName 只留文件名本身（Windows 浏览器会带整条路径）。
func uploadFileName(part *multipart.Part) string {
	return path.Base(strings.ReplaceAll(part.FileName(), "\\", "/"))
}

// parseLayoutFormRequest 上传 Word：边读边限大小，不落临时文件。
func parseLayoutFormRequest(w http.ResponseWriter, r *http.Request) (layoutRequest, *layoutError) {
	reader, err := openUploadForm(w, r, "layout-api", layoutMaxWait+30*time.Second)
	if err != nil {
		return layoutRequest{}, newLayoutError(layoutErrBadRequest, "multipart/form-data 读不出来："+err.Error())
	}
	fields := map[string]string{}
	var fileName string
	var file []byte
	var extra []string
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				return layoutRequest{}, newLayoutError(layoutErrFileTooLarge,
					fmt.Sprintf("上传的文件超过 %d MB", layoutFileMaxBytes>>20))
			}
			return layoutRequest{}, newLayoutError(layoutErrBadRequest, "上传中断或表单格式不对："+err.Error())
		}
		name := part.FormName()
		switch {
		case name == layoutFileField:
			if file != nil {
				_ = part.Close()
				return layoutRequest{}, newLayoutError(layoutErrTooManyInputs, "一次只能传一个 file")
			}
			data, err := outbound.ReadBounded(part, layoutFileMaxBytes)
			_ = part.Close()
			var tooLarge *http.MaxBytesError
			if errors.Is(err, outbound.ErrResponseTooLarge) || errors.As(err, &tooLarge) {
				return layoutRequest{}, newLayoutError(layoutErrFileTooLarge,
					fmt.Sprintf("上传的文件超过 %d MB", layoutFileMaxBytes>>20))
			}
			if err != nil {
				return layoutRequest{}, newLayoutError(layoutErrBadRequest, "上传中断："+err.Error())
			}
			fileName, file = uploadFileName(part), data
		case slices.Contains(layoutFormFields, name):
			value, err := outbound.ReadBounded(part, 4<<10)
			_ = part.Close()
			if err != nil {
				return layoutRequest{}, newLayoutError(layoutErrBadRequest, "表单字段 "+name+" 太长或读不出来")
			}
			fields[name] = string(value)
		default:
			_ = part.Close()
			extra = append(extra, name)
		}
	}
	if len(extra) > 0 {
		name := extra[0]
		if slices.Contains(layoutBodyFields, name) {
			if file != nil {
				return layoutRequest{}, newLayoutError(layoutErrTooManyInputs,
					layoutInputFieldList()+" 只能给一个，这次表单里还带了 "+name)
			}
			return layoutRequest{}, newLayoutError(layoutErrBadRequest,
				"表单上传只收 Word 文件；"+name+" 请用 application/json 发")
		}
		return layoutRequest{}, newLayoutError(layoutErrBadRequest, "不认识的表单字段 "+name+"；只收 "+strings.Join(layoutFormFields, "、"))
	}
	var repost *bool
	switch strings.ToLower(strings.TrimSpace(fields["repost"])) {
	case "":
	case "true":
		v := true
		repost = &v
	case "false":
		v := false
		repost = &v
	default:
		return layoutRequest{}, newLayoutError(layoutErrBadRequest, "repost 只能写 true 或 false")
	}
	req, lerr := layoutRequestBase(fields["account"], fields["title"], repost)
	if lerr != nil {
		return layoutRequest{}, lerr
	}
	wait, lerr := parseLayoutWait(fields["wait_seconds"], layoutDefaultWait, layoutMaxWait)
	if lerr != nil {
		return layoutRequest{}, lerr
	}
	req.Wait = wait
	if file == nil {
		return layoutRequest{}, newLayoutError(layoutErrBadRequest, "表单里没有 file：Word 文件放在 file 字段")
	}
	if len(file) == 0 {
		return layoutRequest{}, newLayoutError(layoutErrUnsupportedFile, "上传的文件是空的")
	}
	req.Kind, req.FileName, req.File = layoutInputWord, fileName, file
	// 读完了：接下来最多等 wait，写超时照这个重算。
	if err := http.NewResponseController(w).SetWriteDeadline(time.Now().Add(wait + 30*time.Second)); err != nil && !errors.Is(err, http.ErrNotSupported) {
		log.Printf("layout-api: 重设上传写超时失败：%v", err)
	}
	return req, nil
}

// ---- 准备载体 ----

func emptyLayoutNodeInput(kind layoutCarrierKind) layoutNodeInput {
	return layoutNodeInput{Kind: kind, Blocks: []Block{}}
}

func (a *layoutAPI) prepare(ctx context.Context, op *layoutOperation, req layoutRequest) (layoutPrepared, *layoutError) {
	view := layoutInputJSON{Kind: string(req.Kind)}
	switch req.Kind {
	case layoutInputWechatURL, layoutInputWebURL:
		view.URL = req.URL
		return a.prepareURL(ctx, req, view)
	case layoutInputFeishuDoc:
		view.URL = req.URL
		if a.feishu == nil {
			return layoutPrepared{}, newLayoutError(layoutErrFeishuUnavailable, "飞书导出没有接上")
		}
		doc, lerr := a.feishu.exportAs(ctx, op.id, req.RequestID, req.Feishu, req.FeishuAsPerson)
		if lerr != nil {
			return layoutPrepared{}, lerr
		}
		input := emptyLayoutNodeInput(layoutCarrierDocx)
		input.Title, input.FileName = doc.Title, doc.FileName
		input.DocxBase64 = base64.StdEncoding.EncodeToString(doc.Docx)
		return layoutPrepared{Input: input, View: view, ImagesMirrored: doc.ImagesMirrored}, nil
	case layoutInputWord:
		view.FileName = req.FileName
		docx, mirrored, lerr := prepareLayoutWord(ctx, req.FileName, req.File)
		if lerr != nil {
			return layoutPrepared{}, lerr
		}
		input := emptyLayoutNodeInput(layoutCarrierDocx)
		input.Title = strings.TrimSuffix(strings.TrimSuffix(req.FileName, path.Ext(req.FileName)), ".")
		input.FileName = req.FileName
		input.DocxBase64 = base64.StdEncoding.EncodeToString(docx)
		return layoutPrepared{Input: input, View: view, ImagesMirrored: mirrored}, nil
	case layoutInputHTML:
		page := parseWechatPage(req.Body, wechatPageOptions{Blocks: articleBlockOptionsForAccount(a.rules, req.Account.ID)})
		if len(page.Blocks) == 0 {
			return layoutPrepared{}, newLayoutError(layoutErrEmptyArticle, "html 里没认出正文段落")
		}
		input := emptyLayoutNodeInput(layoutCarrierBlocks)
		input.Title, input.SourceName, input.Byline, input.Blocks = page.Title, page.SourceName, page.Byline, page.Blocks
		view.SourceName = page.SourceName
		return layoutPrepared{Input: input, View: view}, nil
	case layoutInputMarkdown:
		input := emptyLayoutNodeInput(layoutCarrierMarkdown)
		// FileName 只有智能体入口给（交接给编辑器的 .md 文件名，标题兜底和上传 .md 一样取它）；排版接口不给。
		input.Text, input.FileName = req.Body, req.FileName
		return layoutPrepared{Input: input, View: view}, nil
	case layoutInputText:
		input := emptyLayoutNodeInput(layoutCarrierText)
		input.Text = req.Body
		return layoutPrepared{Input: input, View: view}, nil
	}
	return layoutPrepared{}, newLayoutError(layoutErrBadRequest, "不认识的输入种类")
}

// prepareURL 和 /api/fetch-article 同一套导入（importArticleURL），这里只把没导成的原因翻成接口的错误码。
func (a *layoutAPI) prepareURL(ctx context.Context, req layoutRequest, view layoutInputJSON) (layoutPrepared, *layoutError) {
	if a.fetcher == nil {
		return layoutPrepared{}, newLayoutError(layoutErrFetchFailed, "抓取没有接上")
	}
	imp := importArticleURL(ctx, a.fetcher, req.URL, articleBlockOptionsForAccount(a.rules, req.Account.ID))
	switch imp.Failure {
	case articleImportOK:
		if imp.FromReader {
			input := emptyLayoutNodeInput(layoutCarrierMarkdown)
			input.Title, input.Source, input.Text = imp.ReaderTitle, req.URL, imp.ReaderMarkdown
			input.FetchMeta = layoutFetchMeta{Source: req.URL}
			return layoutPrepared{Input: input, View: view, Warnings: []layoutWarningJSON{layoutWarning("reader_fallback")}}, nil
		}
		article := imp.Article
		input := emptyLayoutNodeInput(layoutCarrierBlocks)
		input.Title, input.Source, input.SourceName, input.Byline = article.Title, req.URL, article.SourceName, article.Byline
		input.Blocks = article.Blocks
		input.FetchMeta = layoutFetchMeta{Source: req.URL, Provenance: article.provenance()}
		view.SourceName = article.SourceName
		return layoutPrepared{Input: input, View: view}, nil
	case articleImportPageTooLarge:
		return layoutPrepared{}, layoutErr(layoutErrPageTooLarge).withCause(imp.Err)
	case articleImportMessagePage:
		// 公众号回的是提示页（参数错误、文章被删）：和验证页一样拿不到正文，不当成网络问题叫人等着重发
		return layoutPrepared{}, layoutErr(layoutErrWechatVerifyPage).withCause(imp.Err)
	case articleImportWechatNoBody:
		if imp.Err != nil {
			return layoutPrepared{}, layoutErr(layoutErrFetchFailed).withCause(imp.Err)
		}
		return layoutPrepared{}, layoutErr(layoutErrWechatVerifyPage)
	case articleImportFoodTalksFailed:
		err := imp.Err
		if err == nil {
			err = errors.New("FoodTalks 文章没有正文")
		}
		return layoutPrepared{}, layoutErr(layoutErrFetchFailed).withCause(err)
	}
	// articleImportReaderFailed
	if imp.Err != nil {
		return layoutPrepared{}, layoutErr(layoutErrFetchFailed).withCause(fmt.Errorf("直抓：%v；阅读模式：%w", imp.Err, imp.ReaderErr))
	}
	return layoutPrepared{}, layoutErr(layoutErrPageHasNoBody).withCause(imp.ReaderErr)
}

// prepareLayoutWord .doc 先转 .docx，再拆图转存。返回去掉图片、图片表已指向 OSS 的 docx 和转存张数。
func prepareLayoutWord(ctx context.Context, fileName string, data []byte) ([]byte, int, *layoutError) {
	docx := data
	if len(data) >= len(ole2Magic) && bytes.Equal(data[:len(ole2Magic)], ole2Magic) {
		loURL, loToken := libreOffice()
		if loURL == "" {
			return nil, 0, layoutErr(layoutErrDocConvertUnavailable)
		}
		converted, err := convertViaLibreOffice(ctx, loURL, loToken, data, fileName)
		if err != nil {
			return nil, 0, layoutErr(layoutErrDocConvertFailed).withCause(err)
		}
		docx = converted
	} else if !bytes.HasPrefix(data, []byte("PK\x03\x04")) {
		return nil, 0, layoutErr(layoutErrUnsupportedFile)
	}
	if !docxContainsEntry(docx, "word/document.xml") {
		if !bytes.HasPrefix(data, []byte("PK\x03\x04")) {
			return nil, 0, layoutErr(layoutErrWordUnreadable)
		}
		// 是 zip 但不是 Word（表格、PPT、普通压缩包）。
		return nil, 0, layoutErr(layoutErrUnsupportedFile)
	}
	stub, err := stripImagesFromDocxWithProgress(ctx, docx)
	if err != nil {
		return nil, 0, layoutErr(layoutErrDocxImagesUnreadable).withCause(err)
	}
	mirrored := 0
	if docxContainsEntry(stub, docxImageURLMapEntry) {
		if !docImageMirroringConfigured() {
			return nil, 0, newLayoutError(layoutErrImageMirrorFailed, "图片转存服务没配置").withCause(errors.New("WECHAT_UPLOAD_ENDPOINT 未配置"))
		}
		out, count, err := mirrorCachedDocxImagesToOSS(ctx, docx, stub)
		if err != nil {
			return nil, 0, layoutErr(layoutErrImageMirrorFailed).withCause(err)
		}
		stub, mirrored = out, count
	}
	if lerr := checkLayoutDocxCarrier(stub); lerr != nil {
		return nil, 0, lerr
	}
	return stub, mirrored, nil
}

// checkLayoutDocxCarrier 交给排版程序前最后看一眼：不能还带着图（排版程序那边没法处理），也不能太大。
func checkLayoutDocxCarrier(docx []byte) *layoutError {
	if layoutDocxHasMedia(docx) {
		return layoutErr(layoutErrDocxImagesUnreadable).withCause(errors.New("拆图后 word/media/ 里还有文件"))
	}
	if len(docx) > layoutDocxMaxBytes {
		return newLayoutError(layoutErrFileTooLarge,
			fmt.Sprintf("Word 去掉图片后还有 %d MB，超过 %d MB", len(docx)>>20, layoutDocxMaxBytes>>20))
	}
	return nil
}

func layoutDocxHasMedia(docx []byte) bool {
	zr, err := zip.NewReader(bytes.NewReader(docx), int64(len(docx)))
	if err != nil {
		return false
	}
	for _, file := range zr.File {
		if strings.HasPrefix(file.Name, "word/media/") && !file.FileInfo().IsDir() {
			return true
		}
	}
	return false
}

// ---- 排版程序（Node）----

// layoutRenderer 把载体交给排版程序排。单独成口子好在测试里换假的。
type layoutRenderer interface {
	Layout(ctx context.Context, req layoutNodeRequest) (layoutNodeResult, *layoutError)
}

type layoutNodeStats struct {
	Images   int `json:"images"`
	Headings int `json:"headings"`
}

// layoutNodeResult 排版程序 200 的回答里 Go 要用的部分。它还回 images（html 里 src 的原文，样稿考卷核对用），
// Go 不读：图片以自己扫的为准；output_hash 也由 Go 在换完图片地址后自己算。
type layoutNodeResult struct {
	HTML    string          `json:"html"`
	Title   string          `json:"title"`
	Summary string          `json:"summary"`
	Repost  bool            `json:"repost"`
	Footer  bool            `json:"footer"`
	Stats   layoutNodeStats `json:"stats"`
	Rule    layoutRuleJSON  `json:"rule"`
	Build   string          `json:"build"`
	// Check 校对看的标题和正文纯文字（engine.js layoutArticleForCopy 的 checkTitle、checkText）。
	Check articleCheckSource `json:"check"`
}

type layoutNodeClient struct {
	baseURL string
	token   func() string
	client  *http.Client
}

func newLayoutNodeClientFromEnv() *layoutNodeClient {
	return &layoutNodeClient{baseURL: layoutRenderURL(), token: renderToken, client: &http.Client{Timeout: layoutNodeTimeout}}
}

func (c *layoutNodeClient) Layout(ctx context.Context, req layoutNodeRequest) (layoutNodeResult, *layoutError) {
	token := c.token()
	if token == "" {
		return layoutNodeResult{}, newLayoutError(layoutErrRenderUnavailable, "排版程序的凭证没配置").
			withCause(errors.New("RENDER_TOKEN 未配置"))
	}
	body, err := json.Marshal(req)
	if err != nil {
		return layoutNodeResult{}, layoutErr(layoutErrRenderFailed).withCause(err)
	}
	if len(body) > layoutNodeMaxBody {
		return layoutNodeResult{}, newLayoutError(layoutErrRequestTooLarge,
			fmt.Sprintf("这篇交给排版程序的内容有 %d MB，超过 %d MB", len(body)>>20, layoutNodeMaxBody>>20))
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/layout", bytes.NewReader(body))
	if err != nil {
		return layoutNodeResult{}, layoutErr(layoutErrRenderUnavailable).withCause(err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+token)
	resp, err := c.client.Do(httpReq)
	if err != nil {
		return layoutNodeResult{}, layoutContextError(ctx, layoutErr(layoutErrRenderUnavailable).withCause(err))
	}
	defer resp.Body.Close()
	raw, err := outbound.ReadBounded(resp.Body, layoutNodeMaxResponse)
	if err != nil {
		return layoutNodeResult{}, layoutContextError(ctx, layoutErr(layoutErrRenderFailed).withCause(fmt.Errorf("读排版程序回答：%w", err)))
	}
	if resp.StatusCode != http.StatusOK {
		var failure struct {
			Error string `json:"error"`
			Code  string `json:"code"`
		}
		_ = json.Unmarshal(raw, &failure)
		return layoutNodeResult{}, layoutNodeError(resp.StatusCode, failure.Code, failure.Error)
	}
	var out layoutNodeResult
	if err := json.Unmarshal(raw, &out); err != nil {
		return layoutNodeResult{}, layoutErr(layoutErrRenderFailed).withCause(fmt.Errorf("排版程序回答不是约定的 JSON：%w", err))
	}
	if strings.TrimSpace(out.HTML) == "" {
		return layoutNodeResult{}, layoutErr(layoutErrRenderFailed).withCause(errors.New("排版程序回了空 html"))
	}
	return out, nil
}

// layoutNodeError 排版程序的错误码翻成对外的。请求是 Go 组的，unsupported_input、bad_request、unknown_account
// 都是两边对不上，对调用方一律说 render_failed；只有内容本身的问题（读不出、没正文）原话转告。
func layoutNodeError(status int, code, message string) *layoutError {
	cause := fmt.Errorf("排版程序 HTTP %d code=%s：%s", status, plaintext.FirstNonEmpty(code, "-"), message)
	message = strings.TrimSpace(message)
	switch code {
	case "rules_unavailable":
		return layoutErr(layoutErrRulesUnavailable).withCause(cause)
	case "word_unreadable":
		return newLayoutError(layoutErrWordUnreadable, plaintext.FirstNonEmpty(message, layoutErrorSpecByCode[layoutErrWordUnreadable].Message)).withCause(cause)
	case "empty_article":
		return newLayoutError(layoutErrEmptyArticle, plaintext.FirstNonEmpty(message, layoutErrorSpecByCode[layoutErrEmptyArticle].Message)).withCause(cause)
	case "render_failed", "unsupported_input", "bad_request", "unknown_account":
		return layoutErr(layoutErrRenderFailed).withCause(cause)
	}
	if status == http.StatusServiceUnavailable || status == http.StatusBadGateway {
		return layoutErr(layoutErrRenderUnavailable).withCause(cause)
	}
	return layoutErr(layoutErrRenderFailed).withCause(cause)
}
