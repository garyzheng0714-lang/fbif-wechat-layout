# 文档索引

本页是项目文档入口。第一次接手时，先读项目概览和当前契约；只有追溯背景时才读 WORKLOG 或 OpenSpec 变更记录。

## 先读

- [README](../README.md)：产品用途、入口、功能、运行、测试和部署。
- [PRODUCT](../PRODUCT.md)：用户、产品目标和不可牺牲的体验原则。
- [DESIGN](../DESIGN.md)：编辑器外壳与公众号 / FoodTalks 内容的视觉契约。
- [CLAUDE](../CLAUDE.md)：项目级工程红线和维护约束。

事实优先级为：当前源码、配置与测试 > README 和长期契约 > ADR > 历史 WORKLOG / OpenSpec 变更记录。生产状态必须重新用真实环境核验，不能从旧日志或旧截图推断。

## 长期契约

### 架构与规则边界

- 公众号编辑器、FoodTalks 编辑器和管理后台由同一个前端入口按地址打开。界面、排版内核和构建产物的位置见[前端架构决策](adr/2026-12-10-前端换飞书组件库.md)。
- **Go 后端分层（`api/`）**：基础层（零内部依赖）放在 `api/internal/{beijing,blocks,durable,httpx,login,outbound,plaintext,workerpool}`；外部客户端与通道放在 `api/internal/{ai,doccache,feishu,feishucard,feishudoc,feishugrant,foodtalks,jobline,mcpauth,statuscallback}`；独立业务域放在 `api/internal/{editreport,riskcheck,rules,wechat}`；`api/` 顶层仅保留 HTTP 入口、配置装配（`runtime_config.go` 与 `*_wiring.go`）及跨任务编排（发布、快讯、投稿、外发）。由 `api/architecture_guard_test.go` 守住基础层零反向依赖、单文件千行上限与顶层文件数上限。
- **三系统边界**（2026-08-06 用户裁定，真身在 [CLAUDE](../CLAUDE.md) 顶部）：FBIF 内容链路由三个互相独立的系统组成——本项目**只做加工**，`FoodTalks_Feed` 做**实时监控**，`fbif-wechat-article` 做 **T+1 归档监控**。只经 HTTP 通信，不共享存储；本项目不碰监控端代码，也不主动探别人的死活。
- [发布接入契约](publish-intake-contract.md)：**上游怎么把文章交进来**——只接收链接的红线、鉴权头、类型证据、`mp.weixin.qq.com` 约束、状态码与长/短链幂等差异。改 `POST /api/publish/{site,official}-sync` 必须同步改这份。
- [任务状态推送约定](publish-status-callback.md)：**状态怎么推回去**——提交时带 `status_callback_url`，状态每变一次带 Standard Webhooks 签名 POST 给资讯订阅（密钥是现有同步令牌），重试与放弃规则。改 `api/publish_status_callback.go` 或 `api/internal/statuscallback` 必须同步改这份。快讯的交活入口和状态推送分别在两份的 §10、§8。
- [飞书云文档导入与 Markdown 输入](feishu-document-import.md)：2026-07-28 三路调研（项目链路 / 开源方案 / 飞书 API）的持久事实，含飞书导出 docx 主路线、授权 scope、已知丢失项与 Markdown 补齐未决事项。
- [多平台分发框架](adr/2026-10-24-distribution-framework.md)：Feed、排版工具、分发服务、多维表格各管什么，两边接口传什么，迁移顺序（2026-10-24 用户裁定，迁移中）。
- [共用与隔离的四层模型](adr/2026-07-10-share-vs-isolate-boundary.md)
- [素材引用统一使用 `{{asset#id}}`](adr/2026-06-03-asset-reference-id.md)
- [微信公众号标题识别规范](../openspec/specs/wechat-heading-detection/spec.md)
- [微信公众号 URL 块分类规范](../openspec/specs/wechat-url-block-classification/spec.md)
- [微信草稿存活复制规范](../openspec/specs/wechat-draft-survival-copy/spec.md)
- [正文块格式](article-blocks.md)（[JSON Schema](article-blocks.schema.json)）：公众号、FoodTalks、第三方平台共用的中间格式；由 `api/article_blocks.go` 生成，别手改。
- **排版接口**（`/api/layout/v1/*`，给公司内部系统和同事用，只排版、不建发布单）：[对外说明书](layout-api.md)（由 `api/layout_api_doc.go` 生成，线上 `/api/layout/v1/docs` 就是它，别手改）、[维护说明](layout-api-maintenance.md)（怎么运转、坏了去哪看、常见改动）、[为什么这么做](adr/2026-10-26-layout-api.md)（和网页共用同一份排版函数，逐字一样）。
- **智能体入口**（`/mcp`，同事在 Codex、Claude Code 里授权登录后排版、校对，排好给编辑器链接，不碰平台）：[接法与维护](agent-mcp.md)、[为什么这么做](adr/2026-11-18-agent-mcp.md)（本项目自己当授权服务器、认人走统一登录）；同事接入点编辑器左下角头像「接入智能体」复制提示词，README「在智能体里用」有同一段。
- [外发通用版正文块](distribution-blocks.md)：交给分发服务的块有哪几种、各平台一样的规则改写前后；由测试按现在的代码生成。每种块在各平台写成什么、标题封面限制、编辑器里怎么点，只在分发服务仓库的 `docs/platforms/<平台>.md`。

### FoodTalks

- [FoodTalks URL 导入验收标准](agents/foodtalks-url-import-acceptance.md)
- [FoodTalks 正文排版评测集](agents/foodtalks-2026-07-23-body-layout-evaluation-set.md)：当前状态和未通过项以文件顶部结论为准。
- [FoodTalks 编辑部发布规范](editorial-norms-foodtalks.md)
- [FoodTalks 发布 API 实测契约](foodtalks-api-contract.md)
- [FoodTalks 官网首页轮播图自动换](foodtalks-home-banner.md)：当天 FBIF 头条发到 FoodTalks 就换一张、保持 6 张；接口实测、手动补跑、上线记录。
- [FoodTalks 快讯自动写](foodtalks-flash.md)：资讯订阅交编号，照飞书规范最新版写稿、对原文、查风险、出审核卡，人点通过发 FoodTalks 快讯；接口实测、配置、试跑样稿和成本、等用户定的事。
- [FoodTalks 客户投稿](foodtalks-contrib.md)：投稿站交结构化正文块到本机入口，排版、查风险、出审核卡，人点通过发 FoodTalks 测试站；查过的、没查的、还没做的。方案正本：[框架方案](adr/2026-11-29-客户投稿-框架方案.md)（附给群硕的确认单和两轮复审）。
- 发布审核、CMS 手工稿优先、同题防重、第三方平台分发、切尾、公司库与 Mote 系列链的当前红线统一见 [CLAUDE #26–#42](../CLAUDE.md)；历史 WORKLOG 不能覆盖这些规则。

### 公众号数据与监控

- 历史已发布文章总量仍是**未完成、未核验**状态；任何单一官方接口、单张表或素材库行数都不能称为“历史全量”。
- `freepublish` 只覆盖“发布”对象，不能代表后台“群发”；素材库是资产来源，不是已发布文章真相源。多源原始响应尚未按稳定标识完成关联、去重、分页、时间与字段覆盖审计。
- 飞书多维表格自动同步在审计完成并经用户确认前保持关闭；已发布轮询必须独立于草稿接口执行，小绿书 / 图集无法可靠判成普通文章时必须 fail closed。
- P0 监控契约以 [CLAUDE](../CLAUDE.md) 的红线 #28–#30、#33–#36、无 paths 过滤的 `.github/workflows/p0-monitoring-contract.yml` 和当前代码为准。旧的 [历史文章库 WORKLOG](worklogs/WORKLOG-wechat-mp-archive-2026-07-12.md) 已明确撤销“接口计数就是全量”的旧结论。
- **外检看门狗不在本仓库**（2026-08-06 迁往 `FoodTalks_Feed`，服务名 `fbif-link-watchdog`）。本仓库只提供被探端点 `GET /api/publish/monitoring`；部署链路里 `cleanup_legacy_watchdog` 只负责摘干净生产上的残留单元，回滚不恢复。不要在本仓库重建任何外检探针。
- `main` 的分支保护要求 `backend-and-watchdog`、`frontend-contracts` 和 `browser-contracts` 三项检查，改名时须同步更新分支保护。管理员直接推送后，部署流程仍须等 P0 全部通过才上线。任务名里的 watchdog 是历史名称。

### Agent 协作

- [领域文档读取约定](agents/domain.md)
- [Issue tracker 约定](agents/issue-tracker.md)
- [Triage 标签映射](agents/triage-labels.md)

## 历史材料

- [规则裁定的来龙去脉](adr/2026-10-20-rulings-backstory.md)：CLAUDE.md 各条裁定当时的用户原话、核对数据和事故经过（2026-10-20 从 CLAUDE.md 挪出）；现行规则以 CLAUDE.md 为准。
- [红线细则](redlines.md)：CLAUDE.md 每条红线的完整做法与守护测试（2026-11-19 从 CLAUDE.md 原样挪出）；边界以 CLAUDE.md 为准。
- [2026-08-14 排版事故批次快照](agents/baselines/broken-layout-batch-2026-08-14/HANDOFF.md)：改前证据与当时批次口径。图宽、目录、标签能力后来已有部分改动，但表格、图题、小标题与 CMS 清洗尚无整批闭环证据；CMS 手工稿不得被库存批量覆盖。
- [`docs/worklogs/`](worklogs/) 保存问题排查、验收和交接记录，不是当前规则；是否仍在推进，要同时看文件顶部状态、当前工作区、issue tracker 和代码证据。
- `openspec/changes/` 保存设计演进、事故复盘和任务记录；稳定能力以 `openspec/specs/` 为准。
- WORKLOG 或历史 tasks 中的“待办 / 未决 / 待验证”只有在当前长期文档、issue tracker 或代码状态仍有对应证据时，才视为开放事项。
