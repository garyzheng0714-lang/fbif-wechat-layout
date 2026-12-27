# 排版接口与网页逐字一样：样稿怎么抓

`tests/layout-parity.test.mjs` 拿网页编辑器真抓的复制结果当标准答案，核对排版接口（`render-service/layout.mjs`）6 个账号 × 5 种输入逐字一样。样稿在 `tests/fixtures/layout-parity/`：

| 文件 | 是什么 |
| --- | --- |
| `<账号>--<输入>.html` | 网页上导入、点复制，剪贴板里的 HTML；图片地址统一换成 `IMG` |
| `rules--<账号>.json` | 抓的时候这个账号的激活规则（`/api/rules/active` 原样） |
| `url.fetch.json` | 链接那篇的抓取结果（`/api/fetch-article` 原样，5 个账号一样，只留一份） |

输入：`docx`=`tests/fixtures/tea-pyramid.docx`，`docx-list`=`feishu-ordered-list.docx`，`markdown`=`layout-sample.md`，`text`=测试里那三行字，`url`=`https://mp.weixin.qq.com/s/US1JYCoxRt-3WRgchINBDQ`。

什么时候重抓：改了排版规则默认值、模板、渲染器，这个测试变红，**先在网页上确认新样子是对的**再重抓；不要改测试去迁就。

## 步骤

1. 起采集小服务（给浏览器发输入文件、收样稿，顺带当假的图片转存上游）：
   ```bash
   PARITY_OUT=/tmp/layout-parity/new node tools/layout-parity/server.mjs
   ```
2. 起一个空库的本地排版工具，**端口必须是 19191**（模板用页面域名补全 `/assets` 图，样稿和测试都按这个地址；换端口所有样稿都变）。Go 跑在 19193，前面用 feishu-login-guide 技能自带的假入口占 19191（顶替线上入口，把「这是谁」写进 `X-FBIF-User`）：
   ```bash
   cd api && AUTH_SESSION_SECRET=local-e2e-session-secret-for-tests RULES_STORE_PATH=/tmp/layout-parity/rules.json WECHAT_UPLOAD_ENDPOINT=http://127.0.0.1:19192/api/oss-upload go run . -port 19193
   python3 ~/.claude/skills/feishu-login-guide/templates/gateway/dev-gateway.py --app 19193 --port 19191 --name e2e --account
   ```
   空库启动会写入内置规则，样稿就是按内置规则排的；规则库里有手改过的规则就不是同一份答案。
3. 用 Claude 内置浏览器（或 T3 Code 侧边栏浏览器）打开 `http://127.0.0.1:19191`，假入口已经当你登录了。**不要用 Playwright**。
4. 一次抓全部 30 篇：请在支持 credentialless iframe 的 Chromium 独立普通标签页顶层执行，沿用上面本地假入口代填的身份。采集不会带入登录 Cookie。编辑器的 localStorage 和 sessionStorage 各用一份仅供本篇使用的内存对象，结束时随页面释放。采集器不清空浏览器存储，也不模拟跨页面的存储事件。同一标签页一次只能跑一批。若临时区已有数据，或浏览器未保留预设的内存对象，本篇会报错，请换空白标签页重试。不同标签页也请串行执行，避免覆盖同名结果。
   ```js
   await import('http://127.0.0.1:19192/harness.js?v=1');
   const inputs = [
     { id: 'docx', kind: 'docx', file: 'tea-pyramid.docx' },
     { id: 'docx-list', kind: 'docx', file: 'feishu-ordered-list.docx' },
     { id: 'markdown', kind: 'markdown', file: 'layout-sample.md' },
     { id: 'text', kind: 'text', value: '雀巢宣布收购某植物基品牌\n交易金额未披露，预计明年完成交割。\n双方表示将继续保留原品牌团队。' },
     { id: 'url', kind: 'url', value: 'https://mp.weixin.qq.com/s/US1JYCoxRt-3WRgchINBDQ' },
   ];
   const accounts = [['fbif', 'mp'], ['foodtalks-series', 'mp'], ['wowfood', 'mp'], ['ft-default', 'ft'], ['ft-series', 'ft'], ['foodtalks-mp', 'mp']];
   window.__layoutCaptureAll(accounts.flatMap(([account, channel]) => inputs.map(input => ({
     account, path: `/${channel}/${account}`, input,
     noMoreArticles: channel === 'mp' && input.kind !== 'text',
   }))));
   ```
   - Word、Markdown 点「上传文件」；文字、链接填进导入框按 Cmd+Enter。
   - **公众号账号要关「更多文章」**（`noMoreArticles`，点左栏底部区域里它那一行的开关；有的账号叫「推荐文章」，本来关着就不动）：接口不出这一块，关掉再复制才逐字可比。纯文字只排正文、没有底部区域，不用关；FoodTalks 不关。
   - 做完结果单存成 `capture-results.json`（和样稿同目录，每篇成没成、多大、几张图），页面上也在 `window.__layoutCaptureResults`。
   - 页面在后台也行，harness 会把 `requestAnimationFrame`、`image.decode` 换成定时器。
5. 抓完：`<账号>--url.fetch.json` 6 份应该一样，留一份改名 `url.fetch.json`，其余删掉；把 `.html` 和 `rules--*.json` 拷进 `tests/fixtures/layout-parity/`（结果单不拷）。
6. 跑 `node --test tests/layout-parity.test.mjs tests/layout-server.test.mjs`，全绿再提交；关掉起的三个本地服务。
