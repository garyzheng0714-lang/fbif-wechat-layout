// /render 和 /layout 的路由、鉴权、错误码各自独立。
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const EXPECTED_CONFIG_SCHEMA_VERSION = '1';

// systemd 单元写明 FBIF_CONFIG_SCHEMA_VERSION；生产没写或对不上就抛错、不启动，本机开发没写按当前版本。
export function configSchemaVersion() {
  const version = String(
    process.env.FBIF_CONFIG_SCHEMA_VERSION || (process.env.NODE_ENV === 'production' ? '' : EXPECTED_CONFIG_SCHEMA_VERSION),
  ).trim();
  if (version !== EXPECTED_CONFIG_SCHEMA_VERSION) {
    throw new Error(`FBIF_CONFIG_SCHEMA_VERSION=${JSON.stringify(version)}; expected ${EXPECTED_CONFIG_SCHEMA_VERSION}`);
  }
  return version;
}

export function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

// /layout 超限会断开连接，/render 要在原连接上返回 413。
export function readBody(req, limit, tooLarge, { destroy = false } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      if (size > limit) return;
      size += c.length;
      if (size > limit) {
        chunks.length = 0;
        reject(tooLarge());
        if (destroy) req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// 回给调用方的渲染器版本：RENDER_BUILD_SHA，没有就读网页目录的 version.json，再没有是 development。
export async function rendererBuild(publicDir) {
  const fromEnv = String(process.env.RENDER_BUILD_SHA || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const version = JSON.parse(await readFile(path.join(publicDir, 'version.json'), 'utf8'));
    return String(version.build || version.commit || '').trim() || 'development';
  } catch {
    return 'development';
  }
}
