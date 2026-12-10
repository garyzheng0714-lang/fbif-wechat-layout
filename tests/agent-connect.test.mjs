// 接入智能体（public/js/agent-connect.js，红线 51）：账号菜单「接入智能体」窗口里给 MCP 地址和这段提示词，复制发给智能体。
// 提示词只在 agentConnectPrompt 写一份，README「在智能体里用」那段照它核对；改了提示词用
// `README_UPDATE=1 node --test tests/agent-connect.test.mjs` 重写 README。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { agentConnectPrompt, AGENT_SERVER_NAME } from '../public/js/agent-connect.js';

const PROD_MCP_URL = 'https://fbifmp-layout.foodtalks.cn/mcp';
const README = new URL('../README.md', import.meta.url);
const START = '<!-- agent-connect-prompt：由 public/js/agent-connect.js 生成（README_UPDATE=1 node --test tests/agent-connect.test.mjs），别手改 -->';
const END = '<!-- /agent-connect-prompt -->';

test('提示词把地址、名字、各家客户端的加法、登录、确认、用法都交代给智能体', () => {
  const prompt = agentConnectPrompt(PROD_MCP_URL);
  assert.equal(AGENT_SERVER_NAME, 'fbif-layout');
  assert.ok(prompt.includes(`codex mcp add fbif-layout --url ${PROD_MCP_URL}`));
  assert.ok(prompt.includes(`claude mcp add --transport http --scope user fbif-layout ${PROD_MCP_URL}`), 'Claude Code 要加到用户级，别的项目里也能用');
  for (const client of ['Codex', 'Claude Code', 'Cursor', 'VS Code', 'Gemini CLI', 'Windsurf', 'Claude 桌面版', '别的客户端']) {
    assert.ok(prompt.includes(client), `提示词里没有 ${client}`);
  }
  assert.match(prompt, /飞书登录/);
  assert.match(prompt, /「允许」/);
  assert.match(prompt, /不要代填/, '登录只能本人来');
  assert.ok(prompt.includes(`"args": ["-y", "mcp-remote", "${PROD_MCP_URL}"]`), 'Claude 桌面版的自定义连接器从云端连、回不到本机，走 mcp-remote');
  assert.match(prompt, /redirect_uri/, '云端客户端注册会被拒，提示词要让智能体认得这个错');
  assert.match(prompt, /不存草稿、不发布/, '红线 51：只排版和校对');
  assert.doesNotMatch(prompt, /Bearer|flk_/, '不用钥匙，不能让智能体去找钥匙');
});

test('MCP 上的每个工具，提示词里都讲到了', () => {
  const source = readFileSync(new URL('../api/agent_mcp.go', import.meta.url), 'utf8');
  const tools = [...source.matchAll(/mcp\.AddTool\(server, &mcp\.Tool\{\s*Name:\s*"([a-z_]+)"/g)].map(m => m[1]);
  assert.deepEqual(tools.sort(), ['check_article', 'get_layout_result', 'layout_article', 'prepare_upload']);
  const prompt = agentConnectPrompt(PROD_MCP_URL);
  for (const tool of tools) assert.ok(prompt.includes(tool), `提示词里没讲 ${tool}`);
});

test('README 里的提示词和窗口里的一字不差', () => {
  const readme = readFileSync(README, 'utf8');
  const block = `${START}\n\n\`\`\`text\n${agentConnectPrompt(PROD_MCP_URL)}\n\`\`\`\n\n${END}`;
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  assert.ok(start >= 0 && end > start, 'README 里要有「在智能体里用」那段提示词');
  const current = readme.slice(start, end + END.length);
  if (process.env.README_UPDATE && current !== block) {
    writeFileSync(README, readme.slice(0, start) + block + readme.slice(end + END.length));
    return;
  }
  assert.equal(current, block, '提示词改了，README 没跟上：README_UPDATE=1 node --test tests/agent-connect.test.mjs');
});
