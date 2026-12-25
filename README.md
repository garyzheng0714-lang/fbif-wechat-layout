# fbif-wechat-layout

![类型](https://img.shields.io/badge/%E7%B1%BB%E5%9E%8B-%E5%86%85%E5%AE%B9%E6%8E%92%E7%89%88%E4%B8%8E%E5%8F%91%E5%B8%83-2563eb)
![Go](https://img.shields.io/github/go-mod/go-version/garyzheng0714-lang/fbif-wechat-layout?filename=api%2Fgo.mod&logo=go&logoColor=white)
![前端](https://img.shields.io/badge/%E5%89%8D%E7%AB%AF-React-087ea4?logo=react&logoColor=white)
![状态](https://img.shields.io/badge/%E7%8A%B6%E6%80%81-%E7%94%9F%E4%BA%A7%E4%BD%BF%E7%94%A8%E4%B8%AD-16a34a)
![README](https://img.shields.io/badge/README-%E4%B8%AD%E6%96%87-brightgreen)

FBIF 内容排版与发布工具，用于把 DOCX、Markdown、剪贴板正文或文章链接转换成适配微信公众号或 FoodTalks CMS 的 HTML，并提供“公众号文章 → FoodTalks 隐藏草稿 → 飞书审核 → 人工公开”的受控发布流水线。

## 仓库定位

- **分类**：内容工具 / 多渠道排版 / 受控发布流水线。
- **服务对象**：FBIF 公众号编辑、FoodTalks 网站编辑和需要统一文章样式与审核流程的内容运营人员。
- **服务宿主**：交互式输出面向微信公众号编辑器和 FoodTalks CMS；程序化接口供内部内容流水线调用。本仓库不是浏览器插件，也不是飞书多维表格插件。

## 在智能体里用（MCP）

同事可以在 Codex、Claude Code、Cursor 这类智能体里用排版工具：把稿子交给智能体，说排成哪个账号，它排好给一个链接，打开就在排版工具里接着改、点「复制全文」粘进后台；也能让它做 AI 校对。只排版和校对，不存草稿、不发布、不碰任何平台。只有用飞书登录的 FBIF 同事能用。

**接入（每人一次）**：打开 [排版工具](https://fbifmp-layout.foodtalks.cn)，点左下角自己的头像 →「接入智能体」→「复制提示词」，发给你的智能体。它会把排版工具加上，带你用飞书登录、在确认页点「允许」。

提示词和窗口里的一样，也可以直接从这里复制：

<!-- agent-connect-prompt：由 public/js/agent-connect.js 生成（README_UPDATE=1 node --test tests/agent-connect.test.mjs），别手改 -->

```text
请帮我把「FBIF 排版工具」接进来。接好后，我就能让你按 FBIF 各个公众号和 FoodTalks 网站的样式排版、做 AI 校对。

它是一个远程 MCP 服务器：
- 名称：fbif-layout
- 地址：https://fbifmp-layout.foodtalks.cn/mcp
- 传输方式：Streamable HTTP
- 登录：标准 MCP OAuth（自动发现、动态注册），不用钥匙。配置里不要填 headers、token、client_id。

请按下面做：

1. 加服务器。先认清你是哪个客户端，按对应的一条加到用户级（所有项目都能用）。已经有 fbif-layout 且地址一样就跳过；地址不一样就先删掉旧的再加。
   - Codex（命令行、IDE 插件、桌面版共用 ~/.codex/config.toml）：codex mcp add fbif-layout --url https://fbifmp-layout.foodtalks.cn/mcp
   - Claude Code：claude mcp add --transport http --scope user fbif-layout https://fbifmp-layout.foodtalks.cn/mcp
   - Cursor：在 ~/.cursor/mcp.json 的 "mcpServers" 里加 "fbif-layout": {"url": "https://fbifmp-layout.foodtalks.cn/mcp"}
   - VS Code（Copilot）：code --add-mcp '{"name":"fbif-layout","type":"http","url":"https://fbifmp-layout.foodtalks.cn/mcp"}'
   - Gemini CLI：gemini mcp add --scope user --transport http fbif-layout https://fbifmp-layout.foodtalks.cn/mcp
   - Windsurf（现名 Devin Desktop）：在它的 mcp_config.json（~/.codeium/windsurf/ 或 ~/.config/devin/ 下）的 "mcpServers" 里加 "fbif-layout": {"serverUrl": "https://fbifmp-layout.foodtalks.cn/mcp"}
   - Claude 桌面版：不要用「添加自定义连接器」（那是从云端连过来，登录回不到这台电脑）。在 claude_desktop_config.json（设置 → 开发者 → 编辑配置）的 "mcpServers" 里加 "fbif-layout": {"command": "npx", "args": ["-y", "mcp-remote", "https://fbifmp-layout.foodtalks.cn/mcp"]}，要装了 Node.js；改完让我完全退出再打开 Claude 桌面版。
   - 别的客户端：照它自己的文档，加一个上面这样的远程 MCP 服务器。
   要写你自己的配置文件或连网，需要权限就向我申请；还是做不了（没有终端、改不了文件），就告诉我在哪里点、填什么，我自己来。

2. 登录。触发 fbif-layout 的 OAuth 登录：
   - Codex：加完会自己打开浏览器；没打开就运行 codex mcp login fbif-layout。IDE 插件、桌面版加完要重启（点 Restart）才连上。
   - Claude Code：让我在 Claude Code 里输入 /mcp，选 fbif-layout，再选登录；也可以在终端运行 claude mcp login fbif-layout
   - Cursor、VS Code、Windsurf：让我在 MCP 设置里点 fbif-layout 旁边的登录（Connect / Login / Start），弹窗问要不要登录就选允许
   - Gemini CLI：让我输入 /mcp auth fbif-layout
   - Claude 桌面版：重新打开后会自己打开浏览器
   浏览器会打开 FBIF 登录页：我用飞书登录，再在确认页点「允许」。这一步只能我自己来，你不要代填任何东西。
   如果报回调地址不对（redirect_uri），说明这个客户端是从云端连过来的，这里接不了，请告诉我改用上面列的客户端。

3. 确认接好。用客户端自己的办法看 fbif-layout 已连上、已登录（比如 codex mcp list、claude mcp list）。多数客户端要新开一个对话才看得到新工具，需要的话告诉我。工具有四个：layout_article（排版）、get_layout_result（取没排完的那篇）、check_article（AI 校对）、prepare_upload（交 Word 前拿上传地址）。

4. 用一两句话告诉我接好了，再教我这样用：
   - 把稿子交给你：公众号或网页链接、飞书文档链接、Markdown、文字、Word 都行，说要排成哪个账号。你调 layout_article，把回来的编辑器链接给我；我打开链接，在排版工具里接着改，点「复制全文」粘进后台。
   - 要校对就让你调 check_article，你把要改的地方列给我。
   - 它只排版和校对，不存草稿、不发布，不碰任何平台。

如果你是网页里的 ChatGPT、claude.ai 这类不在我电脑上运行的智能体，接不了（登录只能回到我自己的电脑），请直接告诉我改用上面列的客户端。
```

<!-- /agent-connect-prompt -->

自己动手加也行：MCP 地址 `https://fbifmp-layout.foodtalks.cn/mcp`，远程 MCP（Streamable HTTP），OAuth 登录，不用钥匙。

**怎么调用**：直接跟智能体说，比如「用 fbif-layout 把这篇排成 FBIF食品饮料创新：https://mp.weixin.qq.com/s/…」「把我刚写的这篇按 FoodTalks 网站排，再校对一下」「把 ~/Downloads/稿子.docx 排成什么是系列」。

| 工具 | 做什么 |
| --- | --- |
| `layout_article` | 按某个账号的样式排一篇（`account` 加 `url`、`markdown`、`text`、`upload_id` 其中一个）；最多等 40 秒，排好给 `editor_url`，没排完给 `result_id` |
| `get_layout_result` | 接着等没排完的那篇（`result_id`） |
| `check_article` | AI 校对，和编辑器「AI 校对」同一套；模型要想两三分钟，没查完再调一次 |
| `prepare_upload` | 排 Word 前拿一个 10 分钟内有效、只能用一次的上传地址 |

`editor_url` 只有本人能打开，留 7 天。接法细节与维护见 [docs/agent-mcp.md](docs/agent-mcp.md)，为什么这么做见 [ADR](docs/adr/2026-11-18-agent-mcp.md)。

## 渠道与账号入口

排版工具进入方式：

- 打开 `/` 会**无条件重定向到 `/mp/fbif`**（FBIF 公众号编辑器），不再有渠道选择门户。
- 公众号、FoodTalks 和管理后台共用 `frontend/` 构建的 `public/app.html`。公众号入口 `/mp/<packId>` 支持 FBIF、WowFood爆品超市、FoodTalks什么是系列、FoodTalks食品资讯。
- FoodTalks 入口是 `/ft/<packId>`。打开 `/ft/ft-default` 使用默认排版，顶栏可复制全文或带内联样式的 HTML 源码，供编辑粘贴到 FoodTalks 后台。
- 左栏导入卡第一行的账号菜单按渠道分组。同渠道切换时更新当前模板和规则，跨渠道时先保存本篇草稿，再打开目标编辑器。
- 老 URL（`/app.html`、`/mp`）仍可用，作为公众号工具的过渡 alias。
- 人用界面挂在 `work.fbif.com/layout/`（nginx 去掉 `/layout`、带 `X-Forwarded-Prefix` 转来），老域名在根上：Go 发页面时按这次请求写 `<base href>`、跳转也带上这段路径（`api/site_base.go`），前端地址一律相对它或用 `BASE`（`public/js/site-base.js`），不写 `/` 开头的站内地址（`tests/site-base-paths.test.mjs` 守着）。

**网站工具的排版规则**（参考 [VanilMsou/FoodtalksArticleLayout](https://github.com/VanilMsou/FoodtalksArticleLayout) 已移植）：

- `ft-default` 的 `<h2>` / `<h3>` 和正文 `<p>` 输出 `text-align: justify`；`ft-series` 在 `justify_paragraphs=false` 时去掉这层 inline style
- 空行显式输出 `<p><br /></p>`（`ft-default` 同时保留两端对齐样式）
- 图片与图注输出为 `figure.image > img.mc-img + figcaption`；横图默认 600，长图（高/宽 ≥ 1.7）固定宽 400，其他竖图按高 375 反推且宽度不低于 300，自然宽不超过 300 的近正方小图按二维码宽 150 输出；表格内 DOCX 图片按 Word 显示宽度输出
- 图片注释使用 12px、`#888888`，按关键词智能识别（图片来源/资料来源/数据来源/来源/制图/截图/图注/注/Source/Photo/Image/Credit）
- 参考来源使用 `#888888`，自动补 `[1]` `[2]` `[3]` 编号
- 标题自动等级识别：`一二三 + 中文标点` → h2、`（一）（二）` → h3、9 个关键词（背景/简介/总结/分析/案例/介绍/概述/结论/展望）+ 短句 → h2；署名行前缀（作者/编辑/出品/撰文…）不升标题；同文本 ≤16 字无序号标题全篇重复 ≥2 次判账号装饰行整体删除（2026-08-17）
- 转载稿开头已有「本文为X原创，作者：Y」时删除文末公众号口径来源/作者行；没有开头署名时仍降级 14px 灰斜体。转载声明《标题》超链接优先公众号「阅读原文」；自家号转发且阅读原文为空时先查 Feed 订阅列表，未订该号再 TikHub 广域搜（搜一搜），标题+出处都对上才用，核验不过不链回自家转载页（2026-08-18；补链 2026-08-25）
- 访谈自动识别（两个及以上「角色：」前缀各现 ≥3 次）：提问方 FoodTalks 蓝并加粗、回答方默认色加粗；提问方按书名号/问号率/首现判定；提问方前缀独立成段时与提问内容合并（2026-08-17）
- 中文标点转换：跟 CJK 字符邻接的 ASCII 标点 `,:;?!().` 转为中文形态，保留小数和域名里的点；英文词中撇号（`tea'stone`、`Peet's`）统一为英文 `'`，原文的 `’` 也改回（与公众号 `punctuation.js` 同口径，2026-10-15）
- 连续独立链接段之间不插空行
- DOCX 首个"作者："行之前的前置材料默认剥离
- 表格：蓝底白字表头 + 浅灰网格线、全格居中、列宽按 Word gridCol 比例；关键视觉以 HTML 属性 + 内容层双写（`border`/`cellpadding`/`align`/`bgcolor`/`width` 属性、表头 `<strong>`），保证粘进 FoodTalks 后台被清洗内联样式后不丢样；表格内图片按 Word 里设置的显示宽度统一尺寸（2026-07-06）

## 当前状态（代码与长期契约核对至 2026-08-14）

- **账号目录单一真相源**：账号先登记在 `api/account_catalog.go`，再运行 `npm run gen:registry` 生成 `public/js/rule-packs/registry.js`；生成文件不手改。账号与默认 preset 在启动时做成对校验。
- **文章底部**由各渠道的排版模板输出。FoodTalks 编辑器在文章底部拖尾面板调整片段顺序、开关和图片。单稿改动由 `public/js/site-footer-state.js` 读取和保存。
- **FoodTalks URL 导入与页脚默认值**：网站渠道的公众号 URL 导入一律按转载处理，先移除微信原文导流尾，再输出网站转载声明；`ft-default` 的完整页脚在全新浏览器中默认开启，不依赖历史 localStorage 状态。
- **微信草稿存活保护**：公众号复制层对更多文章卡片、微信图床属性、位图占位和异步回写做 T0 安全约束，防止内容粘贴后在“保存草稿”阶段被微信清洗掉。
- **FoodTalks CMS 存活保护**：网站表格同时输出 HTML 属性、内容层和 inline style，保证 TinyMCE 清洗样式后仍保留边框、对齐、表头和 Word 图片尺寸。
- **飞书云文档导入走异步作业**：导出、剥图与图片镜像在服务端作业里完成，前端用 long-poll 拿真实阶段进度；正文图一次性批量镜像到 OSS。预览在离屏 staging 备齐并解码后整帧提交，导入期间旧文章保持可见。真实 10MB 级多图文档的生产耗时仍是未排期验收项，触发条件是下一次生产多图导入验收。
- **排版接口**：`/api/layout/v1/*` 给公司内部系统和同事用，交链接、飞书文档、Word、HTML、Markdown 或文字加一个账号（6 个都行），拿回与网页点「复制」逐字一样的成品 HTML；每家一把 `flk_` 钥匙，名单在 FBIF 中台。只排版、不建发布单。说明书见 [docs/layout-api.md](docs/layout-api.md)，维护见 [docs/layout-api-maintenance.md](docs/layout-api-maintenance.md)。
- **程序化渲染（旧）**：Bearer 鉴权的 `/api/render` 和 `/api/html-to-blocks` 给 Feed 用，账号认 `public/js/rule-packs/registry.js` 登记的全部账号，原有账号输出字节不动。
- **受控发布流水线**：提交公众号文章 URL 后，系统依次抓取、渲染、转存图片、AI 预填与风险检查、写入 FoodTalks 隐藏草稿，并停在 `awaiting_review`。默认只有飞书卡片或管理员审核的 `approve` 能翻公开；管理后台「发布链路」打开自动发布后，新同步且风险为 `pass|warning` 的稿会由系统持久化 approve 后直接上线，群卡和下线按钮仍保留。审核请求只持久化 `publicizing` 决策并立即返回，FoodTalks 请求由可恢复后台 worker 执行。
- **上游只交链接**：`site-sync` 与 `official-sync` 只接收链接、规则包和分类证据；正文、标题、来源、作者或封面一旦出现就显式 400。详细字段、状态码与幂等见 [发布接入契约](docs/publish-intake-contract.md)。
- **审核卡与风险分层**：待审、已发布、已驳回、异常卡都保留封面、标题、标签、摘要和预览/原文入口。只有显式 `confirmed` 的实质性问题进首屏，其余待核提示收进完整报告；审核群只发卡片。`card-refresh` 可原位重建历史卡；任务已经使用 `ReviewCardMsgIDs` 多群映射时，切群后新群没有自己的 message id 就发新卡。只带 legacy `ReviewCardMsgID` 的旧任务仍可能回退更新旧群，是待修兼容风险。
- **FoodTalks 内容组装**：原创与转载分别走独立分类配置；所有文章的 AI 标签都在 `tag_type_id=6` 中按规范化名称等值解析、从不新建；Mote 文章再优先加 Mote/系列标签，最多 3 个，只有 Mote 新系列（段首「这是我XX系列的第N篇」）会自动建系列标签。系列声明段与链到公众号合集的「XX系列」链到系列标签页；Mote 正文里的公众号文章链换成站内已发布稿，找不到才留公众号链。进 FoodTalks 和第三方平台的正文都切除微信导流尾；正文非空白字符 ≥3000 且 h2+h3 ≥5 时在发布组装层写确定性目录。
- **外部分发是正交子状态机**：FoodTalks 继续接收原创与转载；只有已审核、已在 FoodTalks 公开且确认为自有原创的任务，才能分发：头条号、百家号都经自己的分发服务（FBIF-多平台分发工具，`DISTRIBUTION_API_URL`）存草稿、读回对得上就公开发布，发布中、平台审核中的每分钟查一次，发出去后文章链接回到审核卡「查看文章」（2026-10-30 起；之前只存草稿，那时存的草稿不补发）。发哪几个号看多维表格「平台账号」：本服务从 FBIF 中台的配置包读（`GET /api/config/bundle/layout`，带 ETag 长等待，换了版本中台才回话），缓存在任务库旁的 `distribution-accounts.json`，每篇只发「来源公众号」是它的在用文章号。每个平台账号单独推送、单独记状态（`external_distribution_lanes`），一个平台失败不挡其他平台；各平台一样的版式规则在这里落进外发通用版正文块（`docs/distribution-blocks.md`），每种块写成哪个平台的什么标签、平台的标题与封面限制只在分发服务，本服务经 `GET /v1/platforms` 取、缓存在 `distribution-platforms.json`（启动时、配置包换了版本时取，兜底 6 小时一次）。表里勾了「自动外发」的号在原创公开后自动同步（2026-10-14 暂停，2026-10-30 用户同意恢复），名额按平台各算（头条号每天最多 5 篇）；审核卡最底下常显「分发到其他平台」区，每篇原创一个细框块，块内每个平台一行，写状态与文章链接，按钮只推这一个平台（还没同步过或没发出去的）。推送前按平台查标题/摘要字数与封面尺寸，不过就记为「待修改」（不推、不占名额），在这个平台的行里直接改（预填建议、点选正文大图），或从链接在飞书侧边栏打开 `/distribute.html` 上传封面（点选、拖入或粘贴，传上去就换上，没有别的问题即同步）；原封面只差一点（放大 ≤1.5 倍即达标）时自动放大转存，不用人换；同时以普通消息在审核卡的话题里 @ 署名里的作者（没署名或作者不在群里时 @ 管理后台设置的分发负责人），写清要改什么、有哪几种改法。存量原创用 `auto-backfill` 补发，每个平台每天最多 3 篇、白天间隔 1 小时；已有记录的平台（含人工登记的已发稿）不再推。分发服务存完草稿当场读回核对标题、小标题、加粗、图片、图注与封面，对不上或没读回来就不发、停在草稿，卡片这个平台的行写「未发布」和对不上的地方，monitoring 给 warning；平台没通过写「未通过」。结果不明的按同一个幂等键向分发服务查，不另存草稿、不再点发布；发布中过 30 分钟告警，审核中过 24 小时提醒。没成的（失败、停在草稿）系统自己重推（2026-11-12 起，`api/publish_external_retry.go`）：停下后 10 分钟、1 小时、4 小时各一次，之后每天一次，到最初请求后 7 天，只在北京时间 9–21 点；停在草稿的按现在的内容另存一篇（幂等键加 `.r<n>`）再发，卡片那一行写「HH:MM 自动重试；原因」，前 3 次都没成才告警。过了 7 天还停在草稿的，由人发出去后用人工登记接口补文章链接。云梭 2026-10-24 下线：它留下的旧记录只显示，没发出去的可以从卡片重新同步。
- **手工发布优先且同题防重**：运营在 CMS 手工发布/编辑的稿件不用流水线库存覆盖。待审卡会 best effort 标红同题已发布稿；首次审核公开的 `stagePublicize` 在写入公开意图前再硬检，命中或 CMS 查询失败都 fail closed。
- **环境状态不写死在文档**：代码同时支持 `test|production`，当前生产实例实际指向必须现场核验 `/api/publish/readiness` 与对应 URL，不从 README 或旧日志推断。
- **已知未闭环（不可发布）**：至少包括图宽 preset 迁移与离线 fallback 仍是旧口径、同题硬闸未覆盖 `stageRepublish`、ADR 中立层仍保留 FBIF 专用兼容字面量、legacy 审核卡切群可能更新旧群、群成员审核的运行时与 env schema 要求未收敛，以及导入框快捷键会同时复制旧预览并提交新内容。完整验收阻断见 [FoodTalks URL 导入验收基准](docs/agents/foodtalks-url-import-acceptance.md)；这些问题要另做功能修复与真实验收，不能靠文档宣称完成。
- **部署门禁**：`main` 部署串行排队；全量检查通过后，API、静态资源、render service、env schema、systemd 单元与老域名的 nginx 站点文件先进入隔离 staging，再事务切换。写暂停窗口只清理已退役的本仓库 watchdog 与审核群监控播报；外检由 `FoodTalks_Feed` 负责。

## 功能

- 解析 DOCX / Markdown，保留标题、正文、图片、超链接、列表、引用和参考来源等结构。
- 粘贴正文逐行排成正文，只排正文不加页脚；行首记号与行内链接、加粗照 Markdown 认，选中复制网页时补回列表圆点与序号；带图片链接的按 Markdown 文档排。
- 粘贴微信公众号文章或网页链接后，由 Go API 抓取并转换为结构化内容；失败时回退到备用读取路径。
- 导入飞书云文档：在导入框输入 `@` 搜索，或直接粘贴飞书文档链接。服务端以异步作业导出 Word、剥离正文图并一次性批量镜像到 OSS，前端按作业上报的真实阶段推进进度条；正文与图片在离屏准备就绪后整帧上屏，导入期间旧文章保持可见。需用 FBIF 的飞书账号登录，并授权飞书一次（身份菜单或导入框里的「授权飞书…」）。授权（refresh_token）由服务端替他续（授权模板 `api/internal/feishugrant`，每 6 小时看一次谁该轮换），连续 30 天没用才停；授权被撤销、飞书明确拒绝续期时，导入框再给「授权飞书…」。
- URL 导入会保留微信文章的图片说明组：`图片 -> 图注 -> 图片来源` 必须连续渲染为浅灰图注，不得把 `图片来源：` 当成正文或文章来源。
- 使用 `public/js/templates/fbif.js` 和 `public/css/wx-theme.css` 生成 FBIF 公众号样式。
- 区分预览层与复制层：预览可使用原图；复制按钮点击时立即写入当前可粘贴 HTML，CSS 内联、微信兼容结构和已准备好的图片结果会进入复制层。
- 支持图片代理、裁剪编辑、格式检测、上传重试和“更多文章”卡片合成；“更多文章”链接会抓取标题、头图和正文媒体图，选图弹窗优先使用当前卡片自己的媒体库；图片与“更多文章”合成结果在后台准备，不能阻塞复制按钮。
- “更多文章”是规则里的可选模块：规则后台可开启/关闭，并用卡片编辑器维护新文章默认推荐列表；JSON 中对应 `modules.more_articles.enabled` 和 `modules.more_articles.default_cards`。
- “更多文章”URL 粘贴支持移动端 input-only 行为；输入合法微信文章链接后会自动抓取，重复输入同一链接不闪烁状态。
- 支持旧版 `.doc` 经 LibreOffice 服务或 CloudConvert 转换为 `.docx` 后继续解析。
- 编辑器一次只处理一篇文章；支持品牌页脚开关和“更多文章”组合页脚。
- 支持多账号规则绑定，当前 6 个账号：`FBIF食品饮料创新`、`WowFood爆品超市`（公众号，复用 fbif 模板）、`FoodTalks什么是系列`（公众号，独立 foodtalks-series 模板）、`FoodTalks食品资讯 foodtalks-mp`（公众号，与什么是系列共用 foodtalks-series 模板，规则里 `site_article_layout` 打开：贴 FoodTalks 文章链接 `foodtalks.cn/news/<id>` 经管理接口取正文，开头署名挪到文末、网站文末换成本号页脚，饼干序号图与页脚图在 `public/assets/foodtalks-mp/`）、`网站默认 ft-default`与`网站·什么是系列 ft-series`（网站渠道，foodtalks-site 模板），各有独立服务端默认规则绑定；规则库 schema v4 为每条规则保存受限 `baseline_id`，并为账号绑定保存单调修订号。自建规则必须显式选择继承基线，不再默认串到 FBIF；规则配置可按模块组织 `theme`、`supporting`、`more_articles`、`workflow` 等参数，并保存渠道独立的 `behavior`，本地设置仅作离线降级。
- 原创 DOCX 以首个 `作者：` 行作为正文起点；该行之前的编辑前置材料不进入编辑器预览。
- DOCX 连续正文段落会保留紧凑排版；只有原文空段分隔的位置才恢复标准段后间距。
- URL 导入会识别文章级 `来源 / 出处 / 出品`、`作者 / 撰文 / 撰稿 / 文`、`编辑 / 责编`，分隔符支持 `：`、`:`、`/`、`|`、`｜`。转载稿把这些信息移到正文开头，原创稿仍放在正文末尾、标准 FBIF `提示：` 页脚前；两者都只渲染一次，来源、作者、编辑依次独立成行（有值才显示）。正文有显式来源时优先使用；没有时以微信抓取结构里的 `source_name`（公众号名称）补 `来源：`，不会把结构化 `byline` 擅自补成作者。署名行使用公众号蓝色、`1.75` 行高和正常字形，不斜体，连续署名行之间不额外空行。
- 正文最后一段（包括参考来源末行）与标准 FBIF `提示：` 页脚之间保留标准段落间距，避免正文尾部贴住页脚。
- 默认行为规则下，作者为 `Mote莫特` 或 `Mote 莫特` 时，会在“参考来源”上方自动插入固定署名图片；后台 `代码化规则` 可调整作者/来源/页脚文案和这类受限插图动作。
- 支持内部内容发布任务：同一来源 URL 幂等建单，任务失败可从失败阶段续跑；封面、摘要优先用公众号原封面和原摘要（`msg_desc`），AI 只在原文缺值时兜底并预填标签、作者和优化说明，不允许修改正文 HTML。

## 技术栈

- 前端界面使用 React、TypeScript 和飞书组件库，由 Vite 构建。排版内核为网页与排版服务共用的 JavaScript 模块。
- 后端：Go 1.26，标准库 `net/http`
- 测试：Node.js `node --test`、Playwright、Go test，并设 JavaScript/Go 覆盖率棘轮门槛
- 每次发版前，P0 工作流都会检查 JS 语法和循环依赖，跑 Go 格式检查、vet、staticcheck、并发测试、覆盖率和 govulncheck，核对 npm 依赖、Shell 脚本、Python 编译和环境配置。浏览器测试用 Chromium，按 lockfile 缓存浏览器。

## 项目结构

```text
.
├── frontend/
│   ├── src/editor/                 # 公众号和 FoodTalks 编辑器
│   ├── src/admin/                  # 规则管理等后台页面
│   └── src/lark-design/            # 飞书组件库
├── public/
│   ├── index.html                  # 根重定向页（无条件跳转到 /mp/fbif）
│   ├── app.html                    # 构建生成的编辑器与管理后台页面（/mp/*、/ft/*、/admin/*）
│   ├── distribute.html             # 构建生成的第三方平台改稿页
│   ├── ui-assets/                  # 构建生成的界面脚本与样式
│   ├── footer.html                 # 页脚模板
│   ├── css/wx-theme.css            # 微信内容样式
│   ├── js/
│   │   ├── engine.js               # 单篇导入、预览、页脚与复制
│   │   ├── editor-shell.js         # 导入内容的分流与网站摘要
│   │   ├── session-restore.js      # 跨渠道编辑器快照保存与恢复
│   │   ├── parser.js               # DOCX / Markdown 解析
│   │   ├── uploader.js             # 图片上传与重试
│   │   ├── clipboard.js            # 剪贴板复制（网页和内核共用的 copyText）
│   │   ├── events.js               # 编辑器事件名（内核和网页共用）
│   │   ├── css-inline.js           # 复制前 CSS 内联
│   │   ├── article-check.js        # 左栏「AI 校对」卡：排好自动查、预览里标出错处、改正 / 撤销（红线 49）
│   │   ├── text-fixes.js           # 校对用的文字工具：HTML → 纯文字、找到一处错、改掉它
│   │   ├── more-articles*.js       # “更多文章”配置与合成
│   │   ├── asset-library.js        # 总素材库 {{asset#id}} 引用解析
│   │   ├── blocks/                 # 底部区块数据、渲染与单篇设置
│   │   ├── rule-presets.js         # 规则参数 schema、行为加载和 API 封装
│   │   ├── rule-behavior.js        # 公众号受限行为规则 schema、校验和执行
│   │   ├── rule-behavior-foodtalks*.js  # 网站 / 系列受限行为规则（与公众号物理隔离，红线#19）
│   │   ├── rule-packs/registry.js  # 账号包注册表（go run . -emit-registry 生成，勿手改）
│   │   └── templates/              # 渲染器：fbif（公众号）/ foodtalks-site（网站）/ foodtalks-series（系列）+ mp-blocks / site-blocks 底部，三套互不 import
│   ├── fonts/                      # Noto Sans Hans 字体文件和许可证
│   └── version.json                # 部署版本信息
├── api/
│   ├── main.go                     # 启动接线；静态文件与渠道路由在 static_files.go
│   ├── article_html.go             # 取正文 HTML（js_content）
│   ├── wechat_page.go              # 公众号页面上的标题、署名、来源、转载、摘要、封面（parseWechatPage 只解析一遍）
│   ├── article_blocks.go           # 正文块格式（说明书 docs/article-blocks.md 由它生成）
│   ├── article_check.go            # 网页校对接口 POST /api/article-check（风险检查 + 校对复核，只查不建单）
│   ├── account_catalog.go          # 账号目录（accountCatalog()，registry.js 的 -emit-registry 源）
│   ├── rule_defaults.go            # 各账号 / preset 服务端默认成对登记（红线#2/#22）
│   ├── rule_presets.go             # 规则预设存储与后台 API
│   ├── rule_bottom_blocks.go       # 统一 bottom_blocks 默认与校验（强制 schema_version=2）
│   ├── block_type_catalog.go       # 底部区块类型目录（-emit-blocks 源）
│   ├── rule_asset_library.go       # 素材库服务端存储
│   ├── rule_behavior.go            # 默认行为规则和服务端合并逻辑
│   ├── rule_config_validation.go   # 规则字段、模块、行为和取值校验
│   ├── wechat_blocks.go            # 微信文章块提取（入口与段落归类；遍历、图注、强调拆在 wechat_dom/captions/emphasis.go）
│   ├── publish_*.go                # FoodTalks 发布任务、状态机、审核、预览与 AI 元数据
│   ├── internal/foodtalks/         # FoodTalks 后台接口客户端（资讯、快讯、轮播图、凭证健康）与环境差异合同
│   ├── feishu_docs_http.go         # 飞书云文档搜索与异步导出作业路由
│   ├── feishu_export_jobs.go       # 导出作业管理器：阶段进度、long-poll、限流与过期回收
│   ├── doc_image_mirror.go         # 剥离图批量镜像到 OSS 并重写 DOCX 图片 URL
│   └── feishu_*.go                 # 飞书登录、审核通知、卡片回调与长连接
├── render-service/                 # Node headless 渲染服务
├── deploy/
│   ├── nginx/                       # 老域名的 nginx 站点文件（人用的界面那段在 FBIF-工作台）
│   ├── systemd/                     # API / renderer 可版本化服务单元
│   ├── config/                      # env-manifest.txt 变量清单，由它生成的 env-schema.json 与无密钥示例
│   └── scripts/                     # 事务部署、部署拓扑 topology.sh 与 env 验证器
├── tests/                          # 前端模块测试
├── DESIGN.md                       # 设计系统和交互约束
├── package.json
└── README.md
```

## 快速开始

### 构建编辑页面

在仓库根目录安装前端依赖并构建页面。构建结果写进 `public/`，由下面的 Go 服务提供编辑器、账号规则和排版接口。

```bash
npm --prefix frontend ci
npm --prefix frontend run build
```

### 运行 Go API 与静态文件服务

适合测试文章抓取、图片代理、旧版 `.doc` 转换等后端能力：

```bash
cd api
go run . -port 9000
```

健康检查：

```bash
curl http://127.0.0.1:9000/api/health
```

默认只监听本机 `127.0.0.1`（生产由 nginx 对外转发，不直接暴露端口）。要让局域网里的手机等设备访问，启动时加 `-host 0.0.0.0`。

## 使用流程

1. 上传 DOCX / Markdown，或粘贴文章链接 / 正文。
2. 检查预览层中的正文、图片、引用和“更多文章”卡片。
3. 原创 DOCX 默认读取首个 `作者：` 行作为作者信息；作者行会显示为蓝色、非斜体，不要在正文中重复保留。
4. URL 导入文章时，图片来源应显示为浅灰小字号图注；文章级来源、作者、编辑应在提示页脚前只出现一次。
5. 按需裁剪图片、调整排版偏好或切换页脚。“更多文章”的“替换图片”会从该卡片对应文章的媒体库里选图；旧卡片缺少媒体库时，点击替换会自动按卡片链接补抓一次。
6. 点击复制按钮后立即切换到微信公众号编辑器粘贴；图片上传和“更多文章”合成会提前或后台刷新复制层，不应让复制按钮等待。
7. 在微信公众号后台做最后预览和发布前检查。

### FoodTalks 发布前核对失败后怎么办

普通文章已经通过审核，且还没向网站发出公开请求时，如果同名检索、跨渠道查重或恢复时读取草稿失败，系统会保留原稿和审批记录。前四次分别等 1、5、10、15 分钟再试，此后每次等 15 分钟。连续失败 3 次会告警，恢复后告警自动解除。服务重启时立即接着核对，无需再次点发布。

恢复前重新查重并核对站点、审批版本和网站草稿。网站已发布的只同步结果。草稿改过、已下架、命中重复或自动审批对应的开关关闭，都不会自动公开。系统审批从建单算，人工审批从点通过算，超过 24 小时不再自动恢复。已经发出公开请求但结果未明的仍按原流程核对，历史失败任务不会批量补发。

**网站自动化运营群（2026-12-17 用户决定）**。自动转载和快讯只发正式站，自动发布保持关闭。`REPRINT_AUTO_PUBLISH_PRODUCTION` 和 `FLASH_AUTO_PUBLISH_PRODUCTION` 均默认关，沿用各自每日上限。`FLASH_ENABLED` 控制收稿。审核卡只投 `FOODTALKS_AUTO_OPS_CHAT_ID`，开启 `FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS` 后原群成员可操作这两条线，卡片和跟帖不艾特人。待审时官网没有稿。转载在本地预览，人工确认后建隐藏稿再翻公开，快讯确认后直接公开。历史测试站任务只读。交稿、推送和回查对照[接入契约第 11 节](docs/publish-intake-contract.md)。部署守卫 `FOODTALKS_EXPECTED_TARGET` 和客户投稿两套凭证保持原样。

**FoodTalks 审核记录**。在 FBIF 中台为排版工具配置 `FOODTALKS_REVIEW_TABLE`，按 `大表编号/子表编号` 填两个编号，审核应用须有编辑权限。留空时不写表。只记录发到指定运营群的正式站转载和快讯。按首次送审时间归年，同一篇按类型与任务号更新原行。已发布以 FoodTalks 公开结果为准，后台手动发的也会记。决定不发、超时关闭和其他系统关单分开统计。

沿用原审核卡。转载保留编辑填写的发布理由或不发原因，快讯保留已选的不发原因。没有记录的理由可直接在表里补。写表不影响审核和发稿，服务启动时核对已有记录，之后只跟随任务变动或重试失败项。连续三次失败会在发布监控中报 `review_table_sync_failed`。

同名检索按网站返回的总数查完各页，缺页或重复页会报错。网站正常响应、查重列表、排版请求和排版结果按每份 16 MiB 读取，超过上限会明确报错，不截断稿件继续发。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查 |
| `POST` | `/api/fetch-article` | 抓取文章正文并返回结构化内容或 Markdown |
| `POST` | `/api/fetch-article-meta` | 获取文章标题、封面、规范链接和正文媒体图列表，用于“更多文章”卡片与选图弹窗 |
| `GET` | `/api/image-proxy` | 代理图片，绕过浏览器跨域限制 |
| `POST` | `/api/article-check` | 网页排版时的 AI 校对：交排好的标题和正文纯文字，回确定错误的改法、要核对的、待核的；与发布流水线同一套提示词和模型，同一份内容只查一次；一次最多等 25 秒，没完带 `have` 再交同一份接着等。要登录会话且同源（红线 49） |
| `POST` | `/api/oss-upload` | 图片上传入口；未配置上游时返回原 base64。要登录会话（cookie 须同源）或服务钥匙（`EXPENSIVE_API_TOKEN`、`RENDER_TOKEN`），只带 Origin/Referer 一律 401 |
| `POST` | `/api/wechat-upload` | 兼容旧名称的图片上传入口，门禁同上 |
| `POST` | `/api/doc-to-docx` | 旧版 `.doc` 转 `.docx`；要登录会话或 `EXPENSIVE_API_TOKEN`，付费的 CloudConvert 兜底只认 `EXPENSIVE_API_TOKEN` |
| `GET` | `/api/doc-cache/{hash}/{filename}` | 读取转换过程中缓存的图片（按内容哈希取，不过登录） |
| `GET` | `/api/feishu/docs/search?q=&limit=` | 按关键词搜索当前飞书登录用户可见的云文档，供编辑器 `@` 导入下拉使用；需 FBIF 飞书登录并授权过飞书（没授权回 403 `feishu_grant_required`） |
| `POST` | `/api/feishu/docs/export/jobs` | 创建飞书云文档导出作业，立即返回 `job_id` 与 `status_url` / `result_url`；导出、剥图与图片镜像在后台执行 |
| `GET` | `/api/feishu/docs/export/jobs/{job_id}?after=&wait_ms=` | long-poll 读取作业进度：服务端在 `version` 超过 `after` 时立即返回，逐阶段上报真实 `phase`/`done`/`total`（resolve、create、export_wait、download、optimize、image_enumerate、image_upload、image_map） |
| `GET` | `/api/feishu/docs/export/jobs/{job_id}/result` | 取回作业产物 DOCX；正文图已镜像成公网 URL，响应头带 `X-FBIF-Images-Mirrored` 与 `X-FBIF-Image-Count` |
| `DELETE` | `/api/feishu/docs/export/jobs/{job_id}` | 取消作业；前端切换或放弃导入时调用，服务端也会自行过期回收 |
| `POST` | `/api/feishu/docs/export` | 同步导出兼容入口（无进度）；交互式导入禁止使用，只走上面的异步作业接口 |
| `GET` | `/api/feishu/chats` | 读取当前飞书登录用户所在群列表，供规则后台选择审核群；需 FBIF 飞书登录并授权过飞书 |
| `GET` | `/auth/login?next=` | 没登录时去的地方：入口直接转给 FBIF 登录中心（账号密码、飞书都在那页），登录完回到 `next`；本项目没有登录页、不处理这条 |
| `GET` | `/auth/feishu/fbif/login?next=` | 直接用飞书登录（飞书客户端里没登录时前端走这条，不用再点）；登录中心处理 |
| `POST` | `/auth/feishu/logout` | 退出（登录中心处理；浏览器里经飞书登录的，同一浏览器的其他项目一起退出） |
| `GET` | `/auth/feishu-grant?next=` | 本人授权飞书一次（读云文档、列群），之后服务端自动续；回调 `/auth/feishu/fbif/qr-callback`，没授权成回 `next` 时带 `feishu_grant=denied/failed/mismatch/unavailable` |
| `GET` | `/api/auth/me` | 读取当前登录用户、登录方式、角色、飞书能力与飞书授权状态（`feishu`：`ok` / `required` / `none`）；没登录 401 带 `login_url`，登录服务连不上 503 |
| `GET` | `/api/me` | 登录中心的「我是谁」（入口转给中心），页面切回来时问它查登录；本项目页面的角色、能力用上面的 `/api/auth/me` |
| `GET` | `/api/rules/active?account=<id>` | 读取指定账号（公众号或网站，`account=fbif/wowfood/foodtalks-series/foodtalks-mp/ft-default/ft-series`）当前规则；未传 `account` 时默认读取 FBIF |
| `GET` | `/api/rules/presets` | 读取可供编辑器使用的规则预设目录 |
| `POST` | `/api/rules/admin/login` | 已退役的共享密码入口，固定返回 `410 Gone`；后台只认登录会话和角色 |
| `GET` | `/api/rules/admin/presets` | 列出规则预设，需已登录且角色为管理员/超级管理员 |
| `POST` | `/api/rules/admin/presets` | 保存规则预设，需已登录且角色为管理员/超级管理员，以及客户端读到的 `base_revision`（新建为 `0`）；过期写入返回 `409 revision_conflict` 和变化字段 |
| `PUT` | `/api/rules/admin/active` | 绑定某个账号当前应用的规则，请求为 `{ "account_id": "...", "id": "...", "base_revision": 1 }`，其中修订号来自账号的 `active_revision`；过期写入返回 `409 binding_revision_conflict` |
| `DELETE` | `/api/rules/admin/presets/{id}` | 删除规则预设，需已登录且角色为管理员/超级管理员 |
| `GET` | `/api/rules/admin/access-users` | 超级管理员读取已登录账号列表与后台角色 |
| `PUT` | `/api/rules/admin/access-users/{id}` | 超级管理员授权/收回管理员角色；超级管理员只能通过 `RULE_SUPER_ADMIN_OPEN_IDS` 配置 |
| `POST` | `/api/layout/v1/render` | 排版接口：交一篇、拿成品 HTML（或 202 + `poll_url`），需 `Authorization: Bearer flk_…`；`GET /api/layout/v1/operations/{id}` 取 202 的那篇；`GET /api/layout/v1/docs`、`/openapi.json` 是说明书，不用钥匙 |
| `POST` | `/mcp` | 智能体入口（MCP，Streamable HTTP）：工具 `layout_article`、`get_layout_result`、`check_article`、`prepare_upload`，需 OAuth 访问令牌；接法见上「在智能体里用」与 [docs/agent-mcp.md](docs/agent-mcp.md)（红线 51） |
| `GET` | `/.well-known/oauth-protected-resource[/mcp]`、`/.well-known/oauth-authorization-server` | MCP 授权的元数据：资源地址与授权服务器（本项目自己）；编辑器「接入智能体」窗口的 MCP 地址也从这里取 |
| `GET` `POST` | `/oauth/authorize`、`/oauth/token`、`/oauth/register`、`/oauth/revoke` | MCP 授权：授权页（没登录跳统一登录，确认页点「允许」）、换令牌、动态注册（回调只收本机地址）、吊销 |
| `POST` | `/api/render` | 程序化渲染，需 `Authorization: Bearer $RENDER_TOKEN` |
| `POST` | `/api/html-to-blocks` | HTML 转中立 Block[]，需 Bearer token |
| `POST` | `/api/publish/site-sync` | **只接收文章链接**：`url` + 可选 `rule_pack_id` + 分类证据。可选 `content_source_url` 只补「阅读原文」出处；可选 `status_callback_url`（只许指向 Feed 自己的域名）登记后，任务状态每变一次带签名推过去，见 [任务状态推送约定](docs/publish-status-callback.md)。带 `content_html` / `title` / `source_name` / `author` / `cover_url` 一律 400（见下方红线）。机器调用需 `X-Publish-Sync-Token` 与普通图文正向分类证据、有效 classifier version |
| `POST` | `/api/publish/official-sync` | 同样只接收链接，红线与判定同 site-sync；机器调用需要服务令牌与 fail-closed 证据 |
| `POST` | `/api/publish/sync-status` | 批量读取同步中心所需的紧凑任务状态；服务令牌或管理员鉴权，不返回正文、blocks 或模型原文。登记了 `status_callback_url` 的任务，同一份状态会主动推过去，这里只作兜底 |
| `GET` | `/api/publish/monitoring` | 跨系统监控摘要；服务令牌或管理员鉴权。任一任务仍在 processing、审核通知仍 pending/sending、审核卡缺失或失败/对账积压时均 `ready=false`；最近一次 FoodTalks 调用被 401 拒绝时报 `foodtalks_credential_invalid`（进 `alert_issues`，换 token 后下一次成功调用即清除）；外发保真核对 7 天内对不上或取不到线上正文的只进 `warnings`（`external_fidelity_mismatch` / `external_fidelity_unavailable`，不影响 `ready`）；任务状态推送 7 天内连续 8 次推不出去、已放弃的也只进 `warnings`（`status_callback_dead_letters`）；进程存活不等于业务完成 |
| `POST` | `/api/publish/monitor-alert` | 监控端用同步服务令牌提交结构化告警，本服务排成飞书卡片（按状态分颜色）转发到独立飞书私聊；不主动外检 |
| `GET` | `/api/publish/jobs` | 查询发布任务摘要，需管理员/超级管理员登录，或部署专用 `PUBLISH_ADMIN_SERVICE_TOKEN` |
| `POST` / `GET` | `/api/publish/ops/close-stale-reviews` | 仅登录的超级管理员可按任务号演练、关闭正式站待审卡和查看进度。自动转载用 `job_ids`，快讯用 `flash_job_ids`。满 30 小时自动关闭仅适用于转载。见[接入契约第 11.3 节](docs/publish-intake-contract.md#113-正式站转载和快讯审核卡关闭2026-12-17) |
| `GET` | `/api/publish/readiness` | 部署/运维只读验收：生成物存在/一致性、存储、目标环境、分类、渲染、飞书、AI 与 worker 暂停状态；需管理员角色或部署专用服务令牌，且只返回布尔/模式信息 |
| `GET` / `PUT` | `/api/publish/delivery-settings` | 读取/更新审核卡的飞书应用与目标群；管理员权限，写入还需飞书登录与当前群可见性 |
| `GET` / `PUT` | `/api/publish/delivery-settings/distribution-owners` | 分发负责人：GET 返回已选的人与审核群成员候选（换了推送应用会标 `stale`）；PUT `{open_ids}` 只收审核群成员，最多 10 人。外发前检查不过、署名里的作者没对上群里的人时，以普通消息在审核卡的话题里 @ 他们 |
| `PUT` | `/api/publish/delivery-settings/proofread-owners` | 校对负责人：选法同上（已选的人在上面 GET 的 `proofread` 里）。风险检查里确定无疑的错误经复核后，在审核卡的话题里 @ 他们，不挡同步 |
| `GET` | `/api/publish/failed-jobs` | 列出所有停在 failed 的发布任务（带能否重试 `retryable`、能否放弃 `abandonable`），管理后台「失败任务」用；需管理员登录或部署专用服务令牌 |
| `GET` | `/api/publish/jobs/{id}` | 查询发布任务详情，需管理员/超级管理员登录，或部署专用服务令牌 |
| `POST` | `/api/publish/jobs/{id}/review` | HTTP 审核默认关闭；仅显式开启、管理员鉴权且固定审核人位于飞书白名单时可用。approve 原子写入 `publicizing` 后立即返回，后台异步翻公开 |
| `POST` | `/api/publish/jobs/{id}/retry` | 从失败阶段续跑任务 |
| `POST` | `/api/publish/jobs/{id}/unpublish` | 按当前生命周期版本请求下线，外部 PUT 由后台 worker 执行 |
| `POST` | `/api/publish/jobs/{id}/republish` | 按当前生命周期版本请求重新公开已下线稿 |
| `POST` | `/api/publish/jobs/{id}/reconcile` | 人工处理 CreateNews / UpdateNews 结果不确定态：绑定已有草稿、确认未创建，或确认公开结果；需管理员角色或部署专用服务令牌 |
| `POST` | `/api/publish/jobs/{id}/rerender-latest` | 按任务编号用已存正文块走最新规则重排，不回源抓微信。短链过期时 `site-sync?rerender_latest` 会 400，存量待审单走这里。需管理员或部署专用令牌 |
| `POST` | `/api/publish/jobs/{id}/restage-current` | 丢掉不属于当前环境的旧草稿编号，再重排并在当前环境新建隐藏草稿。只适用于普通稿，自动转载和快讯的旧测试单只读，禁止把测试站 id 写到正式站。需管理员或部署专用令牌 |
| `POST` | `/api/publish/jobs/{id}/card-refresh` | 用当前代码重出审核卡。任务已有 `ReviewCardMsgIDs` 映射时，当前群有 id 就原位更新、没有就发新卡；只带 legacy `ReviewCardMsgID` 的旧任务仍可能回退更新旧群。需管理员或部署专用令牌 |
| `POST` | `/api/publish/jobs/{id}/risk-recheck` | 对待审任务用当前 prompt 真正重跑风险检查并更新卡片；不等同于只换样式的 `card-refresh` |
| `POST` | `/api/publish/jobs/{id}/notification-replay` | 重放失败通知 outbox；只救通知投递，不重跑业务阶段 |
| `POST` | `/api/publish/jobs/{id}/repair-wechat-trailer` | 对单篇已公开稿按当前规则切除微信导流尾、改 FoodTalks 上的正文和目录，不重开审核；先读线上稿，正文在后台被人改过就不覆盖，写前落意图，结果不确定转人工对账（看过 FoodTalks 后台再点一次：线上已切好的只记到本地） |
| `POST` | `/api/publish/repair-wechat-trailer` | 扫描并修复流水线可安全覆盖的已公开泄漏稿；CMS 人工稿优先 |
| `POST` | `/api/publish/jobs/{id}/sync-wechat-meta` | 已公开稿的封面/摘要与公众号对齐，只替换没人手改过的字段；公众号「原创」「转载」标记变了时，网站上没人手改过的来源类型、来源一起改，回包 `source_changed` |
| `POST` | `/api/publish/jobs/{id}/home-banner` | FBIF食品饮料创新的头条补建 FoodTalks 官网首页轮播图（不看是不是当天，建过的不建第二张），见 [docs/foodtalks-home-banner.md](docs/foodtalks-home-banner.md) |
| `POST` | `/api/publish/news/{id}/repair-links` | 按资讯 id 补链接（流水线稿与编辑手工稿都行）：系列声明/合集链→系列标签页，Mote 公众号文章链→站内稿；判定是转载、文末却写成 FBIF 原创的换掉这句，网站上标着原创的来源类型、来源、分类一起改成转载，明说了 FBIF 原创却标着转载的改回原创；只链已有标签，`?dry_run=1` 只报告 |
| `POST` | `/api/publish/jobs/{id}/retry-external-distribution` | 管理员确认待核对的平台草稿箱里没有这篇（或已删掉）后，只为待核对的平台按当前网站稿重新存草稿 |
| `POST` | `/api/publish/external-distribution/auto-backfill` | 把 `since`（RFC3339）之后公开、还有 auto 账号没有记录的原创记为补发待办，按各平台补发配额逐日推送；`dry_run:true` 只列名单 |
| `POST` | `/api/publish/jobs/{id}/external-distribution/unpublish` | 把发到某个号上的这篇下线（`account_id`、`reason` 必填，先 `dry_run`）：经分发服务下线，做成了卡片那一行改「已下线」、写原因，不再自动发、不给重新同步；分发服务还在做回 202，过一会儿再调 |
| `POST` | `/api/publish/jobs/{id}/external-distribution/sync` | 管理员替人点卡片上某个号的「同步至X」「重新同步至X」（`account_id` 是「平台账号」的 record_id）：和卡片按钮同一段受理，只推这一个号，已在平台上、正在同步的不重复同步 |
| `POST` | `/api/publish/jobs/{id}/external/update` | 只做卡片「更新到最新」的第二步（2026-11-30 用户：「我点按钮了之后，所有分发平台更新最新的」）：不动 FoodTalks，按网站现在的稿把经分发服务发出去的平台在原文上更新，链接不变、不另发；`{"dry_run":true}` 只请分发服务比一比、什么也不记，回每个平台的 `changes`、`remaining`、`found`；真做回 202，结果写在卡片上。卡片按钮和 `source-resync` 是先更新 FoodTalks、改好了再做这一步 |
| `POST` | `/api/publish/jobs/{id}/external-distribution/manual` | 管理员登记某平台人工已发（`account_id` + 平台域名 `url`，或 `lookup:true` 自动找头条号），或给已发布的平台补链接；登记后自动外发不再推这个平台；`dry_run:true` 只报告 |
| `GET` / `PUT` | `/api/publish/jobs/{id}/external-distribution/draft?t=` | 外发改稿页（`/distribute.html`，审核卡链接在飞书侧边栏打开）：GET 返回每个平台的状态、字数上限、建议与可选封面；PUT `{account, title?, summary?, cover_url?}`（`account` 是「平台账号」的 record_id） 只改这个平台推出去的版本，服务端重查，通过即推。需飞书登录 + 这篇的签名 `t`，或规则管理员 |
| `POST` | `/api/publish/jobs/{id}/external-distribution/cover?t=` | 改稿页上传封面（multipart `account` + `file`，可带页面里已改好的 `title`/`summary`；JPG/PNG ≤10MB，须达到平台封面下限）：转存后即换成这个平台的封面，问题都清了就推 |
| `POST` | `/api/feishu/card-callback` | 仅 `FEISHU_CALLBACK_MODE=webhook` 时开放；长连接模式返回 404 |
| `GET` | `/preview/publish/{id}?t=...` | HMAC 签名的审核预览入口；优先现铸 FoodTalks 官方预览 token，失败时回落本地审核页 |

## 配置

后端按需读取以下环境变量：

| 变量 | 说明 |
| --- | --- |
| `ENV` | 运行环境；生产必须显式为 `production`，此时账号/区块生成注册表缺失或不可读会拒绝启动 |
| `FBIF_CONFIG_SCHEMA_VERSION` | 运行配置结构版本；当前必须为 `1`，API 生产启动、renderer 健康检查和 publish readiness 都会 fail closed |
| `WECHAT_UPLOAD_ENDPOINT` | 图片上传代理上游；生产由部署托管为本机 `127.0.0.1:9000` 上传服务（上海内部工具服务器 `wechat-api.service`，`/opt/wechat-api/server.py`，要 `python3-pil` 和 pip 装的 `oss2`；只监听本机、不对公网，入口不把任何路径转给它）。未设置时仅保留 base64 预览降级，网站 URL 图片转存会明确失败 |
| `LIBREOFFICE_URL` | `.doc` 转 `.docx` 的 LibreOffice 转换服务地址 |
| `LIBREOFFICE_TOKEN` | LibreOffice 转换服务鉴权 token |
| `CLOUDCONVERT_API_KEY` | LibreOffice 不可用时的 CloudConvert fallback |
| `PUBLISH_ADMIN_SERVICE_TOKEN` | 部署/运维调用发布管理接口的机器服务令牌；不作为网页登录密码，也不下发到浏览器 |
| `RULE_SUPER_ADMIN_OPEN_IDS` | 超级管理员飞书 `open_id` 白名单，逗号分隔；真实身份值只放秘密配置，不写入仓库文档 |
| `AUTH_SESSION_SECRET` | 未上架预览页、外发改稿页签名用的密钥（派生独立子密钥）；不再用于登录 |
| `AUTH_USERS_PATH` | 本项目用户库（角色、停用）JSON；默认与规则存储同目录，飞书授权（`feishu-grants.json`）放在同一目录；本项目不存登录会话 |
| `SSO_TOKEN_KEY` | 飞书授权（`api/internal/feishugrant`）封存令牌的钥匙，中台下发；沿用原来登录模板那把，换了已授权的人都要重新授权 |
| `SSO_HUB_URL` / `SSO_HUB_KEY` / `SSO_RECONCILE_SECONDS` | 智能体每次调用查的停用名单（`api/agent_blocklist.go`）：问中台 `SSO_HUB_URL/sso/blocklist`（部署写 `http://127.0.0.1:3199/hub-auth/layout`），钥匙 `SSO_HUB_KEY` 中台下发；每 `SSO_RECONCILE_SECONDS` 拉一轮（默认 6 小时，10 分钟到 24 小时），集成平台发来名单提醒 `POST /internal/auth/blocklist-changed` 就马上拉，从没拉到过智能体一律不放。浏览器那边只看入口给的 `X-FBIF-User` |
| `FEISHU_LOGIN_APP_ID` / `FEISHU_LOGIN_APP_SECRET` / `FEISHU_LOGIN_REDIRECT_URI` | 本项目的飞书应用：本人授权飞书（读云文档、列群）与回调 `/auth/feishu/fbif/qr-callback`；生产必须完整配置，飞书应用「安全设置 → 重定向 URL」里要有 `https://fbifmp-layout.foodtalks.cn/auth/feishu/fbif/qr-callback`（2026-11-10 统一登录上线时补上，缺了授权回不来） |
| `SITE_URL` | 人用界面的完整地址，默认 `https://fbifmp-layout.foodtalks.cn`，界面搬好后是 `https://work.fbif.com/layout`；只给人点的链接用（智能体给的编辑器链接、外发改稿页链接、授权确认页认的来源），排版接口、MCP、签名预览页不看它 |
| `FEISHU_LOGIN_SCOPES` | 可选，覆盖授权飞书时要的权限（`offline_access` 会自动加上） |
| `RULES_STORE_PATH` | 规则预设 JSON 文件路径；未设置时使用 `data/rule-presets.json` |
| `RENDER_TOKEN` / `RENDER_SERVICE_URL` | 程序化排版 API 鉴权与 Node 渲染服务地址 |
| `RENDER_PORT` / `RULES_API_ORIGIN` / `ASSET_ORIGIN` / `RENDER_BUILD_SHA` | renderer 的端口、规则 API、素材域名和可追溯构建 SHA；生产由流水线生成 `render-service.env`（排版接口的 `fbif-render-layout` 读同一份，端口由单元固定 `LAYOUT_PORT=19098`） |
| `LAYOUT_RENDER_URL` / `LAYOUT_IMAGE_HOSTS` | 可选。排版接口的排版程序地址（默认 `http://127.0.0.1:19098`）与成品里可原样留的 FBIF 自己图床（默认两个 OSS 桶加 `static.foodtalks.cn`） |
| `PUBLISH_JOBS_PATH` | 发布任务 JSON 存储路径；默认跟随规则存储目录 |
| `PUBLISH_SYNC_SERVICE_TOKEN` | `FoodTalks_Feed` 与 `fbif-wechat-article` 调用发布提交、紧凑状态和监控端点的独立服务令牌；不能访问完整任务、审核、重试、对账或规则管理接口 |
| `FOODTALKS_FEED_BASE_URL` | 向 Feed 查转载原文；缺省 `https://feed.foodtalks.cn`；鉴权共用上面的同步令牌。`status_callback_url` 只许和它同一个源，推送的签名密钥也是上面的同步令牌 |
| `TIKHUB_API_KEY` / `TIKHUB_API_BASE_URL` | 可选，按次计费（0.01$/次）。Feed 未订该公众号、自家号转发又没填「阅读原文」时，用 TikHub 广域搜（搜一搜）按标题+出处补微信链接；Mote 正文的公众号长链微信只回验证页时，用文章详情接口取标题与发文时间，换成站内稿；国内默认 `https://api.tikhub.dev`。失败只降级 |
| `JINA_OUTBOUND_PROXY` | 可选，免费。非公众号网页直抓拿不到正文（站点反爬，如和讯的腾讯云 EdgeOne）时，`/api/fetch-article` 改用 Jina Reader 免费档取 Markdown 正文（图片留在原位）；国内直连 r.jina.ai 被墙，填 socks5 出站代理（与 Feed 同一出口）。公众号链接不走 Jina。都失败才提示编辑走飞书云文档 |
| `PUBLISH_HTTP_REVIEW_ENABLED` / `PUBLISH_HTTP_REVIEWER_OPEN_ID` | HTTP 审核应保持默认关闭；仅应急启用时，固定审核人仍必须命中 `FEISHU_REVIEWER_OPEN_IDS` |
| `FEISHU_REVIEWER_ALLOW_CHAT_MEMBERS` | 群成员审核模式（2026-08-06 用户裁定）：开启后，来自 `FEISHU_REVIEW_CHAT_ID` 审核群内的卡片操作即有审核权限（依据：只有群成员能点到群消息里的按钮，事件 `open_chat_id` 由飞书服务端注入）；卡片被转发到其他会话后群 id 不同，一律拒绝。白名单继续兼容 |
| `FOODTALKS_BASE_URL` / `FOODTALKS_TOKEN` | FoodTalks API 与凭证；缺失时发布任务显式失败 |
| `FOODTALKS_ORIGIN` | 测试环境浏览器头模式开关；正式白名单模式保持为空 |
| `FOODTALKS_FRONT_URL` / `FOODTALKS_ADMIN_ARTICLE_URL` / `FOODTALKS_CATEGORY_IDS` | 前台、后台文章入口与发布分类；三类 URL 必须指向同一目标环境 |
| `FOODTALKS_REPOST_CATEGORY_IDS` | 转载稿的 FoodTalks 分类，逗号分隔；默认 `53`，不再与原创共用独家专栏分类 |
| `FOODTALKS_EXPECTED_TARGET` | 显式声明 `test` 或 `production`；readiness 会拒绝缺失、未知或与 FoodTalks URL 不一致的配置。任务在草稿进站时记录 `staging_target`，环境守卫拒绝拿 A 环境的资讯 id 去 B 环境读写（切环境后旧任务须重新暂存才能发布，见 `api/publish_target_guard.go`） |
| `DEPLOYMENT_WRITES_PAUSED` | 部署候选实例专用；为 `1` 时暂停发布/rules 写入口、恢复任务、通知 worker 与飞书长连接，验收通过后由事务脚本清零 |
| `FEISHU_APP_ID` / `FEISHU_APP_SECRET` / `FEISHU_REVIEW_CHAT_ID` | 审核通知和长连接回调 |
| `FEISHU_NOTIFICATION_APPS_JSON` / `PUBLISH_DELIVERY_SETTINGS_PATH` | 可选的多飞书应用目录，以及审核卡投递选择的 JSON 存储路径 |
| `PUBLISH_MONITOR_FEISHU_USER_ID` | 监控端调用 `/api/publish/monitor-alert` 时的飞书私聊转发收件人 `user_id`；与审核群分开，本服务不自主外检 |
| `FEISHU_CALLBACK_MODE` | 必须显式为 `websocket` 或 `webhook`；推荐生产使用 `websocket`，此时公网 Webhook 固定返回 404；缺失/非法时 readiness 失败 |
| `FEISHU_VERIFICATION_TOKEN` | Webhook 回调来源校验；长连接模式不使用 |
| `FEISHU_REVIEWER_OPEN_IDS` | 可执行审核的飞书 `open_id` 白名单，逗号分隔。运行时允许“空白名单 + 群成员模式 + 当前审核群”授权卡片操作，HTTP 审核仍必须命中白名单；但当前 env schema 把该变量列为 required，空值会在部署预检直接失败。因此生产配置仍须非空，schema 与运行时授权口径尚待收敛 |
| `MIMO_API_KEY` / `MIMO_BASE_URL` | AI 元数据预填（看图选封面）与发布风险检查，走 Xiaomi MiMo Responses 接口。生产留空：配了 `HUB_BUNDLE_URL` 就只用中台密钥端点发的 `xiaomi-mimo`（`api/hub_secrets.go`，只放内存、只发往它绑定的地址加 `/v1`、不跟跳转，中台连不上最多沿用 1 小时），这两个变量不再读；没接中台的本机开发才填。拿不到密钥时 readiness 报 `enrich_mode=fallback`，预填走规则兜底、风险结论 fail-safe 降级为 `warning` |
| `MIMO_PRO_MODEL` / `MIMO_FLASH_MODEL` | 档位模型名，留空即 `mimo-v2.6-pro` / `mimo-v2.6-flash`。分工（2026-10-07 用户裁定）：看图（预填选封面）与翻译等批量任务用 Flash，风险检查等高价值任务用 Pro |
| `SITE_OWN_ACCOUNTS` | 自有账号清单，用于代码侧确定原创 / 转载；留空使用内置清单 |
| `DISTRIBUTION_API_URL` / `DISTRIBUTION_API_TOKEN` | 自己的分发服务（内部工具服务器，经 SSH 通道在主力服务器本机访问）：平台限制从它读，头条号、百家号经它存草稿、发布 |
| `HUB_BUNDLE_URL` / `HUB_KEY` | FBIF 中台（和本服务同在内部工具服务器的 One-Api 第二实例，本机 `127.0.0.1:3199`，One-Api `docs/hub/`）：外发账号从它的配置包读，MiMo 密钥从它的密钥端点取；钥匙授 `config.bundle.layout`、`config.secrets.layout` |

FBIF 中台下发（2026-10-26 起）：`deploy/config/env-manifest.txt` 里来源是 `hub` 的变量由中台本机代理写进 `/etc/fbif-hub/env/layout.env`，渲染服务的 `RENDER_TOKEN` 写进 `/etc/fbif-hub/env/render.env`（都是 root 0600）；systemd drop-in `zz-fbif-hub.conf` 让服务最后读它、同名为准。它们不写在 CI 和 `publish.env` 里；换值在内部工具服务器上 `hubctl put <编号>`，详见 FBIF-One-Api 的 `docs/hub/公共变量和密钥.md`。

后台循环的间隔也由中台下发进同一个文件（2026-11-03 起），值来自总账本「定时任务和回调」，人在表里改「多久一次」，本机代理在重启时段（03:00–05:00）重启本服务后生效；没下发、看不懂都用默认，启动日志 `schedule:` 一行写现在按多少跑（`api/job_intervals.go`）：

| 变量 | 总账本那一行 | 默认 |
| --- | --- | --- |
| `CMS_RECONCILE_PEAK_WINDOW` / `CMS_RECONCILE_PEAK_SECONDS` | 后台发布对账（白天） | `08:30-18:00`（北京时间，可跨零点，结束可以是 `24:00`）/ `120` |
| `CMS_RECONCILE_QUIET_SECONDS` | 后台发布对账（其余时间） | `1800` |
| `AUTO_DISTRIBUTE_SECONDS` | 自动分发 | `600` |
| `DISTRIBUTION_FOLLOW_SECONDS` | 分发进度跟进（没有在途的不问分发服务） | `60` |
| `EDIT_REPORT_CHECK_SECONDS` | 编辑周报检查 | `1800` |
| `PLATFORMS_FALLBACK_SECONDS` | 平台限制兜底 | `21600` |
| `MANUAL_LOOKUP_WINDOW` / `MANUAL_LOOKUP_SECONDS` | 人工发的号查链接（时段外不查；没有等人发的稿不问分发服务） | `09:00-21:00` / `1800` |

秒数在 60 到 2592000 之间。

环境变量只在 `deploy/config/env-manifest.txt` 登记，一行一个：谁读、放哪份文件、必填与否、默认值。`deploy/config/env-schema.json` 由它生成（`npm run gen:env-schema`）；无密钥示例（流水线 API env、服务器 `publish.env`、renderer env 和两份中台文件 `hub-layout.env.example`、`hub-render.env.example`）、deploy.yml 写的两份 env 和代码里实际读的变量都由 `tests/deploy-config.test.mjs` 对着它查。主机、地址、端口、线上路径和配置版本只在 `deploy/scripts/topology.sh`，systemd 单元、nginx 站点和 Go、渲染服务的默认值由 `tests/deploy-topology.test.mjs` 对着它查。部署会在改写 live 路径前确认中台文件在、归 root、权限 600、是服务最后读的那份，两边 `RENDER_TOKEN` 一致；校验时把中台文件叠在后面（同名以它为准）查必填空值和 schema 版本，未知键、重复键只查主文件；验证器只输出变量名，不输出值。

部署工作流还会使用 `SERVER_SSH_KEY`、`SERVER_KNOWN_HOSTS`、`SERVER_HOST`、`SERVER_USER`、`DEPLOY_PATH`（必须等于 topology.sh 的 `PUBLIC_DIR`）、`RULE_SUPER_ADMIN_OPEN_IDS` 等 GitHub Secrets。`SERVER_KNOWN_HOSTS` 必须通过可信渠道取得并人工核验服务器公钥，内容采用 OpenSSH `known_hosts` 格式；工作流不会再用 `ssh-keyscan` 临时信任首次看到的主机。生产 `/var/www/api/publish.env` 还必须显式设置 `FEISHU_CALLBACK_MODE=websocket`（如确需 Webhook 才改为 `webhook`）。网页规则后台不再使用共享密码；不要把飞书、发布服务令牌、LibreOffice、CloudConvert 或服务器密钥提交到仓库。

发布任务当前采用 JSON 文件 + 进程内互斥锁，部署约束是同一 `PUBLISH_JOBS_PATH` 只能由一个 API 进程写入；如扩为多实例，必须先迁移到带唯一约束和事务的共享数据库，不能让多个进程直接共写该文件。

## 脚本与测试

前端模块测试：

```bash
npm test
```

Go API 测试：

```bash
cd api
go test ./...
```

## 快捷键

| 快捷键 | 操作 |
| --- | --- |
| `⌘/Ctrl + Enter` | 提交导入框内容；已有预览时全局 handler 还会先复制旧预览，因此在导入框内使用会触发“复制旧稿 + 提交新稿”的实现缺口 |
| `⌘/Ctrl + V` | 在导入框粘贴链接、正文或 Markdown 后自动排版（`@`飞书搜索除外） |
| `Esc` | 从预览返回上传页 |

## 部署

推送到 `main` 触发 `.github/workflows/deploy.yml`。它先调用 `.github/workflows/p0-monitoring-contract.yml`，所有路径都跑后端、前端、界面构建和浏览器检查。全部通过后，部署任务复用通过检查的界面产物，再执行以下步骤。

1. 使用 `api/go.mod` 指定的 Go 补丁版本构建 `api/fbif-api`，与发布前测试保持一致，并写入 `public/version.json`。
2. 把 `public/`、API、render service、nginx 站点文件、systemd 单元、env schema 与候选 env 同步进隔离 release；候选 API env 强制 `DEPLOYMENT_WRITES_PAUSED=1`，不会消费任务或接收写操作。
3. 在任何 live 切换前验证三类 env、nginx、systemd 单元和当前服务；然后事务式切换 API、renderer、静态资源、单元、nginx 站点文件与配置 schema。
4. 验证公网 commit SHA、健康、鉴权和 `/api/publish/readiness`（readiness 经 SSH 由事务脚本在服务器本机取，管理员令牌从中台文件读，CI 不持有）；readiness 同时锁定配置版本、两个生成注册表哈希、JSON store、独立服务令牌、HTTP 审核关闭、可用审核权限来源、FoodTalks 目标、分类、渲染、飞书与 MiMo 配置（`enrich_mode=mimo`）。
5. 写暂停窗口内执行 `prepare-monitoring`：幂等摘除历史 `fbif-monitor-watchdog` 与审核群 08:30 监控播报单元，不安装、启用或验收外检 timer。任何可回滚验收失败都恢复上一 release，但回滚也不恢复这两类已退役单元。
6. 验收后先关闭自动回滚，再解除 worker 暂停。此时外部副作用可能恢复，失败只允许向前修复；跨系统外检由 `FoodTalks_Feed` 的 `fbif-link-watchdog` 负责。
7. `finalize` 将已验收产物保留到 `/var/www/.fbif-layout-history/<deploy-id>/`，最多 5 份；快照包含 API、renderer、public、nginx 站点文件、systemd 和 env schema，明确不含 `.env`、`publish.env` 或 `render-service.env`。快照成功后才删除短期事务备份。

`FOODTALKS_EXPECTED_TARGET` 必须与 API、前台、后台 URL 指向同一环境；实例当前目标只能从实时 readiness 核验，README 不固化生产值。`PUBLISH_SYNC_SERVICE_TOKEN`、`PUBLISH_MONITOR_FEISHU_USER_ID` 或可用审核权限来源缺失、HTTP 审核意外开启时，readiness 均失败。运行时审核权限来源可以是非空 `FEISHU_REVIEWER_OPEN_IDS`，也可以是群成员模式配合当前审核群；但部署 env schema 目前仍要求 `FEISHU_REVIEWER_OPEN_IDS` 非空，候选环境不能只配群成员模式。这项 schema/运行时差异尚未收敛。发布任务 JSON store 带进程锁，只允许一个 API 实例持有；横向扩容前必须迁移到支持事务与锁的存储。

规则后台权限配置流程：

1. 在 GitHub Secret `RULE_SUPER_ADMIN_OPEN_IDS` 中维护超级管理员飞书 `open_id`；人员变更只更新秘密配置，不把真实身份值写入文档。
2. 超级管理员用飞书登录、授权飞书一次（按授权时的 `open_id` 认超级管理员）后打开“规则后台 → 权限管理”，把已经登录过的账号切换为“管理员”。
3. 规则后台所有网页请求复用登录会话；旧的密码接口不再提供后台权限。
4. 部署/运维脚本使用独立的 `PUBLISH_ADMIN_SERVICE_TOKEN`（中台下发），它与网页角色权限分离。

## 维护说明

- 文档入口见 [`docs/INDEX.md`](docs/INDEX.md)。[`docs/worklogs/`](docs/worklogs/) 和 `openspec/changes/` 是过程记录，不作为当前规则的单一真相源；是否仍在推进要结合文件状态、issue tracker 和当前代码判断。稳定能力以 README、长期契约、ADR、`openspec/specs/` 和当前代码为准。
- `DESIGN.md` 记录界面和公众号预览页的设计约束。
- 渲染器按渠道分三套且物理隔离（红线#19）：公众号默认走 `fbif`，网站走 `foodtalks-site`，FoodTalks系列走 `foodtalks-series`，底部分别由 `mp-blocks`（661px）/ `site-blocks`（满宽）渲染。各渠道功能应以对应渲染器为准，不要用 `fbif.js` 描述网站 / 系列行为。
- 规则配置的字段 schema、默认值、前端校验和服务端 API 封装集中在 `public/js/rule-presets.js`；受限行为规则集中在 `public/js/rule-behavior.js`。服务端规则持久化、账号绑定和写入校验集中在 `api/rule_presets.go`、`api/rule_behavior.go`、`api/rule_config_validation.go`；各账号 / preset 的默认成对登记在 `api/rule_defaults.go` 与 `api/account_catalog.go`，底部区块默认与校验在 `api/rule_bottom_blocks.go`（统一 `schema_version=2`）。
- `behavior` 不是任意 JavaScript。第一阶段只允许 schema 校验过的参数、条件、动作和模板槽位，用于作者/来源行、Mote 署名图、原创/转载页脚提示等轻量业务规则；解析、上传、复制、重试和图片处理仍必须留在代码里并由测试保护。
- 账号包入口集中在 `public/js/rule-packs/registry.js`（由 `go run . -emit-registry` 从 `api/account_catalog.go` 生成，勿手改）；新增账号必须先进入 `account_catalog.go` 并在 `api/rule_defaults.go` 成对登记账号 / preset（id 字节一致，红线#2）。`FoodTalks什么是系列` 走独立 `foodtalks-series` 渲染器与独立 `bottom_blocks` 默认（满宽，作者 / BD / 群二维码为 image 块），**不复用 FBIF 模板或页脚**；`api/rule_defaults.go` 必须显式覆盖其 `modules.bottom_blocks`，否则继承 FBIF 基线会错渲 FBIF 页脚（红线#22）。
- 复制到微信前的兼容处理集中在 `engine.js`、`clipboard.js`、`css-inline.js`、`uploader.js` 和 `more-articles.js`。`copyContent()` 不应等待图片上传或“更多文章”合成；后台准备完成后刷新复制层，下一次复制自然使用新结果。
- 默认“更多文章”列表由规则配置驱动：`public/js/rule-presets.js` 负责 JSON 读写，`public/js/more-articles-config.js` 负责卡片归一化，`frontend/src/admin/RuleParams.tsx` 负责规则后台的推荐卡编辑，`public/js/more-articles.js` 在新文章导入时按当前规则生成默认卡片。
- “更多文章”选图链路由 `api/article_fetch.go` 的 `/api/fetch-article-meta` 返回 `image_urls`，`public/js/more-articles.js` 持久化到卡片状态，`public/js/more-articles-editor.js` 合并为选图候选并处理 URL 输入自动抓取。候选顺序为自定义封面、抓取头图、当前卡片正文媒体图、主文章图片兜底；旧卡片缺少 `image_urls` 时，点击替换会按卡片链接补抓一次。
- DOCX 作者规则集中在 `public/js/templates/fbif.js`：首个 `作者：` 行之前内容默认隐藏；`Mote莫特` / `Mote 莫特` 会触发参考来源上方的固定署名图片。
- DOCX 段距规则（红线 18）：整篇靠空行还是靠段距分段只在 `public/js/paragraph-breaks.js` 判定，`templates/fbif.js` 与 `templates/foodtalks-series.js` 各自的 `isCompactDocxPair` 照它排。用空行分段的稿连续正文在 Word 段距较小时保持紧凑，中间出现空段则下一段前恢复标准 `wx-gap`；靠段距分段的稿每段都留 `wx-gap`。
- URL 导入结构化块由 `api/wechat_blocks.go` 输出，`public/js/editor-shell.js` 必须把 API 的 `source_name` 原字段名传给 `public/js/templates/fbif.js`。图片说明组必须保留为 `cap`；文章级署名别名和分隔符按“功能”一节归一，显式来源优先，缺失时才用公众号名称兜底；来源、作者、编辑在转载正文开头、原创标准页脚前只渲染一次。正文尾段即使没有后续正文块，也必须带 `wx-gap`，给标准 `提示：` 页脚留出段落间距。
- 排版契约需要测试保护：`api/wechat_blocks_test.go` 覆盖连续图注和图片来源，`tests/editor-shell.test.mjs` 锁定 `source_name` 传递，`tests/fbif-template.test.mjs` 覆盖图注样式、署名别名与分隔符、公众号名称兜底、作者来源去重、转载文首/原创页脚位置和 DOCX 连续段落紧凑规则。
- FoodTalks 编辑部元数据口径见 [`docs/editorial-norms-foodtalks.md`](docs/editorial-norms-foodtalks.md)；API 环境差异、可见性状态与未解限制见 [`docs/foodtalks-api-contract.md`](docs/foodtalks-api-contract.md)。

### 模型切换

给服务成对下发 `HUB_MODEL_URL` 与 `HUB_MODEL_KEY`，生产地址只允许本机中台通道。两个值都没有时沿用当前 MiMo 接入。只配一项时不发送请求，就绪检查失败。进入中台后不再读取厂商密钥，发布就绪检查只验证项目授权。普通稿看图预填、短改写、校对复核、风险检查分别使用 `vision`、`fast`、`copy`、`review`。快讯撰写和核对走 `flash`。运营群自动转载的预填用 `reprint-vision`，风险和错字复核用 `reprint`，保留原来的提示词、证据校验和人审。全部请求 `default`，实际模型和思考档由中台配置。短改写仍关闭思考，主备和限额只在 FBIF-One-Api 更改。中台接手重试判断，调用端遇到断流或状态不明不再重发。
