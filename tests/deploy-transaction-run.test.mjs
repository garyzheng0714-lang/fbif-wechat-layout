// 部署事务脚本的特征考卷（红线 27）：在试跑台（tests/helpers/deploy-transaction-harness.mjs）上把 deploy.yml
// 调它的几条路各走一遍：调用顺序、线上产物何时换成哪一版、输出、退出码和最后的文件树，写进
// tests/golden/deploy-transaction/<场景>.txt。一变就失败；看过确认是有意的改动，才用
// GOLDEN_UPDATE=1 node --test tests/deploy-transaction-run.test.mjs 重写。
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO, createSandbox, hostTools, transactionSettings } from './helpers/deploy-transaction-harness.mjs';

const GOLDEN = path.join(REPO, 'tests/golden/deploy-transaction');
const UPDATE = !!process.env.GOLDEN_UPDATE;
const tools = hostTools();
const skip = tools ? false : '没有 GNU coreutils（macOS 先 brew install coreutils）';
if (!tools && process.env.CI) {
  throw new Error('CI 环境缺少 GNU coreutils，禁止静默跳过部署事务试跑');
}

const reloadApiFails = [{ match: 'systemctl reload fbif-api', times: 1 }];
const LEGACY_MONITORING = ['/etc/systemd/system/fbif-monitor-watchdog.service', '/etc/systemd/system/fbif-monitor-watchdog.timer',
  '/opt/fbif-monitor-watchdog', '/etc/systemd/system/fbif-monitoring-report.service', '/etc/systemd/system/fbif-monitoring-report.timer'];
// 回滚完线上每一样都回到动手前那一版（红线 27）。
const restoresEverything = (sandbox, initial) => assert.deepEqual(sandbox.live(), initial, '回滚后线上产物必须全部回到旧版');
// 旧看门狗、群播报（红线 30、36）：摘掉就不再装回，回滚也不恢复。
const legacyMonitoringGone = sandbox => {
  for (const rel of LEGACY_MONITORING) assert.ok(!fs.existsSync(sandbox.abs(rel)), `${rel} 必须摘掉且不恢复`);
};

// deploy.yml 的顺序：preflight → activate → 公网验收（upload-probe、readiness）→ prepare-monitoring → 接受 → unpause → readiness → finalize；
// 验收窗口里任一步不符走 rollback。
const SCENARIOS = [
  {
    name: 'deploy-ok',
    title: '整套上线：旧看门狗和群播报单元在、历史里已有 6 个快照',
    fixture: { legacyMonitoring: true, history: 6 },
    steps: ['preflight', 'activate', 'upload-probe', 'readiness', 'prepare-monitoring', 'unpause', 'readiness', 'finalize'],
    check(sandbox) {
      legacyMonitoringGone(sandbox);
      const history = sandbox.tree().filter(line => line.startsWith('/var/www/.fbif-layout-history/harness-0001/'));
      const snapshot = history.map(line => line.split('  ')[0].slice('/var/www/.fbif-layout-history/harness-0001/'.length).replace(/\/$/, ''));
      for (const row of transactionSettings().artifacts.filter(row => row.history !== '-')) {
        assert.ok(snapshot.includes(row.history), `验收通过的版本要进历史快照：缺 ${row.history}`);
      }
      assert.deepEqual(history.filter(line => /\.env\b|env\.example/.test(line)), [], '历史快照不得留明文 env');
      assert.ok(!fs.existsSync(sandbox.abs('/var/www/.fbif-layout-backups/harness-0001')), 'finalize 才删事务备份');
    },
  },
  {
    name: 'activate-fails-auto-rollback',
    title: 'activate 里 reload fbif-api 失败：脚本自己回滚，deploy.yml 再调 rollback 是空操作',
    steps: ['preflight', { action: 'activate', fail: reloadApiFails }, 'rollback'],
    check: restoresEverything,
  },
  {
    name: 'acceptance-fails-rollback',
    title: '公网验收不符：deploy.yml 调 rollback，线上回到旧版',
    steps: ['preflight', 'activate', 'readiness', 'rollback'],
    check: restoresEverything,
  },
  {
    name: 'rollback-retry',
    title: '自动回滚时 reload fbif-api 又失败：备份留着；deploy.yml 再调 rollback 幂等补完',
    steps: ['preflight', { action: 'activate', fail: [{ match: 'systemctl reload fbif-api', times: 2 }] }, 'rollback'],
    check: restoresEverything,
  },
  {
    name: 'activate-cancelled',
    title: 'Actions 取消部署：activate 正在 reload fbif-api 时远端收到 TERM，脚本自己回滚',
    steps: ['preflight', { action: 'activate', fail: [{ match: 'systemctl reload fbif-api', times: 1, signal: 'TERM' }] }, 'rollback'],
    check: restoresEverything,
  },
  {
    name: 'activate-nginx-check-fails',
    title: '装上新站点文件和软链接后整份 nginx -t 不过（前两次是 preflight 那两次）：自动回滚到旧站点',
    steps: ['preflight', { action: 'activate', fail: [{ match: 'nginx -t -q', times: 1, after: 2 }] }],
    check: restoresEverything,
  },
  {
    name: 'layout-unit-missing',
    title: '线上没有 fbif-render-layout 单元：它接不了端口，activate 在碰线上之前就停',
    fixture: { layoutUnitLive: false },
    steps: ['activate'],
    check: restoresEverything,
  },
  {
    name: 'rollback-nginx-site-new',
    title: '线上原来没有老域名站点文件和软链接时 activate 失败：回滚把两样都删掉',
    fixture: {
      mutate: f => {
        f.rm('/etc/nginx/sites-enabled/fbifmp-layout.foodtalks.cn');
        f.rm('/etc/nginx/sites-available/fbifmp-layout.foodtalks.cn');
      },
    },
    steps: [{ action: 'activate', fail: reloadApiFails }],
    check: restoresEverything,
  },
  {
    name: 'monitoring-cleanup-then-rollback',
    title: '摘掉旧看门狗和群播报之后再回滚：只恢复本项目的产物，不把它们装回来',
    fixture: { legacyMonitoring: true },
    steps: ['preflight', 'activate', 'prepare-monitoring', 'rollback'],
    check(sandbox, initial) {
      restoresEverything(sandbox, initial);
      legacyMonitoringGone(sandbox);
    },
  },
  {
    name: 'rollback-noop',
    title: '没有进行中的事务时 rollback 什么都不做',
    steps: ['rollback'],
  },
  {
    name: 'finalize-guards',
    title: 'finalize 要先摘旧看门狗、先解暂停；历史目录原来没有',
    steps: ['preflight', 'activate', 'finalize', 'prepare-monitoring', 'finalize', 'unpause', 'finalize'],
  },
];

// preflight 该拦下的候选或线上状态：每个变体单独一台试跑机，只跑 preflight。
const PREFLIGHT_GUARDS = [
  ['api.env 没以写暂停启动', { mutate: (f, envText) => f.writeFile(stagedEnvPath, envText.replace('DEPLOYMENT_WRITES_PAUSED=1', 'DEPLOYMENT_WRITES_PAUSED=0'), 0o600) }],
  ['api.env 不是 ENV=production', { mutate: (f, envText) => f.writeFile(stagedEnvPath, envText.replace('ENV=production', 'ENV=development'), 0o600) }],
  ['候选缺排版程序入口', { mutate: f => f.rm(`${release}/render/layout-server.mjs`) }],
  ['候选 API 不可执行', { mutate: f => fs.chmodSync(f.abs(`${release}/api/fbif-api`), 0o644) }],
  ['中台文件权限不是 600', { mutate: f => fs.chmodSync(f.abs('/etc/fbif-hub/env/layout.env'), 0o644) }],
  ['中台文件缺', { mutate: f => f.rm('/etc/fbif-hub/env/render.env') }],
  ['两份中台文件 RENDER_TOKEN 不一致', { mutate: f => f.writeFile('/etc/fbif-hub/env/render.env', 'RENDER_TOKEN=other\n', 0o600) }],
  ['publish.env 缺必填变量', { mutate: f => f.writeFile('/var/www/api/publish.env', 'FOODTALKS_BASE_URL=x\n', 0o600) }],
  ['人用界面那段 nginx 没装', { mutate: f => f.rm('/etc/nginx/sites-available/work.fbif.com') }],
  ['登录入口片段不转 Host', { mutate: f => f.writeFile('/etc/nginx/snippets/fbif-login-gate.conf', 'proxy_set_header X-Forwarded-Proto $scheme;\n', 0o644) }],
  ['fbif-render-layout 还没接管端口', { fail: [{ match: 'systemctl show --property=CanReload --value fbif-render-layout', times: 1 }] }],
  ['fbif-api.socket 没起', { fail: [{ match: 'systemctl is-active --quiet fbif-api.socket', times: 1 }] }],
  ['候选 nginx 站点文件 nginx -t 不过', { fail: [{ match: 'nginx -t -q -c', times: 1 }] }],
  ['/usr/bin/node 不在', { mutate: f => f.rm('/usr/bin/node') }],
  ['release 目录不在允许的位置', { releaseDir: '/var/www/.fbif-layout-releases/other' }],
  ['release 目录带 ..', { releaseDir: `/var/www/.fbif-layout-releases/../.fbif-layout-releases/harness-0001` }],
  ['静态目录不是 /var/www/wechat-layout', { publicTarget: '/var/www/other-layout' }],
];
const release = '/var/www/.fbif-layout-releases/harness-0001';
const stagedEnvPath = `${release}/api.env`;

function section(title, result) {
  return [
    `== ${title} -> exit ${result.code}`,
    ...result.calls,
    ...(result.stdout ? ['-- stdout', result.stdout.trimEnd()] : []),
    ...(result.stderr ? ['-- stderr', result.stderr.trimEnd()] : []),
  ];
}

function checkGolden(name, lines) {
  const actual = lines.join('\n') + '\n';
  const file = path.join(GOLDEN, `${name}.txt`);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN, { recursive: true });
    fs.writeFileSync(file, actual);
    return;
  }
  assert.ok(fs.existsSync(file), `没有 ${name}.txt：GOLDEN_UPDATE=1 node --test tests/deploy-transaction-run.test.mjs 生成后看过再提交`);
  assert.equal(actual, fs.readFileSync(file, 'utf8'),
    `${name}：部署事务的行为变了。看过确认是有意的，再用 GOLDEN_UPDATE=1 node --test tests/deploy-transaction-run.test.mjs 重写`);
}

describe('部署事务试跑', { concurrency: true }, () => {
  for (const scenario of SCENARIOS) {
    test(`部署事务试跑 ${scenario.name}：${scenario.title}`, { skip }, async () => {
      const sandbox = createSandbox(tools, scenario.fixture);
      try {
        const initial = sandbox.live();
        const lines = [`# ${scenario.title}`, '== initial live', ...sandbox.initialLive()];
        for (const step of scenario.steps) {
          const { action, fail = [] } = typeof step === 'string' ? { action: step } : step;
          const injection = f => `${f.match} x${f.times}${f.after ? ` after ${f.after}` : ''}${f.signal ? ` ${f.signal}` : ''}`;
          const label = fail.length ? `${action} (inject: ${fail.map(injection).join(', ')})` : action;
          lines.push(...section(label, await sandbox.runAsync(action, { fail })));
        }
        lines.push('== tree', ...sandbox.tree());
        assert.deepEqual(sandbox.leaks, [], '脚本碰了试跑根目录以外的绝对路径');
        scenario.check?.(sandbox, initial);
        checkGolden(scenario.name, lines);
      } finally {
        sandbox.cleanup();
      }
    });
  }

  test('部署事务试跑 preflight-guards：preflight 在碰线上之前拦下坏候选和没准备好的服务器', { skip }, async () => {
    const sections = new Array(PREFLIGHT_GUARDS.length);
    const workers = Math.max(1, Math.min(os.availableParallelism?.() ?? os.cpus().length, 6));
    let cursor = 0;
    async function runGuardWorker() {
      while (true) {
        const idx = cursor++;
        if (idx >= PREFLIGHT_GUARDS.length) return;
        const [title, { mutate, fail = [], releaseDir, publicTarget }] = PREFLIGHT_GUARDS[idx];
        const sandbox = createSandbox(tools, {
          mutate: mutate && (fixture => {
            const envText = fs.readFileSync(fixture.abs(stagedEnvPath), 'utf8');
            mutate(fixture, envText);
          }),
        });
        try {
          const before = sandbox.tree();
          const result = await sandbox.runAsync('preflight', { fail, releaseDir, publicTarget });
          assert.notEqual(result.code, 0, `${title}：preflight 必须失败`);
          assert.deepEqual(sandbox.tree().filter(line => !line.includes('/nginx/validate.conf')), before,
            `${title}：preflight 失败不得改动任何文件`);
          assert.deepEqual(sandbox.leaks, []);
          sections[idx] = section(`${title}: preflight`, result);
        } finally {
          sandbox.cleanup();
        }
      }
    }
    await Promise.all(Array.from({ length: workers }, () => runGuardWorker()));
    checkGolden('preflight-guards', sections.flat());
  });
});
