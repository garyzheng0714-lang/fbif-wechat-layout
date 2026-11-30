# FoodTalks 客户投稿（排版工具这一侧）

客户在投稿站（`FoodTalks-客户投稿`，测试站 https://mp.foodtalks.cn/test）写稿、交稿，排版工具负责排版、风险检查、审核卡和发 FoodTalks。两边的接口只以投稿系统仓库的 `docs/接口.md`「S 和 L 之间」为准，本文件只写排版工具这边怎么做、查过什么。红线 55，细则 §55。

## 入口

- 只在本机 `127.0.0.1:9011` 听（`api/contrib_http.go` `serveContribListener`），投稿系统的服务器账号只能连这个端口；公网入口不挂这几个接口。
- 钥匙：请求头 `X-Contrib-Token`，值是中台 `CONTRIB_L_TOKEN`（取自密钥 `contrib.l-token`）。没配钥匙这条线整条不开，启动日志没有「客户投稿这条线已开」。
- 四个接口：`POST /api/contrib/v1/render`（只排版预览，不建单）、`POST /api/contrib/v1/submissions`（交一版）、`GET /api/contrib/v1/submissions/{draftId}`（对账）、`GET /api/contrib/v1/submissions/{draftId}/final`（发出去的那版正文）。别的路径一律 404。
- 只收结构化正文块（标题、正文段、小标题、图、图注五种，字段白名单，`api/contrib_content.go`），不收 HTML；内容哈希与投稿系统一字不差，`api/testdata/contrib-hash.json` 是投稿系统 `internal/blocks` 算出来的样例，两边算法一变测试就失败。

## 怎么走（`api/contrib_pipeline.go`）

1. 收下（received）：排版（和文章同一个排版服务，`ft-default` 最新规则，不带页脚）、风险检查（`aiAssessRiskText`）。
2. 建隐藏草稿（staging）：先记尝试再建；草稿里的图先用投稿系统给的审稿图地址（只认 `https://mp.foodtalks.cn/test/files/review/…`，正式站的 `/files/review/` 上正式站时再加）。建的结果不确定就停下等人，不盲目重建。
3. 发审核卡（awaiting_review）：发网站自动运营群（`FOODTALKS_AUTO_OPS_CHAT_ID`），一篇一张；按钮带版本号和批次，换版发新卡、旧卡改成作废。预览链接签名绑编号和版本，挂在卡上的标题上。
   - 卡和快讯卡一样简单（2026-11-30 用户：「也改成一样简单的」）：发布（要再确认）、不发，旁边一个退回修改；不发、退回修改先换成写原因的框，退回必须写，不发可以不写，客户都看得到；风险检查没通过才上卡。
4. 人点通过（publishing）：每张图从投稿系统取下来，核对 sha256，转存图床后再取一次核对；写之前读回 FoodTalks 那篇，和建草稿时记下的指纹比，有人在后台改过就停下等人；替换成图床地址、公开、读回确认。
5. 结局：已发布（published）、退回修改（returned，要写原因，客户可交新一版，更新同一篇草稿）、不采用（rejected，要写原因）、失败（failed，自动退避 1、5、15、30 分钟，24 小时还不成或要人看的停下）。
6. 状态推回投稿系统：本机 `http://127.0.0.1:18230/internal/contrib/status`，请求体就是对账接口那份状态（带 `seq`），用 `CONTRIB_WEBHOOK_SECRET`（取自密钥 `contrib.webhook`，`whsec_` 开头）按 Standard Webhooks 签名；发送器和文章、快讯共用 `api/publish_status_callback.go`。

投稿任务单独存 `contrib-jobs.json`（`CONTRIB_JOBS_PATH` 可改），不进文章任务库：不外发、不自动公开、不建首页轮播图、不进每周手改清单。只发测试站，正式站客户端这条线拿不到。

## 查过的和没查的（2026-11-30）

查过：

- 本机 Go 测试：哈希样例与投稿系统一致、白名单拒收、审稿图地址只认测试站前缀、收稿到公开一条龙、退回后换版更新同一篇、后台改过就停、图对不上 sha256 就停、风险判不能发就没有通过按钮、按钮只认发卡的群和最新批次、接口的钥匙和各种 400/404/409、状态推送请求体和签名。
- 投稿系统仓库的接口说明和 `internal/blocks` 源码（哈希样例就是拿它跑出来的）。

没查（要等两边都上线后真跑一遍）：

- 投稿站真交一篇到测试站、卡片在群里真点一遍、状态真推回投稿系统。
- 图床转存会不会改图（转存后再取一次核对 sha256，改了会停下，但还没真跑过）。
- 审稿图地址在 FoodTalks 测试站后台能不能直接显示（草稿只在审核期间用它）。

## 还没做的

- 正式站：投稿算哪一类、放哪个栏目没定，定之前不开。现在测试站按转载那组分类放。
- 卡片超过飞书 14 天可更新期限不重发；监控接口还没有投稿这一项；审核人用群成员，没有投稿专门的名单。
- 发出去后编辑在后台改过、下架，状态不推回投稿系统（对账接口的 `editedByEditor` 恒为 false）。
- 公司库关联、标签、投稿专用的风险提示词都没做，和普通稿一样的风险检查。
- FoodTalks 没有带条件的写入，只能写前读回比对，比对和写之间有人改了还是会被覆盖。
