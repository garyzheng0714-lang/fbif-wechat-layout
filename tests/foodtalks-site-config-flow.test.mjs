import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { siteEngineConfig } from '../public/js/engine-config.js';

test('编辑器排每种输入都把排版配置、账号和本篇手改装进 RenderContext 交给模板', async () => {
  // WHY：模板只读传进来的这一份配置；编辑器控制层拼好的排版配置（host.engineConfig）必须原样到模板，
  // Word、Markdown、链接导入三条路一样。
  const host = await import('./helpers/editor-host.mjs');
  host.resetWorld();
  const engineConfig = { tip_title_color: '#123456', behavior: { params: {} } };
  const pack = { id: 'foodtalks-series', behaviorAccountName: 'FoodTalks' };
  const template = host.fakeTemplate();
  const editor = await host.openEditor(template, { engineConfig, windowProps: { _activeRulePack: pack } });
  assert.equal(await editor.api.handleBlocks({ title: '本篇', blocks: [{ k: 'p', text: '正文' }] }), true);
  await editor.api.handleFile(new File(['# 标题\n\n正文'], '稿子.md'));
  const kinds = new Set();
  for (const { kind, opts } of template.renders) {
    kinds.add(kind);
    assert.equal(opts.context.engineConfig, engineConfig, kind + ' 应拿到编辑器的排版配置');
    assert.equal(opts.context.pack, pack, kind + ' 应拿到当前账号');
    assert.ok(Object.isFrozen(opts.context), 'RenderContext 不得被模板改写');
  }
  assert.deepEqual([...kinds].sort(), ['blocks', 'md']);
});

test('editor-session.js: 当前文章由统一 session 激活，重排不直接 showPreview', async () => {
  // WHY：底部名片、正文页脚、复制层不能各自维护状态。当前文章必须由一个 session 统一激活，
  // 否则规则晚到时会出现左侧有名片、正文底部没有名片的分裂状态。
  const src = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  assert.match(src, /let _articleSession = null/, '编辑器应维护当前文章 session');
  assert.match(src, /async function buildArticleSession/, '编辑器应集中构建文章 session');
  assert.match(src, /function activateArticleSession/, '编辑器应集中激活当前文章');
  const rerender = src.slice(src.indexOf('async function _engineRerender'));
  assert.match(rerender, /buildArticleSession\(renderInput, result/, '重排应用本次固定输入重建 session');
  // 允许带第二参数：重排会把已解码的图片节点透传给激活，避免重排时图片闪一下。
  assert.match(rerender, /activateArticleSession\(session[,)]/, '重排应通过 session 激活预览');
  assert.doesNotMatch(src, /showBatchList|_batchResults|batch-upload/, '单篇产品不得保留不可达的批量队列');
});

test('editor-session.js: 上传前等待当前规则加载，避免 FoodTalks 底部区块漏渲', async () => {
  // WHY：用户打开页面后立刻上传时，/api/rules/active 可能还没回来；若不等待，正文会按
  // 无 bottom_blocks 的临时配置生成，左侧有名片但正文底部没有名片。
  const src = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  assert.match(src, /function\s+waitForActiveRuleConfigReady/, '编辑器必须有规则 ready 等待');
  assert.ok((src.match(/await waitForActiveRuleConfigReady\(/g) || []).length >= 2, '单篇/blocks 两条上传路径都要等待规则 ready');
  assert.match(
    src,
    /if \(!bodyOnly\) await waitForActiveRuleConfigReady\('blocks-upload'\)/,
    '粘贴纯文本只排正文，不能被规则加载挡住'
  );
  // 函数在 initApp 里（要用同一作用域的 logConv），取到它自己的收尾 `  }`。
  const waitStart = src.indexOf('async function waitForActiveRuleConfigReady');
  const waitFn = src.slice(waitStart, src.indexOf('\n  }\n', waitStart));
  assert.doesNotMatch(waitFn, /Promise\.race|3000/, '规则加载不得三秒后静默使用旧配置继续');
  assert.match(waitFn, /state !== 'resolved'/, '只有服务端确认的规则才能生成最终排版');
  assert.match(src, /addEventListener\(EDITOR_EVENTS\.rulesReady,/, '规则晚到时必须触发补渲染');
  const rerender = src.slice(src.indexOf('async function _engineRerender'));
  assert.match(rerender, /autofillAuthorCard: !!options\.autofillAuthorCard/, '普通重排不得默认覆盖用户手动替换的作者名片');
  assert.match(src, /_engineRerender\(\{ autofillAuthorCard: true \}\)/, '规则晚到补渲才允许重新自动补作者名片');
});

test('editor-session.js/templates: 底部区块渲染读取 session override，而不是碰运气读全局', async () => {
  // WHY：作者名片 override 只有进入当前文章 session 后才持久化；页脚构建必须显式使用该 session
  // 的 override，否则新稿第一次渲染会仍按旧全局值输出，正文底部漏名片。
  const session = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  assert.match(session, /bottomBlocksOverride: bottomBlocksState\.override/, 'session 应保存本篇底部 override');
  assert.match(
    session,
    /const footerCtx = renderContext\(\{ bottomBlocks: bottomBlocksState\.override,[^\n]*\n\s*const \{[^}]*\} = await loadBaseFooterHtml\(footerCtx,/,
    '构建页脚时应传入本篇 override'
  );

  const series = await readFile(
    new URL('../public/js/templates/foodtalks-series.js', import.meta.url),
    'utf8'
  );
  const fbif = await readFile(
    new URL('../public/js/templates/fbif.js', import.meta.url),
    'utf8'
  );
  const wechatFooter = await readFile(
    new URL('../public/js/templates/shared/wechat-bottom-footer.js', import.meta.url),
    'utf8'
  );
  assert.match(wechatFooter, /const override = context\.overrides\.bottomBlocks;/, '公众号底部区块骨架从本篇 RenderContext 取 override');
  assert.match(series, /renderBottomFooter\(opts\) \{[\s\S]*?renderWechatBottomFooter\(\{ isRepost: opts && opts\.isRepost, context: ctx \}, /, 'FoodTalks 系列页脚应经公众号底部区块骨架取 override');
  assert.match(fbif, /renderBottomFooter\(opts\) \{[\s\S]*?renderWechatBottomFooter\(\{ isRepost: opts && opts\.isRepost, context: rules\.context \}, /, '公众号页脚应经公众号底部区块骨架取 override');
});

test('engine.js: 本篇隐藏底部区域时不得 fallback 到旧 footer.html', async () => {
  // WHY：用户关闭“底部区域”时，空 HTML 是明确的“不要输出底部”，不是“模板没接管”。
  // 否则 engine 会把旧 footer.html 塞回来，预览和复制都违背所见即所得。
  const engine = await readFile(
    new URL('../public/js/engine.js', import.meta.url),
    'utf8'
  );
  const loadBaseFooter = engine.slice(
    engine.indexOf('function templateBottomFooter'),
    engine.indexOf('export async function loadBaseFooterHtml')
  );
  assert.match(loadBaseFooter, /res && typeof res === 'object'/, '模板返回对象时应视为已接管 footer');
  assert.match(loadBaseFooter, /html:\s*res\.html == null \? '' : String\(res\.html\)/, '对象返回的空 html 应被保留为空字符串');
  assert.doesNotMatch(loadBaseFooter, /const html = res && typeof res === 'object' \? res\.html : res/, '不得把对象 html 抽出后再用非空判断决定 fallback');
  assert.ok(
    loadBaseFooter.indexOf('if (res && typeof res ===') < loadBaseFooter.indexOf('const html = res;'),
    '对象接管分支必须早于字符串兼容分支'
  );
});

test('engine.js: 更多文章刷新必须沿用当前文章的底部可见性状态', async () => {
  // WHY：编辑更多文章只是更新卡片，不能偷偷恢复用户已经隐藏的底部区域。
  const host = await import('./helpers/editor-host.mjs');
  host.resetWorld();
  const articleMeta = { author: '本篇作者' };
  const template = host.fakeTemplate({
    render: (kind, payload) => ({
      lines: ['<section class="wx-p">正文</section>'],
      imgN: 0,
      headingN: 0,
      title: payload.title || '',
      articleMeta,
    }),
  });
  const editor = await host.openEditor(template);
  assert.equal(await editor.api.handleBlocks({ title: '本篇', lines: [] }), true);
  await host.waitFor(() => editor.events.some(event => event.name === 'fbif:article-session-activated'), { message: '文章没上屏' });

  const hidden = { blocks: { more_info: 'hide' } };
  await editor.api.setFooterVisibilityOverride(hidden);
  template.footerCalls.length = 0;
  assert.equal(await editor.api.updateMoreArticles([]), true);

  assert.ok(template.footerCalls.length > 0, '刷新更多文章应重新取本篇底部');
  const call = template.footerCalls.at(-1);
  assert.deepEqual(call.context.overrides.footerVisibility, hidden, '刷新更多文章应带本篇底部显隐');
  assert.deepEqual(call.articleMeta, articleMeta, '刷新更多文章应带本篇 articleMeta');
  assert.deepEqual(call.context.overrides.bottomBlocks, editor.api.getArticleSession().bottomBlocksOverride, '刷新更多文章应带本篇底部区块覆盖');
});

test('editor-session.js: 读取本地底部覆盖时必须迁移旧结构覆盖', async () => {
  // WHY：旧 bb.override 里的 enabled/order/块级 enabled 不能抢在作者默认前生效。
  const session = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  const read = session.slice(session.indexOf('function readStoredBottomBlocksOverride'), session.indexOf('function writeBottomBlocksOverride'));
  assert.match(read, /stripReadonlyOverride\(raw, frontendEditableBlockIDs\(module\)\)/, '读取本地 bottom override 必须先按 frontend_editable 块集合迁移');
  assert.match(session, /readStoredBottomBlocksOverride\(accountId\)/, '排这一篇时读的是迁移后的本地覆盖');
});

test('engine.js/editor-session.js: bottom_blocks 启用时不再被旧 footer_enabled 隐藏', async () => {
  // WHY：FoodTalks 系列的名片/BD/群二维码属于 modules.bottom_blocks，
  // 旧的隐藏 footer_enabled=false 只应用于静态 footer.html，不能把新版底部区块整段关掉。
  const engine = await readFile(
    new URL('../public/js/engine.js', import.meta.url),
    'utf8'
  ) + await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  assert.match(engine, /function\s+hasManagedBottomBlocksFooter/, 'engine 应识别托管底部区块');
  assert.match(engine, /footerEnabledFor\([\s\S]{0,220}_articleSession\.footerVisibilityOverride/, '统一 footer 开关必须读取当前文章的显隐覆盖');
  assert.match(engine, /visibilityOverrideHides\(override\.enabled\)\) return false/, '本文隐藏底部区域时必须优先于 bottom_blocks 默认显示');
  assert.match(
    engine,
    /return hasManagedBottomBlocksFooter\(ctx\) \|\| !!footerChecked/,
    'bottom_blocks 启用时应强制显示页脚区块'
  );
  assert.ok((engine.match(/isFooterEnabledForCurrentArticle\(\)/g) || []).length >= 3, '预览更新/更多文章/复制路径都要用统一 footer 开关');
});

test('editor-session.js: 恢复会话缺少 articleSession 时，底部开关仍刷新预览', async () => {
  // WHY：旧本地会话可能只恢复预览 HTML 缓存，没有完整 articleSession。
  // 此时左侧父级开关不能只更新内存状态，否则右侧预览会继续显示底部。
  const session = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  const setFooterVisibility = session.slice(
    session.indexOf('async function setFooterVisibilityOverride(next)'),
    session.indexOf('async function setArticleArtifactOverride(next)')
  );
  assert.match(session, /function\s+refreshFooterPreviewFromVisibility/, '编辑器应有无 session 时的预览刷新兜底');
  assert.match(setFooterVisibility, /if \(!_articleSession\) return refreshFooterPreviewFromVisibility\(\)/, '无 articleSession 时也必须立刻刷新右侧预览');
});

test('editor-session.js: 网站策略切换可更新当前文章原创/转载状态并重排', async () => {
  // WHY：左侧“原创/转载”是排版策略，不是纯视觉选中态；切换后必须复用现有 isRepost 链路。
  const session = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  assert.match(session, /async function setArticleStrategy\(isRepost\)/, '编辑器应暴露文章策略切换入口');
  assert.match(session, /_articleSession\.input\s*=\s*\{\s*\.\.\.\(_articleSession\.input \|\| \{\}\),\s*isRepost:\s*nextIsRepost,\s*manualStrategy\s*\}/, '策略切换应更新当前 session input 与手动策略');
  assert.match(session, /_lastRenderInput\s*=\s*\{\s*\.\.\._lastRenderInput,\s*isRepost:\s*nextIsRepost,\s*manualStrategy\s*\}/, '无完整 session 时也应更新 lastRenderInput 与手动策略');
  assert.match(session, /_isRepost\s*=\s*nextIsRepost/, '策略切换应同步本篇 repost 标记');
  assert.match(session, /await _engineRerender\(\)/, '策略切换后应重排当前文章');
  assert.match(session, /setArticleStrategy,/, '编辑器 API 应导出 setArticleStrategy');
});

test('fbif.js: 3 process entries read the rules from the RenderContext', async () => {
  const src = await readFile(
    new URL('../public/js/templates/fbif.js', import.meta.url),
    'utf8'
  );
  assert.match(src, /function rulesOf\(opts\) \{\s*const ctx = \(opts && opts\.context\) \|\| DEFAULT_CONTEXT;/, '规则只从 opts.context 取');
  assert.match(src, /processDocx\(\{[^}]*context[^}]*\}\) \{\s*const rules = rulesOf\(\{ context \}\);/, 'fbif processDocx 须从 context 取规则');
  assert.match(src, /processMd\(text, opts = \{\}\) \{\s*const rules = rulesOf\(opts\);/, 'fbif processMd 须从 context 取规则');
  assert.match(src, /processBlocks\(data, opts = \{\}\) \{\s*const rules = rulesOf\(opts\);/, 'fbif processBlocks 须从 context 取规则');
});

test('foodtalks-site.js: 3 process entries read the engine config from the RenderContext', async () => {
  const src = await readFile(
    new URL('../public/js/templates/foodtalks-site.js', import.meta.url),
    'utf8'
  );
  assert.match(src, /function engineConfigOf\(opts\) \{\s*return \(opts && opts\.context && opts\.context\.engineConfig\) \|\| \{\};/, '排版配置只从 opts.context 取');
  assert.match(src, /processDocx\([^)]*\.\.\.opts \}\) \{\s*const config = engineConfigOf\(opts\);/, 'foodtalks-site processDocx 须从 context 取 config');
  assert.match(src, /processMd[\s\S]{0,80}const config = engineConfigOf\(opts\);/, 'foodtalks-site processMd 须从 context 取 config');
  assert.match(src, /processBlocks[\s\S]{0,80}const config = engineConfigOf\(opts\);/, 'foodtalks-site processBlocks 须从 context 取 config');
});

test('FoodTalks 把规则参数和行为传进排版，按本篇设置决定方案、区块显隐、图片与顺序', () => {
  const behavior = { author_regex: '^署名[：:]', lists: { wechat_trailer_markers: ['尾标'] } };
  const fields = { html_lines: ['<p><img src="{{asset#article_logo}}"></p>'] };
  const blocks = { logo: { enabled: true, frontend_editable: true }, extra: { enabled: true }, hidden: { enabled: false } };
  const config = siteEngineConfig({
    flat: { tip_title_color: '#123456' },
    behavior,
    modules: { bottom_blocks: {
      schema_version: 2, active_preset_id: 'default',
      presets: [{ id: 'default', tip_mode: 'always', order: Object.keys(blocks), blocks }],
    } },
    footerState: { presetId: 'default', enabled: true, order: ['tip', 'extra', 'logo', 'hidden'], segments: { tip: 1, logo: 0 } },
    segmentFields: { logo: fields },
  });

  assert.equal(config.tip_title_color, '#123456');
  assert.deepEqual(config.behavior, behavior);
  assert.equal(config._bottomBlocksPresetId, 'default');
  assert.deepEqual(config._bottomBlocksOverride, {
    enabled: true,
    show_tip: true,
    order: ['extra', 'logo', 'hidden'],
    overrides: { logo: { enabled: false, fields }, extra: { enabled: true }, hidden: { enabled: false } },
  });
  assert.equal(config.modules.fbif_footer, undefined, '已退役的 fbif_footer 不再写入渲染配置');
});

test('本篇关闭底部时覆盖规则默认，正文里的提示声明、排序中的片段和单独勾选的片段都关闭', () => {
  const config = siteEngineConfig({
    flat: {},
    modules: {
      bottom_blocks: {
        schema_version: 2,
        enabled: true,
        active_preset_id: 'full',
        presets: [{
          id: 'full',
          tip_mode: 'always',
          order: ['logo', 'more_info'],
          blocks: { logo: { type: 'rich_html', enabled: true }, more_info: { type: 'rich_html', enabled: true } },
        }],
      },
    },
    footerState: {
      presetId: 'full',
      enabled: false,
      order: ['tip', 'logo'],
      segments: { tip: 1, more_info: 1 },
    },
  });
  assert.equal(config.modules.fbif_footer, undefined);
  assert.equal(config._bottomBlocksOverride.enabled, false);
  assert.equal(config._bottomBlocksOverride.show_tip, false);
  assert.deepEqual(config._bottomBlocksOverride.overrides, {
    logo: { enabled: false },
    more_info: { enabled: false },
  });
});

test('editor-session.js: 新文件和 URL blocks 导入都会通知站点清理当前文章覆盖', async () => {
  // WHY：BD 名片选择是本篇文章覆盖；新文件/URL 文章开始处理时必须清空，避免串稿。
  const src = await readFile(
    new URL('../public/js/editor-session.js', import.meta.url),
    'utf8'
  );
  assert.match(src, /dispatchArticleEvent\(EDITOR_EVENTS\.inputStarted,\s*\{\s*source:\s*'file'/, '文件上传路径应通知新输入开始');
  assert.match(src, /dispatchArticleEvent\(EDITOR_EVENTS\.inputStarted,\s*\{\s*source:\s*'blocks'/, 'URL blocks 路径应通知新输入开始');
});
