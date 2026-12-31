// render-service/render.mjs — 发布流水线建草稿用的排版（/render）：Block[] → 各渠道内联样式 HTML。
//
// 桩 globals 后 import 生产模块。账号表来自 rule-packs/registry.js（api/account_catalog.go 生成）。
// 这里只管取规则（每次现取、exact 快照、读不到时的兜底口径）、建这一篇的 RenderContext（render-context.js）；排正文之后的整条链
// （拼底部 → 站内素材补线上域名 → 公众号去外链 → 内联 → 按渠道归一）是 engine.js draftApiCopyHtml，
// 和网页复制同一套函数，复制目标 draftApi 与网页 paste 的不同写在 engine.js COPY_TARGETS。
// 渠道差异只能以参数进入 CHANNELS 表（docs/adr/2026-07-10-share-vs-isolate-boundary.md
// 四层模型），渲染主流程零 packId 字面量分支；渲染器之间不互相 import（红线 #19）。
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BrowserLikeDOMParser } from './dom-parser.mjs';
import { rendererBuild } from './service-shell.mjs';

// —— globals 桩必须先于渲染模块 import（模块顶层会读 window/localStorage）——
const realFetch = globalThis.fetch;
const storage = {
  getItem() { return null; },
  setItem() {},
  removeItem() {},
};
globalThis.window = {
  __APP_BUILD_INFO: { build: 'render-service' },
  localStorage: storage,
};
globalThis.localStorage = storage;
// mp-blocks / site-blocks 富文本块的 parseDoc 缺省路径依赖 DOMParser（浏览器原生）；Node 用照浏览器的那个补位。
globalThis.DOMParser = BrowserLikeDOMParser;
// 渲染模块内部的 fetch 都是相对路径（浏览器语境），Node 里一律按失败降级处理。
globalThis.fetch = async () => ({ ok: false, text: async () => '', json: async () => ({}) });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = process.env.PUBLIC_DIR || path.resolve(__dirname, '../public');
const RULES_API_ORIGIN = (process.env.RULES_API_ORIGIN || 'http://127.0.0.1:9000').replace(/\/$/, '');
// 页脚素材（Bobo 名片等）在规则里是站内相对路径，进公众号草稿/网站 CMS 前必须绝对化到线上域名。
const ASSET_ORIGIN = (process.env.ASSET_ORIGIN || 'https://fbifmp-layout.foodtalks.cn').replace(/\/$/, '');

const RENDERER_BUILD_SHA = await rendererBuild(PUBLIC_DIR);

const mod = (p) => import(pathToFileURL(path.join(PUBLIC_DIR, 'js', p)).href);

const { RULE_PACKS } = await mod('rule-packs/registry.js');
const templatesById = new Map();
for (const pack of Object.values(RULE_PACKS)) {
  if (!templatesById.has(pack.templateId)) {
    templatesById.set(pack.templateId, (await mod('templates/' + pack.templateId + '.js')).default);
  }
}

// —— 渠道参数表：每个 registry 账号一行，渲染主流程按表驱动，不写 if(packId===...) 散落分支 ——
//   rulesAccount          L3 规则账号（每次请求读取 /api/rules/active?account=<id>）
//   siteEngine            FoodTalks 渲染器按网站排版配置排（siteEngineConfig），页脚由 render() 内嵌
//                         （config.modules.bottom_blocks 主路径，红线 #20/#22）；公众号渲染器读规则原样
const CHANNELS = Object.freeze(Object.fromEntries(Object.entries(RULE_PACKS).map(([packId, pack]) => {
  const template = templatesById.get(pack.templateId);
  return [packId, Object.freeze({
    pack,
    template,
    rulesAccount: packId,
    siteEngine: template.copyTarget === 'foodtalks-cms',
  })];
})));

export const SUPPORTED_PACK_IDS = Object.freeze(Object.keys(CHANNELS));

const { draftApiCopyHtml } = await mod('engine.js');
const { effectiveAssetLibrary, findMissingBottomBlockAssets } = await mod('asset-library.js');
const { mpEngineConfig } = await mod('engine-config.js');
const { createRenderContext } = await mod('render-context.js');
const {
  DEFAULT_RULE_CONFIG, normalizeRuleConfig, activeRuleState, normalizeRuleBehaviorForRule,
} = await mod('rule-presets.js');
const { normalizeRuleBehavior } = await mod('rule-behavior.js');
const { FOODTALKS_SITE_ACCOUNT_ID, SITE_RULE_FALLBACK } = await mod('rule-defaults.gen.js');

function cloneRuleValue(value) {
  if (!value || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value));
}

// 规则数据是 L3 账号边界：behavior 按账号的规则族归一化（rule-presets.js normalizeRuleBehaviorForRule，
// 网页同一个）。网站 behavior 含顶层 *_regex 和 lists，若经 normalizeRuleBehavior（公众号 schema）
// 会被裁掉并注入 Mote actions。
function normalizeChannelBehavior(channel, value) {
  return normalizeRuleBehaviorForRule(value, { rule_account_id: channel.rulesAccount });
}

const FALLBACK_RULES = Object.freeze({
  fbif: () => ({
    config: normalizeRuleConfig(DEFAULT_RULE_CONFIG),
    behavior: normalizeRuleBehavior(undefined),
  }),
  // API 不可用时显式落网站口径，不携入 FBIF bottom_blocks /
  // article_footer_defaults。行为细节继续由 foodtalks-site 模板内的网站
  // fallback 常量托底，不 import 公众号渲染器（红线 #19）。
  'foodtalks-site': () => ({
    config: {
      ...normalizeRuleConfig(DEFAULT_RULE_CONFIG),
      ...SITE_RULE_FALLBACK[FOODTALKS_SITE_ACCOUNT_ID].config,
      modules: {
        mctoc: { enabled: false },
        bottom_blocks: { schema_version: 2, enabled: false, presets: [] },
        article_footer_defaults: { schema_version: 1, enabled: false, author_aliases: {}, profiles: [] },
      },
    },
    behavior: {},
  }),
});

export function fallbackRuleForPack(packId) {
  const channel = Object.prototype.hasOwnProperty.call(CHANNELS, packId) ? CHANNELS[packId] : null;
  const fallback = channel && FALLBACK_RULES[channel.pack.templateId];
  if (!fallback) throw new Error('未知渲染渠道：' + packId);
  return cloneRuleValue(fallback());
}

function stableJSONStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableJSONStringify).join(',') + ']';
  return '{' + Object.keys(value).sort().map(key =>
    JSON.stringify(key) + ':' + stableJSONStringify(value[key])
  ).join(',') + '}';
}

export function renderRuleConfigHash(config, behavior) {
  const payload = stableJSONStringify({ behavior, config });
  return 'sha256:' + createHash('sha256').update(payload).digest('hex');
}

function exactRuleEntry(channel, snapshot) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw Object.assign(new Error('exact 渲染缺少规则快照'), { status: 409 });
  }
  const accountID = String(snapshot.account_id || '');
  const presetID = String(snapshot.preset_id || '');
  const revision = Number(snapshot.revision);
  const configHash = String(snapshot.config_hash || '');
  if (accountID !== channel.rulesAccount || !presetID || !Number.isInteger(revision) || revision < 1) {
    throw Object.assign(new Error('规则快照身份与渲染渠道不匹配'), { status: 409 });
  }
  if (!snapshot.config || typeof snapshot.config !== 'object' || Array.isArray(snapshot.config) ||
      !snapshot.behavior || typeof snapshot.behavior !== 'object' || Array.isArray(snapshot.behavior)) {
    throw Object.assign(new Error('规则快照内容不完整'), { status: 409 });
  }
  const actualHash = renderRuleConfigHash(snapshot.config, snapshot.behavior);
  if (configHash !== actualHash) {
    throw Object.assign(new Error('规则快照 config_hash 不匹配'), { status: 409 });
  }
  const behavior = normalizeChannelBehavior(channel, snapshot.behavior);
  const preset = {
    id: presetID,
    version: revision,
    config_hash: configHash,
    raw_config: cloneRuleValue(snapshot.config),
    config: normalizeRuleConfig(snapshot.config),
    behavior,
  };
  return {
    at: Date.now(), preset, config: preset.config, behavior,
    source: 'snapshot', configHash,
  };
}

// 两渠道复制层用同一份主题 CSS（网页编辑器也内联 /css/wx-theme.css）。
const themeCSS = await readFile(path.join(PUBLIC_DIR, 'css', 'wx-theme.css'), 'utf8');

// 当前生效规则预设：每次渲染都从规则 API 读取，服务端是唯一真相源。
// 不做进程内缓存：运营保存并激活规则后，下一次 /api/render 必须立即生效。
// 拉取失败也不能用内置默认值伪装成功，否则会把错误版式写进正式草稿。
async function activeRulePreset(channel) {
  const account = channel.rulesAccount;
  const entry = { preset: null, config: {}, behavior: {}, source: 'server' };
  try {
    const resp = await realFetch(
      RULES_API_ORIGIN + '/api/rules/active?account=' + encodeURIComponent(account),
      {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!resp.ok) {
      throw new Error('HTTP ' + resp.status);
    }
    const data = await resp.json();
    if (!data || !data.preset || !data.preset.config) {
      throw new Error('响应缺少 preset.config');
    }
    entry.preset = {
      ...data.preset,
      raw_config: data.preset.config,
      config: normalizeRuleConfig(data.preset.config),
      behavior: normalizeChannelBehavior(channel, data.preset.behavior),
    };
    entry.config = entry.preset.config;
    entry.behavior = entry.preset.behavior;
    entry.configHash = data.preset.config_hash || renderRuleConfigHash(data.preset.config, data.preset.behavior || {});
    return entry;
  } catch (err) {
    throw Object.assign(
      new Error('无法读取最新激活规则（account=' + account + '）：' + String(err && (err.message || err))),
      { status: 503 },
    );
  }
}

// 该账号的规则原样 { preset, config, behavior }（网页同一个 activeRuleState）：config 是扁平参数，
// 原始 modules/image 已挂上。没有规则预设时为 null（模板按默认规则排）。
function channelRawRule(entry, scope) {
  if (!entry.preset) return null;
  const raw = entry.preset.raw_config;
  const modules = raw.modules;
  const library = effectiveAssetLibrary(modules?.asset_library, scope);
  if (library === modules?.asset_library) return activeRuleState(raw, entry.preset);
  // 只补本次发布渲染的上下文。模板读 raw_config，校验读扁平配置，快照及其哈希仍对应原规则。
  const config = { ...raw, modules: { ...modules, asset_library: library } };
  return activeRuleState(config, { ...entry.preset, raw_config: config });
}

// 网站渠道渲染 config：flat 参数 + behavior +
// 原始结构化 modules（bottom_blocks/asset_library 走 raw，normalizeRuleConfig 会丢它们）。
// 无 localStorage 单篇覆盖 → 服务端默认即最终态（页脚显隐由服务端 bottom_blocks.enabled 决定）。
function siteEngineConfig(flat, entry, { withFooter }) {
  const rawModules = (flat && typeof flat.modules === 'object') ? flat.modules : {};
  // mctoc 锚点 id 强制关：用户 2026-05-30 确认 FoodTalks 后台自己生成目录锚点，
  // 且 genMctocId 随机、开了输出不可复现。
  const modules = { ...rawModules, mctoc: { enabled: false } };
  if (withFooter === false) {
    // withFooter=false = 整组页脚不要：底部区块（bottom_blocks，含方案级 tip_mode）整块摘除。
    // 例外：正文带公众号导流尾被切时，行为层仍会补 tip（cutWechatTip 路径——版权声明不能随切尾丢失）。
    delete modules.bottom_blocks;
  }
  return { ...flat, behavior: entry.behavior || {}, modules };
}

// renderArticle({packId, title, source, blocks, isRepost, withFooter, ruleMode, ruleSnapshot, originalTitle, provenance, asWritten})
//   → { html, imgN, headingN, resolved_rule, renderer_build_sha, output_hash }
// blocks 契约 = api/article_blocks.go 的 Block JSON（/api/fetch-article、/api/html-to-blocks 的输出）。
// packId（默认 fbif）：registry 里的账号，按 CHANNELS 表选渲染器与渠道参数；未知 packId 显式 400。
// withFooter（默认开）：按生产规则 bottom_blocks 渲染整段页脚——与网页版人工排版同一数据源、
// 同一渲染器（公众号转载走 repost 预设：提示声明 + Bobo 名片等）。
// originalTitle：服务端抓回原文核验过正文后的原文真标题，FoodTalks 转载声明《》里用它（没有则用 title）。
// provenance：发布流程的原创/转载判定 {original, source}，FoodTalks 文末声明照它写（和 CMS 来源类型同一个判定）。
// asWritten：客户投稿（api/contrib_pipeline.go）照作者写的排，不切公众号导流尾、不补不改写文末声明、不删署名、
// 标题级别照作者选的（只对 FoodTalks 网站渲染器有意义，文章线不传）。
export async function renderArticle({
  packId = 'fbif', title, source, sourceName, author, blocks, isRepost = true, withFooter = true,
  ruleMode = 'latest', ruleSnapshot, originalTitle, provenance, asWritten = false,
} = {}) {
  const channel = Object.prototype.hasOwnProperty.call(CHANNELS, packId) ? CHANNELS[packId] : null;
  if (!channel) {
    throw Object.assign(new Error('暂只支持 packId=' + SUPPORTED_PACK_IDS.join(' / ') + '，收到：' + packId), { status: 400 });
  }
  if (!Array.isArray(blocks) || blocks.length === 0) {
    throw Object.assign(new Error('blocks 不能为空'), { status: 400 });
  }
  if (ruleMode !== 'latest' && ruleMode !== 'interactive' && ruleMode !== 'exact') {
    throw Object.assign(new Error('未知 ruleMode：' + ruleMode), { status: 400 });
  }
  const entry = ruleMode === 'exact'
    ? exactRuleEntry(channel, ruleSnapshot)
    : await activeRulePreset(channel);
  const { template } = channel;
  const rawRule = channelRawRule(entry, channel.rulesAccount);
  const flat = rawRule ? rawRule.config : entry.config;
  const engineConfig = channel.siteEngine
    ? siteEngineConfig(flat, entry, { withFooter })
    : mpEngineConfig({ flat, behavior: entry.behavior });
  const context = createRenderContext({ pack: channel.pack, rawRule, engineConfig });
  const result = template.processBlocks(
    { title: title || '', source: source || '', source_name: sourceName || '', author: author || '', blocks, original_title: originalTitle || '', provenance },
    { isRepost: isRepost !== false, asWritten: asWritten === true, withFooter: withFooter !== false, context },
  );
  // 复制层内联：网站按网站排版配置，公众号按扁平规则参数。
  const config = channel.siteEngine ? engineConfig : flat;
  if (withFooter !== false && config?.modules?.bottom_blocks) {
    const { bottom_blocks, asset_library } = config.modules;
    const presetId = channel.siteEngine ? result.footerPresetId : (isRepost === false ? 'original' : 'repost');
    const missing = findMissingBottomBlockAssets(bottom_blocks, config._bottomBlocksOverride, asset_library, channel.rulesAccount, { presetId });
    if (missing.length) {
      const detail = missing.map(m => `方案 ${m.presetId} 区块 ${m.blockId} 缺少可用素材 ${m.assetId}`).join('，');
      throw Object.assign(new Error(detail), { status: 422 });
    }
  }
  const html = draftApiCopyHtml(template, context, result, {
    isRepost: isRepost !== false,
    withFooter: withFooter !== false,
    themeCSS,
    config,
    assetOrigin: ASSET_ORIGIN,
  });
  const resolvedConfig = entry.preset?.raw_config || entry.config || {};
  const resolvedBehavior = entry.preset?.behavior || entry.behavior || {};
  const configHash = entry.configHash || renderRuleConfigHash(resolvedConfig, resolvedBehavior);
  return {
    html,
    imgN: result.imgN,
    headingN: result.headingN,
    ...(result.layoutNotice ? { layout_notice: result.layoutNotice } : {}),
    ...(channel.siteEngine && result.siteIsRepost && typeof result.articleMeta?.author === 'string'
      ? { original_author: result.articleMeta.author } : {}),
    resolved_rule: {
      account_id: channel.rulesAccount,
      preset_id: entry.preset?.id || 'builtin-fallback',
      revision: Number(entry.preset?.version || 0),
      config_hash: configHash,
      source: entry.source || 'default',
    },
    renderer_build_sha: RENDERER_BUILD_SHA,
    output_hash: 'sha256:' + createHash('sha256').update(html).digest('hex'),
  };
}
