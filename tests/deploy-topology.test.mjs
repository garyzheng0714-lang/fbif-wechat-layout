// 部署拓扑（主机、地址、端口、线上路径、配置版本）只写在 deploy/scripts/topology.sh。deploy.yml、事务脚本、
// 投稿通道脚本 source 它；systemd 单元、老域名的 nginx 站点、Go 和渲染服务的默认值不能 source，这里对着查。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readTopology } from '../deploy/scripts/env-manifest.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const read = rel => fs.readFileSync(path.join(REPO, rel), 'utf8');
const T = readTopology();
const directives = (text, key) => [...text.matchAll(new RegExp(`^${key}=(.*)$`, 'gm'))].map(match => match[1]);

test('systemd units run from the topology paths and ports', () => {
  const api = read('deploy/systemd/fbif-api.service');
  assert.deepEqual(directives(api, 'ExecStart'), [`${T.API_DIR}/fbif-api -port ${T.API_PORT} -public ${T.PUBLIC_DIR}`]);
  assert.deepEqual(directives(api, 'WorkingDirectory'), [T.API_DIR]);
  assert.deepEqual(directives(api, 'ReadWritePaths'), [T.API_DIR]);
  // 中台文件由服务器上的 drop-in zz-fbif-hub.conf 加在最后，不在仓库的单元里。
  assert.deepEqual(directives(api, 'EnvironmentFile'), [T.PUBLISH_ENV, `${T.API_DIR}/.env`]);

  for (const [unit, entry] of [['fbif-render', 'server.mjs'], ['fbif-render-layout', 'layout-server.mjs']]) {
    const text = read(`deploy/systemd/${unit}.service`);
    assert.deepEqual(directives(text, 'ExecStart'), [`/usr/bin/node ${T.RENDER_DIR}/${entry}`], unit);
    assert.deepEqual(directives(text, 'WorkingDirectory'), [T.RENDER_DIR], unit);
    assert.equal(directives(text, 'EnvironmentFile')[0], T.RENDER_ENV, unit);
  }
  assert.deepEqual(directives(read('deploy/systemd/fbif-render-layout.service'), 'EnvironmentFile'), [T.RENDER_ENV, T.HUB_RENDER_ENV],
    '中台文件最后读、同名为准');
  for (const unit of ['fbif-api', 'fbif-render', 'fbif-render-layout']) {
    assert.ok(directives(read(`deploy/systemd/${unit}.service`), 'Environment').includes(`FBIF_CONFIG_SCHEMA_VERSION=${T.CONFIG_SCHEMA_VERSION}`), unit);
  }
});

test('the old-domain nginx site serves the topology origin, root and Go port, and moves people to SITE_URL', () => {
  const site = read('deploy/nginx/fbifmp-layout.foodtalks.cn.nginx').split('\n').map(line => line.replace(/(^|\s)#.*$/, '')).join('\n');
  const host = new URL(T.PROGRAM_ORIGIN).host;
  assert.deepEqual([...new Set([...site.matchAll(/server_name (\S+);/g)].map(match => match[1]))], [host]);
  assert.ok([...site.matchAll(/ssl_certificate(?:_key)? (\S+);/g)].every(match => match[1].startsWith(`/etc/letsencrypt/live/${host}/`)));
  const proxies = [...site.matchAll(/proxy_pass (\S+);/g)].map(match => match[1]);
  assert.ok(proxies.length > 0 && proxies.every(target => target === `http://127.0.0.1:${T.API_PORT}`), proxies.join('\n'));
  assert.deepEqual([...new Set([...site.matchAll(/^\s*root (\S+);/gm)].map(match => match[1]))], [T.PUBLIC_DIR]);
  const moves = [...site.matchAll(/return 30[18] (\S+);/g)].map(match => match[1]);
  assert.ok(moves.length > 0 && moves.every(target => target.startsWith(T.SITE_URL) || target.startsWith(T.PROGRAM_ORIGIN)), moves.join('\n'));
});

// 只查生产要用、代码里也写了默认值的那几项；本机开发的默认端口（渲染服务 19091、规则接口 9000）和生产不同，env 里显式写。
test('Go and render-service defaults agree with the topology', () => {
  const runtime = read('api/runtime_config.go');
  assert.match(runtime, new RegExp(`\\bruntimeConfigSchemaVersion\\s*=\\s*"${T.CONFIG_SCHEMA_VERSION}"`));
  for (const name of ['defaultSiteURL', 'defaultPublishPreviewBaseURL']) {
    assert.match(runtime, new RegExp(`^const ${name} = "${T.PROGRAM_ORIGIN.replace(/[./]/g, '\\$&')}"$`, 'm'), name);
  }
  const layoutRender = runtime.slice(runtime.indexOf('func layoutRenderURL()'));
  assert.match(layoutRender.slice(0, layoutRender.indexOf('\n}\n')), new RegExp(`return "http://127\\.0\\.0\\.1:${T.LAYOUT_RENDER_PORT}"`));

  const contrib = read('api/contrib_line.go');
  for (const [listen, status] of [[T.CONTRIB_TEST_PORT, T.CONTRIB_TEST_STATUS_PORT], [T.CONTRIB_PROD_PORT, T.CONTRIB_PROD_STATUS_PORT]]) {
    assert.ok(contrib.includes(`listenAddr: "127.0.0.1:${listen}"`), `投稿线 ${listen}`);
    assert.ok(contrib.includes(`callbackURL: "http://127.0.0.1:${status}/internal/contrib/status"`), `投稿状态 ${status}`);
  }

  for (const file of ['render-service/server.mjs', 'render-service/service-shell.mjs']) {
    assert.match(read(file), new RegExp(`EXPECTED_CONFIG_SCHEMA_VERSION = '${T.CONFIG_SCHEMA_VERSION}';`), file);
  }
  for (const file of ['render-service/render.mjs', 'render-service/layout-server.mjs']) {
    assert.ok(read(file).includes(`ASSET_ORIGIN || '${T.PROGRAM_ORIGIN}'`), file);
  }
  assert.ok(read('render-service/layout-server.mjs').includes(`env.LAYOUT_PORT || ${T.LAYOUT_RENDER_PORT}`));
});

// source 了 topology.sh 的三个脚本不再自己写这些值（注释除外）。nginx 站点文件名里的域名不算地址。
test('scripts that source topology.sh write none of its values themselves', () => {
  const values = Object.entries(T).filter(([name]) => name !== 'CONFIG_SCHEMA_VERSION').map(([name, value]) => {
    const escaped = value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return [name, /^\d+$/.test(value) ? new RegExp(`(?<![\\w.])${escaped}(?![\\w.])`) : new RegExp(`${escaped}(?![\\w.-])`)];
  });
  for (const file of ['deploy/scripts/deploy-transaction.sh', 'deploy/contrib-tunnel-up.sh', '.github/workflows/deploy.yml']) {
    const code = read(file).split('\n').filter(line => !line.trim().startsWith('#'));
    for (const [name, pattern] of values) {
      const hits = code.filter(line => pattern.test(line));
      assert.deepEqual(hits, [], `${file} 自己写了 ${name}（${T[name]}），改用 topology.sh 里的 $${name}`);
    }
  }
});
