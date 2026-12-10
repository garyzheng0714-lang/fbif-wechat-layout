// 接入智能体（红线 51）：账号菜单「接入智能体」打开的窗口里那段提示词；MCP 地址由窗口从服务器取。
// 同事把提示词发给自己的智能体（Codex、Claude Code、Cursor……），智能体照着把排版工具加上、带人用飞书登录、教他怎么用。
// 提示词只在 agentConnectPrompt 写一份：README「在智能体里用」那段由 tests/agent-connect.test.mjs 照它核对，
// 改了提示词跑 `README_UPDATE=1 node --test tests/agent-connect.test.mjs` 重写 README。

export const AGENT_SERVER_NAME = 'fbif-layout';

export function agentConnectPrompt(mcpURL) {
  const name = AGENT_SERVER_NAME;
  return `请帮我把「FBIF 排版工具」接进来。接好后，我就能让你按 FBIF 各个公众号和 FoodTalks 网站的样式排版、做 AI 校对。

它是一个远程 MCP 服务器：
- 名称：${name}
- 地址：${mcpURL}
- 传输方式：Streamable HTTP
- 登录：标准 MCP OAuth（自动发现、动态注册），不用钥匙。配置里不要填 headers、token、client_id。

请按下面做：

1. 加服务器。先认清你是哪个客户端，按对应的一条加到用户级（所有项目都能用）。已经有 ${name} 且地址一样就跳过；地址不一样就先删掉旧的再加。
   - Codex（命令行、IDE 插件、桌面版共用 ~/.codex/config.toml）：codex mcp add ${name} --url ${mcpURL}
   - Claude Code：claude mcp add --transport http --scope user ${name} ${mcpURL}
   - Cursor：在 ~/.cursor/mcp.json 的 "mcpServers" 里加 "${name}": {"url": "${mcpURL}"}
   - VS Code（Copilot）：code --add-mcp '{"name":"${name}","type":"http","url":"${mcpURL}"}'
   - Gemini CLI：gemini mcp add --scope user --transport http ${name} ${mcpURL}
   - Windsurf（现名 Devin Desktop）：在它的 mcp_config.json（~/.codeium/windsurf/ 或 ~/.config/devin/ 下）的 "mcpServers" 里加 "${name}": {"serverUrl": "${mcpURL}"}
   - Claude 桌面版：不要用「添加自定义连接器」（那是从云端连过来，登录回不到这台电脑）。在 claude_desktop_config.json（设置 → 开发者 → 编辑配置）的 "mcpServers" 里加 "${name}": {"command": "npx", "args": ["-y", "mcp-remote", "${mcpURL}"]}，要装了 Node.js；改完让我完全退出再打开 Claude 桌面版。
   - 别的客户端：照它自己的文档，加一个上面这样的远程 MCP 服务器。
   要写你自己的配置文件或连网，需要权限就向我申请；还是做不了（没有终端、改不了文件），就告诉我在哪里点、填什么，我自己来。

2. 登录。触发 ${name} 的 OAuth 登录：
   - Codex：加完会自己打开浏览器；没打开就运行 codex mcp login ${name}。IDE 插件、桌面版加完要重启（点 Restart）才连上。
   - Claude Code：让我在 Claude Code 里输入 /mcp，选 ${name}，再选登录；也可以在终端运行 claude mcp login ${name}
   - Cursor、VS Code、Windsurf：让我在 MCP 设置里点 ${name} 旁边的登录（Connect / Login / Start），弹窗问要不要登录就选允许
   - Gemini CLI：让我输入 /mcp auth ${name}
   - Claude 桌面版：重新打开后会自己打开浏览器
   浏览器会打开 FBIF 登录页：我用飞书登录，再在确认页点「允许」。这一步只能我自己来，你不要代填任何东西。
   如果报回调地址不对（redirect_uri），说明这个客户端是从云端连过来的，这里接不了，请告诉我改用上面列的客户端。

3. 确认接好。用客户端自己的办法看 ${name} 已连上、已登录（比如 codex mcp list、claude mcp list）。多数客户端要新开一个对话才看得到新工具，需要的话告诉我。工具有四个：layout_article（排版）、get_layout_result（取没排完的那篇）、check_article（AI 校对）、prepare_upload（交 Word 前拿上传地址）。

4. 用一两句话告诉我接好了，再教我这样用：
   - 把稿子交给你：公众号或网页链接、飞书文档链接、Markdown、文字、Word 都行，说要排成哪个账号。你调 layout_article，把回来的编辑器链接给我；我打开链接，在排版工具里接着改，点「复制全文」粘进后台。
   - 要校对就让你调 check_article，你把要改的地方列给我。
   - 它只排版和校对，不存草稿、不发布，不碰任何平台。

如果你是网页里的 ChatGPT、claude.ai 这类不在我电脑上运行的智能体，接不了（登录只能回到我自己的电脑），请直接告诉我改用上面列的客户端。`;
}
