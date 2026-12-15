// 环境变量只有一张总表 deploy/config/env-manifest.txt：schema、五个示例、deploy.yml 写的两份 env 和必需 Secret、
// 服务器今天的文件、三个进程实际读的变量，都对着它查。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SCHEMA_GROUPS, SCHEMA_PATH, envSchema, expand, formatEnvSchema, parseManifest, readTopology,
} from '../deploy/scripts/env-manifest.mjs';
import { CI_DUMMY, renderWorkflowEnv } from './helpers/deploy-transaction-harness.mjs';

const execFileAsync = promisify(execFile);
const REPO = fileURLToPath(new URL('../', import.meta.url));
const text = path => readFile(join(REPO, path), 'utf8');
const validatorPath = join(REPO, 'deploy/scripts/validate-env.py');
const configPath = filename => join(REPO, 'deploy/config', filename);

const rows = parseManifest();
const topology = readTopology();
const namesOf = predicate => rows.filter(predicate).map(row => row.name);
const sorted = values => [...values].sort();

function envEntries(source) {
  return source.split('\n').map(line => line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]);
}

// 默认值里 ${X} 不在 topology.sh 的，是 deploy.yml 的 Secret 或 GitHub 变量。
const refsOf = value => [...(value ?? '').matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)].map(m => m[1]);
const secretRefs = row => refsOf(row.default).filter(name => !(name in topology) && !name.startsWith('GITHUB_'));

// 示例文件 ↔ 总表里的哪些行
const EXAMPLES = {
  'api.env.example': row => row.source === 'ci-api.env',
  'publish.env.example': row => row.source === 'publish.env',
  'render.env.example': row => row.source === 'ci-render.env',
  'hub-layout.env.example': row => row.source === 'hub' && row.consumers.includes('api'),
  'hub-render.env.example': row => row.source === 'hub' && row.consumers.some(c => c === 'render' || c === 'layout'),
};

// deploy-transaction.sh preflight 怎么调 validate-env.py：从脚本里读，示例和线上文件都照这个调法跑。
async function validatorCalls() {
  const script = await text('deploy/scripts/deploy-transaction.sh');
  const calls = [...script.matchAll(
    /python3 "\$RELEASE_DIR\/validate-env\.py" --overlay "\$(\w+)" \\\n\s+"\$RELEASE_DIR\/config\/env-schema\.json" (\w+) "([^"]+)"/g,
  )].map(([, overlay, group, file]) => ({ overlay, group, file }));
  assert.deepEqual(sorted(calls.map(call => call.group)), sorted(Object.keys(SCHEMA_GROUPS)),
    'preflight 每组各校验一次');
  return calls;
}

const validate = (group, file, overlays) => execFileAsync('python3', [
  validatorPath, ...overlays.flatMap(overlay => ['--overlay', overlay]), SCHEMA_PATH, group, file,
]);

test('env-schema.json is generated from the manifest and topology.sh', async () => {
  assert.equal(await readFile(SCHEMA_PATH, 'utf8'), formatEnvSchema(envSchema()),
    '改了 env-manifest.txt 或配置版本，跑 npm run gen:env-schema');
  assert.equal(JSON.parse(await readFile(SCHEMA_PATH, 'utf8')).schema_version, Number(topology.CONFIG_SCHEMA_VERSION));
});

test('each env example lists exactly its manifest rows, with the values deploy writes', async () => {
  for (const [filename, predicate] of Object.entries(EXAMPLES)) {
    const entries = envEntries(await text(`deploy/config/${filename}`));
    const names = entries.map(([name]) => name);
    assert.equal(new Set(names).size, names.length, `${filename} 有重复变量`);
    assert.deepEqual(sorted(names), sorted(namesOf(predicate)), `${filename} 和 env-manifest.txt 不一致`);
    const values = Object.fromEntries(entries);
    for (const row of rows.filter(predicate)) {
      if (row.default === null || refsOf(row.default).some(name => !(name in topology))) continue;
      assert.equal(values[row.name], expand(row.default, topology), `${filename} ${row.name}`);
    }
  }
  for (const filename of ['hub-layout.env.example', 'hub-render.env.example']) {
    const source = await text(`deploy/config/${filename}`);
    assert.match(source, /hubctl put <编号>/);
    assert.match(source, /FBIF-One-Api 的 docs\/hub\/公共变量和密钥\.md/);
    for (const [name, value] of envEntries(source)) {
      assert.ok(value === '' || value === '<set-by-fbif-hub>', `${filename} ${name} 只写占位`);
    }
  }
});

// 一个进程读的每个变量只在一个文件里，systemd 读文件的先后就不影响结果。
test('a variable lives in one file per process', () => {
  for (const consumer of ['api', 'render', 'layout']) {
    const names = namesOf(row => row.consumers.includes(consumer) && row.source !== 'systemd-unit');
    assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), [], `${consumer} 同名变量写在两个文件里`);
  }
});

test('deploy.yml writes api.env and render.env exactly as the manifest says', () => {
  const vars = { ...topology, ...CI_DUMMY };
  for (const [variable, source] of [['ENV_CONTENT', 'ci-api.env'], ['RENDER_ENV_CONTENT', 'ci-render.env']]) {
    assert.deepEqual(
      envEntries(renderWorkflowEnv(variable)),
      rows.filter(row => row.source === source).map(row => [row.name, expand(row.default, vars, row.name)]),
      `${variable} 和 env-manifest.txt 里 ${source} 的行不一致`,
    );
  }
});

test('deploy.yml checks every CI secret the manifest needs before touching the server', async () => {
  const workflow = await text('.github/workflows/deploy.yml');
  const step = workflow.slice(workflow.indexOf('- name: Deploy transactionally'));
  const envBlock = step.slice(0, step.indexOf('run: |'));
  const passed = [...envBlock.matchAll(/^\s+([A-Z_]+): \$\{\{ secrets\.([A-Z_]+) \}\}$/gm)].map(m => m[1]);
  const preflight = step.match(/for required in ([A-Z_ ]+); do/)[1].split(' ');
  const transport = ['SSH_KEY', 'KNOWN_HOSTS', 'HOST', 'USER', 'DEPLOY_PATH'];
  const ciRows = rows.filter(row => row.source.startsWith('ci-'));
  assert.deepEqual(sorted(passed), sorted(new Set([...transport, ...ciRows.flatMap(secretRefs)])));
  assert.deepEqual(sorted(preflight), sorted(new Set([...transport, ...ciRows.filter(row => row.required).flatMap(secretRefs)])));
  assert.equal(CI_DUMMY.DEPLOY_PATH, topology.PUBLIC_DIR);
});

// 双向：总表里每个名字都有进程在读，进程读的每个名字都在总表里，按 consumer 分开对。
async function goFiles(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'testdata') out.push(...await goFiles(path));
    } else if (entry.name.endsWith('.go') && !entry.name.endsWith('_test.go')) out.push(path);
  }
  return out;
}

async function goReads() {
  const names = new Set();
  const indirect = [];
  const envConsts = new Set();
  const constArgs = [];
  for (const file of await goFiles(join(REPO, 'api'))) {
    const rel = relative(REPO, file);
    const source = await readFile(file, 'utf8');
    for (const m of source.matchAll(/os\.(?:Getenv|LookupEnv)\("([A-Z][A-Z0-9_]*)"\)/g)) names.add(m[1]);
    // 常量和结构体字段：fooEnv = "X"、tokenEnv: "X"（再经 tableEnv、站点自动发布开关的 read 读）。
    for (const m of source.matchAll(/\b(\w*Env\w*)\s*[:=]\s*"([A-Z][A-Z0-9_]*)"/g)) {
      names.add(m[2]);
      envConsts.add(m[1]);
    }
    // 后台循环间隔：secondsVar("X")、windowVar("X") 这类，经 loadJobIntervals(tableEnv) 读。
    for (const m of source.matchAll(/\b\w+Var\("([A-Z][A-Z0-9_]*)"/g)) names.add(m[1]);
    for (const m of source.matchAll(/\bhandoverEnv\("([A-Z][A-Z0-9_]*)"\)/g)) names.add(m[1]);
    for (const m of source.matchAll(/os\.(?:Getenv|LookupEnv)\(([^)]*)\)/g)) {
      if (/^"[A-Z][A-Z0-9_]*"$/.test(m[1])) continue;
      if (/^\w+Env$/.test(m[1])) constArgs.push(m[1]);
      else indirect.push(`${rel}: ${m[0]}`);
    }
    assert.doesNotMatch(source, /os\.(?:Getenv|LookupEnv)\b(?!\()/, `${rel}: os.Getenv 当函数值传出去，测试就看不到它读什么`);
    assert.doesNotMatch(source, /"[A-Z][A-Z0-9_]*_"\s*\+|\+\s*"_[A-Z][A-Z0-9_]*"/,
      `${rel}: 变量名不许拼出来（以前 site_ops 的 key+"_AUTO_…"），写成整名常量`);
  }
  assert.deepEqual(constArgs.filter(name => !envConsts.has(name)), [], 'os.Getenv(xxxEnv) 的 xxxEnv 必须是整名字符串常量');
  // 只有这三处按传进来的名字读：tableEnv(name)、站点自动发布开关的 read(name)、handoverEnv(key)；名字都来自上面认的几种写法。
  assert.deepEqual(indirect.sort(), [
    'api/runtime_config.go: os.Getenv(key)',
    'api/runtime_config.go: os.Getenv(name)',
    'api/runtime_config.go: os.Getenv(name)',
  ]);
  return names;
}

async function nodeReads(entry) {
  const names = new Set();
  const seen = new Set();
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await text(file);
    for (const m of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
    if (/const env = process\.env;/.test(source)) {
      for (const m of source.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1]);
      assert.doesNotMatch(source, /\benv\[/, `${file}: env[…] 按算出来的名字读，测试看不到`);
    }
    assert.doesNotMatch(source.replace('const env = process.env;', ''), /process\.env(?!\.[A-Z])/,
      `${file}: 只认 process.env.X 和 const env = process.env; env.X 两种读法`);
    for (const m of source.matchAll(/(?:from |import\()'(\.\/[\w./-]+\.mjs)'/g)) {
      queue.push(join(file, '..', m[1]));
    }
  }
  return names;
}

test('every manifest name is read by its process and every name read is in the manifest', async () => {
  const reads = {
    api: await goReads(),
    render: await nodeReads('render-service/server.mjs'),
    layout: await nodeReads('render-service/layout-server.mjs'),
  };
  for (const [consumer, read] of Object.entries(reads)) {
    const declared = new Set(namesOf(row => row.consumers.includes(consumer)));
    assert.deepEqual(sorted([...read].filter(name => !declared.has(name))), [],
      `${consumer} 读的变量要登记进 deploy/config/env-manifest.txt`);
    assert.deepEqual(sorted([...declared].filter(name => !read.has(name))), [],
      `env-manifest.txt 里 ${consumer} 的变量没人读了，删掉那一行`);
  }
});

test('systemd units set exactly the manifest systemd-unit values', async () => {
  for (const [unit, consumer] of [['fbif-api', 'api'], ['fbif-render', 'render'], ['fbif-render-layout', 'layout']]) {
    const source = await text(`deploy/systemd/${unit}.service`);
    assert.deepEqual(
      [...source.matchAll(/^Environment=([A-Z][A-Z0-9_]*)=(.*)$/gm)].map(m => [m[1], m[2]]),
      rows.filter(row => row.source === 'systemd-unit' && row.default !== null && row.consumers.includes(consumer))
        .map(row => [row.name, expand(row.default, topology)]),
      unit,
    );
  }
});

async function withEnvFiles(files, run) {
  const directory = await mkdtemp(join(tmpdir(), 'fbif-env-'));
  try {
    const paths = {};
    for (const [key, source] of Object.entries(files)) {
      paths[key] = join(directory, `${key}.env`);
      await writeFile(paths[key], source, 'utf8');
    }
    return await run(paths);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('preflight validator calls pass on the checked-in examples without printing values', async () => {
  const example = {
    HUB_LAYOUT_ENV: 'hub-layout.env.example',
    HUB_RENDER_ENV: 'hub-render.env.example',
    '$RELEASE_DIR/api.env': 'api.env.example',
    '$PUBLISH_ENV_TARGET': 'publish.env.example',
    '$RELEASE_DIR/render.env': 'render.env.example',
  };
  for (const { overlay, group, file } of await validatorCalls()) {
    const result = await validate(group, configPath(example[file]), [configPath(example[overlay])]);
    assert.match(result.stdout, new RegExp(`env validation ok \\[${group}\\]`));
    assert.doesNotMatch(result.stdout, /set-in-secret-store|set-by-fbif-hub|password/i, 'validator 输出不得包含环境变量值');
  }
});

// 线上文件今天有哪些变量名（只抄名字，tests/fixtures/deploy-live-env-names.json）：手工维护的 publish.env 和
// 中台文件部署不改，照样要过 preflight；.env、render-service.env 每次部署重写，原来有的变量不能就此丢掉。
test('today\'s live env files still pass preflight', async () => {
  const live = JSON.parse(await text('tests/fixtures/deploy-live-env-names.json'));
  const fill = names => names.map(name => `${name}=${name === 'FBIF_CONFIG_SCHEMA_VERSION' ? topology.CONFIG_SCHEMA_VERSION : 'x'}\n`).join('');
  const liveFile = {
    HUB_LAYOUT_ENV: topology.HUB_LAYOUT_ENV,
    HUB_RENDER_ENV: topology.HUB_RENDER_ENV,
    '$PUBLISH_ENV_TARGET': topology.PUBLISH_ENV,
    '$RELEASE_DIR/render.env': topology.RENDER_ENV,
  };
  const files = Object.fromEntries(Object.entries(liveFile).map(([key, path]) => [key.replace(/\W/g, '_'), fill(live[path])]));
  await withEnvFiles(files, async paths => {
    const pathOf = key => paths[key.replace(/\W/g, '_')];
    for (const { overlay, group, file } of await validatorCalls()) {
      if (!(file in liveFile)) continue;
      const result = await validate(group, pathOf(file), [pathOf(overlay)]);
      assert.match(result.stdout, new RegExp(`env validation ok \\[${group}\\]`));
    }
  });
  const ciApi = new Set(namesOf(row => row.source === 'ci-api.env'));
  const publish = new Set(namesOf(row => row.source === 'publish.env'));
  for (const name of live[`${topology.API_DIR}/.env`].filter(name => !ciApi.has(name))) {
    assert.ok(publish.has(name) && live[topology.PUBLISH_ENV].includes(name),
      `${name} 不再由部署写进 .env，线上 publish.env 里得有它`);
  }
  assert.deepEqual(sorted(live[topology.RENDER_ENV]), sorted(namesOf(row => row.source === 'ci-render.env')));
});

test('env validator overlays later files like systemd for required and version checks only', async () => {
  const secret = 'overlay-secret-must-not-appear';
  const rejectsWith = (promise, pattern) => assert.rejects(promise, error => {
    assert.match(error.stderr, pattern);
    assert.doesNotMatch(error.stdout + error.stderr, new RegExp(secret), '错误路径不得打印密钥值');
    return true;
  });
  const renderEnv = configPath('render.env.example');
  const base = await readFile(renderEnv, 'utf8');
  await withEnvFiles({
    // 中台文件：头部注释、同名多行（取最后一行）、别的组的变量都是正常的。
    hub: `# 由 FBIF 中台本机代理写\nRENDER_TOKEN=stale\nRENDER_TOKEN=${secret}\nFOODTALKS_TOKEN=${secret}\n`,
    blank: 'RENDER_TOKEN=\n',
    stale: 'FBIF_CONFIG_SCHEMA_VERSION=2\n',
    dup: `${base}NODE_ENV=production\n`,
    unknown: `${base}FOODTALKS_TOKEN=${secret}\n`,
    misplaced: `${base}RENDER_TOKEN=${secret}\n`,
    broken: `not a line ${secret}\n`,
  }, async f => {
    const ok = await validate('render', renderEnv, [f.hub]);
    assert.match(ok.stdout, /env validation ok \[render\]: 7 variables, overlay .*hub\.env: 2 variables/);
    assert.doesNotMatch(ok.stdout, new RegExp(secret));

    await rejectsWith(validate('render', renderEnv, []), /missing or empty required variables: RENDER_TOKEN/);
    await rejectsWith(validate('render', renderEnv, [`${f.hub}.missing`]), /overlay file not found: .*missing/);
    // 后读的同名为准：叠加文件把值清空、把版本改掉，都按合并后的值判。
    await rejectsWith(validate('render', renderEnv, [f.hub, f.blank]), /missing or empty required variables: RENDER_TOKEN/);
    await validate('render', renderEnv, [f.blank, f.hub]);
    await rejectsWith(validate('render', renderEnv, [f.hub, f.stale]), /config schema version mismatch: FBIF_CONFIG_SCHEMA_VERSION/);
    // 未知变量、重复变量仍只查主文件，叠加文件救不了主文件的错；中台的变量写进主文件也不行。
    await rejectsWith(validate('render', f.dup, [f.hub]), /duplicate variable: NODE_ENV/);
    await rejectsWith(validate('render', f.unknown, [f.hub]), /unknown variables: FOODTALKS_TOKEN/);
    await rejectsWith(validate('render', f.misplaced, [f.hub]), /variables only allowed in overlay files: RENDER_TOKEN/);
    await rejectsWith(validate('render', renderEnv, [f.broken]), /overlay .*broken\.env: line 1: expected NAME=value/);
  });
});

test('env validator fails closed on unknown values without printing them', async () => {
  const secret = 'must-not-appear-in-errors';
  await withEnvFiles({ bad: `FBIF_CONFIG_SCHEMA_VERSION=1\nUNKNOWN_VARIABLE=${secret}\n` }, async f => {
    await assert.rejects(validate('api_managed', f.bad, []), error => {
      assert.match(error.stderr, /unknown variables: UNKNOWN_VARIABLE/);
      assert.doesNotMatch(error.stderr, new RegExp(secret), '错误路径不得打印密钥值');
      return true;
    });
  });
});

test('API and render units keep service hardening', async () => {
  const api = await text('deploy/systemd/fbif-api.service');
  const render = await text('deploy/systemd/fbif-render.service');
  assert.match(api, /^ProtectSystem=strict$/m);
  assert.match(api, new RegExp(`^ReadWritePaths=${topology.API_DIR}$`, 'm'));
  assert.match(render, /^DynamicUser=yes$/m);
  assert.match(render, /^MemoryMax=512M$/m);
  assert.match(render, /^ProtectSystem=strict$/m);
});

test('high-severity vulnerable dependencies are rejected before every deploy', async () => {
  // dependency-review-action 要 GitHub Advanced Security 依赖图，仓库当时是私有的、用不了，
  // 每次都假红（2026-10-08 删除）。漏洞依赖由 deploy 前必跑的 P0 考试拦截。
  const p0 = await text('.github/workflows/p0-monitoring-contract.yml');
  const pkg = JSON.parse(await text('package.json'));
  assert.match(p0, /npm run audit:deps/);
  assert.match(pkg.scripts['audit:deps'], /--audit-level=high/);
  assert.match(p0, /govulncheck@/);
  await assert.rejects(text('.github/workflows/dependency-review.yml'), 'dependency-review 在本仓库只会假红，不得恢复');
});

test('Playwright keeps failure evidence', async () => {
  const config = await text('playwright.config.mjs');
  assert.match(config, /retries: process\.env\.CI \? 1 : 0/);
  assert.match(config, /outputDir: 'test-results\/e2e'/);
  assert.match(config, /screenshot: 'only-on-failure'/);
  assert.match(config, /trace: 'retain-on-failure'/);
  assert.match(config, /video: process\.env\.CI \? 'retain-on-failure' : 'off'/);
});
