// 只监听 127.0.0.1（对外由 Go API 的 /api/render 代理），双层 Bearer 校验。
import { listenOptions, ready } from './socket-activation.mjs';
import { createServer } from 'node:http';
import { renderArticle, SUPPORTED_PACK_IDS } from './render.mjs';
import { configSchemaVersion, readBody, sendJSON } from './service-shell.mjs';

const PORT = Number(process.env.RENDER_PORT || 19091);
const TOKEN = (process.env.RENDER_TOKEN || '').trim();
const CONFIG_SCHEMA_VERSION = configSchemaVersion();
const MAX_BODY = 16 * 1024 * 1024; // 与 Go 代理的 outbound.MaxPageBytes 一致

const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/healthz') {
    return sendJSON(res, 200, {
      ok: true,
      config_schema_version: CONFIG_SCHEMA_VERSION,
    });
  }
  if (req.method !== 'POST' || req.url !== '/render') {
    return sendJSON(res, 404, { error: 'not found' });
  }
  // fail loud：缺 RENDER_TOKEN 拒答而非裸奔（同服务端凭证缺配置哲学）。
  if (!TOKEN) {
    return sendJSON(res, 503, { error: 'RENDER_TOKEN 未配置：渲染服务拒绝无鉴权提供服务' });
  }
  const auth = req.headers.authorization || '';
  if (auth !== 'Bearer ' + TOKEN) {
    return sendJSON(res, 401, { error: 'unauthorized' });
  }
  try {
    const raw = await readBody(req, MAX_BODY, () => Object.assign(new Error('请求体过大'), { status: 413 }));
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return sendJSON(res, 400, { error: '请求体不是合法 JSON' });
    }
    // 可用账号由 render.mjs 的 CHANNELS 决定。
    const packId = payload.packId || 'fbif';
    if (!SUPPORTED_PACK_IDS.includes(packId)) {
      return sendJSON(res, 400, { error: '暂只支持 packId=' + SUPPORTED_PACK_IDS.join(' / ') + '，收到：' + packId });
    }
    const out = await renderArticle(payload);
    return sendJSON(res, 200, out);
  } catch (err) {
    const status = err && err.status ? err.status : 500;
    console.error('[render] 渲染失败：', err);
    return sendJSON(res, status, { error: String((err && err.message) || err) });
  }
});

process.once('SIGTERM', () => server.close(() => process.exit(0)));
server.listen(listenOptions('127.0.0.1', PORT), async () => {
  await ready();
  console.log(`[render] listening on 127.0.0.1:${PORT} (token ${TOKEN ? '已配置' : '缺失——请求将被拒'})`);
});
