// render-service/service-shell.mjs — 两个本机 Node 进程（server.mjs 的 /render、layout-server.mjs 的 /layout）共用的 HTTP 壳：
// 配置版本核对、回 JSON、读请求体、渲染器版本号。各自的路由、鉴权、错误码仍在各自文件里。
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

// 读完整个请求体。超过 limit 就以 tooLarge() 拒绝；destroy=true 时同时断开连接（/layout），否则收完剩下的再回（/render）。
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
