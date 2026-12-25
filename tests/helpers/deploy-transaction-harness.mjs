// 部署事务脚本的试跑台：在临时目录里搭一台「今天的生产服务器」（目录、单元、站点、env、中台文件），
// 脚本里的绝对路径经 DEPLOY_TEST_ROOT 挪进来；假命令见 deploy-transaction-fakes.sh。每跑一步记下调用顺序、
// 每次 reload / nginx -t 时线上各产物是哪一版、标准输出和错误、退出码；最后记整棵文件树。
// 用法见 tests/deploy-transaction-run.test.mjs。
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('../../', import.meta.url));
export const DEPLOY_ID = 'harness-0001';
const SEP = '\x1f';
const RELEASE = `/var/www/.fbif-layout-releases/${DEPLOY_ID}`;
const PUBLIC = '/var/www/wechat-layout';
const LIVE_NAMES = JSON.parse(fs.readFileSync(path.join(REPO, 'tests/fixtures/deploy-live-env-names.json'), 'utf8'));

// 线上产物：名字和事务脚本里的备份名一致。
export const LIVE = [
  ['nginx_site', '/etc/nginx/sites-available/fbifmp-layout.foodtalks.cn'],
  ['nginx_link', '/etc/nginx/sites-enabled/fbifmp-layout.foodtalks.cn'],
  ['api_service', '/etc/systemd/system/fbif-api.service'],
  ['render_service', '/etc/systemd/system/fbif-render.service'],
  ['render_layout_service', '/etc/systemd/system/fbif-render-layout.service'],
  ['render_env', '/var/www/render-service.env'],
  ['config_schema', '/etc/fbif-layout/env-schema.json'],
  ['api', '/var/www/api/fbif-api'],
  ['env', '/var/www/api/.env'],
  ['render', '/var/www/render-service'],
  ['public', PUBLIC],
  ['public_link', '/var/www/public'],
];

// deploy.yml 生成 api.env、render.env 时用的 Secrets 和 GitHub 变量，这里给假值；其余来自 topology.sh。
export const CI_DUMMY = {
  LIBREOFFICE_URL: '',
  LIBREOFFICE_TOKEN: '',
  RULE_SUPER_ADMIN_OPEN_IDS: 'ou_harness',
  AUTH_SESSION_SECRET: 'harness-session-secret',
  FEISHU_LOGIN_APP_ID: 'cli_harness',
  DEPLOY_PATH: PUBLIC,
  GITHUB_SHA: 'harness-sha',
};

const HUB_VALUES = { RENDER_TOKEN: 'harness-render-token', PUBLISH_ADMIN_SERVICE_TOKEN: 'harness-admin-token' };

function which(command, PATH) {
  const result = spawnSync('/bin/sh', ['-c', 'command -v "$1"', 'sh', command], { env: { PATH }, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function isGNU(bin) {
  return /GNU/.test(spawnSync(bin, ['--version'], { encoding: 'utf8' }).stdout || '');
}

// 脚本要 GNU coreutils（realpath -m、install -D、cp --reflink）。Linux 自带；macOS 用 Homebrew coreutils，没有就跳过。
export function hostTools() {
  const base = '/usr/bin:/bin:/usr/sbin:/sbin';
  const dirs = [];
  const realpath = which('realpath', base);
  if (!realpath || !isGNU(realpath)) {
    const gnubin = ['/opt/homebrew/opt/coreutils/libexec/gnubin', '/usr/local/opt/coreutils/libexec/gnubin']
      .find(dir => fs.existsSync(path.join(dir, 'realpath')));
    if (!gnubin) return null;
    dirs.push(gnubin);
  }
  const PATH = [...dirs, base].join(':');
  const real = {};
  for (const command of ['cp', 'mv', 'install', 'rm', 'ln', 'touch', 'chmod', 'mkdir', 'stat', 'sed', 'find', 'python3']) {
    real[command] = which(command, PATH);
    if (!real[command]) return null;
  }
  return { PATH, real, gnuSed: isGNU(real.sed), gnuFind: isGNU(real.find) };
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
const shellQuote = value => `'${String(value).replaceAll("'", "'\\''")}'`;

function envFile(names, values = {}) {
  return names.map(name => `${name}=${values[name] ?? 'x'}\n`).join('');
}

// 事务脚本开头那段路径和产物表（API_TARGET= 到 ARTIFACTS 的右括号），source topology.sh 后照原样在 bash 里展开（生产 ROOT 为空）。
export function transactionSettings() {
  const script = fs.readFileSync(path.join(REPO, 'deploy/scripts/deploy-transaction.sh'), 'utf8');
  const start = script.indexOf('\nAPI_TARGET=');
  const end = script.indexOf('\n)\n', script.indexOf('\nARTIFACTS=(\n', start));
  if (start < 0 || end < 0) throw new Error('deploy-transaction.sh 里找不到 API_TARGET= … ARTIFACTS=( … )');
  const body = script.slice(start + 1, end + 2);
  const names = [...body.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match => match[1]).filter(name => name !== 'ARTIFACTS');
  const print = names.map(name => `printf '%s=%s\\n' ${name} "$${name}"`).join('\n');
  const result = spawnSync('/bin/bash', ['-c', [
    'set -eu', '. deploy/scripts/topology.sh', 'ROOT=', `DEPLOY_ID=${DEPLOY_ID}`, 'PUBLIC_TARGET=$PUBLIC_DIR',
    body, print, `printf 'ARTIFACT=%s\\n' "\${ARTIFACTS[@]}"`,
  ].join('\n')], { cwd: REPO, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`deploy-transaction.sh settings failed: ${result.stderr}`);
  const vars = {};
  const artifacts = [];
  for (const line of result.stdout.trimEnd().split('\n')) {
    const [name, value] = [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)];
    if (name !== 'ARTIFACT') vars[name] = value;
    else {
      const [artifact, staged, target, kind, mode, history] = value.split('|');
      artifacts.push({ name: artifact, staged, target, kind, mode, history });
    }
  }
  return { vars, artifacts };
}

// deploy.yml 里 ENV_CONTENT / RENDER_ENV_CONTENT 那段 printf，先 source topology.sh，照原样在 bash 里跑一遍。
export function renderWorkflowEnv(variable) {
  const workflow = fs.readFileSync(path.join(REPO, '.github/workflows/deploy.yml'), 'utf8');
  const match = workflow.match(new RegExp(`^\\s*${variable}=\\$\\((printf [\\s\\S]*?) \\| base64 -w 0\\)$`, 'm'));
  if (!match) throw new Error(`deploy.yml 里找不到 ${variable}=$(printf … | base64 -w 0)`);
  const script = `set -eu; . deploy/scripts/topology.sh; ${match[1]}`;
  const result = spawnSync('/bin/bash', ['-c', script], { cwd: REPO, env: { PATH: '/usr/bin:/bin', ...CI_DUMMY }, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${variable} printf failed: ${result.stderr}`);
  return result.stdout;
}

export function createSandbox(tools, { legacyMonitoring = false, history = 0, layoutUnitLive = true, mutate } = {}) {
  process.umask(0o022);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-deploy-run-')));
  const H = path.join(base, 'harness');
  const ROOT = path.join(base, 'root');
  const labels = new Map();
  const abs = rel => path.join(ROOT, rel);

  const writeFile = (rel, content, mode, label) => {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true, mode: 0o755 });
    fs.writeFileSync(abs(rel), content);
    fs.chmodSync(abs(rel), mode);
    if (label) labels.set(sha256(Buffer.from(content)), label);
  };
  const copyRepo = (rel, repoRel, mode = 0o644) =>
    writeFile(rel, fs.readFileSync(path.join(REPO, repoRel)), mode, `repo:${repoRel}`);
  const mkdir = (rel, mode = 0o755) => {
    fs.mkdirSync(abs(rel), { recursive: true, mode });
    fs.chmodSync(abs(rel), mode);
  };
  const symlink = (rel, target) => {
    fs.mkdirSync(path.dirname(abs(rel)), { recursive: true, mode: 0o755 });
    fs.symlinkSync(abs(target), abs(rel));
  };
  const tree = (rel, stamp) => {
    mkdir(rel);
    writeFile(`${rel}/STAMP`, `${stamp}\n`, 0o644);
    writeFile(`${rel}/index.html`, `<!-- ${stamp} -->\n`, 0o644);
  };

  // 今天的线上
  writeFile('/usr/bin/node', '#!/bin/sh\n# harness node\n', 0o755, 'node');
  writeFile('/etc/nginx/sites-available/fbifmp-layout.foodtalks.cn', '# previous fbifmp-layout.foodtalks.cn site\n', 0o644, 'old:nginx-site');
  symlink('/etc/nginx/sites-enabled/fbifmp-layout.foodtalks.cn', '/etc/nginx/sites-available/fbifmp-layout.foodtalks.cn');
  // 和 FBIF-工作台 deploy/work.fbif.com.nginx、FBIF-登录中心的登录入口片段里相关的几行一个样子
  writeFile('/etc/nginx/sites-available/work.fbif.com', [
    'server {',
    '    location /layout/ {',
    '        include snippets/fbif-login-gate.conf;',
    '        proxy_set_header X-Forwarded-Prefix /layout;',
    '        proxy_pass http://127.0.0.1:9001/;',
    '    }',
    '}',
    '',
  ].join('\n'), 0o644, 'workbench-site');
  writeFile('/etc/nginx/snippets/fbif-login-gate.conf',
    'auth_request /_fbif/verify;\nproxy_set_header Host $host;\nproxy_set_header X-Forwarded-Proto $scheme;\n', 0o644, 'login-gate');
  for (const unit of ['fbif-api', 'fbif-render', ...(layoutUnitLive ? ['fbif-render-layout'] : [])]) {
    writeFile(`/etc/systemd/system/${unit}.service`, `# previous ${unit}.service\n`, 0o644, `old:${unit}.service`);
  }
  writeFile('/etc/fbif-layout/env-schema.json', '{"schema_version": 1, "previous": true}\n', 0o644, 'old:env-schema.json');
  writeFile('/etc/fbif-hub/env/layout.env', envFile(LIVE_NAMES['/etc/fbif-hub/env/layout.env'], HUB_VALUES), 0o600, 'hub:layout.env');
  writeFile('/etc/fbif-hub/env/render.env', envFile(LIVE_NAMES['/etc/fbif-hub/env/render.env'], HUB_VALUES), 0o600, 'hub:render.env');
  tree(PUBLIC, 'old-public');
  symlink('/var/www/public', PUBLIC);
  writeFile('/var/www/api/fbif-api', '#!/bin/sh\n# previous fbif-api\n', 0o755, 'old:fbif-api');
  writeFile('/var/www/api/.env', envFile(LIVE_NAMES['/var/www/api/.env'], { ENV: 'production', FBIF_CONFIG_SCHEMA_VERSION: '1', DEPLOYMENT_WRITES_PAUSED: '0' }), 0o600, 'old:api.env');
  writeFile('/var/www/api/publish.env', envFile(LIVE_NAMES['/var/www/api/publish.env']), 0o600, 'live:publish.env');
  tree('/var/www/render-service', 'old-render');
  writeFile('/var/www/render-service.env', envFile(LIVE_NAMES['/var/www/render-service.env'], { FBIF_CONFIG_SCHEMA_VERSION: '1' }), 0o600, 'old:render.env');
  if (legacyMonitoring) {
    for (const unit of ['fbif-monitor-watchdog.service', 'fbif-monitor-watchdog.timer', 'fbif-monitoring-report.service', 'fbif-monitoring-report.timer']) {
      writeFile(`/etc/systemd/system/${unit}`, `# legacy ${unit}\n`, 0o644);
    }
    writeFile('/opt/fbif-monitor-watchdog/probe.sh', '#!/bin/sh\n', 0o755);
  }
  if (history > 0) {
    mkdir('/var/www/.fbif-layout-history', 0o700);
    for (let i = 1; i <= history; i++) {
      const entry = `/var/www/.fbif-layout-history/2026120${i}-old`;
      writeFile(`${entry}/release.meta`, `deploy_id=2026120${i}-old\n`, 0o644);
      const when = new Date(Date.UTC(2026, 11, i));
      fs.utimesSync(abs(entry), when, when);
    }
  }

  // deploy.yml 上传进 release 的候选
  mkdir(RELEASE);
  tree(`${RELEASE}/public`, 'new-public');
  writeFile(`${RELEASE}/public/version.json`, '{"commit":"harness-sha","build":"harness-sha"}\n', 0o644);
  writeFile(`${RELEASE}/api/fbif-api`, '#!/bin/sh\n# candidate fbif-api\n', 0o755, 'new:fbif-api');
  writeFile(`${RELEASE}/api.env`, renderWorkflowEnv('ENV_CONTENT'), 0o600, 'new:api.env');
  const stagedEnv = fs.readFileSync(abs(`${RELEASE}/api.env`), 'utf8');
  labels.set(sha256(Buffer.from(stagedEnv.replace(/^DEPLOYMENT_WRITES_PAUSED=1$/m, 'DEPLOYMENT_WRITES_PAUSED=0'))), 'new:api.env(unpaused)');
  writeFile(`${RELEASE}/render.env`, renderWorkflowEnv('RENDER_ENV_CONTENT'), 0o600, 'new:render.env');
  tree(`${RELEASE}/render`, 'new-render');
  writeFile(`${RELEASE}/render/server.mjs`, '// candidate server.mjs\n', 0o644);
  writeFile(`${RELEASE}/render/layout-server.mjs`, '// candidate layout-server.mjs\n', 0o644);
  writeFile(`${RELEASE}/render/node_modules/.package-lock.json`, '{}\n', 0o644);
  copyRepo(`${RELEASE}/nginx/fbifmp-layout.foodtalks.cn.nginx`, 'deploy/nginx/fbifmp-layout.foodtalks.cn.nginx');
  for (const name of fs.readdirSync(path.join(REPO, 'deploy/systemd')).sort()) {
    copyRepo(`${RELEASE}/systemd/${name}`, `deploy/systemd/${name}`);
  }
  copyRepo(`${RELEASE}/config/env-schema.json`, 'deploy/config/env-schema.json');
  copyRepo(`${RELEASE}/deploy-transaction.sh`, 'deploy/scripts/deploy-transaction.sh', 0o755);
  copyRepo(`${RELEASE}/topology.sh`, 'deploy/scripts/topology.sh');
  copyRepo(`${RELEASE}/validate-env.py`, 'deploy/scripts/validate-env.py', 0o755);
  mutate?.({ writeFile, copyRepo, mkdir, symlink, abs, rm: rel => fs.rmSync(abs(rel), { recursive: true, force: true }) });

  // 假命令
  fs.mkdirSync(path.join(H, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(H, 'snap'));
  fs.copyFileSync(path.join(REPO, 'tests/helpers/deploy-transaction-fakes.sh'), path.join(H, 'fakes.sh'));
  fs.chmodSync(path.join(H, 'fakes.sh'), 0o755);
  const fakes = ['systemctl', 'curl', 'nginx', 'systemd-analyze', 'stat', 'chown', 'date', 'sleep',
    'install', 'mv', 'cp', 'rm', 'ln', 'touch', 'chmod', 'sed', 'python3', ...(tools.gnuFind ? [] : ['find'])];
  for (const name of fakes) fs.symlinkSync('../fakes.sh', path.join(H, 'bin', name));
  const LOG = path.join(H, 'calls.log');
  fs.writeFileSync(path.join(H, 'harness.env'), [
    `ROOT=${shellQuote(ROOT)}`,
    `LOG=${shellQuote(LOG)}`,
    ...Object.entries(tools.real).map(([name, bin]) => `REAL_${name}=${shellQuote(bin)}`),
    `REAL_sed_gnu=${tools.gnuSed ? 1 : 0}`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(H, 'live'), LIVE.map(([key, rel]) => `${key}\t${rel}\n`).join(''));

  const normalize = text => text.split(ROOT).join('');
  const labelOf = buffer => {
    const known = labels.get(sha256(buffer));
    if (known) return known;
    const text = normalize(buffer.toString('utf8'));
    if (text.length <= 300 && !text.includes('\0')) return JSON.stringify(text);
    return `sha256:${sha256(text).slice(0, 12)} (${Buffer.byteLength(text)} bytes)`;
  };
  const stateOf = file => {
    let stat;
    try { stat = fs.lstatSync(file); } catch { return '-'; }
    if (stat.isSymbolicLink()) return `-> ${normalize(fs.readlinkSync(file))}`;
    if (stat.isDirectory()) {
      const stamp = path.join(file, 'STAMP');
      return fs.existsSync(stamp) ? `dir:${fs.readFileSync(stamp, 'utf8').trim()}` : 'dir';
    }
    return labelOf(fs.readFileSync(file));
  };
  const liveState = dir => Object.fromEntries(LIVE.map(([key, rel]) => [key, stateOf(dir ? path.join(dir, key) : abs(rel))]));

  let previousLive = liveState();
  const formatArg = arg => {
    const text = normalize(arg);
    return /^[\w@%+=:,./-]+$/.test(text) ? text : shellQuote(text);
  };
  const leaks = [];
  const formatCalls = raw => {
    const lines = [];
    for (const line of raw.split('\n').filter(Boolean)) {
      if (line === '!injected') {
        lines[lines.length - 1] += '   <- injected failure';
        continue;
      }
      if (line.startsWith('!signal ')) {
        lines[lines.length - 1] += `   <- ${line.slice('!signal '.length)} sent to the script`;
        continue;
      }
      if (line.startsWith('  stdin ')) {
        lines.push(normalize(line));
        continue;
      }
      const [name, ...args] = line.split(SEP);
      if (name === '@snapshot') {
        const now = liveState(path.join(H, 'snap', args[0]));
        const changed = LIVE.map(([key]) => key).filter(key => now[key] !== previousLive[key]);
        if (changed.length) lines.push(`    live: ${changed.map(key => `${key}=${now[key]}`).join(' ')}`);
        previousLive = now;
        continue;
      }
      // 每个绝对路径都得挪进了试跑根目录；漏了一个就是脚本在碰真机器上的路径。
      for (const arg of args) {
        const bare = arg.split(ROOT).join('\0');
        if (/(^|[^\0])\/(var\/www|etc|opt|usr\/bin)\//.test(bare)) leaks.push(`${name} ${normalize(arg)}`);
      }
      const shown = name === 'python3' && args[0] === '-c'
        ? ['-c', `<code:${sha256(args[1]).slice(0, 8)}>`, ...args.slice(2)]
        : args;
      lines.push([name, ...shown.map(formatArg)].join(' '));
    }
    // 连续相同的调用（重试）合成一行
    const collapsed = [];
    for (const line of lines) {
      const last = collapsed.at(-1);
      if (last && last.text === line) last.count++;
      else collapsed.push({ text: line, count: 1 });
    }
    return collapsed.map(({ text, count }) => count > 1 ? `${text}   (x${count})` : text);
  };

  return {
    ROOT,
    abs,
    initialLive: () => LIVE.map(([key]) => `${key}=${previousLive[key]}`),
    live: () => liveState(),
    leaks,
    run(action, { fail = [], releaseDir = RELEASE, publicTarget = PUBLIC } = {}) {
      fs.writeFileSync(LOG, '');
      for (const name of fs.readdirSync(H).filter(name => name.startsWith('fail'))) fs.rmSync(path.join(H, name));
      if (fail.length) {
        fs.writeFileSync(path.join(H, 'fail'),
          fail.map(({ times, match, after = 0, signal = '' }) => `${times}\t${match}\t${after}\t${signal}\n`).join(''));
      }
      const result = spawnSync('/bin/bash', [
        '-c', 'umask 022; exec /bin/bash "$@"', 'harness',
        abs(`${RELEASE}/deploy-transaction.sh`), action, ROOT + releaseDir, ROOT + publicTarget, DEPLOY_ID,
      ], {
        cwd: H,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: `${path.join(H, 'bin')}:${tools.PATH}`, DEPLOY_TEST_ROOT: ROOT, HOME: H, LANG: 'C', LC_ALL: 'C' },
      });
      return {
        code: result.status,
        stdout: normalize(result.stdout),
        stderr: normalize(result.stderr),
        calls: formatCalls(fs.readFileSync(LOG, 'utf8')),
      };
    },
    runAsync(action, { fail = [], releaseDir = RELEASE, publicTarget = PUBLIC } = {}) {
      fs.writeFileSync(LOG, '');
      for (const name of fs.readdirSync(H).filter(name => name.startsWith('fail'))) fs.rmSync(path.join(H, name));
      if (fail.length) {
        fs.writeFileSync(path.join(H, 'fail'),
          fail.map(({ times, match, after = 0, signal = '' }) => `${times}\t${match}\t${after}\t${signal}\n`).join(''));
      }
      return new Promise((resolve, reject) => {
        const child = spawn('/bin/bash', [
          '-c', 'umask 022; exec /bin/bash "$@"', 'harness',
          abs(`${RELEASE}/deploy-transaction.sh`), action, ROOT + releaseDir, ROOT + publicTarget, DEPLOY_ID,
        ], {
          cwd: H,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { PATH: `${path.join(H, 'bin')}:${tools.PATH}`, DEPLOY_TEST_ROOT: ROOT, HOME: H, LANG: 'C', LC_ALL: 'C' },
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.on('error', reject);
        child.on('close', code => {
          resolve({
            code,
            stdout: normalize(stdout),
            stderr: normalize(stderr),
            calls: formatCalls(fs.readFileSync(LOG, 'utf8')),
          });
        });
      });
    },
    tree() {
      const lines = [];
      const walk = rel => {
        for (const name of fs.readdirSync(abs(rel)).sort()) {
          const child = `${rel}/${name}`;
          const stat = fs.lstatSync(abs(child));
          const mode = (stat.mode & 0o7777).toString(8).padStart(4, '0');
          if (stat.isSymbolicLink()) lines.push(`${child}  -> ${normalize(fs.readlinkSync(abs(child)))}`);
          else if (stat.isDirectory()) {
            lines.push(`${child}/  ${mode}`);
            walk(child);
          } else lines.push(`${child}  ${mode} ${labelOf(fs.readFileSync(abs(child)))}`);
        }
      };
      walk('');
      return lines;
    },
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}
