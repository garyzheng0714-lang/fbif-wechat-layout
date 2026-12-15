// 编辑器左栏「底部区域」的单篇例外（public/js/blocks/footer-panel.js）：面板显示什么、每个开关改完后的新覆盖。
// 界面在 frontend/src/editor/BottomPanel.tsx，这里只考纯数据。
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  footerPanelView,
  withFooterEnabled,
  withBlockEnabled,
  withArtifactEnabled,
  withImageField,
  migrateBlockOverride,
  loadBlockOverride,
  saveBlockOverride,
  blockDisplayLabel,
} = await import('../public/js/blocks/footer-panel.js');

function seriesBottomBlocks() {
  return {
    schema_version: 2,
    enabled: true,
    active_preset_id: 'default',
    presets: [{
      id: 'default',
      name: '系列页脚',
      order: ['author_card', 'bd_card', 'group_qr', 'more_articles'],
      blocks: {
        author_card: { type: 'image', display_name: '作者名片', enabled: true, frontend_editable: true, fields: { image: '' } },
        bd_card: { type: 'image', display_name: 'BD 名片', enabled: true, frontend_editable: true, fields: { image: '{{asset#ft_series_card_eileen}}' } },
        group_qr: { type: 'image', display_name: '包装群二维码', enabled: true, frontend_editable: true, fields: { image: '{{asset#ft_series_group_packaging}}' } },
        more_articles: { type: 'more_articles', display_name: '推荐文章', enabled: false, fields: { title: '/ 更多文章 /' } },
      },
    }],
  };
}

function fbifBottomBlocks() {
  return {
    schema_version: 2,
    enabled: true,
    active_preset_id: 'default',
    presets: [{
      id: 'default',
      name: 'FBIF 底部',
      order: ['tip', 'tip_gap', 'byline', 'more_articles'],
      blocks: {
        tip: { type: 'text', display_name: '提示声明', enabled: true, fields: { content: '提示：' } },
        tip_gap: { type: 'spacer', display_name: '间距', enabled: true, fields: { height: 16 } },
        byline: { type: 'text', display_name: '作者署名', enabled: true, fields: { content: 'Bobo' } },
        more_articles: { type: 'more_articles', display_name: '更多文章', enabled: false, fields: { title: '/ 更多文章 /' } },
      },
    }],
  };
}

const moteFooterDefaults = {
  enabled: true,
  author_aliases: { mote: ['Mote莫特', 'Mote 莫特'] },
  profiles: [{
    id: 'mote_author',
    name: 'Mote 作者默认',
    match: { author_alias_group: 'mote' },
    block_visibility: { byline: false, more_articles: true },
    artifact_visibility: { mote_ref_author_card: false },
  }],
};

const assetLibrary = {
  assets: [
    { id: 'ft_series_card_eileen', label: 'Eileen 名片', scope: 'foodtalks-series', url: '/assets/foodtalks-series/cards/eileen.jpg' },
    { id: 'ft_series_group_packaging', label: '包装群二维码', scope: 'foodtalks-series', url: '/assets/foodtalks-series/groups/packaging.png' },
    { id: 'other_account_card', label: '别的号', scope: 'wowfood', url: '/assets/wowfood/card.jpg' },
  ],
};

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
  };
}

test('系列公众号：三张标了前台可改的图都有换图入口，素材只列通用和本账号的', () => {
  const view = footerPanelView({ module: seriesBottomBlocks(), assetLibrary, accountId: 'foodtalks-series' });
  assert.equal(view.visible, true);
  assert.deepEqual(view.images.map(i => i.label), ['作者名片', 'BD 名片', '包装群二维码']);
  assert.deepEqual(view.images.map(i => i.fields.map(f => f.key)), [['image'], ['image'], ['image']]);
  assert.equal(view.images[1].fields[0].value, '{{asset#ft_series_card_eileen}}');
  assert.deepEqual(view.assets.map(a => a.id), ['ft_series_card_eileen', 'ft_series_group_packaging']);
});

test('本文不显示底部时：子模块开关和换图入口都收起，总开关还在', () => {
  const view = footerPanelView({
    module: seriesBottomBlocks(),
    assetLibrary,
    accountId: 'foodtalks-series',
    visibilityOverride: { enabled: 'hide' },
  });
  assert.deepEqual(view.footer, { enabled: false });
  assert.equal(view.offNote, true);
  assert.equal(view.rows.filter(r => r.kind === 'block').length, 0);
  assert.equal(view.images.length, 0);
  assert.equal(view.visible, true);
});

test('规则里底部整段关掉的账号：没有总开关，面板不出现', () => {
  const view = footerPanelView({ module: { schema_version: 2, enabled: false, presets: [] }, assetLibrary, accountId: 'wowfood' });
  assert.equal(view.footer, null);
  assert.equal(view.rules, null);
  assert.equal(view.rows.length, 0);
  assert.equal(view.visible, false);
});

test('Mote 稿：规则三档、署名图排在最前、间距不进列表，更多文章下面挂卡片', () => {
  const view = footerPanelView({
    module: fbifBottomBlocks(),
    assetLibrary,
    accountId: 'fbif',
    articleMeta: { author: 'Mote莫特' },
    footerDefaults: moteFooterDefaults,
  });
  assert.deepEqual(view.rules.options.map(o => o.label), ['自动', '默认', 'Mote 作者默认']);
  assert.equal(view.rules.value, '');
  assert.equal(view.rules.options[0].hint, '当前识别：Mote 作者默认');
  assert.deepEqual(view.rows.map(r => r.label), ['参考文献前署名图', '提示声明', '作者署名', '更多文章']);
  const byId = Object.fromEntries(view.rows.map(r => [r.id, r]));
  assert.equal(byId.mote_ref_author_card.checked, false, '作者规则默认关署名图');
  assert.equal(byId.tip.checked, true);
  assert.equal(byId.byline.checked, false, '作者规则关了作者署名');
  assert.equal(byId.more_articles.checked, true, '作者规则开了更多文章');
  assert.equal(byId.more_articles.moreArticles, true);
  assert.equal(view.rows.some(r => r.exception), false, '没改过时不标本篇例外');
});

test('Mote 稿：开署名图、关更多文章、关本文显示，都只记和默认不同的那一项', () => {
  const view = footerPanelView({
    module: fbifBottomBlocks(),
    accountId: 'fbif',
    articleMeta: { author: 'Mote莫特' },
    footerDefaults: moteFooterDefaults,
  });
  assert.deepEqual(withArtifactEnabled(view, 'mote_ref_author_card', true), { mote_ref_author_card: 'show' });
  assert.equal(withArtifactEnabled(view, 'mote_ref_author_card', false), undefined, '改回默认就没有例外');

  const hidden = withBlockEnabled(view, 'more_articles', false);
  assert.deepEqual(hidden, { blocks: { more_articles: 'hide' } });
  const after = footerPanelView({
    module: fbifBottomBlocks(),
    accountId: 'fbif',
    articleMeta: { author: 'Mote莫特' },
    footerDefaults: moteFooterDefaults,
    visibilityOverride: hidden,
  });
  const more = after.rows.find(r => r.id === 'more_articles');
  assert.equal(more.checked, false);
  assert.equal(more.exception, true, '偏离默认才标本篇例外');
  assert.equal(withBlockEnabled(after, 'more_articles', true), undefined, '开回去就清掉例外');

  assert.deepEqual(withFooterEnabled(view, false), { enabled: 'hide' });
  const off = footerPanelView({
    module: fbifBottomBlocks(),
    accountId: 'fbif',
    articleMeta: { author: 'Mote莫特' },
    footerDefaults: moteFooterDefaults,
    visibilityOverride: { enabled: 'hide' },
  });
  assert.deepEqual(off.rows.map(r => r.id), ['mote_ref_author_card'], '署名图在正文里，不跟本文显示走');
  assert.equal(withFooterEnabled(off, true), undefined);
});

test('Mote 署名图认得旧版几种隐藏写法', () => {
  for (const artifactOverride of [
    { mote_ref_author_card: 'hidden' },
    { mote_ref_author_card: { hidden: true } },
    { mote_ref_author_card: { enabled: false } },
  ]) {
    const view = footerPanelView({
      module: fbifBottomBlocks(),
      accountId: 'fbif',
      articleMeta: { author: 'Mote莫特' },
      footerDefaults: moteFooterDefaults,
      artifactOverride,
    });
    const row = view.rows.find(r => r.id === 'mote_ref_author_card');
    assert.equal(row.checked, false, JSON.stringify(artifactOverride));
  }
});

test('作者没认出来：规则三档还在，自动档不出署名图，手选 Mote 才出', () => {
  const auto = footerPanelView({
    module: fbifBottomBlocks(),
    accountId: 'fbif',
    articleMeta: { author: '' },
    footerDefaults: moteFooterDefaults,
  });
  assert.deepEqual(auto.rules.options.map(o => o.label), ['自动', '默认', 'Mote 作者默认']);
  assert.equal(auto.rules.options[0].hint, '当前识别：通用默认');
  assert.equal(auto.rows.some(r => r.kind === 'artifact'), false);

  const picked = footerPanelView({
    module: fbifBottomBlocks(),
    accountId: 'fbif',
    articleMeta: { author: '' },
    footerDefaults: moteFooterDefaults,
    profileOverride: 'mote_author',
  });
  assert.equal(picked.rules.value, 'mote_author');
  assert.equal(picked.rows[0].id, 'mote_ref_author_card');
});

test('没配作者规则的账号不出规则切换', () => {
  const view = footerPanelView({
    module: fbifBottomBlocks(),
    accountId: 'fbif',
    articleMeta: { author: 'Mote莫特' },
    footerDefaults: null,
  });
  assert.equal(view.rules, null);
  assert.equal(view.rows.some(r => r.kind === 'artifact'), false);
});

test('换图：选回后台默认就删掉覆盖；没有覆盖时本机不留键', () => {
  const storage = memoryStorage();
  let ov = withImageField({}, 'bd_card', 'image', '{{asset#ft_series_group_packaging}}', false);
  assert.deepEqual(ov, { overrides: { bd_card: { fields: { image: '{{asset#ft_series_group_packaging}}' } } } });
  saveBlockOverride('foodtalks-series', ov, storage);
  assert.deepEqual(loadBlockOverride('foodtalks-series', storage), ov);

  ov = withImageField(ov, 'bd_card', 'image', '{{asset#ft_series_card_eileen}}', true);
  assert.deepEqual(ov, {});
  saveBlockOverride('foodtalks-series', ov, storage);
  assert.equal(storage.map.size, 0);
  assert.deepEqual(loadBlockOverride('foodtalks-series', storage), {});
});

test('旧版前台存的整段显隐、排序和不可改块的字段一律剥掉，只留前台可改的图', () => {
  const legacy = {
    enabled: false,
    order: ['more_articles', 'tip'],
    overrides: {
      bd_card: { fields: { image: '{{asset#ft_series_group_packaging}}' } },
      more_articles: { fields: { title: '乱改' } },
    },
  };
  const cleaned = migrateBlockOverride(seriesBottomBlocks(), legacy);
  assert.equal('enabled' in cleaned, false);
  assert.equal('order' in cleaned, false);
  assert.deepEqual(cleaned.overrides, { bd_card: { fields: { image: '{{asset#ft_series_group_packaging}}' } } });
  assert.deepEqual(migrateBlockOverride(seriesBottomBlocks(), cleaned), cleaned, '洗过一遍再洗不变');

  const notReady = migrateBlockOverride(null, legacy);
  assert.equal('enabled' in notReady, false);
  assert.equal('order' in notReady, false);
  assert.deepEqual(notReady.overrides, legacy.overrides, '规则没就绪时不动块覆盖');
});

test('区块叫什么：后台原样块、编辑页合并后的块同一个叫法（红线 22）', () => {
  const imageType = { label: '图片' };
  const library = { assets: [
    { id: 'qr', label: '加群二维码', scope: 'fbif' },
    { id: 'other', label: '别的号的图', scope: 'wowfood' },
  ] };
  const raw = { type: 'image', display_name: '', fields: { image: '{{asset#qr}}' } };
  const resolved = { id: 'qr_block', type: 'image', displayName: '', fields: { image: { value: '{{asset#qr}}', default: '' } } };
  assert.equal(blockDisplayLabel(raw, imageType, library, 'fbif', 'qr_block'), '加群二维码');
  assert.equal(blockDisplayLabel(resolved, imageType, library, 'fbif'), '加群二维码');
  assert.equal(blockDisplayLabel(raw, imageType, library, 'wowfood', 'qr_block'), '图片', '别的号的素材不拿来起名');
  assert.equal(blockDisplayLabel({ ...raw, display_name: '图片' }, imageType, library, 'fbif', 'qr_block'), '加群二维码', '和类型名一样的自定义名不算');
  assert.equal(blockDisplayLabel({ ...raw, display_name: '我的二维码' }, imageType, library, 'fbif', 'qr_block'), '我的二维码');
  assert.equal(blockDisplayLabel({ type: 'rich_html', display_name: '自定义内容', fields: {} }, { label: '自定义内容' }, library, 'ft-default', 'join_group'), '加入微信群', '页脚段用段名');
  assert.equal(blockDisplayLabel({ type: 'text', fields: { title: '/ 更多文章 /' } }, { label: '文字' }, library, 'fbif', 'x'), '更多文章');
  assert.equal(blockDisplayLabel({ type: 'text', fields: { intro_text: { value: '扫码加群' } } }, { label: '文字' }, library, 'fbif', 'x'), '扫码加群');
  assert.equal(blockDisplayLabel({ type: 'spacer', display_name: '间距', fields: {} }, { label: '间距' }, library, 'fbif', 'spacer_1'), '间距');
});
