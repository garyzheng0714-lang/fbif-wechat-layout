import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { promisify } from 'node:util';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOPOLOGY_PATH, parseManifest, readTopology } from '../deploy/scripts/env-manifest.mjs';
import { LIVE, renderWorkflowEnv, transactionSettings } from './helpers/deploy-transaction-harness.mjs';

const execFileAsync = promisify(execFile);
const root = new URL('../', import.meta.url);
const topology = readTopology();

async function projectFile(path) {
  return readFile(new URL(path, root), 'utf8');
}

// deploy.yml 里「Deploy transactionally」这一步的 run 脚本，去掉 YAML 缩进。
async function deployRunScript() {
  const workflow = await projectFile('.github/workflows/deploy.yml');
  const deployStepAt = workflow.indexOf('      - name: Deploy transactionally');
  const runMarker = '        run: |\n';
  const runAt = workflow.indexOf(runMarker, deployStepAt);
  return workflow.slice(runAt + runMarker.length)
    .split('\n')
    .map(line => line.startsWith('          ') ? line.slice(10) : line)
    .join('\n');
}

// 从 shell 脚本里切出一个顶格定义的函数，拿去单独跑。
function shellFunction(script, name) {
  const start = script.indexOf(`\n${name}() {\n`);
  assert.ok(start >= 0, `缺少函数 ${name}()`);
  const end = script.indexOf('\n}\n', start + 1);
  return script.slice(start + 1, end + 2);
}

// 部署事务怎么装、怎么回滚、何时 reload、失败退出码和最后的文件树，由 tests/deploy-transaction-run.test.mjs 真跑一遍、
// 对着 tests/golden/deploy-transaction/ 查（红线 27）；这里只查它的配置值和 deploy.yml 的约定。
test('deploy transaction shell is syntactically valid; its artifact table covers every live surface and keeps env out of history', async () => {
  const scriptURL = new URL('../deploy/scripts/deploy-transaction.sh', import.meta.url);
  await execFileAsync('bash', ['-n', fileURLToPath(scriptURL)]);
  const script = await readFile(scriptURL, 'utf8');
  const { vars, artifacts } = transactionSettings();

  // 试跑台记的线上产物（除了早已不用的 /var/www/public 软链接，留着是为了看它不被碰）就是表里的全部。
  assert.deepEqual(artifacts.map(row => [row.name, row.target]), LIVE.filter(([name]) => name !== 'public_link'),
    '每样线上产物都要进表：activate 装、rollback 恢复、preflight 查候选、finalize 进历史');
  const units = readdirSync(new URL('../deploy/systemd/', import.meta.url)).filter(file => file.endsWith('.service')).sort();
  assert.deepEqual(artifacts.filter(row => row.kind === 'unit').map(row => row.staged).sort(), units.map(file => `systemd/${file}`),
    '仓库里每个 systemd 单元都随 release 装上、回滚、进历史');
  for (const row of artifacts.filter(row => row.kind === 'unit')) {
    assert.equal(row.target, `/etc/systemd/system/${row.staged.slice('systemd/'.length)}`);
    assert.equal(row.history, row.staged, '历史快照必须保留 systemd 单元');
  }
  assert.deepEqual(artifacts.filter(row => row.history === '-').map(row => row.name), ['nginx_link', 'render_env', 'env'],
    '历史快照不得保留明文密钥：只有两份 env（和软链接）不进历史');
  assert.ok(artifacts.filter(row => row.target.endsWith('.env')).every(row => row.mode === '0600'));

  assert.equal(vars.API_HEALTH_URL, `http://127.0.0.1:${topology.API_PORT}/api/health`);
  assert.equal(vars.RENDER_HEALTH_URL, `http://127.0.0.1:${topology.RENDER_PORT}/healthz`);
  assert.equal(vars.LAYOUT_RENDER_HEALTH_URL, `http://127.0.0.1:${topology.LAYOUT_RENDER_PORT}/healthz`);
  assert.equal(vars.PUBLISH_ENV_TARGET, topology.PUBLISH_ENV);
  assert.equal(vars.HISTORY_ROOT, topology.HISTORY_DIR);
  assert.equal(vars.HISTORY_RETENTION, '5');

  // 老域名的站点在上海服务器的 nginx（2026-11-30 起），不再有 Caddy。
  assert.doesNotMatch(script, /caddy/i, '部署不得再碰 Caddy');
  // 外检看门狗已迁往监控端（CLAUDE.md 规则 30）。部署链路这一步的职责从「安装并
  // 验收探针」变成「把残留摘干净」，测试跟着守新契约：必须摘、必须断言摘掉了、
  // 且回滚不得把它装回来——否则下次部署又会长出一个探上游死活的探针。摘掉、回滚不装回由试跑台
  // deploy-ok、monitoring-cleanup-then-rollback 两个场景验。
  assert.match(script, /cleanup_legacy_watchdog\(\)/);
  assert.doesNotMatch(script, /prepare_monitoring\(\)/,
    '不得恢复安装探针的旧流程');
  assert.doesNotMatch(script, /start_monitoring\(\)/,
    '不得恢复 enable timer 的旧流程');
  assert.doesNotMatch(script, /systemctl enable --now fbif-monitor-watchdog/,
    '部署不得重新启用已迁出的看门狗');
  assert.match(script, /legacy watchdog timer is still enabled after cleanup/,
    '摘不干净必须让部署失败，不能静默放过');
  assert.ok(artifacts.every(row => !/watchdog|monitor/.test(row.name + row.target)),
    '回滚不得恢复已迁出的看门狗');
  assert.match(script, /! -name '\.pending-\*'/,
    '保留策略不得把未完成的快照当成可恢复 release');
  const finalizeFunction = shellFunction(script, 'finalize_release');
  assert.ok(
    finalizeFunction.indexOf('mv -- "$history_pending" "$history_target"') <
      finalizeFunction.indexOf('rm -rf -- "$BACKUP_ROOT" "$RELEASE_DIR"'),
    '完整历史快照落盘前不得删除事务备份',
  );
  assert.match(script, /调用方必须先完成候选 release 验收/,
    '解除暂停必须明确位于不可逆副作用边界之后');

  // release 里的候选都由 deploy.yml 传上去：建好的子目录、两份 env。
  const runScript = await deployRunScript();
  const setupDirs = [...runScript.match(/^remote_setup_command='.*'$/m)[0].matchAll(/"\$1\/(\w+)"/g)].map(match => match[1]);
  for (const row of artifacts.filter(row => row.kind !== 'link')) {
    const top = row.staged.split('/')[0];
    if (row.staged.includes('/') || row.kind === 'dir') assert.ok(setupDirs.includes(top), `deploy.yml 没建 release 里的 ${top}/`);
    else assert.ok(runScript.includes(`"$RELEASE_DIR/${row.staged}"`), `deploy.yml 没写 release 里的 ${row.staged}`);
  }
});

test('workflow preflights before staging, never rsyncs directly into live, and keeps external checks inside rollback window', async () => {
  const workflow = await projectFile('.github/workflows/deploy.yml');
  const runScript = await deployRunScript();
  await execFileAsync('bash', ['-n', '-c', runScript]);
  const requiredAt = workflow.indexOf('for required in ');
  const pathGuard = runScript.match(/^if \[ "\$DEPLOY_PATH" != "\$PUBLIC_DIR" \]; then\n[^]*?\nfi$/m);
  const pathGuardAt = workflow.indexOf('if [ "$DEPLOY_PATH" != "$PUBLIC_DIR" ]');
  const sshTimeoutAt = workflow.indexOf('ConnectTimeout 15');
  const firstSSHAt = workflow.indexOf('ssh -i ~/.ssh/deploy_key');
  const firstRsyncAt = workflow.indexOf('rsync -avz');
  const activateAt = workflow.indexOf('remote_transaction activate');
  const finalizeAt = workflow.indexOf('remote_transaction finalize');
  const versionCheckAt = workflow.indexOf("'.commit == $sha and .build == $sha'");
  const readinessAt = workflow.indexOf('readiness_json=$(remote_transaction readiness)');
  const imageUploadAt = workflow.indexOf('image_upload_json=$(remote_transaction upload-probe)');
  const acceptAt = workflow.indexOf('release_accepted=1');
  const unpauseAt = workflow.indexOf('remote_transaction unpause');
  const prepareMonitoringAt = workflow.indexOf('remote_transaction prepare-monitoring');

  assert.ok(requiredAt >= 0 && requiredAt < firstRsyncAt, 'secret preflight 必须早于任何 rsync');
  assert.ok(sshTimeoutAt >= 0 && sshTimeoutAt < firstSSHAt,
    'SSH 连接与保活超时必须在第一次远端调用前生效');
  // 误配的部署路径必须在任何远程写入前失败。
  assert.ok(pathGuard && pathGuardAt < firstSSHAt, '缺 DEPLOY_PATH 守卫');
  const guard = DEPLOY_PATH => execFileAsync('bash', ['-c', `set -eu; . '${TOPOLOGY_PATH}'\n${pathGuard[0]}`],
    { env: { ...process.env, DEPLOY_PATH } });
  await assert.rejects(guard(`${topology.PUBLIC_DIR}-old`), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stderr, `DEPLOY_PATH must be exactly ${topology.PUBLIC_DIR}\n`);
    return true;
  });
  await guard(topology.PUBLIC_DIR);
  assert.match(workflow, /ConnectionAttempts 3/);
  assert.match(workflow, /ServerAliveInterval 15/);
  assert.match(workflow, /ServerAliveCountMax 3/);
  assert.match(workflow, /StrictHostKeyChecking yes/);
  assert.match(workflow, /KNOWN_HOSTS: \$\{\{ secrets\.SERVER_KNOWN_HOSTS \}\}/,
    '部署必须使用预先核验的 SSH 主机公钥 Secret');
  assert.match(workflow, /ssh-keygen -F "\$HOST" -f ~\/\.ssh\/known_hosts/,
    '预置 known_hosts 必须覆盖目标 HOST');
  assert.doesNotMatch(workflow, /remote_transaction start-monitoring/,
    '看门狗已迁出监控端，不得恢复启动探针的部署步骤');
  assert.doesNotMatch(workflow, /ssh-keyscan/,
    '运行时 ssh-keyscan 是 TOFU，不能作为生产主机身份依据');
  assert.doesNotMatch(workflow, /\$\{USER\}@\$\{HOST\}:\$\{DEPLOY_PATH\}\//,
    '静态文件不得直接覆盖 live DEPLOY_PATH');
  assert.match(workflow, /--copy-dest="\$\{DEPLOY_PATH\}\/"/,
    '静态文件以线上目录为底只传差异：网慢时 17MB 字体从头传会超 20 分钟（2026-11-12）');
  assert.ok([...runScript.matchAll(/"\$\{USER\}@\$\{HOST\}:([^"]+)"/g)].every(match => match[1].startsWith('${RELEASE_DIR}/')),
    'rsync 只传进隔离的 release 目录，不直接覆盖任何 live 目录');
  assert.match(workflow, /npm ci --omit=dev --no-audit --no-fund/,
    'render 依赖必须从 lockfile 可复现安装');
  assert.doesNotMatch(workflow, /playwright install/);
  assert.doesNotMatch(workflow, /E2E_CROSS_BROWSER/);
  assert.doesNotMatch(workflow, /npm run test:e2e/);
  assert.doesNotMatch(workflow, /firefox|webkit/);
  assert.doesNotMatch(workflow, /npm run lint:js/);
  assert.doesNotMatch(workflow, /npm run test:coverage/);
  assert.doesNotMatch(workflow, /go test/);
  assert.match(workflow, /timeout-minutes: 20/,
    '部署必须有硬超时，不能让装浏览器或卡住的考试占住生产队列');
  assert.match(workflow, /uses: actions\/checkout@v6/,
    '官方 checkout Node 24 运行时版本必须固定，避免旧 action 弃用告警');
  assert.match(workflow, /uses: actions\/setup-go@v6/);
  assert.match(workflow, /cache-dependency-path: api\/go\.sum/,
    'Go 模块位于 api/，缓存不得再去仓库根目录找 go.sum');
  const goModule = await projectFile('api/go.mod');
  const version = goModule.match(/^go (\d+)\.(\d+)\.(\d+)$/m);
  assert.ok(version, 'Go 版本必须明确到补丁号');
  const [major, minor, patch] = version.slice(1).map(Number);
  assert.ok(major > 1 || (major === 1 && (minor > 26 || (minor === 26 && patch >= 12))),
    'Go 不能退回未修复 GO-2026-7052 的版本');
  const checks = await projectFile('.github/workflows/p0-monitoring-contract.yml');
  for (const [source, name] of [
    [workflow, 'deploy'],
    [checks, 'go-static'],
    [checks, 'go-test'],
    [checks, 'build-api'],
    [checks, 'backend-and-watchdog'],
  ]) {
    const job = source.split(/(?=^  [\w-]+:\s*$)/m).find(block => block.startsWith('  ' + name + ':'));
    assert.ok(job, '找不到任务 ' + name);
    assert.match(job, /^\s*(?:-\s+)?uses:\s*actions\/setup-go@v\d+/m, name + ' 必须安装 Go');
    assert.match(job, /^\s*go-version-file:\s*api\/go\.mod\s*$/m, name + ' 必须共用 API 的 Go 版本');
    assert.doesNotMatch(job, /^\s*go-version:/m, name + ' 单独指定 Go 版本会覆盖 go.mod');
  }
  assert.match(workflow, /permissions:\s*\n\s*contents: read/,
    'deploy workflow 必须使用最小 GitHub token 权限');
  assert.match(workflow, /remote_transaction rollback/);
  assert.match(workflow, /concurrency:\s*\n\s*group: fbifmp-layout-production\s*\n\s*cancel-in-progress: false/,
    '生产部署必须串行排队，不能让两个 run 同时 swap/rollback');
  assert.match(workflow, /trap 'on_deploy_error 143' TERM/,
    '公网验收窗口收到取消信号时也必须请求远端回滚');
  assert.ok(activateAt >= 0 && versionCheckAt > activateAt && finalizeAt > versionCheckAt,
    '公网版本验收必须发生在 activate 后、删除 rollback 备份前');
  assert.ok(imageUploadAt > versionCheckAt && readinessAt > imageUploadAt,
    '图片转存整链路必须在 activate 后、readiness 前的可回滚窗口验收');
  assert.ok(
    readinessAt > versionCheckAt &&
    prepareMonitoringAt > readinessAt &&
    acceptAt > prepareMonitoringAt &&
    unpauseAt > acceptAt &&
    finalizeAt > unpauseAt,
    // 看门狗迁出后 start-monitoring 一步已删（CLAUDE.md 规则 30），但暂停态验收的
    // 顺序不变：readiness 与遗留探针清理都在写暂停窗口内做完、接受候选、再解暂停。
    'readiness 和遗留探针清理必须在暂停态完成；接受候选并解暂停后才 finalize',
  );
  const apiEnv = renderWorkflowEnv('ENV_CONTENT').split('\n');
  assert.ok(apiEnv.includes('DEPLOYMENT_WRITES_PAUSED=1'), '候选 API 必须以全局写暂停启动');
  assert.ok(apiEnv.includes('ENV=production'), '候选 API 必须显式启用生产启动策略');
  assert.match(workflow, /'\{"urls":\["not-a-url"\]\}'/,
    '公网不登录的那次只发非法 URL');
  assert.match(workflow, /jq -e '\.results\["deploy-probe\.png"\] \/\/ "" \| startswith\("https:\/\/"\)'/,
    '整链路探针要回图床地址：只看 results 是对象，上传服务连不上 OSS 也会过（2026-12-01 搬图卡一上午）');
  assert.match(workflow, /\[ "\$upload_status" = "401" \]/,
    '图片转存公网不登录、只带同源头必须 401（2026-11-09 安全审计）');
  assert.doesNotMatch(workflow, /caddy/i, '部署不得再碰 Caddy');
  assert.match(workflow, /deploy\/nginx\/fbifmp-layout\.foodtalks\.cn\.nginx \\\n\s+"\$\{USER\}@\$\{HOST\}:\$\{RELEASE_DIR\}\/nginx\/"/,
    '老域名的 nginx 站点文件随 release 上传，由事务脚本装');
  // 验收窗口里不符就要回滚：exit 不触发 ERR trap，会跳过回滚、把写暂停的候选留在线上。
  const acceptanceWindow = runScript.slice(runScript.indexOf('remote_transaction activate'), runScript.indexOf('release_accepted=1'))
    .split('\n').filter(line => !line.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(acceptanceWindow, /\bexit\b/, '验收不符要用 false 收尾，让 ERR trap 回滚');
  assert.match(workflow, /image_upload_json=\$\(remote_transaction upload-probe\)/,
    '「Go → 本机上传服务」整链路改在服务器本机带服务钥匙验');
  assert.match(workflow, /deploy\/systemd\//,
    'API/render systemd 单元必须与 release 一起上传');
  assert.match(workflow, /deploy\/config\/env-schema\.json/,
    '环境变量 schema 必须与 release 一起上传');
  assert.match(workflow, /deploy\/scripts\/topology\.sh/,
    '事务脚本 source 的拓扑文件必须与 release 一起上传');
  assert.doesNotMatch(workflow, /judge_configured|enrich_mode == "dual"/,
    '2026-10-07 起 AI 预填只走 MiMo，部署验收不得再要求双模型判决');
  assert.match(workflow, /Release already accepted; refusing automatic rollback/,
    'worker 恢复后不得再自动回滚旧二进制');
  for (const contract of [
    '"${PROGRAM_ORIGIN}/api/health"',
    '"${PROGRAM_ORIGIN}/version.json?deploy=${GITHUB_SHA}"',
    '"${PROGRAM_ORIGIN}/api/feishu/card-callback"',
    '"${PROGRAM_ORIGIN}/api/layout/v1/openapi.json"',
    // 老域名上人用的页面 308 到人用的界面
    '"${PROGRAM_ORIGIN}/app.html"',
    '"308 ${SITE_URL}/app.html"',
    // 人用的界面由入口拦截：没登录打开去登录，接口 401，冒充的 X-FBIF-User 不算
    "--header 'Sec-Fetch-Mode: navigate' --header 'Accept: text/html' \"${SITE_URL}/\")",
    '"302 ${SITE_URL}/auth/login?next="',
    '"${SITE_URL}/api/rules/admin/presets"',
    '"${SITE_URL}/api/publish/jobs"',
    '"${SITE_URL}/api/oss-upload"',
    '"${SITE_URL}/api/auth/me"',
    '[ "$forged_status" = "401" ]',
    'readiness_json=$(remote_transaction readiness)',
    'unpaused_readiness=$(remote_transaction readiness)',
  ]) {
    assert.ok(workflow.includes(contract), `缺少部署验收：${contract}`);
  }
});

// readiness 两次验收的 jq 拿去真跑：Go 已经把各项配置齐不齐并进 .ready（api/publish_readiness.go），
// jq 只加查 .ready 管不到的几项，少了哪项都得让部署失败。
test('deploy readiness checks add only what Go leaves out of .ready, and each one fails the deploy', async () => {
  const runScript = await deployRunScript();
  const paused = runScript.match(/"\$readiness_json" \| jq -e --arg version "\$CONFIG_SCHEMA_VERSION" '([^']+)'/)?.[1];
  const unpaused = runScript.match(/"\$unpaused_readiness" \| jq -e '([^']+)'/)?.[1];
  assert.ok(paused && unpaused, '找不到两次 readiness 的 jq');
  const jq = async (filter, json, args = []) => {
    const child = execFileAsync('jq', ['-e', ...args, filter]);
    child.child.stdin.end(JSON.stringify(json));
    return child.then(() => true, () => false);
  };
  const version = ['--arg', 'version', topology.CONFIG_SCHEMA_VERSION];
  const good = { ready: true, config_schema: { expected: topology.CONFIG_SCHEMA_VERSION }, workers_paused: true, feishu: { callback_mode: 'websocket' } };
  assert.equal(await jq(paused, good, version), true);
  for (const [field, bad] of [
    ['ready', { ...good, ready: false }],
    ['config_schema.expected：Go 认的配置版本不是这次部署的', { ...good, config_schema: { expected: String(Number(topology.CONFIG_SCHEMA_VERSION) + 1) } }],
    ['workers_paused：候选必须还在写暂停', { ...good, workers_paused: false }],
    ['feishu.callback_mode：飞书回调必须走长连接', { ...good, feishu: { callback_mode: 'webhook' } }],
  ]) {
    assert.equal(await jq(paused, bad, version), false, `暂停态 readiness 少了 ${field} 也过了`);
  }
  assert.equal(await jq(unpaused, { ready: true, workers_paused: false }), true);
  assert.equal(await jq(unpaused, { ready: false, workers_paused: false }), false);
  assert.equal(await jq(unpaused, { ready: true, workers_paused: true }), false, '解暂停后 worker 必须真的恢复');

  // 旧 jq 逐项查的这些，现在都由 Go 并进 .ready，jq 不再重复写。
  const readiness = await projectFile('api/publish_readiness.go');
  const ready = readiness.match(/\n\tout\.Ready = ([^]*?)\n\treturn out\n/)?.[1].replace(/\s+/g, ' ');
  assert.ok(ready, '找不到 out.Ready = …');
  const terms = ready.split(' && ').map(term => term.trim());
  for (const term of [
    'out.ConfigSchema.Matches', 'out.ServiceAuth.Configured', 'out.ImageUpload.Configured', '!out.HTTPReviewEnabled',
    'out.GeneratedFiles.ready()', 'out.StoreValid', 'out.FoodTalks.Configured', 'out.FoodTalks.Categories', 'out.Render.Configured',
    'out.Feishu.ReviewerAllowlistConfigured', 'out.Feishu.NotifyConfigured', 'out.Feishu.MonitorNotifyConfigured',
    'out.Feishu.CallbackModeExplicit', 'out.Feishu.CallbackConfigured', '(out.EnrichMode == "mimo" || out.EnrichMode == "hub")',
  ]) {
    assert.ok(terms.includes(term), `.ready 不再包含 ${term}：deploy.yml 的 jq 得把它加回来`);
  }
  const foodtalks = readiness.match(/\n\tout\.FoodTalks\.Configured = ([^]*?)\n\t[a-z_]/)?.[1].replace(/\s+/g, ' ');
  for (const term of ['out.FoodTalks.FrontExplicit', 'out.FoodTalks.AdminExplicit', 'out.FoodTalks.Categories', 'out.FoodTalks.TargetMatchesExpected']) {
    assert.ok(foodtalks?.split(' && ').includes(term), `FoodTalks.Configured 不再包含 ${term}`);
  }
  assert.match(readiness, /out\.FoodTalks\.Categories = out\.FoodTalks\.CategoriesExplicit && categoryErr == nil/);
  const generated = (await projectFile('api/generated_artifacts.go')).match(/func \(s generatedArtifactsStatus\) ready\(\) bool \{\n\treturn ([^}]*)\n\}/)?.[1];
  for (const field of ['RegistryPresent', 'RegistryHashMatches', 'BlockRegistryPresent', 'BlockRegistryHashMatches']) {
    assert.ok(generated?.replace(/\s+/g, ' ').split(' && ').includes(`s.${field}`), `GeneratedFiles.ready() 不再包含 ${field}`);
  }
});

// FBIF 中台统一管共用密钥（2026-10-26）：deploy/config/env-manifest.txt 里 source 是 hub 的变量由中台本机代理写进
// /etc/fbif-hub/env/layout.env、render.env，systemd drop-in 让服务最后读、同名为准。CI 再从
// GitHub Secrets 写一份，中台换值后 GitHub 那份就过期了，所以 CI 既不持有也不写它们。
const HUB_VARIABLES = [...new Set(parseManifest().filter(row => row.source === 'hub').map(row => row.name))];

test('deploy workflow neither holds nor writes hub-managed variables; readiness goes through the server', async () => {
  const workflow = await projectFile('.github/workflows/deploy.yml');
  const runScript = await deployRunScript();
  const written = [renderWorkflowEnv('ENV_CONTENT'), renderWorkflowEnv('RENDER_ENV_CONTENT')]
    .flatMap(text => text.trimEnd().split('\n')).map(line => line.slice(0, line.indexOf('=')));
  assert.ok(HUB_VARIABLES.includes('PUBLISH_ADMIN_SERVICE_TOKEN') && HUB_VARIABLES.includes('RENDER_TOKEN'));
  for (const name of HUB_VARIABLES) {
    assert.doesNotMatch(workflow, new RegExp(`secrets\\.${name}\\b`), `${name} 由中台下发，CI 不得再从 GitHub Secrets 取`);
    assert.ok(!written.includes(name), `${name} 不得再写进 api.env / render.env`);
  }
  const required = runScript.match(/^for required in (.+); do$/m);
  assert.ok(required, '必须保留 secret preflight');
  for (const name of HUB_VARIABLES) {
    assert.ok(!required[1].split(' ').includes(name), `${name} 不得再是必需的 GitHub Secret`);
  }
  for (const name of ['RULE_SUPER_ADMIN_OPEN_IDS', 'AUTH_SESSION_SECRET', 'FEISHU_LOGIN_APP_ID']) {
    assert.ok(required[1].split(' ').includes(name), `${name} 不归中台，仍由 CI 必需`);
  }
  // 2026-11-10 换统一登录：本项目不再收密码，密码账号名单不再下发。
  assert.doesNotMatch(workflow, /AUTH_PASSWORD_USERS_B64/);
  // 登录由入口统一拦截（2026-11-20），部署不再写登录变量；智能体停用名单问中台的地址、飞书授权的回调地址照写
  // （写什么值由 tests/deploy-config.test.mjs 对着 env-manifest.txt 查）。
  assert.doesNotMatch(workflow, /SSO_(?:REDIRECT_URL|OUTBOX_FILE|ISSUER|CLIENT_ID|CENTER_)/);
  assert.ok(written.includes('SSO_HUB_URL') && written.includes('FEISHU_LOGIN_REDIRECT_URI'));
  assert.ok(renderWorkflowEnv('ENV_CONTENT').split('\n').includes(`SITE_URL=${topology.SITE_URL}`), 'SITE_URL 填的是人用界面的地址');
  assert.doesNotMatch(workflow, /X-Publish-Admin-Token/,
    '管理员服务令牌只在服务器的中台文件里，CI 不得再从公网带令牌调 readiness');
  assert.doesNotMatch(workflow, /\$\{SITE_ORIGIN\}\/api\/publish\/readiness/);
  assert.equal(runScript.match(/\$\(remote_transaction readiness\)/g)?.length, 2,
    '暂停态和解暂停后的两次 readiness 都经事务脚本在服务器本机取');
});

test('a failure inside $(...) during verification rolls back exactly once', async () => {
  // set -E 让 ERR trap 也在命令替换的子 shell 里触发；子 shell 若也回滚并删 staging，主 shell 再回滚
  // 就找不到事务脚本、误报 ROLLBACK FAILED。readiness 改成 $(remote_transaction readiness) 后这条路必走。
  const runScript = await deployRunScript();
  const directory = await mkdtemp(join(tmpdir(), 'fbif-deploy-trap-'));
  const callLog = join(directory, 'calls.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$CALL_LOG"; [ "$1" != readiness ]; }',
    'cleanup_staging() { echo cleanup_staging >> "$CALL_LOG"; }',
    'DEPLOY_ID=test-deploy',
    'RELEASE_DIR=/var/www/.fbif-layout-releases/test-deploy',
    'transaction_started=1',
    'release_accepted=0',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    'readiness_json=$(remote_transaction readiness)',
    'echo "unreachable $readiness_json"',
  ].join('\n');
  try {
    await assert.rejects(execFileAsync('bash', ['-c', harness], { env: { ...process.env, CALL_LOG: callLog } }));
    const calls = (await readFile(callLog, 'utf8')).trim().split('\n');
    assert.deepEqual(calls, ['remote_transaction readiness', 'remote_transaction rollback', 'cleanup_staging']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('P0 quality gate runs before every deploy, on Chrome only with a cached browser', async () => {
  const workflow = await projectFile('.github/workflows/p0-monitoring-contract.yml');
  const deploy = await projectFile('.github/workflows/deploy.yml');
  // 只有 main 一个分支（2026-10-08 用户裁定）：推 main 由 deploy 调用本工作流考试，通过才上线。
  assert.match(workflow, /workflow_call:/);
  assert.match(deploy, /uses: \.\/\.github\/workflows\/p0-monitoring-contract\.yml/,
    '推 main 必须先跑完整 P0 考试');
  assert.match(deploy, /needs: \[p0\]/, '考试不过不得进入部署');
  assert.doesNotMatch(workflow, /push:\s*\n\s*branches:\s*\n\s*-\s*main/,
    '考试由 deploy 调用，不另挂 push 触发，避免同一提交考两遍');
  assert.match(workflow, /backend-and-watchdog:/,
    '分支保护依赖这个 job 名，不得改名');
  assert.match(workflow, /browser-contracts:/,
    '分支保护依赖这个 job 名，不得改名');
  assert.match(workflow, /gofmt -l/);
  assert.match(workflow, /go vet \.\/\.\.\./);
  // staticcheck 用官方预编译包并校验 sha256，不在现场编译。
  assert.match(workflow, /go-tools\/releases\/download\/2026\.1\/staticcheck_linux_amd64\.tar\.gz/);
  assert.match(workflow, /sha256sum -c/);
  assert.match(workflow, /staticcheck \.\/\.\.\./);
  assert.match(workflow, /govulncheck@v1\.6\.0/);
  assert.match(workflow, /--min-coverage 73/);
  // 分片跑 race 测试并核对全量测试并集与原子覆盖率合并，同一套测试不重复跑且零漏测。
  assert.match(workflow, /node tools\/go-test-shard\.mjs run/);
  assert.match(workflow, /node tools\/go-test-shard\.mjs merge/);
  const shardScript = await projectFile('tools/go-test-shard.mjs');
  assert.match(shardScript, /'-race'/);
  assert.match(shardScript, /-coverprofile=/);
  assert.match(workflow, /shellcheck deploy\/scripts\/\*\.sh/);
  assert.match(workflow, /npm run lint:js/);
  assert.match(workflow, /npm run test:coverage/);
  assert.match(workflow, /npm run audit:deps/);
  assert.match(workflow, /playwright install chromium/);
  assert.match(workflow, /playwright install-deps chromium/);
  assert.doesNotMatch(workflow, /playwright install --with-deps chromium firefox webkit/);
  assert.doesNotMatch(workflow, /E2E_CROSS_BROWSER/);
  assert.match(workflow, /~\/\.cache\/ms-playwright/,
    'Chrome 必须按版本缓存，不能每次重下');
  assert.match(workflow, /npm run test:e2e:ci/);
  assert.match(workflow, /uses: actions\/upload-artifact@v\d+/);
  assert.match(workflow, /test-results\/e2e/);
  assert.doesNotMatch(workflow, /\bbash -c\b/, '并发子命令必须带 -euo pipefail，禁止裸 bash -c 吞掉前面命令的失败');
  assert.match(workflow, /bash -euo pipefail -c/);
  assert.match(workflow, /python3 -m py_compile deploy\/scripts\/\*\.py/);
  const frontendJob = workflow.split(/(?=^  [\w-]+:\s*$)/m).find(block => block.startsWith('  frontend-contracts:'));
  assert.ok(frontendJob, '找不到 frontend-contracts 任务');
  assert.match(frontendJob, /^\s+runs-on:\s*ubuntu-24\.04\b/m, 'frontend-contracts 必须跑在自带 GNU coreutils 的 ubuntu-24.04，确保 12 项部署试跑不跳过');
  assert.match(shardScript, /'list', '-race', '\.\/\.\.\.'/);
  for (const gate of ['backend-and-watchdog', 'browser-contracts']) {
    const job = workflow.split(/(?=^  [\w-]+:\s*$)/m).find(block => block.startsWith('  ' + gate + ':'));
    assert.ok(job, '找不到必需检查聚合任务 ' + gate);
    assert.match(job, /^\s+if:\s*always\(\)/m, gate + ' 必须声明 if: always()，避免上游失败后被跳过放行');
  }
});

test('P0 concurrent shell runner fails closed when an earlier command inside a compound check fails', async () => {
  const harness = [
    'set -uo pipefail',
    'log_dir=$(mktemp -d)',
    'trap "rm -rf \"$log_dir\"" EXIT',
    'pids=() titles=()',
    'start() { titles+=("$1"); shift; "$@" > "$log_dir/${#pids[@]}" 2>&1 & pids+=($!); }',
    'start "compound-fail" bash -euo pipefail -c "false; true"',
    'start "ok" bash -euo pipefail -c "true"',
    'failed=0',
    'for i in "${!pids[@]}"; do status=0; wait "${pids[$i]}" || status=$?; if [ "$status" -ne 0 ]; then failed=1; fi; done',
    'exit "$failed"',
  ].join('\n');
  await assert.rejects(execFileAsync('bash', ['-c', harness]));
});

test('render service has its own lockfile for staging npm ci', async () => {
  const lock = JSON.parse(await projectFile('render-service/package-lock.json'));
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.packages[''].dependencies.linkedom, '^0.18.12');
  assert.ok(lock.packages['node_modules/linkedom']?.version);
});

// 审核群只发卡片（2026-08-09 用户裁定，取代 2026-08-06 的早间播报）：
// 「这种播报不要发群里面，群里面只发卡片消息。因为大部分的运营他们不需要知道
// 这些东西，会给他们带来误解。」部署必须把残留的播报单元幂等摘除，且回滚不恢复
// （摘掉、回滚不装回由试跑台 deploy-ok、monitoring-cleanup-then-rollback 两个场景验）。
test('deploy removes the review-chat broadcast timer and never restores it', async () => {
  const script = await projectFile('deploy/scripts/deploy-transaction.sh');
  assert.match(script, /cleanup_group_broadcast\(\)/);
  assert.match(script, /cleanup_group_broadcast\n/, 'prepare-monitoring 必须真的调用它');
  assert.match(script, /systemctl disable fbif-monitoring-report\.timer/);
  assert.match(script, /group broadcast timer is still enabled after cleanup/,
    '摘不干净必须让部署失败——残留单元会让播报第二天照发');

  assert.doesNotMatch(script, /systemctl enable --now fbif-monitoring-report\.timer/,
    '不得再安装启用播报 timer');
  assert.ok(transactionSettings().artifacts.every(row => !/monitoring.report|report/.test(row.name + row.target)),
    '不得再把播报单元装进生产，回滚也不该让播报重新长回群里');

  await assert.rejects(projectFile('deploy/systemd/fbif-monitoring-report.timer'),
    '播报 unit 文件必须已从仓库删除');
});

// 事务脚本要 root 才跑，这里把中台相关的函数切出来单独跑；stat、systemctl、curl 用假的，
// 只验逻辑：中台文件的检查、readiness 只吐响应 JSON、令牌不进命令行和输出。
async function hubHarness() {
  const script = await projectFile('deploy/scripts/deploy-transaction.sh');
  const { vars } = transactionSettings();
  const directory = await mkdtemp(join(tmpdir(), 'fbif-hub-env-'));
  const bin = join(directory, 'bin');
  await mkdir(bin);
  const stubs = {
    stat: 'printf "%s\\n" "$FAKE_STAT"',
    systemctl: 'printf "%s\\n" "$FAKE_ENV_FILES"',
    curl: [
      'for arg in "$@"; do printf "%s\\n" "$arg"; done > "$CURL_ARGV_LOG"',
      'cat > "$CURL_STDIN_LOG"',
      'printf "%s" "$FAKE_READINESS"',
    ].join('\n'),
  };
  for (const [name, body] of Object.entries(stubs)) {
    await writeFile(join(bin, name), `#!/bin/sh\n${body}\n`, 'utf8');
    await chmod(join(bin, name), 0o755);
  }
  const layoutEnv = join(directory, 'layout.env');
  const run = (body, env = {}) => execFileAsync('bash', ['-c', [
    'set -Eeuo pipefail',
    `. '${TOPOLOGY_PATH}'`,
    shellFunction(script, 'die'),
    shellFunction(script, 'hub_env_value'),
    shellFunction(script, 'require_hub_env'),
    shellFunction(script, 'publish_readiness'),
    shellFunction(script, 'upload_probe'),
    `HUB_LAYOUT_ENV='${layoutEnv}'`,
    `API_READINESS_URL='${vars.API_READINESS_URL}'`,
    `API_UPLOAD_URL='${vars.API_UPLOAD_URL}'`,
    body,
  ].join('\n')], {
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      FAKE_STAT: '0 600',
      FAKE_ENV_FILES: `${topology.PUBLISH_ENV} (ignore_errors=no)\n${topology.API_DIR}/.env (ignore_errors=no)\n${layoutEnv} (ignore_errors=no)`,
      CURL_ARGV_LOG: join(directory, 'curl-argv.log'),
      CURL_STDIN_LOG: join(directory, 'curl-stdin.log'),
      ...env,
    },
  });
  return { script, directory, layoutEnv, readinessURL: vars.API_READINESS_URL, uploadURL: vars.API_UPLOAD_URL, run };
}

// 中台文件缺、权限不对、两份 RENDER_TOKEN 不一致时 preflight 先给中文报错、不跑 env 校验，由试跑台 preflight-guards 验；
// validate-env.py 怎么叠中台文件由 tests/deploy-config.test.mjs 照脚本里的调用跑。
test('hub env files live where the services read them, and tokens are only read from them', async () => {
  const script = await projectFile('deploy/scripts/deploy-transaction.sh');
  const { vars } = transactionSettings();
  assert.equal(vars.HUB_LAYOUT_ENV, topology.HUB_LAYOUT_ENV);
  assert.equal(vars.HUB_RENDER_ENV, topology.HUB_RENDER_ENV);
  assert.match(topology.HUB_LAYOUT_ENV, /^\/etc\/fbif-hub\/env\/layout\.env$/);
  assert.match(topology.HUB_RENDER_ENV, /^\/etc\/fbif-hub\/env\/render\.env$/);
  const tokenReads = [...script.matchAll(/hub_env_value "\$(\w+)"/g)].map(match => match[1]);
  assert.ok(tokenReads.length >= 3 && tokenReads.every(name => name === 'HUB_LAYOUT_ENV' || name === 'HUB_RENDER_ENV'),
    '令牌只从中台文件读，不从 .env / render-service.env 读');
  assert.doesNotMatch(script, /(?:grep|sed|cut|awk)[^\n]*_(?:TOKEN|SECRET|KEY)\b/,
    '事务脚本不得用文本工具从 env 文件里抠密钥值');
});

test('require_hub_env fails in Chinese when the hub file is missing, not root 0600, or not read last', async () => {
  const { directory, layoutEnv, run } = await hubHarness();
  const check = `require_hub_env fbif-api "$HUB_LAYOUT_ENV"`;
  try {
    await assert.rejects(run(check), error => {
      assert.match(error.stderr, /缺中台文件 .*layout\.env：它由 FBIF 中台的本机代理（hub-agent）写/);
      return true;
    });

    await writeFile(layoutEnv, 'PUBLISH_ADMIN_SERVICE_TOKEN=x\n', 'utf8');
    for (const fakeStat of ['1000 600', '0 644', '0 640']) {
      await assert.rejects(run(check, { FAKE_STAT: fakeStat }), error => {
        assert.match(error.stderr, /必须归 root、权限 600/);
        assert.match(error.stderr, /中台代理写/);
        return true;
      });
    }

    await assert.rejects(run(check, {
      FAKE_ENV_FILES: `${layoutEnv} (ignore_errors=no)\n${topology.PUBLISH_ENV} (ignore_errors=no)`,
    }), error => {
      assert.match(error.stderr, /最后读的不是中台文件/);
      assert.match(error.stderr, /zz-fbif-hub\.conf/);
      return true;
    });
    await assert.rejects(run(check, { FAKE_ENV_FILES: `${topology.API_DIR}/.env (ignore_errors=no)` }));

    const linked = join(directory, 'linked.env');
    await symlink(layoutEnv, linked);
    await assert.rejects(run(`require_hub_env fbif-api '${linked}'`), /缺中台文件/,
      '中台代理是改名落盘的普通文件，软链接不认');

    await run(check);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('readiness action prints only the response JSON and never exposes the hub token', async () => {
  const { directory, layoutEnv, readinessURL, run } = await hubHarness();
  const token = 'hub-admin-token-must-stay-secret';
  const readiness = '{"ready":true,"workers_paused":true}';
  try {
    assert.equal(readinessURL, `http://127.0.0.1:${topology.API_PORT}/api/publish/readiness`, 'readiness 只在服务器本机取');
    await writeFile(layoutEnv, [
      '# 由 FBIF 中台本机代理写，别手改',
      'PUBLISH_ADMIN_SERVICE_TOKEN=stale-earlier-line',
      'RENDER_TOKEN=render-token',
      `PUBLISH_ADMIN_SERVICE_TOKEN=${token}`,
      '',
    ].join('\n'), 'utf8');
    const result = await run('publish_readiness', { FAKE_READINESS: readiness });
    assert.equal(result.stdout, readiness, '标准输出只能是响应 JSON，jq 才拿得到纯 JSON');
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(token));

    const argv = await readFile(join(directory, 'curl-argv.log'), 'utf8');
    assert.doesNotMatch(argv, new RegExp(token), '令牌不得出现在 curl 命令行（ps 看得到）');
    assert.ok(argv.split('\n').includes(readinessURL));
    assert.ok(argv.split('\n').includes('--fail'), 'readiness 非 2xx 必须让部署失败');
    const headers = await readFile(join(directory, 'curl-stdin.log'), 'utf8');
    assert.equal(headers, `X-Publish-Admin-Token: ${token}\n`, '令牌经标准输入当请求头，同名取最后一行（和 systemd 一样）');

    await writeFile(layoutEnv, 'RENDER_TOKEN=render-token\n', 'utf8');
    await rm(join(directory, 'curl-argv.log'));
    await assert.rejects(run('publish_readiness', { FAKE_READINESS: readiness }), error => {
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /里没有 PUBLISH_ADMIN_SERVICE_TOKEN/);
      return true;
    });
    await assert.rejects(readFile(join(directory, 'curl-argv.log'), 'utf8'), '缺令牌时不得发请求');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('upload-probe calls the local upload chain with the hub RENDER_TOKEN and never exposes it', async () => {
  const { directory, layoutEnv, uploadURL, run } = await hubHarness();
  const token = 'render-token-must-stay-secret';
  const reply = '{"results":{"deploy-probe.png":"https://bucket.example/wechat-layout/b357a19c8762.png"}}';
  try {
    assert.equal(uploadURL, `http://127.0.0.1:${topology.API_PORT}/api/oss-upload`, '整链路探针只在服务器本机调');
    await writeFile(layoutEnv, `PUBLISH_ADMIN_SERVICE_TOKEN=admin\nRENDER_TOKEN=${token}\n`, 'utf8');
    const result = await run('upload_probe', { FAKE_READINESS: reply });
    assert.equal(result.stdout, reply, '标准输出只能是响应 JSON');
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(token));

    const argv = (await readFile(join(directory, 'curl-argv.log'), 'utf8')).split('\n');
    assert.ok(!argv.some(arg => arg.includes(token)), '令牌不得出现在 curl 命令行');
    assert.ok(argv.includes(uploadURL));
    assert.ok(argv.includes('--fail'));
    const probe = argv.find(arg => arg.startsWith('{"base64_images"'));
    assert.ok(probe, '探针要真传一张图，才验得到上传服务连得上 OSS');
    assert.match(JSON.parse(probe).base64_images['deploy-probe.png'], /^data:image\/png;base64,/);
    assert.ok(argv.includes(`Origin: ${new URL(topology.SITE_URL).origin}`),
      '探针要带同事打开页面的地址：不带时 Go 用本站地址、过了，同事的浏览器全被上传服务拒（2026-11-30 搬家后网站排版传图全失败）');
    assert.ok(argv.includes(`Referer: ${topology.SITE_URL}/ft/ft-default`));
    const headers = await readFile(join(directory, 'curl-stdin.log'), 'utf8');
    assert.equal(headers, `Authorization: Bearer ${token}\n`);

    await writeFile(layoutEnv, 'PUBLISH_ADMIN_SERVICE_TOKEN=admin\n', 'utf8');
    await rm(join(directory, 'curl-argv.log'));
    await assert.rejects(run('upload_probe', { FAKE_READINESS: reply }), /里没有 RENDER_TOKEN/);
    await assert.rejects(readFile(join(directory, 'curl-argv.log'), 'utf8'), '缺令牌时不得发请求');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});


// 排版接口的排版程序（fbif-render-layout）：和 fbif-render 同一份代码，单独一个进程。装单元 → daemon-reload →
// 核对读中台文件 → enable → reload → 健康检查都在 API reload 之前（回滚窗口里），由试跑台 deploy-ok、
// activate-fails-auto-rollback、layout-unit-missing 验；单元的路径、端口对着 topology.sh 查在 tests/deploy-topology.test.mjs。
test('layout renderer unit is installed, rolled back and snapshotted like fbif-render and shares its hardening', async () => {
  const row = transactionSettings().artifacts.find(artifact => artifact.name === 'render_layout_service');
  assert.deepEqual(row && [row.staged, row.target, row.kind, row.history],
    ['systemd/fbif-render-layout.service', '/etc/systemd/system/fbif-render-layout.service', 'unit', 'systemd/fbif-render-layout.service']);
  const validate = shellFunction(await projectFile('deploy/scripts/deploy-transaction.sh'), 'validate_release');
  assert.match(validate, /render\/layout-server\.mjs/, '候选里必须有排版程序入口');

  const unit = await projectFile('deploy/systemd/fbif-render-layout.service');
  const render = await projectFile('deploy/systemd/fbif-render.service');
  assert.match(unit, /^PartOf=fbif-render\.service$/m, '中台换 RENDER_TOKEN 只重启 fbif-render，这里要跟着重启');
  for (const line of ['DynamicUser=yes', 'MemoryMax=512M', 'ProtectSystem=strict', 'NoNewPrivileges=yes', `Environment=FBIF_CONFIG_SCHEMA_VERSION=${topology.CONFIG_SCHEMA_VERSION}`]) {
    assert.ok(unit.includes(line + '\n') && render.includes(line + '\n'), `${line} 与 fbif-render 一致`);
  }
});

// 人用的界面那段 nginx 归 FBIF-工作台：没装好就部署，人打不开界面。preflight 要大声停下、说清先跑哪个脚本
// （preflight 里先查线上 nginx、再单独校验候选站点文件、再查这段，由试跑台 preflight-guards 验）。
test(`preflight stops loudly until FBIF-工作台 routes /layout/ to Go ${topology.API_PORT} with the /layout prefix`, async () => {
  const script = await projectFile('deploy/scripts/deploy-transaction.sh');
  const { vars } = transactionSettings();
  assert.equal(vars.WORKBENCH_SITE, `/etc/nginx/sites-available/${new URL(topology.SITE_URL).host}`);
  assert.equal(vars.WORKBENCH_LOGIN_GATE, '/etc/nginx/snippets/fbif-login-gate.conf');

  const directory = await mkdtemp(join(tmpdir(), 'fbif-workbench-'));
  const site = join(directory, 'work.fbif.com');
  const gate = join(directory, 'fbif-login-gate.conf');
  // 和 FBIF-登录中心 deploy/nginx/fbif-login-gate.conf 里转头的几行一个样子
  const gateSource = [
    'auth_request /_fbif/verify;',
    'proxy_set_header X-FBIF-User $fbif_user;',
    'proxy_set_header Host $host;',
    'proxy_set_header X-Forwarded-Proto $scheme;',
    '',
  ].join('\n');
  await writeFile(gate, gateSource, 'utf8');
  const check = () => execFileAsync('bash', ['-c', [
    'set -Eeuo pipefail',
    `. '${TOPOLOGY_PATH}'`,
    shellFunction(script, 'die'),
    shellFunction(script, 'require_workbench_layout'),
    `WORKBENCH_SITE='${site}'`,
    `WORKBENCH_LOGIN_GATE='${gate}'`,
    'require_workbench_layout',
  ].join('\n')]);
  const fails = async (source, hint = /先在 FBIF-工作台 跑 deploy\/site\.sh，再部署/) => {
    if (source !== null) await writeFile(site, source, 'utf8');
    await assert.rejects(check(), error => {
      assert.match(error.stderr, hint);
      return true;
    });
  };
  // 和 FBIF-工作台 deploy/work.fbif.com.nginx 里那段一个样子
  const block = (body, gateLine = '        include snippets/fbif-login-gate.conf;') => [
    'server {',
    '    location = /layout { return 308 /layout/; }',
    '    location /layout/ {',
    gateLine,
    ...body,
    '        client_max_body_size 60m;            # 传 Word、图片最大 50MB',
    '    }',
    '    location / {',
    '        include snippets/fbif-login-gate.conf;',
    '        proxy_pass http://127.0.0.1:19140;',
    '    }',
    '}',
    '',
  ].join('\n');
  try {
    await fails(null);
    await fails('server {\n    location /feed/ {\n        proxy_pass http://127.0.0.1:8080/;\n    }\n}\n');
    await fails(block(['        proxy_set_header X-Forwarded-Prefix /layout;', '        proxy_pass http://127.0.0.1:8080/;']));
    await fails(block(['        proxy_set_header X-Forwarded-Prefix /layout;', `        proxy_pass http://127.0.0.1:${topology.API_PORT};`]));
    await fails(block([`        proxy_pass http://127.0.0.1:${topology.API_PORT}/;`]));
    await fails(block(['        # proxy_set_header X-Forwarded-Prefix /layout;', `        # proxy_pass http://127.0.0.1:${topology.API_PORT}/;`]));
    const good = ['        proxy_set_header X-Forwarded-Prefix /layout;', '        proxy_pass http://127.0.0.1:9001/;'];
    await fails(block(good, '        # include snippets/fbif-login-gate.conf;'));
    await writeFile(site, block(good), 'utf8');
    await check();
    // 登录入口片段不转 Host 或 X-Forwarded-Proto：同事传图会被当跨站拒掉，要停下
    const gateFix = /先在 FBIF-登录中心 装好登录入口片段，再部署/;
    for (const drop of ['proxy_set_header Host $host;', 'proxy_set_header X-Forwarded-Proto $scheme;']) {
      await writeFile(gate, gateSource.replace(drop, '# ' + drop), 'utf8');
      await fails(null, gateFix);
    }
    await rm(gate);
    await fails(null, gateFix);
    await writeFile(gate, gateSource, 'utf8');
    await check();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('deployment requires the API and both render processes to be managed before replacing files', async () => {
  const source = await projectFile('deploy/scripts/deploy-transaction.sh');
  const gate = shellFunction(source, 'require_handover');
  assert.match(shellFunction(source, 'validate_release'), /\n  require_handover\n/);
  const command = [
    'set -eu',
    'die() { exit 9; }',
    'systemctl() { case "$*" in *"$1"*" $BAD") echo no;; *) echo yes;; esac; }',
    gate,
    'require_handover',
  ].join('\n');
  for (const BAD of ['fbif-api', 'fbif-render', 'fbif-render-layout']) {
    await assert.rejects(execFileAsync('bash', ['-c', command], { env: { ...process.env, BAD } }), { code: 9 });
  }
  await execFileAsync('bash', ['-c', command], { env: { ...process.env, BAD: 'unrelated' } });
});
