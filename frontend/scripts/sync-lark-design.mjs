// 把飞书组件库 lark-design 已提交的源码整份抄进 frontend/src/lark-design/，页面从这里引（import ... from 'lark-design'）；
// 它的巡检脚本一起抄成 frontend/scripts/lark-design-inspect.mjs，npm run inspect 和 CI 跑它。
// 为什么抄：本仓库在 GitHub Actions 上构建和发布，拿不到本机同级的 lark-design 文件夹（2026-12-10 用户定：直接抄进来）。
// 只抄组件库最新的提交（git archive），组件库那边别的会话没提交的改动不会混进来。
// 抄来的这份只认这个脚本写，不手改；来源.json 记着版本和整份的指纹，测试会重算指纹核对。
// 组件库更新后在本机跑：npm run sync:lark（或 LARK_DESIGN_DIR=别处 npm run sync:lark）。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, cpSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint, SKIP } from './lark-design-fingerprint.mjs';

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const from = resolve(process.env.LARK_DESIGN_DIR || join(frontendDir, '../../lark-design'));
const to = join(frontendDir, 'src/lark-design');
const INSPECTOR = 'skills/lark-design/scripts/inspect.mjs';
const VERIFY_BUTTONS = 'skills/lark-design/scripts/verify-buttons.mjs';
const STEP_BUTTONS = 'skills/lark-design/references/step-buttons.json';

if (!existsSync(join(from, '.git'))) {
  console.error(`找不到组件库仓库：${from}`);
  process.exit(1);
}
const commit = execFileSync('git', ['-C', from, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const stage = mkdtempSync(join(tmpdir(), 'lark-design-'));
try {
  const tar = execFileSync('git', ['-C', from, 'archive', '--format=tar', commit, 'src', INSPECTOR, VERIFY_BUTTONS, STEP_BUTTONS], { maxBuffer: 256 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', stage], { input: tar });
  const src = join(stage, 'src');
  rmSync(to, { recursive: true, force: true });
  cpSync(src, to, { recursive: true, filter: (p) => !SKIP.test(relative(src, p)) });
  cpSync(join(stage, INSPECTOR), join(frontendDir, 'scripts/lark-design-inspect.mjs'));
  cpSync(join(stage, VERIFY_BUTTONS), join(frontendDir, 'scripts/verify-buttons.mjs'));
  cpSync(join(stage, STEP_BUTTONS), join(frontendDir, 'references/step-buttons.json'));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
writeFileSync(
  join(to, '来源.json'),
  `${JSON.stringify({ 说明: '由 frontend/scripts/sync-lark-design.mjs 生成，别手改', 版本: commit, 指纹: fingerprint(to) }, null, 2)}\n`,
);
console.log(`已抄组件库 ${commit.slice(0, 7)} 到 ${relative(frontendDir, to)}`);
