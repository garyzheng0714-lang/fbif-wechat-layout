// render-service 网站渠道（packId=ft-default）契约 + fbif 当前金样防回归。
//
// WHY：/api/render 是资讯订阅发布流水线的机器排版出口，本文件守三条合同：
//   1. 网站渠道输出必须是「粘进 FoodTalks CMS（TinyMCE）能存活」的网站口径 HTML——
//      署名 #888888、外链保留、不做微信归一化、表格带 CMS 存活属性（红线 #24）；
//   2. 页脚走 config.modules.bottom_blocks 主路径（红线 #20/#22），素材引用解析 + 绝对化；
//   3. 网站渠道改动不许影响公众号（红线 #19）——fbif 输出与当前运营 golden 逐字节一致。
//
// 规则拉取用 fixture 桩（不调真实 API）：fixture 由本仓库 Go API 的默认种子 dump 而来
// （RULES_STORE_PATH 指向临时文件启动 `go run . -port <n>` 后 curl /api/rules/active）。
// golden/render-service-fbif.html 由 render.mjs + 同一 fixture + 同一样例生成，是当前公众号
// 运营合同的真值。样例 blocks 单一真相在 fixtures/render-service-sample-blocks.mjs。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const fbifRules = JSON.parse(await readFile(new URL('./fixtures/render-service-rules-fbif.json', import.meta.url), 'utf8'));
const wowFoodRules = { preset: { id: 'wowfood-default', version: 1,
  ...JSON.parse(await readFile(new URL('../api/testdata/rule-presets/wowfood-default.json', import.meta.url), 'utf8')) } };
const ftRules = JSON.parse(await readFile(new URL('./fixtures/render-service-rules-ft-default.json', import.meta.url), 'utf8'));
// 服务端默认种子的页脚是关的（enabled=false，由运营在规则后台开启）；生产 ft-default 的
// 运营态是开启的（页脚完整输出是用户 2026-05-31 裁定的产品合同）。测试要守的是
// 「页脚开启时 bottom_blocks 主路径正确渲染」，故桩里显式开启，模拟运营态。
ftRules.preset.config.modules.bottom_blocks.enabled = true;
fbifRules.preset.version = 1;
ftRules.preset.version = 1;
// 守网站 behavior 原始结构：这些字段不在公众号 normalizeRuleBehavior schema 里。
// 若 headless 路径误走公众号 normalizer，author_regex/lists 会被删除。
ftRules.preset.behavior.author_regex = '^\\s*(?:作者|署名)[：:]\\s*';
ftRules.preset.behavior.lists.wechat_trailer_markers = ['自定义网站尾标'];

// 规则拉取桩：必须在 import render.mjs 之前设置（render.mjs 顶层捕获 realFetch）。
// 按 account 分流并计数，守住「每次渲染现场读取最新激活规则」的用户合同。
const fetchedAccounts = [];
let liveFbifRules = fbifRules;
let liveFtRules = ftRules;
let liveFtSeriesRules = structuredClone(ftRules);
let failFtRules = false;
globalThis.fetch = async (url) => {
  const u = String(url);
  const account = (u.match(/[?&]account=([^&]+)/) || [])[1] || '';
  fetchedAccounts.push(account);
  if (account === 'fbif') return { ok: true, json: async () => liveFbifRules };
  if (account === 'ft-default' && failFtRules) {
    return { ok: false, status: 503, json: async () => ({ error: 'rules unavailable' }) };
  }
  if (account === 'ft-default') return { ok: true, json: async () => liveFtRules };
  if (account === 'ft-series') return { ok: true, json: async () => liveFtSeriesRules };
  if (account === 'wowfood') return { ok: true, json: async () => wowFoodRules };
  return { ok: false, json: async () => ({}) };
};

const {
  renderArticle, SUPPORTED_PACK_IDS, fallbackRuleForPack, renderRuleConfigHash,
} = await import('../render-service/render.mjs');
const { SAMPLE_ARTICLE } = await import('./fixtures/render-service-sample-blocks.mjs');

const golden = await readFile(new URL('./golden/render-service-fbif.html', import.meta.url), 'utf8');

test('Go/Node 规则 config_hash 使用同一份 canonical JSON 合同', () => {
  const got = renderRuleConfigHash(
    { footer: '<p>中文 & text</p>', nested: { z: 1, a: true } },
    { regex: '^作者' },
  );
  assert.equal(got, 'sha256:3a5ec985cf4d715ae701e4a67bdbc810e6a348a47803949d95cfe70faa061078');
});

test('latest：相邻两次请求都读取规则 API，第二次立即使用刚激活的新版本', async () => {
  const original = liveFtRules;
  const before = fetchedAccounts.length;
  const first = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' });
  const changed = structuredClone(original);
  changed.preset.version = first.resolved_rule.revision + 1;
  changed.preset.config.tip_title_color = '#7a1f5c';
  changed.preset.config_hash = renderRuleConfigHash(changed.preset.config, changed.preset.behavior);
  liveFtRules = changed;
  try {
    const second = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' });
    assert.equal(fetchedAccounts.length - before, 2, '两次渲染必须分别读取规则 API');
    assert.equal(second.resolved_rule.revision, changed.preset.version);
    assert.equal(second.resolved_rule.config_hash, changed.preset.config_hash);
    assert.equal(second.resolved_rule.source, 'server');
  } finally {
    liveFtRules = original;
  }
});

test('latest：规则 API 不可用时明确失败，不能用默认样式伪装成功', async () => {
  failFtRules = true;
  try {
    await assert.rejects(
      () => renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' }),
      error => error.status === 503 && /无法读取最新激活规则/.test(error.message),
    );
  } finally {
    failFtRules = false;
  }
});

const siteResult = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' });
const siteHtml = siteResult.html;

test('ft-default：输出网站口径特征（署名 #888888、h2 无 mctoc 锚点）', () => {
  // 网站署名 #888888 14px 斜体是 FoodTalks 编辑部原生口径（红线 #19：不是公众号 #396FBC）。
  assert.match(siteHtml, /<em><span style="font-size: 14px; color: #888888;">作者：张三<\/span><\/em>/,
    '作者行必须走网站署名口径');
  assert.doesNotMatch(siteHtml, /#396FBC/i, '公众号 Mote 蓝不得泄漏进网站输出');
  assert.match(siteHtml, /<h2 style="text-align: justify;">交易细节<\/h2>/, '标题走网站 h2 口径');
  // mctoc 锚点 id 强制关（用户 2026-05-30 确认 FoodTalks 后台自己生成目录锚点；genMctocId 随机，开了输出不可复现）。
  assert.doesNotMatch(siteHtml, /id="mctoc_/, 'FoodTalks 后台自己生成目录锚点，本工具不输出');
  assert.equal(siteResult.imgN, 1);
  assert.ok(siteResult.headingN >= 1);
});

test('ft-default：保留标题层级、正文富文本，并绑定图片与图注', async () => {
  const structuredResult = await renderArticle({
    packId: 'ft-default',
    title: '结构样本',
    source: '结构测试',
    blocks: [
      { k: 'h', level: 2, text: '一级章节' },
      { k: 'h', level: 3, text: '二级章节' },
      { k: 'h', level: 4, text: '三级章节' },
      {
        k: 'txt',
        runs: [
          { type: 'txt', text: '据', bold: true },
          { type: 'link', text: '外部报道', href: 'https://example.com/news/1' },
        ],
      },
      {
        k: 'img',
        src: 'https://img.example.com/foodtalks.jpg',
        w: '600',
        h: '338',
      },
      { k: 'cap', text: '图片来源：品牌官网' },
    ],
  });

  const { html } = structuredResult;
  assert.match(html, /<h2 style="text-align: justify;">一级章节<\/h2>/);
  assert.match(html, /<h3 style="text-align: justify;">二级章节<\/h3>/);
  assert.match(html, /<h4 style="text-align: justify;">三级章节<\/h4>/);
  assert.match(html, /<strong>据<\/strong>/, '正文加粗 run 必须进入最终 HTML');
  assert.match(
    html,
    /<a href="https:\/\/example\.com\/news\/1" target="_blank" rel="noopener">外部报道<\/a>/,
    '正文链接 run 必须进入最终 HTML',
  );
  assert.match(
    html,
    /<figure class="image">[\s\S]*<img[^>]*width="600"[^>]*class="mc-img"[\s\S]*<figcaption>[\s\S]*图片来源：品牌官网[\s\S]*<\/figcaption>[\s\S]*<\/figure>/,
    '图片与连续图注必须作为 FoodTalks 原生 figure/figcaption 输出',
  );
  assert.equal(structuredResult.imgN, 1);
  assert.equal(structuredResult.headingN, 3);
});

test('ft-default：原文的滑动图在网站上照旧一张张竖着排，图注里的「左右滑动查看」去掉（红线 50）', async () => {
  const { html, imgN } = await renderArticle({
    packId: 'ft-default',
    title: '设计一个持续生长的超级食物品牌',
    source: 'Design360',
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '品牌设计的逻辑亦由此生长。' }] },
      { k: 'img', src: 'https://img.example.com/a1.jpg', dataW: '1080', swipe: 1 },
      { k: 'img', src: 'https://img.example.com/a2.jpg', dataW: '1080', swipe: 1 },
      { k: 'img', src: 'https://img.example.com/a3.jpg', dataW: '1080', swipe: 1 },
      { k: 'cap', text: 'So Acai品牌视觉：以呈现超级食物本身为主' },
      { k: 'cap', text: '←向左滑动查看更多' },
      { k: 'txt', runs: [{ type: 'txt', text: '正文第二段。' }] },
      { k: 'img', src: 'https://img.example.com/b1.jpg', dataW: '1080' },
      { k: 'cap', text: '喜茶的周边（左右滑动查看）' },
    ],
  });
  assert.equal(imgN, 4);
  assert.doesNotMatch(html, /overflow-x/, '网站不排滑动图');
  assert.equal((html.match(/<img [^>]*src="https:\/\/img\.example\.com\//g) || []).length, 4, '四张图都在、一张张排');
  assert.match(html, /So Acai品牌视觉：以呈现超级食物本身为主/);
  assert.match(html, /喜茶的周边</);
  assert.doesNotMatch(html, /滑动查看/);
});

test('ft-default：原文单独一行的章节号「01」不进网站，下一行照常是小标题', async () => {
  const { html, headingN } = await renderArticle({
    packId: 'ft-default',
    title: '山姆悄悄布局了四家县级店',
    source: '零售圈',
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '不止山姆。盒马、奥乐齐、7-ELEVEN、麦德龙正在向县级市场渗透。' }] },
      { k: 'h', text: '01' },
      { k: 'h', text: '山姆布局四个县级市门店背后' },
      { k: 'txt', runs: [{ type: 'txt', text: '山姆的县级市布局，不是仓促跟风。' }] },
      { k: 'h', text: '2025' },
      { k: 'txt', runs: [{ type: 'txt', text: '后面不是标题的数字标题照旧。' }] },
    ],
  });
  assert.doesNotMatch(html, />01</);
  assert.match(html, /<h2 style="text-align: justify;">山姆布局四个县级市门店背后<\/h2>/);
  assert.match(html, />2025</);
  assert.equal(headingN, 2);
});

test('ft-default：公众号的斜体小字和段内换行写进 CMS 还能认的标签，原文字色不带', async () => {
  const { html } = await renderArticle({
    packId: 'ft-default',
    title: '世界茶叶简史',
    source: 'FBIF食品饮料创新',
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '温馨提示：这篇简史不简，大约3.2万字。', italic: true, color: '8f959e', fontSize: 14 }] },
      { k: 'txt', runs: [
        { type: 'txt', text: '直白：“' },
        { type: 'txt', text: '也就是谁白谁赢，谁的沫子先散谁输。', bold: true },
        { type: 'txt', text: '”' },
        { type: 'txt', text: '（杜长风教的小学生孙理说的，儿童演员陈尚均饰）', italic: true, color: '8f959e' },
      ] },
      { k: 'txt', runs: [
        { type: 'txt', text: '甲' },
        { type: 'txt', text: '\n' },
        { type: 'txt', text: '乙' },
      ] },
      // 2026-11-05「为什么日本人不反感预制菜？」：原文金色加粗的强调句，网站只留加粗
      { k: 'txt', runs: [{ type: 'txt', text: '工业食品表面上卖的是食物，而真正卖的是时间。', bold: true, color: 'b49361' }] },
    ],
  });
  assert.match(html, /<p style="text-align: justify;"><span style="font-size: 14px;"><em>温馨提示：这篇简史不简，大约3\.2万字。<\/em><\/span><\/p>/);
  assert.match(html, /<strong>也就是谁白谁赢，谁的沫子先散谁输。<\/strong>”<em>（杜长风教的小学生孙理说的，儿童演员陈尚均饰）<\/em><\/p>/);
  assert.match(html, /<p style="text-align: justify;"><strong>工业食品表面上卖的是食物，而真正卖的是时间。<\/strong><\/p>/);
  assert.doesNotMatch(html, /8f959e|b49361/i);
  assert.match(html, /<p style="text-align: justify;">甲<br>乙<\/p>/);
  assert.doesNotMatch(html, /<p style="text-align: justify;">甲<\/p>\n<p style="text-align: justify;"><br><\/p>\n<p style="text-align: justify;">乙<\/p>/);
});

test('ft-default：原文紧挨着的一列短句照原文排紧，前后段落照旧空一行（#338）', async () => {
  const line = (text, extra = {}) => ({ k: 'txt', runs: [{ type: 'txt', text }], ...extra });
  const { html } = await renderArticle({
    packId: 'ft-default',
    title: '中国茶叶的下一个10年',
    source: 'FBIF食品饮料创新',
    blocks: [
      line('那我心目中好的茶叶品牌，是什么样的？'),
      line('1. 品牌名：好听、好记'),
      line('2. 包装：设计好看、体验好', { tightBefore: true }),
      line('3. 讲人话', { tightBefore: true }),
      line('简单点，就是可口可乐怎么卖可乐、农夫山泉怎么卖水。', { blankBefore: true }),
    ],
  });
  const blank = '<p style="text-align: justify;"><br></p>';
  const para = text => `<p style="text-align: justify;">${text}</p>`;
  assert.ok(html.includes([
    para('那我心目中好的茶叶品牌，是什么样的？'), blank,
    para('1. 品牌名：好听、好记'),
    para('2. 包装：设计好看、体验好'),
    para('3. 讲人话'), blank,
    para('简单点，就是可口可乐怎么卖可乐、农夫山泉怎么卖水。'),
  ].join('\n')), html);
});

test('ft-default：headless 保留网站 behavior 的顶层正则与 lists，不走公众号 normalizer', async () => {
  const custom = await renderArticle({
    title: '网站原始 behavior',
    source: 'https://mp.weixin.qq.com/s/source',
    packId: 'ft-default',
    isRepost: true,
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '署名：李四' }] },
      { k: 'txt', runs: [{ type: 'txt', text: '正文保留' }] },
      { k: 'txt', runs: [{ type: 'txt', text: '自定义网站尾标' }] },
      { k: 'txt', runs: [{ type: 'txt', text: '这段必须被规则切掉' }] },
    ],
  });
  assert.match(custom.html, /<em><span style="font-size: 14px; color: #888888;">署名：李四<\/span><\/em>/,
    'author_regex 顶层字段必须保留');
  assert.match(custom.html, /正文保留/);
  assert.doesNotMatch(custom.html, /自定义网站尾标|这段必须被规则切掉/,
    'lists.wechat_trailer_markers 必须保留并生效');
  assert.doesNotMatch(custom.html, /wx-mote-author|#396FBC/i, '公众号 Mote 动作不得注入网站');
});

test('ft-default：自家稿 isRepost=false 仍切除微信导流尾', async () => {
  const original = await renderArticle({
    title: '印尼博士创业',
    source: 'https://mp.weixin.qq.com/s/1DgVTUgu0K-_h1gS0BnKWg',
    packId: 'ft-default',
    isRepost: false,
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '作者：Sage' }] },
      { k: 'txt', runs: [{ type: 'txt', text: '正文保留。' }] },
      { k: 'txt', runs: [{ type: 'txt', text: '提示：' }] },
      { k: 'txt', runs: [{ type: 'txt', text: '* 本文为FBIF原创，欢迎转发朋友圈；' }] },
      { k: 'cap', text: '/ 更多文章 /' },
      { k: 'txt', runs: [{ type: 'txt', text: '预览时标签不可点' }] },
    ],
  });
  assert.match(original.html, /正文保留/);
  assert.doesNotMatch(original.html, /欢迎转发朋友圈|更多文章|预览时标签不可点/,
    '进网站一律切尾，与 CMS 原创/转载无关');
});

// 2026-10-14：FBIF 转载常改标题，编辑会在 FoodTalks 后台把转载声明《》改回原文标题（#255/#274/#275/#277）。
// 服务端抓回原文核验过正文后带 originalTitle，声明里用它；正文标题不变。
test('ft-default：转载声明《》优先用服务端带来的原文真标题', async () => {
  const plain = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' });
  assert.match(plain.html, /《雀巢收购植物基品牌》/, '没有原文标题时沿用本稿标题');
  const retitled = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default', originalTitle: '雀巢宣布收购某植物基品牌｜对话' });
  assert.match(retitled.html, /《雀巢宣布收购某植物基品牌｜对话》/, '声明里用原文真标题');
  assert.doesNotMatch(retitled.html, /《雀巢收购植物基品牌》/, '不得再用 FBIF 改过的标题');
});

// 2026-10-30 #294：FBIF 号发的合作稿，公众号文末「* 本文为转载文章。」；网站文末原先写成 FBIF 原创。
// 发布流程交来原创/转载判定，文末声明照它写。
test('ft-default：文末声明照发布流程交来的原创/转载判定', async () => {
  const blocks = [
    { k: 'txt', runs: [{ type: 'txt', text: '正文。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '提示：' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '* 本文为转载文章。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '* FBIF投稿与商务合作，联系Bobo（微信：fbifmedia1）' }] },
  ];
  const base = { title: '第五届母婴营养研讨会', source: '', packId: 'ft-default', isRepost: true, blocks };
  const unnamed = await renderArticle({ ...base, provenance: { original: false } });
  assert.match(unnamed.html, /本文为转载文章《第五届母婴营养研讨会》/);
  assert.doesNotMatch(unnamed.html, /FoodInnovation）原创/);
  const named = await renderArticle({ ...base, provenance: { original: false, source: '晚点LatePost' } });
  assert.match(named.html, /本文为晚点LatePost原创《第五届母婴营养研讨会》/);
});

test('ft-default exact：只使用调用方固定的规则快照并回传可复现证据', async () => {
  const snapshot = {
    account_id: 'ft-default',
    preset_id: 'ft-default-v1',
    revision: 17,
    config: ftRules.preset.config,
    behavior: ftRules.preset.behavior,
  };
  snapshot.config_hash = renderRuleConfigHash(snapshot.config, snapshot.behavior);
  const fetchCountBefore = fetchedAccounts.length;
  const exact = await renderArticle({
    ...SAMPLE_ARTICLE,
    packId: 'ft-default',
    ruleMode: 'exact',
    ruleSnapshot: snapshot,
  });
  assert.deepEqual(exact.resolved_rule, {
    account_id: snapshot.account_id,
    preset_id: snapshot.preset_id,
    revision: snapshot.revision,
    config_hash: snapshot.config_hash,
    source: 'snapshot',
  });
  assert.equal(fetchedAccounts.length, fetchCountBefore, 'exact 模式不得再读取可能漂移的活动规则 API');
  assert.match(exact.renderer_build_sha, /\S/);
  assert.match(exact.output_hash, /^sha256:[0-9a-f]{64}$/);
});

test('ft-default exact：缺失或篡改规则指纹必须 409 fail closed', async () => {
  await assert.rejects(
    () => renderArticle({
      ...SAMPLE_ARTICLE,
      packId: 'ft-default',
      ruleMode: 'exact',
      ruleSnapshot: {
        account_id: 'ft-default', preset_id: 'ft-default-v1', revision: 17,
        config_hash: 'sha256:tampered', config: ftRules.preset.config, behavior: ftRules.preset.behavior,
      },
    }),
    error => error.status === 409 && /config_hash/.test(error.message),
  );
});

test('ft-default：规则 API 失败的离线基线也是网站口径', () => {
  const fallback = fallbackRuleForPack('ft-default');
  assert.equal(fallback.config.tip_title_color, '#01396a');
  assert.equal(fallback.config.image.width, 600);
  assert.equal(fallback.config.modules.mctoc.enabled, false);
  assert.equal(fallback.config.modules.bottom_blocks.enabled, false);
  assert.equal(fallback.config.modules.article_footer_defaults.enabled, false);
  assert.deepEqual(fallback.behavior, {}, '离线网站 behavior 不得注入公众号 actions');
  const fbifFallback = fallbackRuleForPack('fbif');
  assert.ok(Array.isArray(fbifFallback.behavior.actions), '公众号仍走原 normalizer');
});

test('ft-default：外链保留、不做微信归一化（粘贴目标是 CMS 不是微信编辑器）', () => {
  // 公众号渠道会把外链降纯文本（微信草稿过滤外链）；网站文章保留外链是正常形态，
  // 降级了反而破坏正文（这正是渠道差异必须参数化、不能共享后处理的原因）。
  assert.match(siteHtml, /<a href="https:\/\/example\.com\/news\/1" target="_blank" rel="noopener">外部报道<\/a>/,
    '网站渠道外链必须原样保留');
  // normalizeWechatRichHtml 会给所有 <img> 强制 max-width:100% !important 并误居中网站
  // 内联 logo（engine.js 对 copyTarget=foodtalks-cms 的模板因此整体跳过）；API 路径必须同语义。
  assert.doesNotMatch(siteHtml, /!important/, '出现 !important = 微信归一化泄漏进网站渠道');
  assert.match(siteHtml, /<img style="display: block; margin-left: auto; margin-right: auto; max-width: 100%; height: auto;" src="https:\/\/mmbiz\.qpic\.cn/,
    '正文图保持网站渲染器原样输出');
});

test('ft-default：页脚走 bottom_blocks 主路径，素材解析 + 绝对化，完整输出（红线 #20/#22）', () => {
  // 转载 tip：走正文流的两段式提示声明，原文链接来自 data.source。
  assert.match(siteHtml, /提示：/, 'tip 提示声明必须存在');
  assert.match(siteHtml, /不代表FoodTalks立场，转载请联系出处/, '转载声明文案来自服务端 behavior 模板');
  assert.match(siteHtml, /<a href="https:\/\/mp\.weixin\.qq\.com\/s\/sample-source"[^>]*>《雀巢收购植物基品牌》<\/a>/,
    'tip 内标题链接指向原文 URL');
  // 6 片段完整输出（用户 2026-05-31 裁定）：biz_coop / join_group / follow_account / logo / more_info。
  assert.match(siteHtml, /FoodTalks商务合作方案/, 'biz_coop 片段');
  assert.match(siteHtml, /加入微信群/, 'join_group 片段');
  assert.match(siteHtml, /关注公众号/, 'follow_account 片段');
  assert.match(siteHtml, /FoodTalks logo/, 'logo 片段');
  assert.match(siteHtml, /点击获取更多/, 'more_info 片段');
  // {{asset#ft_footer_bobo_card}} → /assets/fbif/bobo-card.webp → 绝对化到线上域名：
  // 站内相对路径粘进 CMS 必是死图，绝对化是发布方转存的前提。
  assert.match(siteHtml, /src="https:\/\/fbifmp-layout\.foodtalks\.cn\/assets\/fbif\/bobo-card\.webp"/,
    '素材占位符解析 + 相对路径绝对化必须在 API 路径生效');
  assert.doesNotMatch(siteHtml, /\{\{asset[#:]/, '不得有未解析的素材占位符');
});

test('ft-default：withFooter=false 摘除整组页脚（bottom_blocks + tip 片段）', async () => {
  const { html } = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default', withFooter: false });
  assert.doesNotMatch(html, /FoodTalks商务合作方案|加入微信群|点击获取更多/, '底部区块不得输出');
  assert.doesNotMatch(html, /提示：/, 'tip 片段开关挂在页脚库上，withFooter=false 一并摘除');
  assert.match(html, /雀巢宣布收购某植物基品牌/, '正文不受影响');
});

// ── 表格 CMS 存活（红线 #24，真值审计 foodtalks.cn/news/62475 + TinyMCE 沙盒实测）──
// FoodTalks CMS 粘贴会剥光 table/td 的内联样式与 colgroup，只保留 HTML 属性
// （border/cellpadding/align/bgcolor/width）与内容层（strong、img 的属性和 style）。
// 这里用模拟清洗器复演该行为（同 tests/table-renderer-shared.test.mjs 的审计口径），
// 断言清洗后关键视觉仍有属性层兜底——守的是「发布后表头不褪色、格子不歪」这一结果。
function simulateFoodTalksCmsWash(html) {
  return html
    .replace(/<colgroup>[\s\S]*?<\/colgroup>/gi, '')
    .replace(/<(table|td|th|tr)\b([^>]*)>/gi, (m, tag, attrs) =>
      '<' + tag + attrs.replace(/\s+style="[^"]*"/gi, '') + '>');
}

test('ft-default：表格 CMS 存活开关沿 headless 路径传到 shared/table-renderer（红线 #24）', () => {
  assert.match(siteHtml, /<table border="1" cellpadding="8" /, 'outerBorder+cmsSurvival：table 属性层');
  assert.match(siteHtml, /<td align="center" bgcolor="#01396a" style="[^"]*"><strong>品类<\/strong><\/td>/,
    '表头格：align/bgcolor 属性 + strong 内容层（与 style 双写）');
  const washed = simulateFoodTalksCmsWash(siteHtml);
  assert.match(washed, /<table border="1" cellpadding="8"/, '清洗后 border/cellpadding 属性存活');
  assert.match(washed, /<td align="center" bgcolor="#01396a"><strong>品类<\/strong><\/td>/,
    '清洗后表头仍居中、有底色标记、文字加粗');
  assert.match(washed, /<td align="center">植物基饮料<\/td>/, '清洗后正文格仍居中');
});

// 客户投稿交给渲染服务的整份请求，由 Go 测试 TestContribRenderRequestSample 照 contribRenderRequest 写出（红线 55）。
test('客户投稿：带表格的稿排出网站表格，表头、加粗、段内换行、链接、空格子都在', async () => {
  const req = JSON.parse(await readFile(new URL('../api/testdata/contrib-render-request.json', import.meta.url), 'utf8'));
  const { html } = await renderArticle(req);
  const td = '<td align="center" bgcolor="#01396a" style="[^"]*">';
  assert.match(html, new RegExp(`<table border="1" cellpadding="8" [^>]*><tbody><tr>${td}<strong>排名</strong></td>${td}<strong>公司 &lt;名称&gt;</strong></td>`));
  assert.match(html, /<td align="center" style="[^"]*"><strong>雀巢<\/strong><br><a href="https:\/\/example\.com\/n\?a=1&amp;b=2" target="_blank" rel="noopener">官网<\/a><\/td><td align="center" style="[^"]*"><br><\/td><\/tr><\/tbody><\/table>/);
  assert.ok(html.indexOf('</table>') < html.indexOf('表后一段'), '表格在表后那段前面');
});

// 2026-12-03 投稿复刻 foodtalks.cn 真文章：列表、四级标题、视频、合并格子都要排出来（红线 55）。
test('客户投稿：列表排成真列表、四级标题、视频带封面接说明、合并格子照 HTML 写', async () => {
  const req = JSON.parse(await readFile(new URL('../api/testdata/contrib-render-request.json', import.meta.url), 'utf8'));
  const { html } = await renderArticle(req);
  assert.match(html, /<ul><li>无序一项<\/li><li>无序二项，<strong>加粗<\/strong><\/li><\/ul>/, '连着的无序项并成一个 ul，项与项之间不插空行');
  assert.match(html, /<ol><li>有序一项<\/li><li><a href="https:\/\/example\.com\/li\?a=1&amp;b=2" target="_blank" rel="noopener">有序二项链接<\/a><\/li><\/ol>/);
  assert.match(html, /<\/ol>\n<p style="text-align: justify;"><br><\/p>\n<ul><li>ordered 为假等于不写<\/li><\/ul>/, '有序换无序是另一个列表');
  assert.match(html, /<h4 style="text-align: justify;">\(1\)三级 &lt;小标题&gt;<\/h4>/);
  assert.match(html, /<h3 style="text-align: justify;">1\. 细分<\/h3>/, '作者标的级别照用');
  assert.match(html, /<video src="https:\/\/contrib\.invalid\/video\/vid_clip01" poster="https:\/\/contrib\.invalid\/img\/img_poster01"[^>]*controls[^>]*><\/video><\/p>\n<p style="text-align: center;"><span style="font-size: 12px; color: #888888;">视频说明<\/span><\/p>/);
  assert.match(html, /<td colspan="2" align="center" bgcolor="#01396a"[^>]*><strong>合并表头<\/strong><\/td>/);
  assert.match(html, /<td rowspan="2" align="center"[^>]*>伸两行<\/td><td[^>]*>b<\/td><td[^>]*>c<\/td><\/tr><tr><td[^>]*>e<\/td><td[^>]*>f<\/td><\/tr>/, '被盖住的格子不列');
  assert.match(html, /<td colspan="3" rowspan="2" align="center"[^>]*>整行伸两行<\/td><\/tr><tr><\/tr><\/tbody>/, '整行被盖住的行是空行');
});

// 2026-12-03 投稿复刻 news/7398、7399：文末「本文为中国企业家杂志…原创《…》」被改写成 FBIF 原创、链接丢了，
// 后面的商务合作、加群、二维码、「点击获取更多」整段被当公众号导流尾切掉。投稿照作者写的排，一段不少（红线 55）。
test('客户投稿：作者写的文末声明和后面的商务合作、加群、二维码原样留着，不改写成 FBIF 原创', async () => {
  const blocks = [
    { k: 'txt', runs: [{ type: 'txt', text: '本文为中国企业家杂志原创，作者：梁宵，编辑：米娜，转载请联系出处。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '来源：中国企业家杂志' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '提示：', bold: true }] },
    { k: 'txt', runs: [
      { type: 'txt', text: '*本文为中国企业家杂志（ID：iceo-com-cn）原创' },
      { type: 'link', text: '《对话波士顿咨询章一博》', href: 'https://mp.weixin.qq.com/s/-pIfP1OqAX9RJsZ8D_ZNTw' },
      { type: 'txt', text: '，不代表FoodTalks立场，转载请联系出处。' },
    ] },
    { k: 'txt', runs: [
      { type: 'txt', text: '*资讯投稿与商务合作，请查看“' },
      { type: 'link', text: 'FoodTalks商务合作方案', href: 'https://www.foodtalks.cn/news/30752' },
      { type: 'txt', text: '”，并联系Bobo。' },
    ] },
    { k: 'txt', runs: [{ type: 'txt', text: '加入微信群', bold: true }] },
    { k: 'img', src: 'https://contrib.invalid/img/img_qr', dataW: '1000', dataH: '445' },
    { k: 'txt', runs: [{ type: 'txt', text: '关注公众号', bold: true }] },
    { k: 'img', src: 'https://contrib.invalid/img/img_follow', dataW: '1001', dataH: '367' },
    { k: 'txt', runs: [{ type: 'txt', text: '点击获取更多' }, { type: 'link', text: '全球食品资讯', href: 'https://www.foodtalks.cn/' }] },
  ];
  const base = { title: '对话波士顿咨询章一博', source: '', blocks, isRepost: false, withFooter: false, packId: 'ft-default',
    ruleMode: 'latest', provenance: { original: false, source: '示例食品有限公司' } };
  const { html } = await renderArticle({ ...base, asWritten: true });
  assert.match(html, /\*本文为中国企业家杂志（ID：iceo-com-cn）原创<a href="https:\/\/mp\.weixin\.qq\.com\/s\/-pIfP1OqAX9RJsZ8D_ZNTw" target="_blank" rel="noopener">《对话波士顿咨询章一博》<\/a>，不代表FoodTalks立场/, '声明和链接原样');
  assert.doesNotMatch(html, /FBIF食品饮料创新|FoodInnovation/, '不改写成 FBIF 原创');
  assert.equal((html.match(/提示：/g) || []).length, 1, '「提示：」只排一次');
  for (const kept of ['本文为中国企业家杂志原创，作者：梁宵，编辑：米娜', '来源：中国企业家杂志', 'FoodTalks商务合作方案', '加入微信群', 'img_qr', '关注公众号', 'img_follow', '全球食品资讯']) {
    assert.ok(html.includes(kept), `${kept} 要留着`);
  }
  // 文章线（不带 asWritten）照旧切尾、按发布流程的判定写声明。
  const article = await renderArticle(base);
  assert.doesNotMatch(article.html, /img_qr|全球食品资讯/);
});

// 2026-12-31 运营参考 news/63680：客户投稿资讯补顶部原创署名行和底部「提示：」+ 网站常规拖尾（不加免责声明句），
// 同时保留 asWritten 语义（不切/改写作者正文、不重复叠头尾）；客户快讯（withFooter: false）不加头尾。
test('客户投稿资讯：按 news/63680 补顶部署名与底部「提示：」+ 常规拖尾，不加免责声明且支持防重复', async () => {
  const { config, behavior } = JSON.parse(await readFile(new URL('../api/testdata/rule-presets/ft-default-v1.json', import.meta.url), 'utf8'));
  const makeSnapshot = (mut) => {
    const c = structuredClone(config);
    const b = structuredClone(behavior);
    if (mut) mut(c, b);
    return {
      account_id: 'ft-default',
      preset_id: 'ft-default-v1',
      revision: 25,
      config: c,
      behavior: b,
      config_hash: renderRuleConfigHash(c, b),
    };
  };
  const snapshot = makeSnapshot();
  const renderContrib = (blocks, opts = {}) => renderArticle({
    title: '叮咚买菜“许愿式”选品走红',
    source: '',
    blocks,
    isRepost: false,
    withFooter: true,
    asWritten: true,
    packId: 'ft-default',
    ruleMode: 'exact',
    ruleSnapshot: snapshot,
    provenance: { original: false, source: '叮咚买菜' },
    ...opts,
  });

  // 1. 无作者署名（对照 news/63680 顶部与底部红框）
  const plain = await renderContrib([
    { k: 'txt', runs: [{ type: 'txt', text: '近日，叮咚买菜披露，2026年平台已累计收到用户愿望3000余条。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '随着跨年临近，叮咚买菜还将发起新一轮商品许愿征集。' }] },
  ]);
  assert.match(
    plain.html,
    /^<p style="text-align: justify;"><em><span style="font-size: 14px; color: #888888;">本文为叮咚买菜原创，转载请联系出处。<\/span><\/em><\/p>\n<p style="text-align: justify;"><br><\/p>\n<p style="text-align: justify;">近日，叮咚买菜披露/,
    '顶部应输出 14px #888888 斜体原创署名行并空一行接正文',
  );
  assert.match(
    plain.html,
    /<p style="text-align: justify;"><strong><span style="color: #01396a;"><em><span style="font-size: 14px;">提示：<\/span><\/em><\/span><\/strong><\/p>\n<p style="text-align: left;"><em><span style="color: #7f7f7f; font-size: 14px;">\*<a[^>]*>资讯投稿<\/a>欢迎点击提交/,
    '底部应输出蓝色粗斜体「提示：」并紧接商务合作行（中间无空行、无免责声明句）',
  );
  assert.doesNotMatch(plain.html, /不代表FoodTalks立场/, '客户投稿底部不加「不代表FoodTalks立场」免责声明');
  for (const want of ['bobo-card.webp', '加入微信群', 'FBIF_Lemon', '关注公众号', 'FoodTalks logo', '点击获取更多']) {
    assert.ok(plain.html.includes(want), `底部常规拖尾缺少 ${want}`);
  }

  // 2. 带作者署名（及去重「作者：」前缀）
  const withAuthor = await renderContrib(
    [{ k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] }],
    { author: '张晓荣' },
  );
  assert.match(withAuthor.html, /^<p style="text-align: justify;"><em><span style="font-size: 14px; color: #888888;">本文为叮咚买菜原创，作者：张晓荣，转载请联系出处。<\/span><\/em><\/p>/);
  const prefixedAuthor = await renderContrib(
    [{ k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] }],
    { author: '作者：张晓荣。' },
  );
  assert.match(prefixedAuthor.html, /本文为叮咚买菜原创，作者：张晓荣，转载请联系出处。/);
  assert.doesNotMatch(prefixedAuthor.html, /作者：作者：/);

  // 3. 正文开头已自带署名/原创声明（含加粗写法）时不重复补顶部
  const ownOpening = await renderContrib([
    { k: 'txt', runs: [{ type: 'txt', text: '本文为叮咚买菜原创，编辑：小明，转载请联系出处。', bold: true }] },
    { k: 'txt', runs: [{ type: 'txt', text: '正文内容。' }] },
  ], { author: '张晓荣' });
  assert.equal((ownOpening.html.match(/本文为叮咚买菜原创/g) || []).length, 1, '正文开头已有原创声明时不重复补顶部');
  assert.match(ownOpening.html, /加入微信群/, '开头去重不影响底部常规拖尾');

  // 4. 正文末尾已自带 FoodTalks 拖尾时不重复叠第二份拖尾与「提示：」
  const ownFooter = await renderContrib([
    { k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '提示：', bold: true }] },
    { k: 'txt', runs: [{ type: 'txt', text: '*本文为中国企业家杂志原创，不代表FoodTalks立场，转载请联系出处。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '*资讯投稿与商务合作，请查看“FoodTalks商务合作方案”，并联系Bobo。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '加入微信群', bold: true }] },
    { k: 'txt', runs: [{ type: 'txt', text: '关注公众号', bold: true }] },
  ]);
  assert.equal((ownFooter.html.match(/提示：/g) || []).length, 1, '已有「提示：」时不重复输出');
  assert.equal((ownFooter.html.match(/加入微信群/g) || []).length, 1, '末尾已有 FoodTalks 拖尾时不重复追加');

  // 4b. 正文末尾只自带了「提示：」版权句、没有网站拖尾时，不重复「提示：」，正常追加底部常规拖尾
  const ownTipOnly = await renderContrib([
    { k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '提示：', bold: true }] },
    { k: 'txt', runs: [{ type: 'txt', text: '*本文为示例公司原创，未经授权禁止转载。' }] },
  ]);
  assert.equal((ownTipOnly.html.match(/提示：/g) || []).length, 1, '自带「提示：」时不重复输出');
  assert.match(ownTipOnly.html, /未经授权禁止转载。[\s\S]*资讯投稿[\s\S]*加入微信群/, '自带「提示：」后照常接底部常规拖尾');

  // 5. 正文中段提及商务合作方案但文末无拖尾时，仍正常追加底部拖尾
  const longBody = [
    { k: 'txt', runs: [{ type: 'txt', text: '回顾去年参与FoodTalks商务合作方案的经历，品牌获得了广泛关注。' }] },
    ...Array.from({ length: 12 }, (_, idx) => ({ k: 'txt', runs: [{ type: 'txt', text: `第${idx + 2}段正文内容。` }] })),
  ];
  const mentionInMiddle = await renderContrib(longBody);
  assert.match(mentionInMiddle.html, /提示：/);
  assert.match(mentionInMiddle.html, /加入微信群/);

  // 6. 客户快讯（withFooter: false）不加顶部署名、不加「提示：」、不加底部拖尾
  const flash = await renderContrib(
    [{ k: 'txt', runs: [{ type: 'txt', text: '12月31日，示例品牌推出新品。' }] }],
    { withFooter: false, author: '张晓荣' },
  );
  assert.doesNotMatch(flash.html, /本文为叮咚买菜原创|提示：|加入微信群|bobo-card/);

  // 7. 规则后台关闭 bottom_blocks 时，底部不输出「提示：」与拖尾，顶部署名照常保留
  const disabledFooter = await renderContrib(
    [{ k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] }],
    { ruleSnapshot: makeSnapshot((c) => { c.modules.bottom_blocks.enabled = false; }) },
  );
  assert.match(disabledFooter.html, /本文为叮咚买菜原创，转载请联系出处。/);
  assert.doesNotMatch(disabledFooter.html, /提示：|加入微信群|bobo-card/);

  // 8. 规则后台的提示开关只管系统补的那行：作者自己写的「提示：」声明照原样留着（asWritten 不动内容）。
  //    开页脚以前投稿不读 bottom_blocks，怎么设都丢不了；开了以后改成仅转载、不显示或关掉整段拖尾，
  //    作者写的两行曾跟着系统那行一起被摘掉（2026-12-31 审 #233 时实跑发现）。
  const ownNotice = [
    { k: 'txt', runs: [{ type: 'txt', text: '正文第一段。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '正文第二段。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '提示：', bold: true }] },
    { k: 'txt', runs: [{ type: 'txt', text: '*本文为示例公司原创，未经授权禁止转载。' }] },
  ];
  const tipSettings = [
    ['提示声明改成仅转载', (c) => { c.modules.bottom_blocks.presets[0].tip_mode = 'repost_only'; }, true],
    ['提示声明改成不显示', (c) => { c.modules.bottom_blocks.presets[0].tip_mode = 'never'; }, true],
    ['关掉整段拖尾', (c) => { c.modules.bottom_blocks.enabled = false; }, false],
  ];
  for (const [setting, mut, footerStays] of tipSettings) {
    const kept = await renderContrib(ownNotice, { ruleSnapshot: makeSnapshot(mut) });
    assert.match(kept.html, /提示：[\s\S]*未经授权禁止转载。/, `${setting}：作者自己写的「提示：」声明不能丢`);
    assert.equal((kept.html.match(/提示：/g) || []).length, 1, `${setting}：系统不另补「提示：」`);
    assert.equal(/加入微信群/.test(kept.html), footerStays, `${setting}：拖尾照后台设置`);
    // 系统补的那行仍归开关管：没有自带声明的稿，关了提示就不出「提示：」。
    const plainBody = await renderContrib(ownNotice.slice(0, 2), { ruleSnapshot: makeSnapshot(mut) });
    assert.doesNotMatch(plainBody.html, /提示：/, `${setting}：系统补的「提示：」仍照开关不出`);
  }
});

// 2026-12-03 投稿复刻 news/7401：「“必胜”(Kitto Katsu)谐音」只把右半边括号换成全角，成了「(Kitto Katsu）谐音」。
test('ft-default：成对的半角括号一起换全角或都不换，跨加粗片段也配对', async () => {
  const para = runs => renderArticle({ title: 't', source: '', packId: 'ft-default', isRepost: false, withFooter: false,
    asWritten: true, blocks: [{ k: 'txt', runs }] });
  const one = await para([{ type: 'txt', text: '借品牌名与“必胜”(Kitto Katsu)谐音，营收(百万美元)，雀巢 Nestle (NESN) Inc 上市。' }]);
  assert.match(one.html, /“必胜”（Kitto Katsu）谐音/);
  assert.match(one.html, /营收（百万美元）/);
  assert.match(one.html, /Nestle \(NESN\) Inc/, '两边都不挨中文的一对留半角');
  const split = await para([{ type: 'txt', text: '品牌(' }, { type: 'txt', text: 'Kitto Katsu', bold: true }, { type: 'txt', text: ')' }]);
  assert.match(split.html, /品牌（<strong>Kitto Katsu<\/strong>）/);
});

const paragraph = (text, style) => ({ k: 'txt', runs: [{ type: 'txt', text, ...style }] });
const reprint = (blocks, options = {}) => renderArticle({
  title: '试排', packId: 'ft-default', isRepost: true, withFooter: false,
  provenance: { original: false, source: '示例媒体' }, blocks, ...options,
});

test('食品资讯公众号转排时，FoodTalks 仅有投稿行也要换成公众号自己的提示', async () => {
  const { config, behavior } = JSON.parse(await readFile(new URL('../api/testdata/rule-presets/foodtalks-mp-default.json', import.meta.url)));
  const ruleSnapshot = {
    account_id: 'foodtalks-mp', preset_id: 'foodtalks-mp-default', revision: 1,
    config, behavior, config_hash: renderRuleConfigHash(config, behavior),
  };
  const { html } = await renderArticle({
    packId: 'foodtalks-mp', ruleMode: 'exact', ruleSnapshot,
    blocks: [
      paragraph('这是正文。'),
      { k: 'txt', runs: [
        { type: 'link', text: '资讯投稿', href: 'https://mp.foodtalks.cn/' },
        { type: 'txt', text: '欢迎点击提交，商务合作请查看“FoodTalks商务合作方案”，并联系Bobo。' },
      ] },
      paragraph('后续推广'),
    ],
  });
  assert.doesNotMatch(html, /欢迎点击提交|后续推广/);
  assert.match(html, /这是正文。/);
  assert.match(html, /投稿与商务合作请在后台回复/);
});

test('FoodTalks 转载：导语两侧的装饰引号合入原段，保留加粗和链接，标题计数只算真标题', async () => {
  const blocks = [
    { k: 'img', src: 'https://example.org/cover.jpg' },
    { k: 'h', text: '“' },
    { k: 'txt', runs: [{ type: 'txt', text: '这款新品，', bold: true }, { type: 'link', href: 'https://example.org/item', text: '你尝过吗？' }] },
    paragraph('”', { fontSize: 45 }), { k: 'h', text: '风味的由来' }, paragraph('产品介绍。'),
  ];
  const original = structuredClone(blocks);
  const { html, headingN } = await reprint(blocks);
  assert.match(html, /“<strong>这款新品，<\/strong><a href="https:\/\/example.org\/item"[^>]*>你尝过吗？<\/a>”<\/p>/);
  assert.doesNotMatch(html, /45px/);
  assert.equal(headingN, 1);
  assert.deepEqual(blocks, original);
  const other = await reprint([blocks[1], blocks[2], paragraph('第二段。'), blocks[3]]);
  assert.match(other.html, /“<\/h2>/, '多段引文不合并');
});

test('FoodTalks 转载：星标、加群和配图去掉，后面的署名与版权保留，前面的资料来源不动', async () => {
  const blocks = [
    ...Array.from({ length: 16 }, () => paragraph('正文。')),
    paragraph('资料来源：'), paragraph('1. 行业报告'), paragraph('2. 年度公告'),
    paragraph('亲爱的读者朋友，记得星标“示例媒体”公众号，及时接收文章！'),
    { k: 'img', src: 'https://example.org/follow.jpg' }, { k: 'img', src: 'https://example.org/qr.jpg' },
    { k: 'cap', text: '添加小助理' }, { k: 'cap', text: '进示例媒体社群' }, { k: 'cap', text: '获取最新行业资讯' },
    paragraph('| 作者：小周'), paragraph('| 审核：小王'), paragraph('版权声明：保留全部权利。'), paragraph('END'),
  ];
  const { html } = await reprint(blocks);
  assert.match(html, /本文为示例媒体原创，作者：小周，转载请联系出处/);
  assert.equal(html.split('小周').length, 2);
  for (const part of ['资料来源', '行业报告', '年度公告', '版权声明：保留全部权利。']) assert.ok(html.includes(part), part);
  assert.doesNotMatch(html, /星标|小助理|社群|最新行业资讯|follow\.jpg|qr\.jpg|小王|END/);
  const submitted = await reprint(blocks, { asWritten: true, isRepost: false });
  assert.match(submitted.html, /星标/);
  assert.match(submitted.html, /qr\.jpg/);
  const continued = await reprint([...blocks, paragraph('资料来源：'), paragraph('另有来源。')]);
  assert.match(continued.html, /qr\.jpg/);
  assert.match(continued.html, /另有来源/);
});

test('FoodTalks 转载：末尾作者移到署名，保留版权声明，只去掉来源主页和空视频号推荐', async () => {
  const blocks = [
    paragraph('正文。'), paragraph('第一段。'), paragraph('第二段。'), paragraph('第三段。'),
    paragraph('本文作者为示例通讯社 张三 北京', { bold: true }),
    paragraph('版权声明：示例通讯社版权所有，未经授权不得转载。', { bold: true }),
    paragraph('示例媒体 https://example.org'), paragraph('视频号推荐内容：'),
  ];
  const { html, headingN } = await reprint(blocks);
  assert.match(html, /作者：示例通讯社 张三 北京，转载请联系出处/);
  assert.equal(html.split('张三').length, 2);
  assert.match(html, /版权声明：示例通讯社版权所有，未经授权不得转载。/);
  assert.doesNotMatch(html, /视频号推荐|example\.org/);
  assert.equal(headingN, 0);
  const continued = await reprint([...blocks, paragraph('具体内容。')]);
  assert.match(continued.html, /视频号推荐内容/);
  assert.match(continued.html, /具体内容/);
  const citation = await reprint([...blocks.slice(0, -2), paragraph('行业报告 https://example.org/report'), blocks.at(-1)]);
  assert.match(citation.html, /example\.org\/report/);
});

test('fbif：网站渠道接入不影响当前公众号 golden（红线 #19）', async () => {
  // golden 由当前 render.mjs + 同一 fixture + 同一样例生成（生成方式见文件头）。
  // 任何 fbif 字节漂移（哪怕空格）都意味着渠道参数化渗漏进了公众号路径——直接打回。
  const { html, imgN, headingN } = await renderArticle(SAMPLE_ARTICLE);
  assert.equal(html, golden, 'fbif 输出必须与当前公众号运营合同逐字节一致');
  assert.equal(imgN, 1);
  assert.equal(headingN, 1);
  // 公众号表格不得沾染 CMS 存活属性（cmsSurvival 只属网站渠道）。
  assert.doesNotMatch(html, /cellpadding|bgcolor|align="center"/, 'CMS 存活防御层零泄漏到公众号');
});

test('fbif ↔ ft-default 交错渲染互不污染，且每次请求都重新读取对应账号规则', async () => {
  // WHY：渲染服务是常驻进程，几个账号先后排——若上一篇的账号规则串到下一篇（规则曾放在进程级全局），
  // 公众号草稿会错渲网站页脚（渠道串台，历史头号事故源）。
  const fetchCountBefore = fetchedAccounts.length;
  const ft1 = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' });
  const fbif1 = await renderArticle(SAMPLE_ARTICLE);
  const ft2 = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-default' });
  assert.equal(fbif1.html, golden, '夹在两次网站渲染之间的 fbif 输出仍与 golden 逐字节一致');
  assert.equal(ft2.html, ft1.html, '夹了 fbif 渲染后网站输出不漂移');
  assert.deepEqual(
    fetchedAccounts.slice(fetchCountBefore),
    ['ft-default', 'fbif', 'ft-default'],
    '三次请求必须逐次读取各自账号的最新规则',
  );
});

test('未知 packId 显式 400 失败（不静默降级到公众号模板）', async () => {
  const { RULE_PACKS } = await import('../public/js/rule-packs/registry.js');
  assert.deepEqual([...SUPPORTED_PACK_IDS].sort(), Object.keys(RULE_PACKS).sort(), '能渲染的账号就是 registry 里的账号');
  await assert.rejects(
    () => renderArticle({ ...SAMPLE_ARTICLE, packId: 'not-a-real-pack' }),
    (err) => err.status === 400 && /暂只支持 packId=/.test(err.message),
    '未接入的渠道必须显式报错——静默 fallback 到 fbif 会把网站文章排成公众号版式',
  );
});

test('registry 里的账号不用改 render-service 就能渲染：渲染器按 templateId、规则按账号读', async () => {
  const before = fetchedAccounts.length;
  const result = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'wowfood' });
  assert.deepEqual(fetchedAccounts.slice(before), ['wowfood']);
  assert.equal(result.resolved_rule.account_id, 'wowfood');
  assert.match(result.html, /双方已达成一致/);
  assert.doesNotMatch(result.html, /<a href="https:\/\/example\.com/, '公众号渲染器的账号照公众号口径降级外链');
});

test('ft-series：规则包 ID 映射到网站渲染器与 ft-series 规则账号', async () => {
  const result = await renderArticle({ ...SAMPLE_ARTICLE, packId: 'ft-series' });
  assert.equal(result.resolved_rule.account_id, 'ft-series');
  assert.match(result.html, /color: #888888|color: rgb\(136, 136, 136\)/i);
});

test('ft-default：原创来源号为 FBIF食品创新展 时自动匹配项目推文并隐藏提示声明', async () => {
  const { config, behavior } = JSON.parse(await readFile(new URL('../api/testdata/rule-presets/ft-default-v1.json', import.meta.url), 'utf8'));
  const ruleSnapshot = {
    account_id: 'ft-default',
    preset_id: 'ft-default-v1',
    revision: 23,
    config,
    behavior,
    config_hash: renderRuleConfigHash(config, behavior),
  };
  const result = await renderArticle({
    ...SAMPLE_ARTICLE,
    packId: 'ft-default',
    sourceName: 'FBIF食品创新展',
    isRepost: false,
    ruleMode: 'exact',
    ruleSnapshot,
  });
  assert.match(result.html, /关注FBIF食品创新展/);
  assert.match(result.html, /fbif-expo-qr\.jpg/);
  assert.match(result.html, /关注FBIF食品饮料创新公众号/);
  assert.match(result.html, /fbif-mp-qr\.jpg/);
  assert.match(result.html, /FoodTalks logo/);
  assert.match(result.html, /点击获取更多/);
  assert.doesNotMatch(result.html, /商务合作/);
  assert.doesNotMatch(result.html, /加入微信群/);
  assert.doesNotMatch(result.html, /<strong>提示：<\/strong>|<em><span[^>]*>提示：<\/span><\/em>/);
});

async function withRepostLists(blocks, lists = {}, options = {}) {
  const { config, behavior } = JSON.parse(await readFile(new URL('../api/testdata/rule-presets/ft-default-v1.json', import.meta.url)));
  Object.assign(behavior.lists, lists);
  const ruleSnapshot = {
    account_id: 'ft-default', preset_id: 'ft-default-v1', revision: 1,
    config, behavior, config_hash: renderRuleConfigHash(config, behavior),
  };
  return reprint(blocks, { ruleMode: 'exact', ruleSnapshot, ...options });
}

test('转载分段清理推广，原号改说法、推广和声明交错也要保留所有署名与版权', async () => {
  const blocks = [
    ...Array.from({ length: 9 }, () => paragraph('正文。')),
    paragraph('请关注公众号，及时了解新动态'),
    { k: 'img', src: 'https://example.org/qr.jpg' },
    paragraph('原文作者｜小夏', { bold: true }), paragraph('版权声明：'),
    paragraph('未经许可不得复制。'), paragraph('欢迎加入读者群！'),
  ];
  const { html, layout_notice } = await withRepostLists(blocks);
  assert.match(html, /作者：小夏/);
  assert.match(html, /版权声明/);
  assert.match(html, /未经许可不得复制/);
  assert.doesNotMatch(html, /关注公众号|qr\.jpg|读者群/);
  assert.equal(layout_notice, undefined);
});

test('转载不能因正文提及导流用语而删后文、图表、文献或出处链接', async () => {
  const blocks = [
    paragraph('开头。'), paragraph('调研发现，消费者关注公众号的原因很不一样。'),
    paragraph('第一组调查结果。'), paragraph('第二组调查结果。'),
    paragraph('扫码关注是品牌的常用营销手段。'), paragraph('具体情况如下。'),
    { k: 'img', src: 'https://example.org/data.jpg' },
    { k: 'cap', text: '资料来源：行业协会' },
    paragraph('原文作者：小吴'), paragraph('版权声明：版权所有。'),
  ];
  const { html } = await withRepostLists(blocks);
  for (const expected of ['消费者关注公众号', '第二组调查结果', '扫码关注是', 'data.jpg', '行业协会', '小吴', '版权所有']) assert.ok(html.includes(expected), expected);
});

test('转载词表改动只对当前规则生效，普通词按字面匹配，清空后不再匹配', async () => {
  const blocks = [paragraph('开头。'), paragraph('正文。'), paragraph('欢迎收藏研究社！'), paragraph('记者署名：小林')];
  const rules = { repost_actions: ['收藏'], repost_targets: ['研究社'], repost_credits: ['记者署名'] };
  const custom = await withRepostLists(blocks, rules);
  assert.doesNotMatch(custom.html, /收藏研究社/);
  assert.match(custom.html, /作者：小林/);
  for (const lists of [{}, { ...rules, repost_targets: ['研究.'] }, { ...rules, repost_targets: [] }]) {
    assert.match((await withRepostLists(blocks, lists)).html, /收藏研究社/);
  }
});

test('转载检查只作提醒，保留存疑引文、未知推广与正文，不给原创或客户投稿加提示', async () => {
  const blocks = [paragraph('「'), paragraph('导语。'), paragraph('」'), paragraph('正文。'),
    { k: 'h', text: '“' }, paragraph('还有一段。'), paragraph('想获取更新？不妨关注我们的公众号。')];
  const result = await withRepostLists(blocks, {}, { withFooter: true });
  assert.match(result.html, /「导语。」/);
  assert.match(result.html, /想获取更新/);
  assert.match(result.layout_notice, /引号/);
  assert.match(result.layout_notice, /推广/);
  assert.ok(!result.html.includes(result.layout_notice));
  for (const opts of [{ asWritten: true }, { provenance: { original: true } }]) {
    assert.equal((await withRepostLists(blocks, {}, opts)).layout_notice, undefined);
  }
});

test('公开转载样稿重排，作者只出现一次，保留末段和图注，原号推广与自有页脚分开检查', async () => {
  for (const id of [63234, 63278, 63296]) {
    const { blocks, title } = JSON.parse(await readFile(new URL(`../api/testdata/foodtalks-mp/${id}.blocks.json`, import.meta.url)));
    const text = block => (block.runs?.map(run => run.text).join('') || block.text || '').trim();
    const author = text(blocks[0]).match(/作者：([^，]+)/)[1];
    const end = blocks.findIndex(block => text(block) === '提示：');
    assert.ok(end > 0);
    const body = blocks.slice(0, end);
    const { html, layout_notice } = await withRepostLists([
      ...body, paragraph('欢迎关注我们的公众号！'), paragraph('版权声明：请联系原作者授权。'),
    ], {}, { title, withFooter: true });
    assert.equal(html.split('作者：' + author).length, 2);
    assert.ok(html.includes(text(body.at(-1)).slice(2, 10)), title);
    assert.ok(html.includes('版权声明：请联系原作者授权。'));
    assert.ok(html.includes('资讯投稿'));
    assert.doesNotMatch(html, /欢迎关注我们的公众号/);
    assert.equal(layout_notice, undefined, title);
  }
});

test('图后声明前只空一行，标题形式的作者只进一次署名，装饰符号不进目录', async () => {
  const { html, headingN, layout_notice } = await withRepostLists([
    { k: 'h', text: '文｜小林' }, paragraph('正文。'), { k: 'h', text: '★' },
    { k: 'img', src: 'https://example.org/data.jpg' },
  ], {}, { withFooter: true });
  assert.equal(headingN, 0);
  assert.equal(html.split('小林').length, 2);
  assert.match(html, /作者：小林/);
  assert.match(html, /★/);
  assert.doesNotMatch(html, /<br><\/p>\s*<p[^>]*><br>/);
  assert.equal(layout_notice, undefined);
});

test('截去公众号尾栏时保留后置作者、拆行的版权正文、链接与不同署名', async () => {
  const { html } = await withRepostLists([
    paragraph('作者：小林'), paragraph('正文。'), paragraph('正文。'), paragraph('正文。'),
    paragraph('关注公众号'), { k: 'img', src: 'https://example.org/qr.jpg' },
    paragraph('原文作者：小吴'), paragraph('版权声明：'), paragraph('本稿仅供个人阅读。'),
    paragraph('图片来源于网络，如有侵权请联系我们。'),
  ]);
  assert.doesNotMatch(html, /关注公众号|qr\.jpg/);
  for (const text of ['小林', '小吴', '版权声明', '本稿仅供个人阅读', '图片来源于网络']) assert.ok(html.includes(text), text);
  const link = { type: 'link', href: 'https://example.org/by', text: '小杨' };
  const linked = await withRepostLists([
    { k: 'txt', runs: [{ type: 'txt', text: '作者：' }, link] }, paragraph('正文。'), paragraph('正文。'),
  ]);
  assert.match(linked.html, /href="https:\/\/example.org\/by"/);
  assert.equal(linked.html.split('小杨').length, 2);
});

test('导语配对和装饰符号由规则控制，允许清空词表，不把非成对标点合并', async () => {
  const blocks = [paragraph('《'), paragraph('导语'), paragraph('》'), { k: 'h', text: '◇' }, paragraph('正文。')];
  const { html, headingN } = await withRepostLists(blocks, { repost_quote_pairs: ['《》'], repost_decorations: ['◇'] });
  assert.match(html, /《导语》/);
  assert.equal(headingN, 0);
  const unpaired = await withRepostLists(blocks, { repost_quote_pairs: [], repost_decorations: [] });
  assert.doesNotMatch(unpaired.html, /《导语》/);
  assert.match(unpaired.layout_notice, /小标题/);
});

test('推荐栏目按成组卡片识别，保留交错的版权，单张图或后续正文不足以确定推广', async () => {
  const before = [...Array.from({ length: 15 }, () => paragraph('正文。')), paragraph('推荐阅读')];
  const cards = [paragraph('报道甲'), { k: 'img', src: 'https://example.org/one.jpg' },
    paragraph('报道乙'), { k: 'img', src: 'https://example.org/two.jpg' }];
  const known = await withRepostLists([...before, ...cards, paragraph('版权所有，请勿转载。')]);
  assert.match(known.html, /版权所有/);
  assert.doesNotMatch(known.html, /推荐阅读|报道甲|报道乙|one\.jpg|two\.jpg/);
  for (const tail of [cards.slice(0, 2), [...cards, paragraph('具体研究方法如下。')], [...cards, paragraph('参考资料：'), paragraph('[1] 期刊')]]) {
    const result = await withRepostLists([...before, ...tail]);
    assert.match(result.html, /报道甲/);
    assert.match(result.html, /one\.jpg/);
    assert.match(result.layout_notice, /推广/);
  }
});

test('自动发布按本篇方案校验素材，缺图时给出方案、区块和素材编号', async () => {
  const { config, behavior } = JSON.parse(await readFile(new URL('../api/testdata/rule-presets/ft-default-v1.json', import.meta.url), 'utf8'));
  config.modules.asset_library.assets = config.modules.asset_library.assets.filter(a => a.id !== 'ft_footer_fbif_expo_qr');
  const ruleSnapshot = {
    account_id: 'ft-default', preset_id: 'ft-default-v1', revision: 23, config, behavior,
    config_hash: renderRuleConfigHash(config, behavior),
  };
  const request = { ...SAMPLE_ARTICLE, packId: 'ft-default', ruleSnapshot, ruleMode: 'exact', sourceName: 'FBIF 食品创新展' };
  await assert.rejects(renderArticle(request), e => e.status === 422 && /project-article.*follow_expo.*ft_footer_fbif_expo_qr/.test(e.message));
  assert.match((await renderArticle({ ...request, sourceName: '' })).html, /商务合作/);
  assert.doesNotMatch((await renderArticle({ ...request, withFooter: false })).html, /关注FBIF/);
});

test('转载排版时先去掉公众号评论邀请和结束卡，保留正文、来源和作者', async () => {
  const body = Array.from({ length: 24 }, (_, i) => paragraph('保留第' + i + '段正文。'));
  const image = { k: 'img', src: 'https://example.org/cta.jpg', dataW: '1080', dataRatio: '0.14259' };
  const prompt = { k: 'cap', text: '你觉得便利店应该如何应对新变化' };
  const invite = paragraph('欢迎在评论区留言互动');
  const end = paragraph('-End-');
  const story = await withRepostLists([...body, image, prompt, invite, end, image, image, image]);
  assert.doesNotMatch(story.html, /你觉得|欢迎在评论区|-End-|cta\.jpg/);
  assert.match(story.html, /保留第23段正文/);
  const combined = await withRepostLists([...body, paragraph('您看好品牌开店吗？欢迎在评论区交流。'),
    paragraph('#商业合集'), end, paragraph('原文作者：小林'), paragraph('推荐阅读'), image, image]);
  assert.doesNotMatch(combined.html, /您看好|欢迎在评论区|商业合集|-End-|推荐阅读|cta\.jpg/);
  assert.match(combined.html, /小林/);
  const albumTail = (href, postEnd = paragraph('主编丨小林  统筹丨小陈')) => withRepostLists([...body, paragraph('您看好品牌开店吗？欢迎在评论区交流。'),
    { k: 'txt', runs: [{ type: 'link', text: '#商业合集', href }] }, end, postEnd,
    paragraph('推荐阅读'), image, image, image, image]);
  const album = await albumTail('https://mp.weixin.qq.com/mp/appmsgalbum?action=getalbum&album_id=123');
  assert.doesNotMatch(album.html, /欢迎在评论区|商业合集|-End-|推荐阅读|cta\.jpg|主编丨小林/);
  const albumWithEditor = await albumTail('https://mp.weixin.qq.com/mp/appmsgalbum?action=getalbum&album_id=123', paragraph('编辑丨小陈'));
  assert.doesNotMatch(albumWithEditor.html, /欢迎在评论区|商业合集|-End-|推荐阅读|cta\.jpg/);
  assert.match(albumWithEditor.html, /编辑：小陈/);
  const external = await albumTail('https://example.org/mp/appmsgalbum?action=getalbum');
  assert.match(external.html, /商业合集/);
  for (const extra of [paragraph('调查报告的最后一节。'), paragraph('参考来源：'), paragraph('图片来源：某研究院')]) {
    const kept = await withRepostLists([...body, image, prompt, invite, end, extra]);
    assert.match(kept.html, /你觉得便利店/);
  }
  const quote = await withRepostLists([...body, paragraph('品牌说欢迎在评论区留言互动。'), end]);
  assert.match(quote.html, /品牌说欢迎在评论区留言互动/);
});

test('转载清理含图注的更多精彩文章推荐区，正文中的同名词保留', async () => {
  const before = Array.from({ length: 18 }, () => paragraph('正文更多精彩文章见分析。'));
  const cards = [1, 2, 3].map(i => ({ k: 'img', src: 'https://example.org/promo' + i + '.jpg' }));
  const { html } = await withRepostLists([...before, { k: 'cap', text: '更多精彩文章' }, ...cards]);
  assert.match(html, /正文更多精彩文章见分析/);
  assert.doesNotMatch(html, /promo[123]\.jpg|>更多精彩文章</);
});

test('FoodTalks 转载文首合并原文署名，头图、零宽字和汉字竖线不再隔断作者', async () => {
  const banner = i => ({ k: 'img', src: 'https://example.org/pic-' + i + '.jpg' });
  for (const [line, credit] of [
    ['作者丨小夏\u00a0\u00a0编审丨阿宁' + '\u200d'.repeat(38), '作者：小夏，编审：阿宁'],
    ['撰文 | 小夏   编辑 | 小雨', '作者：小夏，编辑：小雨'],
    ['撰稿：小夏，编辑：小雨', '作者：小夏，编辑：小雨'],
    ['作者：小夏  编辑：小雨', '作者：小夏，编辑：小雨'],
  ]) {
    const { html, original_author, layout_notice } = await withRepostLists([
      banner(1), banner(2), banner(3), { k: 'h', text: '本文为示例媒体原创' },
      paragraph(line, { bold: true }), paragraph('这里开始是正文。'),
    ]);
    const prefix = '本文为示例媒体原创，' + credit + '，转载请联系出处。';
    assert.equal(original_author, '小夏', line);
    assert.ok(html.includes(prefix) && html.indexOf(prefix) < html.indexOf('<img'), html.slice(0, 470));
    assert.equal(html.split('本文为示例媒体原创').length, 2);
    assert.equal(html.split('小夏').length, 2);
    assert.doesNotMatch(html, /编辑：阿宁|\u200d/);
    assert.equal((html.match(/<img/g) || []).length, 3);
    assert.equal(layout_notice, undefined);
  }
});

test('转载原文的编辑只认独立的编辑标签，不能把编审、责编或正文对话当成编辑', async () => {
  const body = Array.from({length: 11}, (_, i) => paragraph('这里是正文第' + i + '段。'));
  const {html, original_author} = await withRepostLists([
    paragraph('撰稿／示例甲'), ...body, paragraph('编辑丨示例乙'), paragraph('主编：示例丙'),
  ]);
  assert.equal(original_author, '示例甲');
  assert.match(html, /作者：示例甲，编辑：示例乙，转载请联系出处。/);
  assert.equal(html.split('示例乙').length, 2);
  const noAuthor = await withRepostLists([
    paragraph('编审丨阿宁'), paragraph('责编：甲'), ...body.slice(0, 6), paragraph('编辑：这款产品为什么会热销？'), ...body.slice(6),
  ]);
  assert.equal(noAuthor.original_author, '');
  assert.doesNotMatch(noAuthor.html, /编辑：阿宁|编辑：甲|作者：/);
  assert.match(noAuthor.html, /编辑：这款产品为什么会热销？/);
});

test('署名在首图后面单独两行，文首与后台共用同一个名字', async () => {
  const body = [{k:'img',src:'https://example.org/sample.jpg'}, paragraph('作者：小赵'), paragraph('编辑丨小陈'), paragraph('正文。')];
  const {html, original_author} = await withRepostLists(body);
  assert.equal(original_author, '小赵');
  assert.ok(html.indexOf('作者：小赵，编辑：小陈') >= 0 && html.indexOf('作者：小赵') < html.indexOf('<img'));
  assert.equal(html.split('小陈').length, 2);
  const kept = await withRepostLists(body, {}, {asWritten:true});
  assert.equal(kept.original_author, undefined);
  assert.match(kept.html, /编辑丨小陈/);
});

test('原文并列的两位作者完整保留，编辑不混入作者栏', async () => {
  const {html, original_author} = await withRepostLists([
    paragraph('撰文丨甲，乙丨编辑丨丙'), paragraph('正文。'),
  ]);
  assert.equal(original_author, '甲，乙');
  assert.match(html, /作者：甲，乙，编辑：丙，转载请联系出处。/);
});
