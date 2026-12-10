// 飞书组件库的巡检：按组件库的规矩查 frontend/src（手写原生控件、无框文字按钮、纯文字选人选群、写死颜色、「·」分隔……），
// 退出码不是 0 就挡住测试和发布。脚本本体由 sync-lark-design.mjs 从组件库抄来（lark-design-inspect.mjs），别手改。
// 例外只登记在 frontend/.lark-design-allowlist.json，每条必须唯一命中一处。
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const run = spawnSync(process.execPath, [join(frontendDir, 'scripts/lark-design-inspect.mjs'), frontendDir], { stdio: 'inherit' });
process.exit(run.status ?? 1);
