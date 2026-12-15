// 老域名 fbifmp-layout.foodtalks.cn 的 nginx 站点（deploy/nginx/fbifmp-layout.foodtalks.cn.nginx，2026-11-30 起在上海服务器）：
// 只留别的程序调的路径（和 api/auth_login.go 的 programPathPrefixes 同一张单子）和公开的静态文件，其余 308 到人用的界面。
// 先读文件核对单子和写法；有 nginx 就真跑一遍（改成本机 http、假 Go 回路径和收到的头），没有就跳过那一半。
// CI 设了 FBIF_REQUIRE_NGINX=1：找不到 nginx 直接失败，不许悄悄跳过。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTopology } from '../deploy/scripts/env-manifest.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const { SITE_URL: NEW_HOME, API_PORT, PUBLIC_DIR } = readTopology();
const GO = `http://127.0.0.1:${API_PORT}`;

const site = await readFile(join(repo, 'deploy', 'nginx', 'fbifmp-layout.foodtalks.cn.nginx'), 'utf8');
// 去掉注释（这份文件的指令值里没有 #）
const directives = site.split('\n').map(line => line.replace(/(^|\s)#.*$/, '')).join('\n');

// 从 at 处的 { 起找到配对的 }，返回块里的内容
function blockBody(text, openAt) {
  let depth = 0;
  for (let i = openAt; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}' && --depth === 0) return text.slice(openAt + 1, i);
  }
  throw new Error('大括号没配上');
}

function servers() {
  return [...directives.matchAll(/^server \{/gm)].map(m => blockBody(directives, m.index + m[0].length - 1));
}

const httpsServer = servers().find(body => /listen 443 ssl;/.test(body));

// 443 那个 server 里一级的 location：{ modifier, pattern, body }
const locations = [...httpsServer.matchAll(/^ {4}location\s+(?:(=|~|\^~|~\*)\s+)?(\S+)\s*\{/gm)]
  .map(m => ({ modifier: m[1] ?? '', pattern: m[2], body: blockBody(httpsServer, m.index + m[0].length - 1) }));
const serverLevel = locations.reduce((text, loc) => text.replace(loc.body, ''), httpsServer);

// 把程序路径的正则展开成一条条路径（只认字面字符、\.、分组、| 和 $；别的写法直接报错，改了正则要来改这里）
function expandRegex(source) {
  assert.ok(source.startsWith('^'), '程序路径的正则要从头匹配');
  let i = 1;
  const alternatives = () => {
    const out = [...sequence()];
    while (source[i] === '|') { i += 1; out.push(...sequence()); }
    return out;
  };
  const sequence = () => {
    let results = [''];
    while (i < source.length && source[i] !== '|' && source[i] !== ')') {
      let parts;
      if (source[i] === '(') {
        i += 1;
        parts = alternatives();
        assert.equal(source[i], ')', '括号没配上');
        i += 1;
      } else if (source[i] === '\\') {
        parts = [source[i + 1]];
        i += 2;
      } else if ('.*+?[]{}^'.includes(source[i])) {
        throw new Error(`程序路径的正则用了这里认不出的写法「${source[i]}」，请一起改 tests/nginx-site.test.mjs`);
      } else {
        parts = [source[i]];
        i += 1;
      }
      results = results.flatMap(r => parts.map(p => r + p));
    }
    return results;
  };
  const paths = alternatives();
  assert.equal(i, source.length, '正则没读完');
  return paths;
}

const programLocation = (() => {
  const found = locations.filter(l => l.modifier === '~' && /proxy_pass/.test(l.body) && !/\bif\s*\(/.test(l.body));
  assert.equal(found.length, 1, '不带钥匙判断、直接转给 Go 的正则 location 只能有一个');
  return found[0];
})();
const programRegex = new RegExp(programLocation.pattern);
const nginxProgram = expandRegex(programLocation.pattern).map(p => p.replace(/\$$/, ''))
  .concat(locations.filter(l => l.modifier === '=' && /proxy_pass/.test(l.body)).map(l => l.pattern));

const goSource = await readFile(join(repo, 'api', 'auth_login.go'), 'utf8');
const goProgram = [...goSource.match(/var programPathPrefixes = \[\]string\{([\s\S]*?)\n\}/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);

// 人用的路径：老域名上一律 308 到新地址，不能落进程序路径
const HUMAN_PATHS = ['/', '/app.html', '/index.html', '/admin/rules', '/distribute.html', '/mp/fbif', '/ft/ft-default',
  '/oauth/authorize', '/api/me', '/api/auth/me', '/api/rules/active', '/api/publish/jobs', '/api/oss-upload',
  '/auth/feishu-grant', '/auth/feishu/fbif/qr-callback', '/internal/auth/accounts-changed'];

test('老域名不过登录的路径和 Go 的 programPathPrefixes 是同一张单子', () => {
  const normalize = list => [...new Set(list.map(p => p.replace(/\/$/, '')))].sort();
  assert.deepEqual(normalize(nginxProgram), normalize(goProgram));
  assert.ok(goProgram.includes('/internal/auth/blocklist-changed'), '停用名单提醒在 Go 的单子里，nginx 单独一个 location 只收 POST');
  // Go 按前缀认：每一条在 nginx 这边都要转给 Go
  for (const prefix of goProgram.filter(p => p !== '/internal/auth/blocklist-changed')) {
    const samples = /[/-]$/.test(prefix) ? [`${prefix}x`] : [prefix];
    if (prefix === '/api/render') samples.push('/api/render/x');
    for (const path of samples) assert.match(path, programRegex, `${path} 是别的程序调的，要直接转给 Go`);
  }
  for (const path of HUMAN_PATHS) assert.doesNotMatch(path, programRegex, `${path} 是人用的，不能不过登录转给 Go`);
  // 登录、退出、授权回调都在人用的界面，老域名不把任何 /auth/* 交给 Go；/internal/auth/* 只有停用名单提醒
  assert.ok(!nginxProgram.some(p => p.startsWith('/auth/')));
  assert.deepEqual(nginxProgram.filter(p => p.startsWith('/internal/')), ['/internal/auth/blocklist-changed']);
});

test(`老域名只转给 Go ${API_PORT}，冒充的 X-FBIF-User、X-Forwarded-Prefix 在 server 一级删掉，location 里不另设请求头`, () => {
  assert.match(serverLevel, /^\s+proxy_set_header X-FBIF-User "";$/m);
  assert.match(serverLevel, /^\s+proxy_set_header X-Forwarded-Prefix "";$/m);
  for (const loc of locations) {
    // location 里一旦写了 proxy_set_header，server 一级的就全不继承，冒充的头会漏进 Go
    assert.doesNotMatch(loc.body, /proxy_set_header/, `${loc.pattern} 里不得另设 proxy_set_header`);
  }
  const proxies = [...directives.matchAll(/proxy_pass\s+(\S+);/g)].map(m => m[1]);
  assert.ok(proxies.length >= 4 && proxies.every(target => target === GO), `只转给 Go ${API_PORT}，不带路径`);
  assert.doesNotMatch(directives, /:9000\b|wechat-draft|oss-presign/, '公网不得再直通 9000 的旧程序');

  const proxied = locations.filter(l => /proxy_pass/.test(l.body)).map(l => `${l.modifier} ${l.pattern}`.trim());
  assert.deepEqual(proxied, [`~ ${programLocation.pattern}`, '= /internal/auth/blocklist-changed', '/api/publish/', '~ ^/api/(oss-upload|doc-to-docx)$']);
  const blocklist = locations.find(l => l.pattern === '/internal/auth/blocklist-changed');
  assert.match(blocklist.body, /limit_except POST \{ deny all; \}/, '停用名单提醒只收 POST');
  // 人和程序都调的接口：没带程序钥匙的是人，去新地址
  for (const pattern of ['/api/publish/', '^/api/(oss-upload|doc-to-docx)$']) {
    const body = locations.find(l => l.pattern === pattern).body;
    assert.match(body, new RegExp(String.raw`if \(\$layout_\w+_key = ""\) \{ return 308 ${NEW_HOME.replace(/[.\/]/g, '\\$&')}\$request_uri; \}\s+proxy_pass`));
  }
  assert.match(directives, /map \$http_x_publish_sync_token\$http_x_publish_admin_token \$layout_publish_key/);
  assert.match(directives, /map \$http_authorization\$http_x_expensive_api_token \$layout_expensive_key/);

  // 其余全去新地址，路径照带
  const returns = [...httpsServer.matchAll(/return (\d+) (\S+);/g)].map(m => `${m[1]} ${m[2]}`);
  assert.ok(returns.every(r => r === `308 ${NEW_HOME}$request_uri` || r === `308 ${NEW_HOME}/`), returns.join('\n'));
  const fallback = locations.find(l => l.modifier === '' && l.pattern === '/').body;
  assert.ok(fallback.includes(`root ${PUBLIC_DIR};`));
  assert.match(fallback, /try_files \$uri @layout_moved;/, '没有这个文件的都是人用的路径');
});

test('老域名的静态文件：带 ?v= 的 js/css 和界面打包文件一年不变，图片一天，其余 js/css/json/html 每次问一下', () => {
  const mapBody = blockBody(directives, directives.indexOf('{', directives.indexOf('map $request_uri $layout_static_cache')));
  const entries = [...mapBody.matchAll(/^\s*(\S+)\s+(?:"([^"]*)"|(\S+));$/gm)].map(m => ({ key: m[1], value: m[2] ?? m[3] }));
  const fallback = entries.find(e => e.key === 'default')?.value;
  const cacheOf = uri => {
    const hit = entries.find(e => e.key.startsWith('~') && new RegExp(e.key.slice(1)).test(uri));
    return hit ? hit.value : fallback;
  };
  const immutable = 'public, max-age=31536000, immutable';
  for (const [uri, expected] of [
    ['/js/engine.js?v=abc', immutable], ['/css/wx-theme.css?x=1&v=abc', immutable], ['/ui-assets/app-1a2b3c.js', immutable],
    ['/img/a.png', 'public, max-age=86400'], ['/assets/fbif/bobo-card.webp', 'public, max-age=86400'],
    ['/js/engine.js', 'no-cache'], ['/css/wx-theme.css', 'no-cache'], ['/version.json?deploy=x', 'no-cache'],
    ['/fonts/a.woff2', ''],
  ]) {
    assert.equal(cacheOf(uri), expected, uri);
  }
  const fallbackLocation = locations.find(l => l.modifier === '' && l.pattern === '/').body;
  assert.match(fallbackLocation, /add_header Cache-Control \$layout_static_cache;/);
  // location 里有了 add_header，server 一级的不再继承：安全头要在这里再写一遍
  for (const name of ['Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']) {
    assert.match(fallbackLocation, new RegExp(`add_header ${name} `));
  }
});

// ---- 真跑一遍 nginx ----

const nginxBin = [process.env.NGINX_BIN, 'nginx', '/usr/sbin/nginx']
  .find(bin => bin && spawnSync(bin, ['-v']).status === 0);
const skipRealNginx = nginxBin || process.env.FBIF_REQUIRE_NGINX === '1' ? false : '本机没装 nginx';

function listen(handler) {
  return new Promise(resolve => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function freePort() {
  const server = await listen(() => {});
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

// 每条替换都要正好命中，站点文件改了样子这里先报错
function rewrite(source, rules) {
  let out = source;
  for (const [pattern, replacement] of rules) {
    const hits = out.split(pattern).length - 1;
    assert.ok(hits >= 1, `站点文件里找不到「${pattern}」，请一起改 tests/nginx-site.test.mjs`);
    out = out.replaceAll(pattern, replacement);
  }
  return out;
}

test('真跑 nginx：程序路径到 Go 且收不到冒充的头，人用的路径 308 到新地址，静态文件照旧公开', { skip: skipRealNginx }, async t => {
  assert.ok(nginxBin, 'FBIF_REQUIRE_NGINX=1 但找不到 nginx（GitHub 的 ubuntu 机器自带 /usr/sbin/nginx）');
  const app = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      path: req.url,
      method: req.method,
      user: req.headers['x-fbif-user'] ?? null,
      prefix: req.headers['x-forwarded-prefix'] ?? null,
    }));
  });
  const dir = await mkdtemp(join(tmpdir(), 'fbif-layout-nginx-'));
  const www = join(dir, 'www');
  await mkdir(join(www, 'js'), { recursive: true });
  await mkdir(join(www, 'ui-assets'), { recursive: true });
  await mkdir(join(www, 'img'), { recursive: true });
  await mkdir(join(dir, 'tmp'), { recursive: true });
  await writeFile(join(www, 'js', 'a.js'), 'js');
  await writeFile(join(www, 'ui-assets', 'v.js'), 'ui');
  await writeFile(join(www, 'img', 'a.png'), 'png');
  await writeFile(join(www, 'version.json'), '{"commit":"x"}');
  const port = await freePort();
  const httpPort = await freePort();

  const siteConf = rewrite(site, [
    ['    listen 80;\n', `    listen 127.0.0.1:${httpPort};\n`],
    ['    listen [::]:80;\n', ''],
    ['    listen 443 ssl;\n', `    listen 127.0.0.1:${port};\n`],
    ['    listen [::]:443 ssl;\n', ''],
    ['    http2 on;\n', ''],
    ['    ssl_certificate /etc/letsencrypt/live/fbifmp-layout.foodtalks.cn/fullchain.pem;\n', ''],
    ['    ssl_certificate_key /etc/letsencrypt/live/fbifmp-layout.foodtalks.cn/privkey.pem;\n', ''],
    ['    include /etc/letsencrypt/options-ssl-nginx.conf;\n', ''],
    ['    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;\n', ''],
    [GO, `http://127.0.0.1:${app.address().port}`],
    [PUBLIC_DIR, www],
    ['/var/www/html', www],
  ]);
  const temp = name => join(dir, 'tmp', name);
  await writeFile(join(dir, 'site.conf'), siteConf);
  await writeFile(join(dir, 'nginx.conf'), [
    'daemon off;',
    'master_process off;',
    `pid ${join(dir, 'nginx.pid')};`,
    `error_log ${join(dir, 'error.log')};`,
    'events { worker_connections 64; }',
    'http {',
    '    types { text/html html; application/javascript js; application/json json; image/png png; }',
    '    default_type application/octet-stream;',
    '    access_log off;',
    `    client_body_temp_path ${temp('body')};`,
    `    proxy_temp_path ${temp('proxy')};`,
    `    fastcgi_temp_path ${temp('fastcgi')};`,
    `    uwsgi_temp_path ${temp('uwsgi')};`,
    `    scgi_temp_path ${temp('scgi')};`,
    `    include ${join(dir, 'site.conf')};`,
    '}',
    '',
  ].join('\n'));
  const nginxArgs = ['-p', `${dir}/`, '-c', join(dir, 'nginx.conf'), '-e', join(dir, 'error.log')];

  const syntax = spawnSync(nginxBin, ['-t', ...nginxArgs], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, `nginx -t 不过：\n${syntax.stderr}`);

  const nginx = spawn(nginxBin, nginxArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
  let nginxStderr = '';
  nginx.stderr.on('data', chunk => { nginxStderr += chunk; });
  t.after(async () => {
    nginx.kill('SIGTERM');
    app.close();
    await rm(dir, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  const send = async (path, { method = 'GET', headers = {}, forged = true, origin = base } = {}) => {
    const h = forged ? { 'X-FBIF-User': 'FORGED', 'X-Forwarded-Prefix': '/layout', ...headers } : headers;
    const res = await fetch(origin + path, { method, headers: h, redirect: 'manual' });
    return { status: res.status, headers: res.headers, body: await res.text() };
  };
  for (let i = 0; ; i += 1) {
    try { await fetch(`${base}/js/a.js`); break; } catch (error) {
      if (i > 50) throw new Error(`nginx 没起来：${nginxStderr}`, { cause: error });
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  const atGo = (r, path, method = 'GET') => {
    assert.equal(r.status, 200, `${path}: ${r.status} ${r.body}`);
    assert.deepEqual(JSON.parse(r.body), { path, method, user: null, prefix: null }, `${path} 要原样到 Go，冒充的头删掉`);
  };
  const moved = (r, path) => {
    assert.equal(r.status, 308, `${path} 要 308，实际 ${r.status}`);
    assert.equal(r.headers.get('location'), NEW_HOME + path, path);
  };

  // 别的程序调的路径：原样到 Go，冒充的 X-FBIF-User、X-Forwarded-Prefix 删掉
  for (const prefix of goProgram.filter(p => p !== '/internal/auth/blocklist-changed')) {
    const path = /[/-]$/.test(prefix) ? `${prefix}x` : prefix;
    atGo(await send(path), path);
  }
  atGo(await send('/api/render/x'), '/api/render/x');
  atGo(await send('/preview/publish/1?t=abc'), '/preview/publish/1?t=abc');
  atGo(await send('/api/publish/site-sync', { method: 'POST' }), '/api/publish/site-sync', 'POST');
  assert.equal((await send('/api/health')).headers.get('x-content-type-options'), 'nosniff', '转给 Go 的回包带 server 一级的安全头');

  // 带了程序钥匙的交给 Go 核钥匙
  atGo(await send('/api/publish/sync-status', { method: 'POST', headers: { 'X-Publish-Sync-Token': 'x' } }), '/api/publish/sync-status', 'POST');
  atGo(await send('/api/publish/jobs', { headers: { 'X-Publish-Admin-Token': 'x' } }), '/api/publish/jobs');
  atGo(await send('/api/oss-upload', { method: 'POST', headers: { Authorization: 'Bearer x' } }), '/api/oss-upload', 'POST');
  atGo(await send('/api/doc-to-docx', { method: 'POST', headers: { 'X-Expensive-API-Token': 'x' } }), '/api/doc-to-docx', 'POST');

  // 停用名单提醒只收 POST
  atGo(await send('/internal/auth/blocklist-changed', { method: 'POST' }), '/internal/auth/blocklist-changed', 'POST');
  assert.equal((await send('/internal/auth/blocklist-changed')).status, 403, 'GET 要被拒');

  // 人用的路径、没带钥匙的接口：308 到新地址，路径和参数照带
  for (const path of ['/', '/app.html', '/index.html', '/admin/rules', '/distribute.html', '/mp/x', '/ft/ft-default',
    '/oauth/authorize?client_id=a', '/api/publish/jobs', '/api/rules/active', '/api/auth/me',
    '/auth/feishu/fbif/qr-callback?code=1&state=2']) {
    moved(await send(path), path);
  }
  for (const path of ['/api/oss-upload', '/api/doc-to-docx', '/api/publish/sync-status', '/internal/auth/accounts-changed']) {
    moved(await send(path, { method: 'POST' }), path);
  }

  // 公开的静态文件照旧发（审核预览页要取），缓存头按文件；没有这个文件的去新地址
  const script = await send('/js/a.js', { forged: false });
  assert.equal(script.status, 200);
  assert.equal(script.body, 'js');
  assert.equal(script.headers.get('cache-control'), 'no-cache');
  assert.equal(script.headers.get('x-content-type-options'), 'nosniff');
  assert.match(script.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
  assert.equal((await send('/js/a.js?v=abc', { forged: false })).headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal((await send('/ui-assets/v.js', { forged: false })).headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal((await send('/img/a.png', { forged: false })).headers.get('cache-control'), 'public, max-age=86400');
  const version = await send('/version.json?deploy=x', { forged: false });
  assert.equal(version.status, 200, '部署验收从老域名取 version.json');
  assert.equal(version.headers.get('cache-control'), 'no-cache');
  moved(await send('/js/missing.js', { forged: false }), '/js/missing.js');

  // 80 端口一律去 https
  const plain = await send('/mp/x', { origin: `http://127.0.0.1:${httpPort}` });
  assert.equal(plain.status, 301);
  assert.equal(plain.headers.get('location'), 'https://fbifmp-layout.foodtalks.cn/mp/x');
});
