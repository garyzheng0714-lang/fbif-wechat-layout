# 发布接入契约（上游监控端 → 排版服务）

> 读者：**本仓库之外的调用方**——`FoodTalks_Feed`（实时线）与 `fbif-wechat-article`（T+1 归档线）的开发者或维护它们的 agent。
> 本仓库自己的端点全量清单在 [README 的 API 段](../README.md#api)；这一份只讲「别人怎么把文章交给排版服务」。快讯怎么交见 §10。
> 契约以当前 `api/publish_http.go`、`api/publish_service_auth.go` 与 `api/publish_pipeline.go` 为准；本页字段与状态码逐条核对至 2026-08-06。

## 0. 先理解边界：你交链接，我抓正文

FBIF 内容链路是**三个互相独立的系统**，只通过 HTTP 通信，不共享任何存储。排版服务（本仓库）**只做加工**：抓原文 → 解析 → 排版 → 转存图 → 风险检查 → 写 FoodTalks 隐藏草稿 → 停在 `awaiting_review` 等飞书人审。

**发现文章是你的职责，获取和排版是我的职责。** 你告诉我"哪篇文章值得发"，我自己去把它读回来。

## 1. 红线：只接收链接

`POST /api/publish/site-sync` 与 `POST /api/publish/official-sync` **只收 `url`**。以下五个字段一旦非空，整个请求 **400 拒绝**，任务不会创建：

`content_html` · `title` · `source_name` · `author` · `cover_url`

**为什么是显式 400 而不是静默忽略**：静默忽略更危险——你会以为自己传的正文生效了，而实际排版用的是另一份内容，两边对不上账却没有任何信号。

**为什么不让你传正文**：当年外部提交的内容优先级高于自抓（`supplier`/`official_api` > `web_fetch`，这条投递通道已整条删除）。一旦带正文，流水线就不再回源，抓取路径上的规则包解析选项（`articleBlockOptionsForAccount`）不参与，排版质量无法保证。同一篇原文的对照实测：**传正文 0 个小标题，只传链接 7 个**。

> 生产任务 #72（4.7 万字长文零小标题）来自这条通道，但它具体崩在哪一步没有复现、没有留存样本——不要在任何文档或注释里把成因写死到某一行代码。

请求体上限 **64KB**。超限同样 400。

## 2. 鉴权

```
X-Publish-Sync-Token: <本服务的 PUBLISH_SYNC_SERVICE_TOKEN>
```

- 无 token 或 token 错 → **401**。
- **`X-Admin-Password` 自 `f591217`（2026-08-04 会话角色改造）起已不被接受。** 如果你的服务还在发这个头，投递会静默停摆——表现是"我这边一直在发，那边一条任务都没有"。
- 这个令牌是窄权限的：只能提交、读紧凑状态、读监控摘要。**读不到**完整任务详情、审核、重试、对账和规则管理接口。

## 3. 请求字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `url` | ✅ | 原文链接。排版服务从这里现抓。**只接受 `mp.weixin.qq.com`**，见下方 §3.1。 |
| `content_source_url` / `original_source_url` | 可选 | 公众号「阅读原文」（官方字段名 `content_source_url`）。**不是正文**，只补转载声明出处。须是 http(s)。网页抓到的阅读原文优先；网页为空时用这个。自家号转发且两边都空时，服务端先问 Feed `/api/internal/original-article`，没命中再 TikHub 广域搜（改过标题的按正文核验，并用原文真标题写转载声明）；都失败则转载声明不链回自家页。 |
| `content_kind` | 机器提交必填 | 必须是 `"article"`。 |
| `classification` | 机器提交必填 | 必须是 `"ordinary_confirmed"`。 |
| `classifier_version` | 机器提交必填 | 你的分类器版本号，用于事后追溯是哪一版判的。格式 `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`。 |
| `rule_pack_id` | 可选 | 网站规则包 id，默认 `ft-default`。必须是 `api/account_catalog.go` 里登记的 `ft` 渠道 + `foodtalks-site` 模板的包，否则 400。兼容更短的字段名 `rule_id`。 |
| `rerender_latest` | 可选 | 对已存在的任务用新规则包重排。 |
| `refetch_latest` | 可选 | 对已存在的任务重新回源抓取再重排。 |
| `status_callback_url` | 可选 | 任务状态每变一次就带签名 POST 到这里，只许指向资讯订阅自己的域名；不带就和以前一样，靠 `sync-status` 回查。字段、签名、重试见 [任务状态推送约定](publish-status-callback.md)。 |
| `flow` | 可选 | 只认 `"auto_reprint"`：资讯订阅从运营转载白名单里挑的自动转载，规矩见 §11。写别的值 400；不带就和以前一字不差。只 `site-sync` 收，`official-sync` 不收。 |

**"机器提交"的判定**：请求带了 `X-Publish-Sync-Token` 头即为机器提交，三项类型证据一个都不能少。

### 3.1 `url` 只接受微信公众号文章链接

`normalizeSiteSourceKey` 强制校验，**不满足直接 400，不建任务**：

- host 必须是 `mp.weixin.qq.com`（其他域名 → `仅支持微信公众号文章链接（mp.weixin.qq.com）`）
- scheme 必须 `http` / `https`，不得带用户信息或自定义端口
- path 必须是 `/s`（长链）或 `/s/<slug>`（短链），其余 → `仅支持微信公众号文章路径 /s 或 /s/<slug>`
- 长链必须带齐 `__biz`、`mid`、`idx`，缺任一 → `长链缺少文章身份参数 __biz/mid/idx`

> **这条对实时线尤其重要**：`FoodTalks_Feed` 采集面比这宽（RSS、供应商资讯、非微信站点）。**非微信来源投不进这个入口**——不是 bug，是当前实现边界。这类内容走 `/api/html-to-blocks`（§7），它不创建发布任务。

### 类型证据为什么 fail closed

公众号的"小绿书"和图集（`newspic`）不是普通图文，排出来是废稿。排版服务**不猜**——你必须正向声明"我确认这是普通图文"，声明不了就投不进来。判不准时宁可不投。

## 4. 两个入口的区别

两者的红线、字段、鉴权**完全相同**，唯一差别是类型证据的来源：

| 入口 | 用途 | classification |
| --- | --- | --- |
| `POST /api/publish/site-sync` | 实时线（`FoodTalks_Feed`）。RSS / 「今天看啥」聚合源（`JINTIANKANSHA_*`）/ 供应商资讯发现新文章即投。 | 按你传的值 |
| `POST /api/publish/official-sync` | T+1 归档线（`fbif-wechat-article`）。 | **服务端钉死为 `ordinary_confirmed`**，因为调用方已用官方 `article_type=news` 确认过；`classifier_version` 缺省为 `wechat-official-api-v1` |

## 5. 响应与状态码

成功：

```json
{ "job": { "id": 72, "source_key": "...", "source_url": "...", "rule_pack_id": "ft-default", ... },
  "existing": false, "rerendered": false }
```

| 码 | 含义 | 你该怎么办 |
| --- | --- | --- |
| `201` | 新任务已创建 | 记下 `job.id`。带了 `status_callback_url` 的，状态变了会推给你（响应里回显这个字段即已登记，见 [任务状态推送约定](publish-status-callback.md)）；`/api/publish/sync-status` 照旧可批量查 |
| `200` | **同一原文已存在任务**（`existing: true`） | 正常幂等命中，不是错误，不要重投 |
| `400` | 传了被拒字段 / 缺 `url` / body 超 64KB / 规则包不存在 | 读响应里的中文说明，它会点名是哪几个字段 |
| `401` | token 缺失或错误 | 检查是不是还在发 `X-Admin-Password` |
| `409` | 同一原文已绑定别的规则包 | 要换规则包必须同时带 `rerender_latest=true` |
| `422` | 类型证据不合格 | `content_kind`/`classification` 不对，或 `classifier_version` 不合格式 |
| `503` | 部署候选实例写入暂停中（`DEPLOYMENT_WRITES_PAUSED=1`） | 稍后重试；这是部署事务的正常中间态 |

## 6. 幂等

`source_key` 由链接归一得到并**永久去重**。你的重试逻辑可以放心"宁可多投一次"，不需要自己维护去重表；**两条线先后投同一篇也安全**——同一篇公众号文章走 feed 的 RSS 当天就到，走官方 API 要等第二天，两次会命中同一个 key。

但**长链和短链的去重时机不同**，这会影响你看到的响应：

| 形态 | 归一方式 | 行为 |
| --- | --- | --- |
| **长链** `/s?__biz=&mid=&idx=` | 只保留 `__biz`/`mid`/`idx` 三个身份参数并按 key 排序；`sn` 等分享上下文全丢 | 提交即幂等。同文不同参数顺序、带不带 `sn`，都命中同一 key |
| **短链** `/s/<slug>` | slug 只在单条分享链接内稳定，**两个不同 slug 可能指向同一篇** | 提交时**同步抓取页面**解出 canonical `__biz/mid/idx`，再原子建单 |

短链的两个后果，调用方要预期：

1. **响应更慢。** 抓取发生在建单之前，不是建单之后异步跑。
2. **抓不动就直接报错，不建任务。** 解不出规范身份 → `短链未解析出 __biz/mid/idx 文章规范身份`；抓到了但没标题/正文块 → `短链解析结果缺少标题或正文内容块，未创建发布任务`。

这是刻意设计：**绝不先创建临时 job、事后把冲突输家打成 failed**——那会在 FoodTalks 上留下两篇文章。能给长链就给长链。

## 7. 唯一的例外：`/api/html-to-blocks`

`POST /api/html-to-blocks`（`Authorization: Bearer $RENDER_TOKEN`）**不在只接收链接的红线内**——它是 HTML → 中立 Block[] 的纯转换工具，调用方 `FoodTalks_Feed` 排版的是自有资讯，根本不存在可抓的微信原文链接。

关键区别：**它不创建发布任务**，不进审核流水线，不会发到任何渠道。它只是把 HTML 转成结构化数据还给你。

## 8. 排查

| 现象 | 先查 |
| --- | --- |
| 一直在发，那边一条任务都没有 | 401——是不是还在发 `X-Admin-Password`（见 §2） |
| 400 且提示点名了字段 | 你的 payload 里还留着正文/标题/封面字段（见 §1） |
| 422 | 三项类型证据（见 §3） |
| 任务建了但停在 `fetching` 失败 | 原文抓不到（付费墙、删文、反爬）。这是排版服务这边的事，把 job id 给过来 |
| 卡片发出去了但样式是旧的 | 用 `POST /api/publish/jobs/{id}/card-refresh` 刷新，需管理员或 `PUBLISH_ADMIN_SERVICE_TOKEN`（同步令牌不可用） |

## 9. 不属于你的事

- **不要改本仓库的代码。** 看出问题就说出来，由本仓库改；反过来本仓库也不改你的。
- **健康探测归监控端。** 本仓库只提供被探端点 `GET /api/publish/monitoring`，不主动探别人的死活。外检看门狗 `fbif-link-watchdog` 住在 `FoodTalks_Feed`。

## 10. 快讯：只收资讯编号（2026-11-29 起）

资讯订阅挑出值得写快讯的资讯，把它在资讯订阅里的编号交过来；排版服务回资讯订阅取事实，照飞书上的《FoodTalks网站快讯 AI编辑规范》最新版写稿、对原文、查风险，发审核卡，按第 12 节批准后发到 FoodTalks 快讯。设计和试跑见 [FoodTalks 快讯](foodtalks-flash.md)。

**收稿开关**：中台 `FLASH_ENABLED` 没开时入口一律 **503**（`快讯这条线还没开`）。资讯订阅 2026-11-29 起已在交，收到 503 隔一小时再问；开关开了，下一次问就交得进来。开了以后先发 FoodTalks 测试站（用户定，伙伴审核看效果），推回去的快讯网址、编号都是测试站的，用户说上正式站才换。

### 10.1 请求

```
POST /api/publish/flash-sync
X-Publish-Sync-Token: <PUBLISH_SYNC_SERVICE_TOKEN，同 §2>
Content-Type: application/json
```

```json
{
  "article_id": "0e6a6bf3-…",
  "url": "https://www.example.com/news/123",
  "status_callback_url": "https://feed.foodtalks.cn/api/internal/flash-status"
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `article_id` | 是 | 资讯订阅里这篇资讯的编号，最长 128 字节。排版服务拿它调你的 `POST /api/internal/flash-source` 取事实 |
| `url` | 否 | 原文链接，只用来排查、显示，**不拿它抓正文**；最长 2000 字 |
| `status_callback_url` | 否 | 状态推送地址，规则同 [任务状态推送约定](publish-status-callback.md) §1。**快讯要填 `https://feed.foodtalks.cn/api/internal/flash-status`**：`/api/internal/layout-status` 只认文章任务的事件，快讯的推过去会 400 |

**只认这三个字段**：带了别的（`title`、`text`、`source_name`……）整个请求 **400**，任务不建。道理同 §1：事实只从资讯订阅的取原文接口拿一份，免得两边对不上。请求体上限 16KB。

### 10.2 响应

```json
{ "existing": false,
  "job": { "id": 12, "article_id": "0e6a6bf3-…", "stage": "queued", "created_at": "…", "updated_at": "…" },
  "status_callback_url": "https://feed.foodtalks.cn/api/internal/flash-status" }
```

| 码 | 什么时候 | 你该怎么办 |
| --- | --- | --- |
| `201` | 新建了一条快讯任务 | 记下 `job.id`。带了回调地址的，响应里会回显 `status_callback_url`，没看到就说明这边没认，照旧回查 |
| `200` | 这篇已经交过（`existing: true`） | 正常幂等命中，`job` 是那一条现在的样子，不要重投 |
| `400` | 多了字段、缺 `article_id`、回调地址不是资讯订阅的 | 读 `error` |
| `401` | 没带口令或不对 | 同 §2 |
| `503` | 快讯还没开（`FLASH_ENABLED`），或部署候选暂停写入 | 稍后再试 |

`job` 的字段和状态推送里的 `data.job` 是同一个结构，见 [任务状态推送约定](publish-status-callback.md) §8。要看稿子全文、检查结果，用 `GET /api/publish/flash-jobs/{id}`（同一个口令）。

### 10.3 同一篇重复交

- **同一个 `article_id` 永远只有一条快讯任务**，不管它现在是待审、已发、驳回、不写还是失败。重复交回 **200 + `existing: true`** + 现在的状态，不会再写一遍，也不会再发一张卡。
- 重复交时带上回调地址，会登记到那一条上并马上推一次当前状态；同一个地址重复登记不动，除非上次已放弃或你回过 410（规矩同文章任务）。版本号 `seq` 接着往上加，不会清零。
- 被驳回、判了不写的，不会因为重交就重来；要重写找排版服务这边。管理员的 `POST /api/publish/flash-jobs/{id}/retry` 只对 `failed` 的有用，从失败那一步接着做。

### 10.4 排版服务这边还会挡哪些

| 情况 | 结果 |
| --- | --- |
| 你的判定里 `hard_filter` 不空，或 `flags` 有 `sponsored` | 不写，`stage=skipped`，`skip_reason` 写原因 |
| 同一件事（你给的 `event.id` 一样）已经有一条没驳回、没失败的快讯任务 | 不写，`skip_reason` 指向前一条的编号 |
| 模型对照 FoodTalks 前台看得到的最近 50 条资讯和 50 条快讯，认出网站已经发过同一件事 | 不写，`duplicate_of` 写是哪条 |
| 发布前按标题在 FoodTalks 快讯里找到在架的同题一条 | 不发，`skip_reason=FoodTalks 快讯里已经有同题的一条`，`duplicate_of` 是那条的网址 |
| `flags` 有 `verify` 或 `controversy` | 照写，审核卡上必有编辑核实提示 |
| `flags` 有 `incomplete` | 交给模型判断，信息不够就不硬写（`skipped`） |

取原文接口回 **404** 直接记 `failed`、不重试；401、503、超时这类按 1、5、15、30 分钟退避重试，从收下起 24 小时还不成记 `failed`。排版服务每篇调一次取原文接口，另外为找同一件事里最早的报道，最多再调一次。

## 11. 自动转载：`site-sync` 带 `"flow":"auto_reprint"`（2026-11-30 起）

资讯订阅从运营转载白名单里挑稿（选题规则、去广告和周报、同一件事只交一篇、网站已经发过的不交都在资讯订阅做完），每天最多 10 篇，照常 `POST /api/publish/site-sync` 只交链接，多带一个字段：

```json
{ "url": "https://mp.weixin.qq.com/s?__biz=…&mid=…&idx=…",
  "content_kind": "article", "classification": "ordinary_confirmed", "classifier_version": "…",
  "flow": "auto_reprint",
  "status_callback_url": "https://feed.foodtalks.cn/api/internal/layout-status" }
```

### 11.1 响应

和普通稿一样（§5），`job` 里多两项，**收到后核对这两项**，对不上就别当成转载已登记：

| 字段 | 值 |
| --- | --- |
| `job.flow` | `"auto_reprint"` |
| `job.foodtalks_site` | `"test"` 表示发 FoodTalks 测试站；以后上正式站时这一项不出现（空就是正式站） |

不带 `flow` 的请求，回包里没有这两项，和以前一样。

### 11.2 排版服务这边怎么做

1. **发哪个站**：建单那一刻定下、记在任务上。中台 `REPRINT_FOODTALKS_TARGET` 只有写 `production` 才发正式站，没写、写错都发测试站；测试站凭证缺了就报错，不拿正式站的顶。现在是测试站，用户说上正式站才改。
2. **去重按站点分开**：同一篇在测试站发过，不挡以后发正式站；同一个站里照旧永久去重（§6）。同一篇带 `flow` 和不带 `flow` 是两单，一个发测试站，一个发正式站。
3. **一律算转载**，进转载分类（测试站也是第 53 号「食事新闻」）；不外发头条号、百家号，按第 12 节审核后公开，不建首页轮播图，不进每周手改清单。
4. **审核卡**发「FoodTalks 网站自动化运营」群（中台 `FOODTALKS_AUTO_OPS_CHAT_ID`，和快讯同一个群），卡片标题「FoodTalks 测试站自动转载」，每篇写明发到 FoodTalks 测试站。没配这个群就不发卡，绝不退回文章审核群。
   - 测试站先在后台按资讯编号找到稿件，改好只保存草稿，回原卡点改好重审。点发布时核对网站现稿，发现改动先更新预览、重查风险，等人再确认。读取失败不覆盖现稿。
   - 自动转载人工不发必须填具体理由（最多 300 字），原因分类选填。后台审核接口点不发同样要传 `reject_note`，分类用 `reason`。选稿反馈和下线保持独立。
   - 管理员原地修测试站转载排版，单篇 `POST /api/publish/jobs/{id}/repair-wechat-trailer` 同时带查询参数 `test_reprint_id`（测试站资讯编号）与 `expected_stage`（awaiting_review 或 published）。任务、站点、编号、草稿或已发布状态、原稿内容均匹配时才原地更新，不触发发布或新建。原有批处理不接收待审稿。
5. **《互联网新闻信息服务管理规定》第十五条**要求的几项：
   - 来源、原作者：正文开头署名「本文为{来源}原创，作者：…，编辑：…，转载请联系出处。」（原文写了作者、编辑才有）；FoodTalks 的「来源出处」字段也写来源。
   - 原标题：标题用原文标题，不改；文末「本文为{来源}原创《原标题》」，原标题链回原文。
   - 编辑真实姓名：人工审核取点通过的那个人在审核群里的名字，自动审核按第 12 节取本站署名，公开那一刻写进正文最后一段「责任编辑：X」（在文末提示之前）。人工审核读不到名字就不公开，任务停在失败、写明原因。系统署名没配就停在待审核。
6. **状态推送**：带了 `status_callback_url` 的照 [任务状态推送约定](publish-status-callback.md) 推，`job` 里同样带 `flow`、`foodtalks_site`。

### 11.3 测试站转载和快讯审核卡关闭（2026-12-17）

**只有测试站自动转载会超时关闭。** `foodtalks_site=test`、`flow=auto_reprint` 的文章首次进入审核满 30 小时仍在等审核，系统关闭原卡。按 `review_entered_at` 计时，仅缺值时用 `created_at`，无法解析或零值不自动关。重审、重启都不重新计时。快讯没有超时关卡。

**按任务号关闭**支持测试站自动转载和快讯，只处理仍在 `awaiting_review` 且没有审核决定的任务。旧快讯没存站点时按测试站处理。正式站、站点不明、投稿和普通文章都不关。仅登录的超级管理员可调用 `POST /api/publish/ops/close-stale-reviews` 和同路径 `GET`，普通管理员和服务令牌都无权调用。

请求必须写 `"site":"test"` 和布尔值 `dry_run`。文章任务号放 `job_ids`，快讯任务号放 `flash_job_ids`，至少一组非空。使用排版工具的任务号，勿填 FoodTalks 资讯编号。两组独立编号，同号互不影响，组内重复只处理一次。只交 `job_ids` 时请求和返回格式不变。

1. 先演练。提交 `{"site":"test","job_ids":[101,102],"flash_job_ids":[101,102],"dry_run":true}`，返回 200。示例里有两张 101 号卡可关。未登记回调的任务列在 `missing_callback`，回调已返回 410 的列在 `gone_callback`，两类都计入可关张数。提交了快讯任务号时，跳过项和失败项用 `line` 区分 `reprint` 和 `flash`。

```json
{
  "reprint": {
    "count": 1, "ids": [101],
    "missing_callback": {"count": 0, "ids": []},
    "gone_callback": {"count": 0, "ids": []}
  },
  "flash": {
    "count": 1, "ids": [101],
    "missing_callback": {"count": 1, "ids": [101]},
    "gone_callback": {"count": 0, "ids": []}
  },
  "skipped": [
    {"line": "reprint", "id": 102, "reason": "已不在待审核状态"},
    {"line": "flash", "id": 102, "reason": "不属于测试站"}
  ]
}
```

2. 确认名单后，用相同的任务号提交 `{"site":"test","job_ids":[101,102],"flash_job_ids":[101,102],"dry_run":false,"expected":{"reprint":1,"flash":1}}`。每组非空的任务号都要带对应的演练张数，即使可关张数为 0。只关快讯可提交 `{"site":"test","flash_job_ids":[101,102],"dry_run":false,"expected":{"flash":1}}`。缺少张数或张数与最新计划不符，返回 409 和最新的 `actual`，整批不执行。已有一批在跑也返回 409。部署暂停写入时返回 503。
3. 受理返回 202 和 `state=running` 的进度。用同一路径 `GET` 查看下例中的完成结果。两组 `total` 均含跳过项。`closed_ids` 只列已关文章，`flash_closed_ids` 只列已关快讯，空列表省略。`skipped` 逐项给出 `reason`，`errors` 逐项给出 `error`。写入前再次核对站点、流程、审核状态与版本。服务重启后进度回到 `idle`，重新演练只会选出剩下的待审任务。

```json
{
  "state": "done", "started_at": "2026-12-17T08:00:00Z", "finished_at": "2026-12-17T08:00:01Z",
  "reprint": {"total": 2, "closed": 1, "skipped": 1, "failed": 0},
  "closed_ids": [101],
  "flash": {"total": 2, "closed": 1, "skipped": 1, "failed": 0},
  "flash_closed_ids": [101],
  "skipped": [
    {"line": "reprint", "id": 102, "reason": "已不在待审核状态"},
    {"line": "flash", "id": 102, "reason": "不属于测试站"}
  ]
}
```

关闭以审核决定落盘计数。原卡只更新、不补发，暂时失败会重试改卡，过期不再重试。FoodTalks 草稿保持原样。已登记且有效的回调会收到[系统关卡回执](publish-status-callback.md#9-自动运营回执2026-12-13)，处理人 `system:stale_cleanup`，不计入编辑意见。

## 12. 自动运营审核（2026-12-13）

两个入口请求字段不变。快讯第一次收下就存明确的站点，旧单没写站点的一律留在测试站。重复交、换配置、重启都不换站。两条线按站分别开关，默认全关，正式站仍由人点。测试站开放后只有建单和首次审核时都已启用、24 小时内的合格新稿可自动发布。重试、重排、旧待审、风险提醒、查重没完成、达到每日上限或已暂停都要人看。风险阻断或确认重复不自动发。具体见 [快讯与自动运营](foodtalks-flash.md)。

机器批准记 `system:auto_publish`。转载的系统署名从本站中台配置取，未配置等人点。人工仍取审核人本人姓名。状态和原因见 [回执第 9 节](publish-status-callback.md)。两条线不接受调用方指定站点、署名、审核结果或自动发布开关。

### 12.1 看板现取的自动发布状态

沿用 `GET /api/publish/monitoring` 的鉴权和就绪判断。只增加 `auto_publish`，固定先快讯、后转载两条，按调用时的任务库计算。看板按需读取，不另起轮询。

```json
{
  "auto_publish": [
    {"line":"flash","site":"test","enabled":false,"paused":false,"daily_limit":15,"published_today":0},
    {"line":"reprint","site":"test","enabled":false,"paused":false,"daily_limit":15,"published_today":0}
  ]
}
```

| 字段 | 类型与含义 |
| --- | --- |
| `line` | 字符串，`flash` 快讯或 `reprint` 自动转载 |
| `site` | 字符串，按现在的配置新建任务会去的 `test` 测试站或 `production` 正式站，旧单仍用原站 |
| `enabled` | 布尔值，这条线在上述站点的开关是否开着。暂停、达到上限、无署名都不改开关 |
| `paused` | 布尔值，这条线是否因 24 小时内两篇自动稿被下线而暂停，只有人确认恢复才清除 |
| `daily_limit` | 正整数，整条线每天的自动发布上限，默认 15，两站合计 |
| `published_today` | 非负整数，按北京时间当天首次自动发出过的稿件数，两站合计。下线不退额度，人工重新发布不多算 |

沿用 `alert_issues` 和 `alert_hints`。快讯暂停为 `flash_auto_paused`，转载暂停为 `reprint_auto_paused`，清单连续三次未发出为 `spotcheck_failed`，测试站转载超时关卡连续三次失败为 `reprint_review_expiry_failed`。这四项不影响就绪，持续故障不因次数变化重复提醒。

### 自动转载核对接口（2026-12-16）

排版工具在建站点草稿前、翻公开前向资讯订阅发 `POST /api/internal/reprint-check`，沿用 `X-Publish-Sync-Token`。请求字段 `account` 为来稿公众号，`origin` 为稿件实际出处，`url` 为来稿文章链接，`fresh` 在公开前为 true。返回 `action`（allow、review、block）、`reason`、`aliases`（品牌别名到标准名）、可选 `event_id`、`relation` 和 `genre`。不传正文，不改变原交稿接口。

禁转优先于白名单。灰名单需人工复核，需单篇授权或有特殊条件而无法确认的稿件不能由自动转载通道公开。公开前重新读取名单，无法核对或查重未完成时保留待审，人工点击通过也须复查。待发及已发资讯、快讯不限日期。正文去掉固定声明后，以连续四字片段的重合数计算 Dice 相似度，不低于 85% 拦截，70% 至不足 85% 转人工。来源网址相同或规范化后的标题相同直接拦截，媒体网站首页不作为文章身份。优先核对事件编号，再对照日期、主体、动作、对象。官方回应按新进展核对，分析类补充稿须经人工确认且同一事件最多补一篇。

资讯订阅从运行环境读取 `REPRINT_WHITELIST_SHEET`、`REPRINT_RESTRICTIONS_SHEET`、`REPRINT_RESTRICTIONS_TAB`、`REPRINT_BRAND_BASE`、`REPRINT_BRAND_TABLE`。使用现有飞书应用只读访问。先配置并部署资讯订阅，再部署排版工具，保持自动发布暂停。
