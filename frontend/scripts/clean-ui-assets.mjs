// 构建前清掉上一次构建写进 public/ 的界面产物（public/ 里别的都是排版内核和素材，不能整个清空）。
import { rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../public');
for (const name of ['ui-assets', 'app.html', 'distribute.html']) rmSync(join(publicDir, name), { recursive: true, force: true });
