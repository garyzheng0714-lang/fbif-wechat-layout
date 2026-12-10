// 抄来的飞书组件库整份的指纹：每个文件的相对路径和内容一起算一个 sha256，来源.json 自己不算。
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** 组件库里只给它自己核对样子用的文件，业务项目用不到，不抄 */
export const SKIP = /(^|\/)(fidelity\.mjs|usages\.tsx)$/;

export function fingerprint(dir) {
  const files = [];
  const walk = (p) => {
    if (statSync(p).isDirectory()) for (const f of readdirSync(p)) walk(join(p, f));
    else files.push(relative(dir, p).split('\\').join('/'));
  };
  walk(dir);
  const hash = createHash('sha256');
  for (const f of files.filter((f) => f !== '来源.json').sort()) {
    hash.update(`${f}\n`);
    hash.update(readFileSync(join(dir, f)));
  }
  return hash.digest('hex');
}
