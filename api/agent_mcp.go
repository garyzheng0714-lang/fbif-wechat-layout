package main

// agent_mcp.go — 智能体入口（MCP）：同事在 Codex、Claude Code 这类智能体里连上排版工具，让它替自己排版、校对，
// 排好给一个链接，人在排版工具编辑器里打开接着改、复制到后台。只排版和校对，不碰任何平台（不存草稿、不发布）。
//
//   - 登录：智能体先走 MCP 授权（internal/mcpauth，本服务自己当授权服务器），授权页认人走统一登录，
//     只放 FBIF 飞书登录的同事；每次调用、每次换令牌都核一遍还在不在、有没有被停用（agentAllowed）。
//   - 排版：和排版接口（红线 46）同一条路 layoutAPI.launch，成品与网页「导入→复制」逐字一样。
//   - 校对：和网页「AI 校对」同一个 articleChecker，送的标题和正文与编辑器里那张卡逐字一样，同一篇只查一次。
//   - 交接：每篇记下这次交的是什么（链接、Markdown、文字、Word 原件），编辑器打开 /<渠道>/<账号>?agent=<编号>
//     时按同一份输入重新导入（public/js/agent-handoff.js），和人自己粘贴、上传一模一样；记录留 7 天。

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"fbif-wechat-layout/api/internal/mcpauth"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const (
	// agentToolWait 一次工具调用最多等多久：Codex 默认一次调用 60 秒超时，留出余量，没完就给编号让它再来取。
	// 排好的成品和排版接口的一起存在操作库里（layoutResultTTL、layoutResultMaxBytes，重启就没了；编辑器链接不受影响，
	// 它按记下的输入重新导入）。
	agentToolWait = 40 * time.Second
	// agentRecordKeep 交接记录（编辑器打开要用的输入）留多久；agentRecordsMaxBytes 全部记录合计上限，满了先丢最早的。
	agentRecordKeep      = 7 * 24 * time.Hour
	agentRecordsMaxBytes = 2 << 30
	// agentTextMaxBytes 交来的 Markdown、文字最长多少（线上最长稿 3.8 万字约 114KB）。
	agentTextMaxBytes = 4 << 20
	// 传 Word 的一次性地址：10 分钟内传一次；同时等着传的全站最多 agentMaxUploads 个、每人 agentUploadsPerPerson 个。
	agentUploadTTL        = 10 * time.Minute
	agentMaxUploads       = 50
	agentUploadsPerPerson = 5
)

var agentIDPattern = regexp.MustCompile(`^ag_[A-Za-z0-9_-]{22}$`)

func newAgentID() string {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		panic("智能体编号生成失败：" + err.Error())
	}
	return "ag_" + base64.RawURLEncoding.EncodeToString(raw)[:22]
}

type agentDeps struct {
	auth     *authService
	layout   *layoutAPI
	checker  *articleChecker
	stateDir string // 授权记录、交接记录放这里（和用户库同一个目录）
	issuer   string // 本服务给程序用的地址：授权服务器 issuer，也是上传地址的前缀
	site     string // 人用界面的地址（siteURL）：编辑器链接的前缀，授权确认页也从这里提交
	now      func() time.Time
	wait     time.Duration // 一次工具调用最多等多久，不填是 agentToolWait（测试里调短）
}

// registerAgentEntry 挂上智能体入口的全部路由：授权（/.well-known/*、/oauth/*）、MCP（/mcp）、传 Word、编辑器取回输入。
func registerAgentEntry(mux *http.ServeMux, deps agentDeps) error {
	if deps.now == nil {
		deps.now = time.Now
	}
	if deps.wait <= 0 {
		deps.wait = agentToolWait
	}
	guard, err := mcpauth.New(mcpauth.Options{
		Issuer:       deps.issuer,
		SiteOrigin:   siteOriginOf(deps.site),
		ResourcePath: "/mcp",
		ResourceName: "排版工具",
		Scope:        "layout",
		StateFile:    filepath.Join(deps.stateDir, "agent-grants.json"),
		Person: func(r *http.Request) (mcpauth.Person, bool) {
			user, err := deps.auth.currentUser(r)
			if err != nil {
				return mcpauth.Person{}, false
			}
			return mcpauth.Person{ID: user.ID, Name: user.Name}, true
		},
		RequireLogin: deps.auth.Page,
		Allowed:      deps.auth.agentAllowed,
		Now:          deps.now,
	})
	if err != nil {
		return err
	}
	records, err := openAgentRecords(filepath.Join(deps.stateDir, "agent-results"), deps.now)
	if err != nil {
		return err
	}
	hub := &agentHub{
		layout:  deps.layout,
		checker: deps.checker,
		auth:    deps.auth,
		records: records,
		base:    strings.TrimRight(deps.issuer, "/"),
		site:    strings.TrimRight(deps.site, "/"),
		now:     deps.now,
		wait:    deps.wait,
		uploads: map[string]*agentUpload{},
	}
	guard.Register(mux)
	mux.Handle("/mcp", guard.Protect(hub.mcpHandler()))
	mux.HandleFunc("POST /api/agent/uploads/{id}", hub.handleUpload)
	mux.HandleFunc("GET /api/agent/results/{id}", noStoreHandler(hub.handleRecord))
	mux.HandleFunc("GET /api/agent/results/{id}/file", noStoreHandler(hub.handleRecordFile))
	return nil
}

// agentAllowed 这个人现在能不能让智能体替他用排版工具：在用户库里、没停用，并且是不在停用名单上的飞书同事（agentCheck）。
func (s *authService) agentAllowed(ctx context.Context, userID string) error {
	user, ok, err := s.users.Get(userID)
	if err != nil {
		return errors.New("账号库读不出来，过一会儿再试")
	}
	if !ok || user.Status != authUserActive {
		return errors.New("这个账号已停用")
	}
	return s.agentCheck(user)
}

// ---- 本体 ----

type agentHub struct {
	layout  *layoutAPI
	checker *articleChecker
	auth    *authService
	records *agentRecordStore
	base    string // 程序用的地址（上传 Word）
	site    string // 人用界面的地址（编辑器链接）
	now     func() time.Time
	wait    time.Duration

	mu      sync.Mutex
	uploads map[string]*agentUpload
}

// agentUpload 一个传 Word 的一次性地址。busy 正在传，ready 传好了。
type agentUpload struct {
	personID string
	expires  time.Time
	busy     bool
	ready    bool
	fileName string
}

func (h *agentHub) editorURL(account accountMeta, id string) string {
	return h.site + "/" + account.Channel + "/" + account.ID + "?agent=" + id
}

func (h *agentHub) dropExpiredLocked() {
	now := h.now()
	for id, up := range h.uploads {
		if now.After(up.expires) {
			delete(h.uploads, id)
			_ = os.Remove(h.records.uploadPath(id))
		}
	}
}

// ---- MCP ----

const agentInstructions = `排版工具：把文章排成 FBIF 各公众号或 FoodTalks 网站的样式，再做 AI 校对（错别字、事实风险）。只排版和校对，不发布、不存草稿。
用法：layout_article 交一篇（链接、Markdown 或文字；Word 先调 prepare_upload 拿上传地址）。排好会给 editor_url，原样交给用户：用户在排版工具里打开，接着改、复制到后台。
要校对就调 check_article。没排完、没查完会给 result_id，再调 get_layout_result 或 check_article 接着等。`

func (h *agentHub) mcpHandler() http.Handler {
	server := mcp.NewServer(&mcp.Implementation{Name: "fbif-layout", Title: "FBIF 排版工具", Version: "1"},
		&mcp.ServerOptions{Instructions: agentInstructions})
	mcp.AddTool(server, &mcp.Tool{
		Name:        "layout_article",
		Title:       "排版",
		Description: "按某个账号的样式排一篇文章。url、markdown、text、upload_id 只给一个。最多等 " + layoutDurationLabel(agentToolWait) + "，排好给 editor_url；没排完给 result_id，用 get_layout_result 接着等。",
		InputSchema: agentLayoutInputSchema(),
		Annotations: &mcp.ToolAnnotations{OpenWorldHint: ptrBool(true), DestructiveHint: ptrBool(false)},
	}, h.toolLayout)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "get_layout_result",
		Title:       "取排版结果",
		Description: "取 layout_article 没排完的那一篇，最多等 " + layoutDurationLabel(agentToolWait) + "。include_html=true 时带上成品 HTML（很长，一般不用：给用户 editor_url 就行）。",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true},
	}, h.toolResult)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "check_article",
		Title:       "AI 校对",
		Description: "校对排好的那一篇：和排版工具编辑器里的「AI 校对」同一套检查。模型要想两三分钟，没查完回 status=checking 或 verifying，再调一次接着等。改法不会自动改进文章：用户在编辑器里点「改正」。",
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, IdempotentHint: true, OpenWorldHint: ptrBool(false)},
	}, h.toolCheck)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "prepare_upload",
		Title:       "传 Word",
		Description: "要排 Word（.docx、.doc）时先调这个，拿一个 " + layoutDurationLabel(agentUploadTTL) + "内有效、只能用一次的上传地址，在终端里运行返回的 command（把 <本地文件路径> 换成文件路径），传完把 upload_id 交给 layout_article。",
		Annotations: &mcp.ToolAnnotations{IdempotentHint: false, DestructiveHint: ptrBool(false), OpenWorldHint: ptrBool(false)},
	}, h.toolPrepareUpload)
	return mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, &mcp.StreamableHTTPOptions{
		Stateless:    true,
		JSONResponse: true,
		// 本服务在 nginx 后面听 127.0.0.1，Host 是公网域名：SDK 防 DNS 重绑定那一道会把每个请求都挡掉。
		DisableLocalhostProtection: true,
	})
}

func ptrBool(v bool) *bool { return &v }

type agentLayoutInput struct {
	Account  string `json:"account" jsonschema:"按哪个账号的样式排"`
	URL      string `json:"url,omitempty" jsonschema:"公众号文章、普通网页、飞书云文档的链接（飞书文档用你本人的飞书权限读）"`
	Markdown string `json:"markdown,omitempty" jsonschema:"整篇文章的 Markdown（带页脚）：开头一行 # 标题 是文章标题，## 起是小标题，- 列表、> 引用照常写；图片写 ![](https://…) 公开地址。你自己写的、改过的稿用它"`
	Text     string `json:"text,omitempty" jsonschema:"用户给的一段纯文字原样交，和在编辑器里粘贴文字一样"`
	UploadID string `json:"upload_id,omitempty" jsonschema:"prepare_upload 给的编号：Word 传上去之后填"`
	Title    string `json:"title,omitempty" jsonschema:"只对 markdown 有用：Markdown 开头没有 # 标题 时用它当标题"`
}

// agentLayoutInputSchema account 列出能选的账号（id 和名字），智能体不用猜。
func agentLayoutInputSchema() *jsonschema.Schema {
	schema, err := jsonschema.For[agentLayoutInput](nil)
	if err != nil {
		panic("layout_article 的参数表生成失败：" + err.Error())
	}
	account := schema.Properties["account"]
	var names []string
	for _, id := range catalogOrderIDs() {
		meta, _ := accountMetaByID(id)
		account.Enum = append(account.Enum, id)
		view := layoutAccountView(meta)
		names = append(names, id+"="+view.Name+"（贴进"+view.PasteInto+"）")
	}
	account.Description = "按哪个账号的样式排：" + strings.Join(names, "；")
	return schema
}

type agentResultInput struct {
	ResultID    string `json:"result_id" jsonschema:"layout_article 给的 result_id"`
	IncludeHTML bool   `json:"include_html,omitempty" jsonschema:"带上成品 HTML"`
}

type agentCheckInput struct {
	ResultID string `json:"result_id" jsonschema:"layout_article 给的 result_id"`
}

type agentLayoutOutput struct {
	ResultID  string   `json:"result_id" jsonschema:"这一篇的编号：get_layout_result、check_article 用它"`
	Status    string   `json:"status" jsonschema:"running 还在排；done 排好了；failed 没排成"`
	EditorURL string   `json:"editor_url,omitempty" jsonschema:"在排版工具里打开这一篇：原样交给用户，用户打开后接着改、复制到后台"`
	Account   string   `json:"account" jsonschema:"账号名"`
	PasteInto string   `json:"paste_into,omitempty" jsonschema:"成品粘进哪个后台"`
	Title     string   `json:"title,omitempty"`
	Summary   string   `json:"summary,omitempty" jsonschema:"摘要（FoodTalks 账号从开头导语取）"`
	Repost    *bool    `json:"repost,omitempty" jsonschema:"按转载（true）还是原创（false）排的"`
	Images    int      `json:"images,omitempty" jsonschema:"正文图片数"`
	Headings  int      `json:"headings,omitempty" jsonschema:"小标题数"`
	Warnings  []string `json:"warnings,omitempty" jsonschema:"排好了但要留意的事"`
	HTML      string   `json:"html,omitempty" jsonschema:"成品 HTML（include_html 才给）"`
	Error     string   `json:"error,omitempty" jsonschema:"没排成的原因"`
	Next      string   `json:"next" jsonschema:"下一步怎么做"`
}

type agentCheckFix struct {
	Wrong    string `json:"wrong" jsonschema:"写错的字"`
	Correct  string `json:"correct" jsonschema:"应改成"`
	Evidence string `json:"evidence" jsonschema:"原句"`
}

type agentCheckIssue struct {
	Label    string `json:"label" jsonschema:"哪类问题"`
	Level    string `json:"level" jsonschema:"warning；block 是阻断级"`
	Evidence string `json:"evidence" jsonschema:"原句"`
	Reason   string `json:"reason,omitempty" jsonschema:"说明"`
}

type agentCheckOutput struct {
	ResultID  string            `json:"result_id"`
	Status    string            `json:"status" jsonschema:"checking 通读全文中；verifying 条目已出、在复核改法；done 查完；failed 没查成；off 这个环境没接校对模型"`
	Fixes     []agentCheckFix   `json:"fixes" jsonschema:"改法唯一的确定错误"`
	Issues    []agentCheckIssue `json:"issues" jsonschema:"确定有问题、要人判断怎么改的"`
	Notes     []agentCheckIssue `json:"notes" jsonschema:"待核：不一定是错，人看一眼"`
	EditorURL string            `json:"editor_url,omitempty" jsonschema:"在排版工具里打开这一篇，校对卡上能一键改正"`
	Error     string            `json:"error,omitempty"`
	Next      string            `json:"next" jsonschema:"下一步怎么做"`
}

type agentUploadOutput struct {
	UploadID  string `json:"upload_id" jsonschema:"传完交给 layout_article"`
	UploadURL string `json:"upload_url"`
	Command   string `json:"command" jsonschema:"在终端里运行：把 <本地文件路径> 换成 Word 文件的路径"`
	ExpiresIn int    `json:"expires_in" jsonschema:"多少秒内有效"`
}

// agentPerson 取这次调用的人（mcpauth.Protect 认出来的）。
