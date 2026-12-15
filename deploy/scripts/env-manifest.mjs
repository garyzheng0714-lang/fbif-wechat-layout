// 读 deploy/config/env-manifest.txt 和 deploy/scripts/topology.sh，生成 deploy/config/env-schema.json。
// node deploy/scripts/env-manifest.mjs --write 重写；不带参数只打印。tests/deploy-config.test.mjs 查提交的文件和生成的一样。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
export const MANIFEST_PATH = path.join(REPO, 'deploy/config/env-manifest.txt');
export const TOPOLOGY_PATH = path.join(REPO, 'deploy/scripts/topology.sh');
export const SCHEMA_PATH = path.join(REPO, 'deploy/config/env-schema.json');

export const CONSUMERS = ['api', 'render', 'layout'];
export const SOURCES = ['ci-api.env', 'ci-render.env', 'publish.env', 'hub', 'systemd-unit'];

// validate-env.py 的组：查哪个文件，叠加哪份中台文件。中台的变量只许在中台文件里（overlay_variables）。
export const SCHEMA_GROUPS = {
  api_managed: { source: 'ci-api.env', hubFor: ['api'], versionKey: true },
  api_publish: { source: 'publish.env', hubFor: ['api'], versionKey: false },
  render: { source: 'ci-render.env', hubFor: ['render', 'layout'], versionKey: true },
};
const VERSION_KEY = 'FBIF_CONFIG_SCHEMA_VERSION';

// topology.sh 只有 NAME=value 行，值里可以用前面行的 ${NAME}。
export function readTopology(text = fs.readFileSync(TOPOLOGY_PATH, 'utf8')) {
  const vars = {};
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^([A-Z][A-Z0-9_]*)=([^\s'"`$;|&]*(?:\$\{[A-Z][A-Z0-9_]*\}[^\s'"`$;|&]*)*)$/);
    if (!match) throw new Error(`topology.sh line ${index + 1}: expected NAME=value`);
    vars[match[1]] = expand(match[2], vars, `topology.sh line ${index + 1}`);
  }
  return vars;
}

export function expand(value, vars, where = 'value') {
  return value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_, name) => {
    if (!(name in vars)) throw new Error(`${where}: \${${name}} is not defined`);
    return vars[name];
  });
}

export function parseManifest(text = fs.readFileSync(MANIFEST_PATH, 'utf8')) {
  const rows = [];
  const seen = new Set();
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const where = `env-manifest.txt line ${index + 1}`;
    const fields = line.split(/\s+/);
    if (fields.length !== 5) throw new Error(`${where}: expected 5 columns`);
    const [name, consumer, source, required, fallback] = fields;
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`${where}: bad name`);
    const consumers = consumer.split(',');
    if (consumers.some(item => !CONSUMERS.includes(item))) throw new Error(`${where}: bad consumer`);
    if (!SOURCES.includes(source)) throw new Error(`${where}: bad source`);
    if (required !== 'yes' && required !== 'no') throw new Error(`${where}: required must be yes or no`);
    const key = `${name} ${source}`;
    if (seen.has(key)) throw new Error(`${where}: ${name} listed twice for ${source}`);
    seen.add(key);
    rows.push({ name, consumers, source, required: required === 'yes', default: fallback === '-' ? null : fallback });
  }
  return rows;
}

export function envSchema(rows = parseManifest(), topology = readTopology()) {
  const version = Number(topology.CONFIG_SCHEMA_VERSION);
  if (!Number.isInteger(version)) throw new Error('topology.sh: CONFIG_SCHEMA_VERSION must be an integer');
  const groups = {};
  for (const [group, { source, hubFor, versionKey }] of Object.entries(SCHEMA_GROUPS)) {
    const contract = rowsOf => Object.fromEntries(rowsOf.map(row => [row.name, { required: row.required }]));
    const variables = contract(rows.filter(row => row.source === source));
    if (versionKey && !variables[VERSION_KEY]?.required) throw new Error(`${group}: ${VERSION_KEY} must be required`);
    groups[group] = {
      allow_unknown: false,
      ...(versionKey ? { version_key: VERSION_KEY } : {}),
      variables,
      overlay_variables: contract(rows.filter(row => row.source === 'hub' && row.consumers.some(item => hubFor.includes(item)))),
    };
  }
  return { schema_version: version, groups };
}

// 一个变量一行，和手写时一样好读。
export function formatEnvSchema(schema) {
  const object = (entries, indent, render) => entries.length
    ? `{\n${entries.map(([key, value]) => `${indent}  ${JSON.stringify(key)}: ${render(value)}`).join(',\n')}\n${indent}}`
    : '{}';
  const contracts = (variables, indent) => object(Object.entries(variables), indent,
    contract => `{ ${Object.entries(contract).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(', ')} }`);
  const group = value => object(Object.entries(value), '    ', field => (
    typeof field === 'object' ? contracts(field, '      ') : JSON.stringify(field)));
  return `${object([
    ['schema_version', schema.schema_version],
    ['groups', schema.groups],
  ], '', value => (typeof value === 'object' ? object(Object.entries(value), '  ', group) : JSON.stringify(value)))}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const output = formatEnvSchema(envSchema());
  if (process.argv.includes('--write')) fs.writeFileSync(SCHEMA_PATH, output);
  else process.stdout.write(output);
}
