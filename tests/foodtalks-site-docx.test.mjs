// FoodTalks 网站渠道 DOCX 端到端测试。
//
// WHY：网站 DOCX 图片此前【零测试覆盖】——foodtalks-site-template.test.mjs 只用
// 正则扫源码字符串，从未以含图片 run 的 paragraphs 真正调用 processDocx，所以
// 「图片取图字段读错（imgRun.id 而非 parser 实际产出的 file）」一路漏到线上，
// 表现为网站 DOCX 上传后图片统计正确但 src 为空、整篇图片空白。
//
// 本文件用 fbif-characterization 同款 Node shim 真实加载网站模板，端到端跑
// processDocx，锁住：DOCX 排版规则与公众号共用结构分类（图片按 file 取图、标题/
// 图注/前置剥离），网站口径（参考来源/作者/提示）仍走网站行为层。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { boldPara, imgPara, para, tableCell, tablePara, textPara } from './helpers/docx-paragraphs.mjs';
import { installDocxGlobals, installRenderGlobals } from './helpers/render-env.mjs';

installDocxGlobals();
installRenderGlobals();

const { parseDocx } = await import('../public/js/parser.js?ftdocx=' + Date.now());
const template = (await import('../public/js/templates/foodtalks-site.js?ftdocx=' + Date.now())).default;
const { createRenderContext } = await import('../public/js/render-context.js');
// 网站排版配置经 RenderContext 交给模板（编辑器、发布流水线、排版接口同一个入口）。
const siteContext = engineConfig => createRenderContext({ engineConfig });

function seriesDocxConfig(extra = {}) {
  const base = {
    justify_paragraphs: false,
    muted_color: '#7f7f7f',
    caption_font_size: '12',
    footer_note_color: '#7f7f7f',
    footer_note_font_size: '14',
    behavior: {
      params: {
        site_variant: { type: 'string', default: 'ft-series' },
        docx_summary_max_chars: { type: 'number', default: 80 },
        docx_summary_consume: { type: 'boolean', default: true },
        docx_same_paragraph_image_caption: { type: 'boolean', default: true },
        docx_use_image_aspect_width: { type: 'boolean', default: true },
        docx_qr_max_display_percent: { type: 'number', default: 35 },
        recommended_reading_regex: { type: 'string', default: '^\\s*(?:相关阅读|推荐阅读)\\s*[：:]?\\s*$' },
        contact_section_regex: { type: 'string', default: '联系' },
        about_section_regex: { type: 'string', default: '^关于' },
        about_logo_caption_regex: { type: 'string', default: '(?i)logo|标志|商标' },
        about_logo_width_px: { type: 'number', default: 300 },
        footer_note_regex: { type: 'string', default: '^本文(?:(?:未|为)标注来源(?:的)?图片(?:/数据)?均来自|作者\\s*[：:]|图片来源)|^图片均来自|^[*＊]\\s*注[：:]' },
      },
    },
    modules: { bottom_blocks: { enabled: false, presets: [] } },
  };
  return {
    ...base,
    ...extra,
    behavior: {
      ...base.behavior,
      ...(extra.behavior || {}),
      params: {
        ...base.behavior.params,
        ...((extra.behavior && extra.behavior.params) || {}),
      },
    },
    modules: {
      ...base.modules,
      ...(extra.modules || {}),
    },
  };
}

test('网站 DOCX：真 Word 标题样式在场时，整段加粗强调句不升级为 h2（信号优先级）', () => {
  // WHY：与公众号同一根治（WORKLOG-docx-heading-signal-priority.md）——作者用了真标题
  // 样式，整段加粗只是强调；skipHeadingPromote 只在 DOCX 分类口打标，URL 导入不受影响。
  const result = template.processDocx({
    paragraphs: [
      textPara('正文第一段，铺垫内容，以句号结尾。'),
      textPara('太阳王的密使', { hasHeadingStyle: true }),
      textPara('小节内容若干，以句号结尾。'),
      boldPara('更残酷的事实是什么呢？'),
    ],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<h2[^>]*>太阳王的密使<\/h2>/, '真·样式标题仍渲染为 h2');
  assert.doesNotMatch(html, /<h2[^>]*>更残酷的事实是什么呢？<\/h2>/, '加粗强调句不得升级为 h2');
  assert.match(html, /更残酷的事实是什么呢？/, '强调句本身不能丢');
});

test('网站 DOCX：零标题样式文档的加粗短句启发式照旧升级（不回归）', () => {
  const result = template.processDocx({
    paragraphs: [
      textPara('正文第一段，铺垫内容，以句号结尾。'),
      boldPara('2个外行，教美国人喝茶'),
      textPara('小节内容若干，以句号结尾。'),
    ],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<h2[^>]*>2个外行，教美国人喝茶<\/h2>/, '零样式标题文档仍靠启发式识别章节');
});

test('网站 DOCX：图片经 imgCache 按 file 字段取到 src（杜绝 src 为空）', () => {
  // WHY：parser.js 产出的图片 run 是 {type:'img', file, w}，没有 id 字段。
  // 网站必须用 imgCache[run.file] 取图，否则整篇 DOCX 图片全空白。
  const result = template.processDocx({
    paragraphs: [imgPara('image1.png')],
    imgCache: { 'image1.png': 'blob:test-image' },
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /blob:test-image/, '图片 src 必须解析到 imgCache 里的值');
  assert.doesNotMatch(html, /src="\s*"/, '绝不允许输出空 src');
  assert.equal(result.imgN, 1);
});

test('网站 DOCX：imgCache 未命中也绝不输出 src=""', () => {
  // WHY：即便缓存缺该图，也不能产出 <img src=""> 这种坏 HTML 污染网站后台。
  const result = template.processDocx({
    paragraphs: [imgPara('missing.png')],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /src="\s*"/, '缓存未命中时不得输出空 src');
});

test('网站什么是系列 DOCX：短摘要进入摘要字段并从正文移除', () => {
  // WHY：URL 导入已有摘要消费逻辑，DOCX 上传也应把开头短导语放进网站摘要框，
  // 否则 62303 这类文章会把摘要留在正文第一段。
  const summary = '少用即环保，以年消耗1000吨塑料测算，可减少约692.0吨碳排放';
  const result = template.processDocx({
    paragraphs: [
      textPara(summary),
      imgPara('head.jpeg', '96%', 1.333, [{ type: 'txt', text: '盛放食品的塑料托盒' }]),
      textPara('正文第一段。'),
    ],
    imgCache: { 'head.jpeg': 'blob:head' },
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.equal(result.summary, summary, '短导语应返回给网站摘要框');
  assert.doesNotMatch(html, new RegExp(summary), '摘要被消费后不应在正文重复出现');
  assert.match(html, /盛放食品的塑料托盒/, '头图同段说明不能因摘要消费被吞掉');
});

test('网站默认 DOCX：未配置系列摘要参数时不自动消费首段', () => {
  // WHY：红线是不同网站账号规则分开；ft-default 不应因为 ft-series 的 DOCX 摘要规则改变输出。
  const summary = '少用即环保，以年消耗1000吨塑料测算，可减少约692.0吨碳排放';
  const result = template.processDocx({
    paragraphs: [textPara(summary), imgPara('head.jpeg', '96%', 1.333)],
    imgCache: { 'head.jpeg': 'blob:head' },
    context: siteContext({ modules: { bottom_blocks: { enabled: false, presets: [] } } }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.equal(result.summary || '', '', 'ft-default 不返回 DOCX 摘要');
  assert.match(html, new RegExp(summary), 'ft-default 仍保留首段正文');
});

test('网站什么是系列 DOCX：目录空段后的一、标题不再被当成目录条目', () => {
  // WHY：真实 DOCX 的目录和正文之间有空段；目录后的正文一级标题也是“一、...”，
  // 若空段边界不生效，正文标题会被 skipHeadingPromote 错过。
  const heading = '一、食品包装为什么需要“轻量化”方案？';
  const result = template.processDocx({
    paragraphs: [
      textPara('目录', { runs: [{ type: 'txt', text: '目录', bold: true }], allBold: true }),
      textPara(heading),
      textPara('二、什么是上海艾录微发泡片材？'),
      para({ isEmpty: true }),
      textPara(heading, { runs: [{ type: 'txt', text: heading, bold: true }], allBold: true }),
      textPara('正文第一段。'),
    ],
    imgCache: {},
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<p>一、食品包装为什么需要“轻量化”方案？<\/p>\n<p>二、什么是上海艾录微发泡片材？<\/p>/, '目录条目仍是紧凑普通段落');
  const h2s = html.match(/<h2>一、食品包装为什么需要“轻量化”方案？<\/h2>/g) || [];
  assert.equal(h2s.length, 1, '空段后的正文一级标题应升级为 h2，且只出现一次');
});

test('网站什么是系列 DOCX：摘要提取不得把目录当摘要吃掉', () => {
  // WHY：摘要提取发生在目录标记前；“目录”是普通加粗段且后文常有图片，不能被短文本规则误吞。
  const result = template.processDocx({
    paragraphs: [
      textPara('目录', { runs: [{ type: 'txt', text: '目录', bold: true }], allBold: true }),
      textPara('一、食品包装为什么需要“轻量化”方案？'),
      para({ isEmpty: true }),
      textPara('一、食品包装为什么需要“轻量化”方案？', { runs: [{ type: 'txt', text: '一、食品包装为什么需要“轻量化”方案？', bold: true }], allBold: true }),
      imgPara('p.jpeg', '96%', 1.333, [{ type: 'txt', text: '配图说明' }]),
    ],
    imgCache: { 'p.jpeg': 'blob:p' },
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.equal(result.summary || '', '', '目录不应成为摘要');
  assert.match(html, /<h2>目录<\/h2>/, '目录标题必须保留');
  assert.match(html, /<h2>一、食品包装为什么需要“轻量化”方案？<\/h2>/, '正文标题仍应升级');
});

test('网站什么是系列 DOCX：同段图片说明保留为图注，下一段来源继续并入图注组', () => {
  // WHY：真实 DOCX 会把“ESG标识”和图片放同段，图片来源放下一段；二者都属于图片说明组。
  const result = template.processDocx({
    paragraphs: [
      imgPara('esg.jpeg', '52%', 1, [{ type: 'txt', text: 'ESG标识' }]),
      textPara('图片来源：小红书@ESG绿色主义'),
      textPara('正文第一段。'),
    ],
    imgCache: { 'esg.jpeg': 'blob:esg' },
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /font-size: 12px; color: #7f7f7f;">ESG标识/, '同段图片文字应渲染为图注');
  assert.match(html, /font-size: 12px; color: #7f7f7f;">图片来源：小红书@ESG绿色主义/, '下一段来源应继续并入图注组');
});

test('网站什么是系列 DOCX：按图片显示比例输出方图/竖图/二维码宽度', () => {
  // WHY：parser 已解析 DOCX 显示宽高比；网站适配层不能丢掉 aspect 后全部回退 600。
  const result = template.processDocx({
    paragraphs: [
      imgPara('square.jpeg', '52%', 1),
      imgPara('portrait.png', '64%', 0.981),
      imgPara('qr.png', '26%', 1),
    ],
    imgCache: { 'square.jpeg': 'blob:square', 'portrait.png': 'blob:portrait', 'qr.png': 'blob:qr' },
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /src="blob:square"[^>]*width="375"/, '1:1 正文图按高 375 输出宽 375');
  assert.match(html, /src="blob:portrait"[^>]*width="368"/, '近竖图按 375 * 宽高比 输出宽度');
  assert.match(html, /src="blob:qr"[^>]*width="150"/, '显示宽度很小的近方图按二维码宽度 150');
});

test('网站 DOCX：剥离首个「作者：」行之前的前置材料（与公众号共用前置剥离）', () => {
  // WHY：红线#12——首个「作者：」行是正文起点，其前的编辑前置材料默认不显示。
  const result = template.processDocx({
    paragraphs: [
      textPara('【编辑前置材料：选题会记录，请勿外传】'),
      textPara('作者：张三'),
      textPara('这是正文第一段。'),
    ],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /选题会记录/, '前置材料不得出现在输出里');
  assert.match(html, /这是正文第一段/, '正文必须保留');
});

test('网站 DOCX：参考来源仍由网站行为层按 [n] 口径识别（口径保留）', () => {
  // WHY：用户裁定「结构共用 + 网站口径保留」——参考来源识别留在 applyFoodTalksBehavior
  // 那套对 8 篇基石调过的更保守规则（只认 [n]/— 行），不切换成公众号更宽的规则。
  const result = template.processDocx({
    paragraphs: [
      textPara('正文段落。'),
      textPara('参考来源：'),
      textPara('[1] 某篇论文标题. 2020.'),
      textPara('[2] 另一篇. 2021.'),
    ],
    imgCache: {},
    context: siteContext({ muted_color: '#888888' }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /参考来源/, '参考来源段头必须渲染');
  assert.match(html, /\[1\]/, '参考条目必须保留');
  assert.match(html, /#888888/, '参考区块走 muted 灰色口径');
});

test('网站什么是系列 URL 导入：分节图转文字标题，图片标题转图注，参考/署名保持网站口径', () => {
  // WHY：橙宝样例的微信源稿结构是「窄长分节图 + h」和「普通图片 + h 图注」。
  // 网站成品不展示分节装饰图；参考来源标题没有冒号但后续 [n] 仍必须连续灰色；文末图源/作者是 14px 灰色斜体。
  const imgBlock = (src, dataW, dataRatio) => ({ k: 'img', src, dataW, dataRatio });
  const hBlock = (text) => ({ k: 'h', text });
  const txtBlock = (text) => ({ k: 'txt', runs: [{ type: 'txt', text }] });
  const result = template.processBlocks({
    title: '橙宝样例',
    blocks: [
      hBlock('目录'),
      hBlock('一、穿越周期：橙宝的40年进化史'),
      txtBlock('七、参考来源'),
      imgBlock('https://mmbiz.qpic.cn/section-01.png'),
      hBlock('穿越周期：橙宝的40年进化史'),
      imgBlock('https://mmbiz.qpic.cn/content-image.png', 900, 0.62),
      hBlock('橙宝的40年进化史'),
      imgBlock('https://mmbiz.qpic.cn/wide-logo.png', 1080, 0.15),
      hBlock('橙宝logo'),
      imgBlock('https://mmbiz.qpic.cn/section-02.png'),
      hBlock('参考来源'),
      txtBlock('[1] 中国消费者网（2025），《HPP果汁成果汁界新晋顶流》'),
      txtBlock('本文未标注来源图片/数据均来自橙宝 本文作者：Ian, FoodTalks'),
    ],
  }, {
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /section-01\.png|section-02\.png/, '分节装饰图不得输出到网站正文');
  assert.match(html, /<h2[^>]*>一、穿越周期：橙宝的40年进化史<\/h2>/, '分节标题应转成文字编号 h2');
  assert.doesNotMatch(html, /<h2[^>]*>穿越周期：橙宝的40年进化史<\/h2>/, '正文分节标题不得留下未编号副本');
  assert.doesNotMatch(html, /<h2[^>]*>橙宝的40年进化史<\/h2>/, '图片后的短 h 不得继续作为大标题');
  assert.match(html, /font-size: 12px; color: #7f7f7f;">橙宝的40年进化史/, '图片后的短 h 应转为灰色图注');
  assert.match(html, /wide-logo\.png/, '目录存在时，非目录章节标题后的宽图不得被误删');
  assert.doesNotMatch(html, /<h2[^>]*>橙宝logo<\/h2>/, '宽图后的短 h 应转图注，不得误当分节标题');
  assert.match(html, /<h2[^>]*>七、参考来源<\/h2>/, '无冒号参考来源标题应按目录编号保留为 h2');
  assert.doesNotMatch(html, /<h2[^>]*>参考来源<\/h2>/, '参考来源正文标题不得留下未编号副本');
  assert.match(html, /<span style="color: #7f7f7f;">\[1\]/, '参考条目必须进入灰色 ref-item 分支');
  assert.match(html, /font-size: 14px; color: #7f7f7f;">本文未标注来源图片\/数据均来自橙宝/, '文末图源说明应是 14px 灰色小字');
  assert.match(html, /<br><em><span style="font-size: 14px; color: #7f7f7f;">本文作者：Ian, FoodTalks/, '文末作者应拆到下一行');
});

test('网站 URL 导入：服务端 txt 角色是最终结果，不得在渲染器重新提升为图注', () => {
  const text = '图片来源：' + '源'.repeat(80);
  const result = template.processBlocks({
    title: '服务端角色样例',
    blocks: [
      { k: 'img', src: 'https://mmbiz.qpic.cn/content.jpg', dataW: '1080', dataH: '720' },
      { k: 'txt', runs: [{ type: 'txt', text }] },
    ],
  }, { context: siteContext({ muted_color: '#888888' }), isRepost: true });
  const html = result.lines.join('\n');

  assert.doesNotMatch(html, /<figcaption>/, '服务端已降级的超限文本不能被前端绕过');
  assert.match(html, new RegExp(`<p style="text-align: justify;">${text}</p>`));
});

test('网站默认 URL 导入：冒号结尾的加粗正文标签不得误升为 h2', () => {
  const labels = ['健康意识觉醒：', '女性经济崛起：', '代际变迁：', '经济下行：'];
  const result = template.processBlocks({
    title: '真露评测样例',
    blocks: labels.flatMap(label => [
      { k: 'txt', runs: [{ type: 'txt', text: label, bold: true }] },
      { k: 'txt', runs: [{ type: 'txt', text: '这是标签对应的解释正文。' }] },
    ]),
  }, {
    context: siteContext({ muted_color: '#888888' }),
    isRepost: true,
  });
  const html = result.lines.join('\n');

  assert.equal(result.headingN, 0);
  for (const label of labels) {
    assert.doesNotMatch(html, new RegExp(`<h2[^>]*>${label}</h2>`));
    assert.match(html, new RegExp(`<p[^>]*><strong>${label}</strong></p>`));
  }
});

test('网站默认 URL 导入：重复访谈角色前缀按正式网站样式加粗，媒体名使用品牌蓝', () => {
  const pair = [
    { k: 'txt', runs: [{ type: 'txt', text: '《中国企业家》：这是问题？' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '朱富强：这是回答。' }] },
  ];
  const result = template.processBlocks({
    title: '赛百味访谈评测样例',
    blocks: [...pair, ...pair, ...pair],
  }, {
    context: siteContext({ tip_title_color: '#01396a', muted_color: '#888888' }),
    isRepost: true,
  });
  const html = result.lines.join('\n');

  assert.match(
    html,
    /<span style="color: #01396a;"><strong>《中国企业家》<\/strong><\/span>：这是问题？/,
  );
  assert.match(html, /<strong>朱富强<\/strong>：这是回答。/);
  assert.equal((html.match(/<strong>/g) || []).length, 6, '每个问答段只补一个角色前缀粗体');
});

test('网站什么是系列 URL 导入：联系区信息块居中，组内紧凑，仅显式空段拉开', () => {
  // WHY：橙宝样例的「联系橙宝」不是普通正文段列表；公司信息与 BD 信息应成组居中。
  // 此前网站渲染器给每个 p 后都塞 <p><br></p>，导致姓名/职位/电话之间出现异常空行。
  const imgBlock = (src, dataW, dataRatio) => ({ k: 'img', src, dataW, dataRatio });
  const hBlock = (text) => ({ k: 'h', text });
  const txtBlock = (text, extra = {}) => ({ k: 'txt', runs: [{ type: 'txt', text }], ...extra });
  const boldBlock = (text, extra = {}) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: true }], ...extra });
  const result = template.processBlocks({
    title: '橙宝样例',
    blocks: [
      hBlock('六、联系橙宝'),
      imgBlock('https://mmbiz.qpic.cn/logo.jpg', 607, 0.66),
      hBlock('橙宝logo'),
      boldBlock('天津橙宝鲜橙汁有限公司', { blankBefore: true }),
      txtBlock('总部地址：天津市静海经济开发区聚海道16号'),
      txtBlock('联系电话：+86 022-28011188'),
      boldBlock('商务合作对接', { blankBefore: true }),
      txtBlock('郝佳丽'),
      txtBlock('总经理助理'),
      txtBlock('联系电话：17310962656'),
      txtBlock('（添加请备注：公司 姓名 职位）'),
      hBlock('七、参考来源'),
      txtBlock('[1] 中国消费者网（2025），《HPP果汁成果汁界新晋顶流》'),
    ],
  }, {
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(
    html,
    /<p style="text-align: center;"><strong>天津橙宝鲜橙汁有限公司<\/strong><\/p>\n<p style="text-align: center;">总部地址：天津市静海经济开发区聚海道16号<\/p>\n<p style="text-align: center;">联系电话：\+86 022-28011188<\/p>/,
    '公司信息三行应居中且组内不插空行，不能被 logo 图注误吞'
  );
  assert.doesNotMatch(html, /font-size: 12px; color: #7f7f7f;">天津橙宝鲜橙汁有限公司/, '公司名不能被误判为图注小灰字');
  assert.match(
    html,
    /联系电话：\+86 022-28011188<\/p>\n<p><br><\/p>\n<p style="text-align: center;"><strong>商务合作对接<\/strong><\/p>/,
    '原文显式空段应只在公司信息与 BD 信息之间保留'
  );
  assert.match(
    html,
    /<strong>商务合作对接<\/strong><\/p>\n<p style="text-align: center;">郝佳丽<\/p>\n<p style="text-align: center;">总经理助理<\/p>\n<p style="text-align: center;">联系电话：17310962656<\/p>/,
    'BD 姓名/职位/电话应紧凑居中'
  );
  assert.match(
    html,
    /<p style="text-align: center;"><span style="font-size: 14px; color: #7f7f7f;">（添加请备注：公司 姓名 职位）<\/span><\/p>/,
    '备注行应按成品小灰字居中'
  );
});

test('网站什么是系列 URL 导入：联系区即使是最后一节也按信息块处理', () => {
  // WHY：不是所有文章都保证「联系」后面还有「参考来源」标题；联系区不能只靠倒数第二节识别。
  const hBlock = (text) => ({ k: 'h', text });
  const txtBlock = (text, extra = {}) => ({ k: 'txt', runs: [{ type: 'txt', text }], ...extra });
  const boldBlock = (text, extra = {}) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: true }], ...extra });
  const result = template.processBlocks({
    title: '联系最后一节样例',
    blocks: [
      hBlock('六、联系品牌方'),
      boldBlock('某某食品有限公司'),
      txtBlock('总部地址：上海市浦东新区一条很长很长但仍属于联系字段的地址信息'),
      boldBlock('商务合作对接', { blankBefore: true }),
      txtBlock('张三'),
      txtBlock('品牌经理'),
      txtBlock('联系电话：13800000000'),
      txtBlock('本文作者：Ian, FoodTalks'),
    ],
  }, {
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<p style="text-align: center;"><strong>某某食品有限公司<\/strong><\/p>/, '最后一节里的公司名也应居中');
  assert.match(html, /<p style="text-align: center;">总部地址：上海市浦东新区一条很长很长但仍属于联系字段的地址信息<\/p>/, '长地址字段也应作为联系信息居中');
  assert.match(html, /<p style="text-align: center;">张三<\/p>\n<p style="text-align: center;">品牌经理<\/p>\n<p style="text-align: center;">联系电话：13800000000<\/p>/, '最后一节里的 BD 信息仍应紧凑居中');
  assert.doesNotMatch(html, /text-align: center;">本文作者/, '文末作者边界不能被误并入联系信息块');
});

test('网站底部拖尾：按 active_preset_id 渲染对应方案的 BD 名片', () => {
  const result = template.processBlocks({
    title: '页脚样例',
    blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文。' }] }],
  }, {
    context: siteContext({
      modules: {
        bottom_blocks: {
          schema_version: 2,
          enabled: true,
          active_preset_id: 'p1',
          presets: [{
            id: 'p1',
            name: '默认',
            tip_mode: 'never',
            order: ['bd_card'],
            blocks: {
              bd_card: { type: 'rich_html', enabled: true, fields: { html_lines: ['<p>BD名片出现</p>'] } },
            },
          }],
        },
      },
    }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /BD名片出现/, 'active preset 启用的 bd_card 必须渲染');
});

test('网站底部拖尾：来源号命中 match_sources 时自动切换至对应拖尾方案并抑制提示声明', async () => {
  const { SITE_BOTTOM_BLOCKS_DEFAULT, ASSET_LIBRARY_DEFAULT } = await import('../public/js/footer-segments-defaults.js');
  const result = template.processBlocks({
    title: '展会项目推文样例',
    source_name: 'FBIF食品创新展',
    blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文。' }] }],
  }, {
    context: siteContext({
      modules: {
        asset_library: ASSET_LIBRARY_DEFAULT,
        bottom_blocks: { ...SITE_BOTTOM_BLOCKS_DEFAULT, enabled: true },
      },
    }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /关注FBIF食品创新展/, '应命中项目推文方案的展会关注标题');
  assert.match(html, /fbif-expo-qr\.jpg/, '应输出展会二维码素材');
  assert.match(html, /关注FBIF食品饮料创新公众号/, '应输出公众号二维码标题');
  assert.match(html, /fbif-mp-qr\.jpg/, '应输出公众号二维码素材');
  assert.doesNotMatch(html, /商务合作/, '项目推文方案不输出常规商务合作块');
  assert.doesNotMatch(html, /<strong>提示：<\/strong>/, '项目推文原创 不输出提示声明');
});

test('网站底部拖尾：编辑器手选「转载」（manualStrategy=repost）可覆盖原稿原创判定并按 tip_mode=repost_only 补出转载声明', async () => {
  const { SITE_BOTTOM_BLOCKS_DEFAULT, ASSET_LIBRARY_DEFAULT } = await import('../public/js/footer-segments-defaults.js');
  const result = template.processBlocks({
    title: '展会项目推文样例',
    source_name: 'FBIF食品创新展',
    provenance: { original: true, source: 'FBIF食品创新展' },
    blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文。' }] }],
  }, {
    context: siteContext({
      modules: {
        asset_library: ASSET_LIBRARY_DEFAULT,
        bottom_blocks: { ...SITE_BOTTOM_BLOCKS_DEFAULT, enabled: true },
      },
    }),
    isRepost: true,
    manualStrategy: 'repost',
  });
  const html = result.lines.join('\n');
  assert.equal(result.siteIsRepost, true, '手选转载后 siteIsRepost 应为 true');
  assert.equal(result.footerPresetId, 'project-article', '仍应命中项目推文方案');
  assert.match(html, /本文为转载文章/, '项目推文切到转载后应输出转载出处声明');
  assert.match(html, /关注FBIF食品创新展/, '项目推文两张二维码仍应保留');
});

test('网站底部拖尾：BD 名片区块支持单篇素材引用覆盖', () => {
  const result = template.processBlocks({
    title: 'BD 名片选择样例',
    blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文。' }] }],
  }, {
    context: siteContext({
      _bottomBlocksOverride: {
        enabled: true,
        show_tip: false,
        overrides: {
          bd_card: {
            enabled: true,
            fields: {
              html_lines: ['<p><img class="mc-img" src="{{asset#ftss_bd_tiki}}" alt="BD名片" width="600" /></p>'],
            },
          },
        },
      },
      modules: {
        asset_library: {
          assets: [
            { id: 'ftss_bd_soso', label: 'BD名片 Soso', url: '/assets/ft-series/bd/soso.png', scope: 'global' },
            { id: 'ftss_bd_tiki', label: 'BD名片 Tiki', url: '/assets/ft-series/bd/tiki.png', scope: 'global' },
          ],
        },
        bottom_blocks: {
          schema_version: 2,
          enabled: true,
          active_preset_id: 'p1',
          presets: [{
            id: 'p1',
            name: '默认',
            tip_mode: 'never',
            order: ['bd_card'],
            blocks: {
              bd_card: {
                frontend_editable: true,
                type: 'rich_html',
                enabled: true,
                fields: {
                  html_lines: ['<p><img class="mc-img" src="{{asset#ftss_bd_soso}}" alt="BD名片" width="600" /></p>'],
                },
              },
            },
          }],
        },
      },
    }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /\/assets\/ft-series\/bd\/tiki\.png/, '应渲染当前文章选择的 Tiki 名片');
  assert.doesNotMatch(html, /\/assets\/ft-series\/bd\/soso\.png/, '不应回退到默认 Soso 名片');
});

// ---- 统一表格样式（网站渲染：本就 inline-style，与公众号物理隔离各写各的 renderTable） ----
// WHY：网站渠道也要支持表格，默认样式与公众号同一套（蓝底白字表头 + 浅灰网格线 = 统一），
// 但渲染函数物理隔离；样式读扁平 config 键，缺省降级与服务端 defaultRuleConfig 逐字一致。

test('网站 DOCX 表格渲成 inline-style <table>（默认与公众号同一套蓝底白字）', () => {
  const result = template.processDocx({
    paragraphs: [
      tablePara([
        [tableCell('产品名称', true), tableCell('价格', true)],
        [tableCell('话梅'), tableCell('¥11.9')],
      ]),
    ],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<table[^>]*border-collapse: collapse/);
  assert.match(html, /background-color: #01396a/, '表头默认 FoodTalks 蓝');
  assert.match(html, /color: #ffffff/, '表头白字');
  assert.match(html, /border: 1px solid #e5e7eb/, '浅灰网格线');
  assert.match(html, /产品名称/);
  assert.match(html, /¥11\.9/);
});

test('网站默认 DOCX 表格保留 Word colWidths（共享底层能力）', () => {
  const imgCell = (file) => ({ runs: [{ type: 'img', file, w: '12%', aspect: 1 }], header: false });
  const result = template.processDocx({
    paragraphs: [
      tablePara([
        [tableCell('图片', true), tableCell('渠道', true), tableCell('名称', true), tableCell('供货商', true)],
        [imgCell('p1.png'), tableCell('几多全'), tableCell('咸蛋黄香脆鱼皮110g'), tableCell('安徽灵猫食品有限公司')],
      ], [1305, 1485, 2205, 3285]),
    ],
    imgCache: { 'p1.png': 'blob:p1' },
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');

  assert.match(html, /<colgroup>/, '网站默认也必须消费中性表格模型里的 DOCX 列宽');
  assert.match(html, /<col width="16%" style="width: 15\.76%;"/, '图片列按 Word gridCol 保持窄列');
  assert.doesNotMatch(html, /<col width="25%"/, '四列表格不得退化成等宽 25%');
  assert.match(html, /<img[^>]*src="blob:p1"/, '列宽修复不能破坏单元格图片 src 注入');
});

test('网站表格图片按 Word 显示宽度渲染（width 属性+style 双写，防 CMS 剥样式后大小不一）', () => {
  // WHY：编辑在 Word 里把产品图统一设置显示大小（drawing extent cx），渲染层丢掉它就会按
  // 原图像素各显各的 →"图片大小不一样"。wpx 是 parser 从 cx 换算的 CSS px；width 属性与
  // style 双写是因为真值审计（news/62475）证实 CMS 保留 img 属性与 style、但会剥 td 样式。
  const imgCell = (file, wpx) => ({ runs: [{ type: 'img', file, w: '12%', aspect: 1, wpx }], header: false });
  const result = template.processDocx({
    paragraphs: [tablePara([
      [imgCell('p1.png', 96), tableCell('几多全')],
      [imgCell('p2.png', 0), tableCell('金粒门')], // wpx 缺失/为 0 → 维持原输出形态
    ])],
    imgCache: { 'p1.png': 'blob:p1', 'p2.png': 'blob:p2' },
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<img width="96" style="display: block; margin: 0 auto; width: 96px; max-width: 100%; height: auto;" src="blob:p1"/,
    '有 wpx:width 属性 + style 宽度双写,预览与 Word 所见一致');
  assert.match(html, /<img style="display: block; margin: 0 auto; max-width: 100%; height: auto;" src="blob:p2"/,
    '无 wpx:输出与旧版字节一致,不猜宽度');
});

test('网站表格 td 带 align 等存活属性（CMS 剥 td 样式后居中不丢）', () => {
  const result = template.processDocx({
    paragraphs: [tablePara([[tableCell('h', true)], [tableCell('x')]])],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<table border="1" cellpadding="8" /, '网站表格外壳带 border+cellpadding 属性');
  assert.match(html, /<td align="center" bgcolor="#01396a" style="[^"]*"><strong>h<\/strong><\/td>/, '表头三层防御');
  assert.match(html, /<td align="center" style="[^"]*">x<\/td>/, '正文格 align 属性');
});

test('网站表格样式可被规则后台 config 覆盖（红线：不可写死）', () => {
  const result = template.processDocx({
    paragraphs: [tablePara([[tableCell('h', true)], [tableCell('x')]])],
    imgCache: {},
    context: siteContext({ table_header_bg: '#123456', table_border_color: '#abcdef', table_font_size: '18' }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /background-color: #123456/, '表头底色走 config 覆盖');
  assert.match(html, /border: 1px solid #abcdef/, '边框色走 config 覆盖');
  assert.match(html, /font-size: 18px/, '字号走 config 覆盖');
});

test('网站 DOCX 表格单元格内图片渲成 inline <img>（src 注入；空 src 跳过）', () => {
  const imgCell = (file) => ({ runs: [{ type: 'img', file, w: '80%' }], header: false });
  const result = template.processDocx({
    paragraphs: [tablePara([
      [imgCell('p1.png'), tableCell('话梅')],
      [imgCell('missing.png'), tableCell('芒果干')],
    ])],
    imgCache: { 'p1.png': 'blob:p1' }, // missing.png 不在缓存 → 空 src
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<img[^>]*src="blob:p1"/, '有缓存的单元格图渲成 inline <img>');
  assert.match(html, /<img[^>]*max-width: 100%/, '单元格图尺寸受约束');
  assert.doesNotMatch(html, /<img[^>]*src="">/, '网站绝不输出空 src 图');
  // 负向断言：单元格图不吃 run 的 w 百分比（撑爆 table-layout:fixed），只走 max-width:100%。
  assert.doesNotMatch(html, /<img[^>]*\bwidth:\s*80%/, '单元格图不复用 run 宽度');
  assert.match(html, /话梅/);
});

test('网站表格单元格 http 图加 referrerpolicy（绕防盗链）；blob 图不加', () => {
  const imgCell = (file) => ({ runs: [{ type: 'img', file, w: '80%' }], header: false });
  const result = template.processDocx({
    paragraphs: [tablePara([[imgCell('remote.png'), imgCell('local.png')]])],
    imgCache: { 'remote.png': 'https://mmbiz.qpic.cn/x.png', 'local.png': 'blob:local' },
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.match(html, /<img[^>]*src="https:\/\/mmbiz\.qpic\.cn\/x\.png"[^>]*referrerpolicy="no-referrer"/, 'http 图加防盗链');
  assert.doesNotMatch(html, /src="blob:local"[^>]*referrerpolicy/, '本地 blob 图不加 referrerpolicy');
});

test('网站 DOCX：带标题样式的「参考来源：」仍渲染成 #888 灰色 ref（不退化为大标题）', () => {
  // WHY 回归守卫：中文 DOCX 常给「参考来源：」打『标题3』样式/大纲级别。共享层 isHeading
  // 比旧网站宽，若把它升成 <h2>，会逃逸 applyFoodTalksBehavior 的参考识别（只扫 k:'p'），
  // 导致参考区块丢失 #888 灰色口径、[n] 降级黑色正文。此前无测试覆盖，回归零捕获。
  const result = template.processDocx({
    paragraphs: [
      textPara('正文段落。'),
      textPara('参考来源：', { hasHeadingStyle: true }),   // 带标题样式
      textPara('[1] 某篇论文. 2020.'),
      textPara('[2] 另一篇. 2021.'),
    ],
    imgCache: {},
    context: siteContext({ muted_color: '#888888' }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /<h2[^>]*>\s*参考来源/, '参考段头不得渲染成 <h2> 大标题');
  assert.match(html, /#888888/, '参考区块必须保留 #888 灰色口径');
  assert.match(html, /\[1\]/, '参考条目保留');
});

test('网站 DOCX：标题口径——outlineLvl 与中文「标题N」样式段都识别为标题', () => {
  // WHY：用户裁定「结构共用」，标题检测与公众号共用（outlineLvl||heading 样式）。锁住这条
  // 扩大的口径，防未来误改（规则九）。注意：纯正文不得误升标题。
  const result = template.processDocx({
    paragraphs: [
      textPara('作者：张三'),
      textPara('用大纲级别的小节标题', { hasOutlineLevel: true }),
      textPara('这是普通正文，不该升标题。'),
    ],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  assert.equal(result.headingN, 1, '恰好识别 1 个标题');
  const html = result.lines.join('\n');
  assert.match(html, /<h2[^>]*>用大纲级别的小节标题<\/h2>/, 'outlineLvl 段升为 <h2>');
  assert.doesNotMatch(html, /<h2[^>]*>这是普通正文/, '正文不得误升标题');
});

test('网站 DOCX：空作者名「作者：」也剥离其前置材料（红线#12）', () => {
  const result = template.processDocx({
    paragraphs: [
      textPara('【编辑前置材料勿外传】'),
      textPara('作者：'),
      textPara('正文第一段。'),
    ],
    imgCache: {},
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /勿外传/, '空作者名也要剥离前置材料');
  assert.match(html, /正文第一段/, '正文保留');
});

test('网站 DOCX：缓存未命中时 imgN 反映实际渲染图数（不高估）', () => {
  // WHY（nit→守卫）：一张命中 + 一张未命中，只应渲染 1 个 <img>，imgN 也应为 1。
  const result = template.processDocx({
    paragraphs: [imgPara('hit.png'), imgPara('miss.png')],
    imgCache: { 'hit.png': 'blob:hit' },
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  const imgCount = (html.match(/<img\b/g) || []).length;
  assert.equal(imgCount, 1, '只渲染命中那张图');
  assert.equal(result.imgN, 1, 'imgN 必须等于实际渲染图数，不得高估为 2');
  assert.match(html, /blob:hit/);
  assert.doesNotMatch(html, /src="\s*"/);
});

test('网站 DOCX：真实文章 fixture 不出现空 src，图片全部带 src', async () => {
  // WHY：用真实 35 段·多图 DOCX 端到端验证，比合成段落更接近线上场景。
  const buffer = await fs.readFile(new URL('./fixtures/tea-pyramid.docx', import.meta.url));
  const docx = await parseDocx(buffer);
  const result = template.processDocx({
    paragraphs: docx.paragraphs,
    imgCache: docx.imgCache,
    context: siteContext({}),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /src="\s*"/, '真实 DOCX 渲染不得出现空 src');
  // 每个 <img> 都必须带非空 src
  const imgs = html.match(/<img\b[^>]*>/g) || [];
  assert.ok(imgs.length > 0, 'fixture 应含图片');
  for (const tag of imgs) {
    assert.match(tag, /src="[^"]+"/, `图片标签必须带非空 src：${tag}`);
  }
});

// ── 2026-06-11 飞书反馈批次（成品 news/62303 逐元素核对）──

test('网站 URL 导入：目录条目渲染为普通段落且条目间无空行（反馈问题十）', () => {
  // WHY：62303 成品目录区仅「目录」二字是 h2，条目是 16px 普通文本、紧密相连；
  // 旧行为把「一、…」条目升级成 h2 蓝粗大字，且「六、参考来源」被误判 ref-header。
  const hBlock = (text) => ({ k: 'h', text });
  const txtBlock = (text) => ({ k: 'txt', runs: [{ type: 'txt', text }] });
  const result = template.processBlocks({
    title: '上海艾录样例',
    blocks: [
      hBlock('目录'),
      txtBlock('一、食品包装为什么需要“轻量化”方案？'),
      txtBlock('五、联系上海艾录'),
      txtBlock('六、参考来源'),
      hBlock('食品包装为什么需要“轻量化”方案？'),
      txtBlock('正文内容段。'),
    ],
  }, { context: siteContext({ modules: { bottom_blocks: { enabled: false, presets: [] } } }), isRepost: false });
  const html = result.lines.join('\n');
  assert.match(html, /<h2[^>]*>目录<\/h2>/, '「目录」二字保持 h2');
  assert.doesNotMatch(html, /<h2[^>]*>一、食品包装为什么需要“轻量化”方案？<\/h2>/, '目录条目不得升级 h2');
  assert.match(html, /<p[^>]*>一、食品包装为什么需要“轻量化”方案？<\/p>/, '目录条目应为普通段落');
  assert.doesNotMatch(html, /参考来源：/, '「六、参考来源」目录条目不得被误判为参考来源段头');
  // 条目间紧凑：两个相邻条目之间不得有空行 <p ...><br></p>
  assert.match(html, /一、食品包装为什么需要“轻量化”方案？<\/p>\n<p[^>]*>五、联系上海艾录<\/p>/, '目录条目间不插空行');
});

test('网站 URL 导入：规范标题2「1、2、3」渲成 h3，不进一级目录（62873）', () => {
  const hBlock = (text, extra = {}) => ({ k: 'h', text, ...extra });
  const txtBlock = (text) => ({ k: 'txt', runs: [{ type: 'txt', text }] });
  const boldTxt = (text) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: true }] });
  const result = template.processBlocks({
    title: '张小米难点样例',
    blocks: [
      hBlock('全行业卷价格，它为什么卷不动了'),
      txtBlock('一级章节正文。'),
      hBlock('创业三大“地狱级”难题'),
      boldTxt('1、第一大难点：改变消费习惯'),
      txtBlock('难点一正文。'),
      hBlock('2、第二大难点：改变消费场景'),
      txtBlock('难点二正文。'),
      hBlock('3、第三大难点：头部商超进场'),
      txtBlock('难点三正文。'),
      hBlock('结语'),
    ],
  }, { context: siteContext({ modules: { bottom_blocks: { enabled: false, presets: [] } } }), isRepost: false });
  const html = result.lines.join('\n');
  assert.match(html, /<h2[^>]*>全行业卷价格，它为什么卷不动了<\/h2>/, '无序号章节句是标题1 / h2');
  assert.match(html, /<h2[^>]*>创业三大“地狱级”难题<\/h2>/);
  assert.match(html, /<h2[^>]*>结语<\/h2>/);
  assert.match(html, /<h3[^>]*>1、第一大难点：改变消费习惯<\/h3>/, '加粗「1、」升标题2 / h3');
  assert.match(html, /<h3[^>]*>2、第二大难点：改变消费场景<\/h3>/);
  assert.match(html, /<h3[^>]*>3、第三大难点：头部商超进场<\/h3>/);
  assert.doesNotMatch(html, /<h2[^>]*>[123]、/, '标题2 不得写成标题1 / h2');
  assert.match(html, /难点一正文。<\/p>\n<h3/, '标题2 段前不空行');
});

test('网站 URL 导入：（一）编号标题升 h3 且括号半角化（反馈问题十-2）', () => {
  const hBlock = (text) => ({ k: 'h', text });
  const txtBlock = (text) => ({ k: 'txt', runs: [{ type: 'txt', text }] });
  const result = template.processBlocks({
    title: '样例',
    blocks: [
      hBlock('一、食品包装为什么需要“轻量化”方案？'),
      hBlock('（一）包装减量正在从“理念”变成“经营问题”'),
      txtBlock('正文段。'),
      hBlock('（二）在“少用料”和“够好用”之间找到平衡点'),
      txtBlock('又一段。'),
    ],
  }, { context: siteContext({ modules: { bottom_blocks: { enabled: false, presets: [] } } }), isRepost: false });
  const html = result.lines.join('\n');
  assert.match(html, /<h3[^>]*>\(一\)包装减量正在从“理念”变成“经营问题”<\/h3>/, '（一）应为 h3 且括号半角');
  assert.match(html, /<h3[^>]*>\(二\)在“少用料”和“够好用”之间找到平衡点<\/h3>/);
  // 62303 后台源码：h3 紧贴上文（无空行 div），间距由后台 CSS 提供
  assert.match(html, /正文段。<\/p>\n<h3/, 'h3 前不插空行');
});

test('网站 URL 导入：二维码 150、纵图长边 375（反馈问题十一/十五）', () => {
  const result = template.processBlocks({
    title: '样例',
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '正文段。' }] },
      { k: 'img', src: 'https://mmbiz.qpic.cn/qr.png', dataW: '161', dataRatio: '1.0124' },
      { k: 'img', src: 'https://mmbiz.qpic.cn/portrait.png', dataW: '840', dataRatio: '1.019047' },
      { k: 'img', src: 'https://mmbiz.qpic.cn/square.png', dataW: '1080', dataRatio: '1' },
      { k: 'img', src: 'https://mmbiz.qpic.cn/landscape.png', dataW: '1080', dataRatio: '0.75' },
    ],
  }, { context: siteContext({ modules: { bottom_blocks: { enabled: false, presets: [] } } }), isRepost: false });
  const html = result.lines.join('\n');
  assert.match(html, /qr\.png[^>]*width="150"/, '近正方形小图按二维码 150');
  assert.match(html, /portrait\.png[^>]*width="368"/, '840×856 纵图宽 368（高 375）');
  assert.match(html, /square\.png[^>]*width="375"/, '1:1 大图 375');
  assert.match(html, /landscape\.png[^>]*width="600"/, '横图维持 600');
});

test('网站 URL 导入：商务合作导联行渲染 14px 斜体灰、链接保留（反馈问题九）', () => {
  const result = template.processBlocks({
    title: '样例',
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '一文了解！' }] },
      { k: 'txt', runs: [
        { type: 'txt', text: '商务合作对接请点击：' },
        { type: 'link', text: '上海艾录商务合作联系方式', href: 'https://www.foodtalks.cn/company/ailu/contact' },
      ] },
    ],
  }, { context: siteContext({ modules: { bottom_blocks: { enabled: false, presets: [] } } }), isRepost: false });
  const html = result.lines.join('\n');
  assert.match(
    html,
    /<p><em><span style="font-size: 14px;"><span style="color: #7f7f7f;">商务合作对接请点击：<\/span><a href="https:\/\/www\.foodtalks\.cn\/company\/ailu\/contact"[^>]*>上海艾录商务合作联系方式<\/a><\/span><\/em><\/p>/,
    '62139/62303 成品口径：整行 14px 斜体、文本灰、链接保留'
  );
});

test('网站什么是系列 DOCX：上海艾录 6/15 反馈回归', () => {
  // WHY：6/15 飞书反馈集中在同一篇 DOCX 的结构错配：图注后标题空行、关于区 logo
  // 宽度、相关阅读/联系区空行、联系区误升标题、参考来源标题、文末图源/作者样式。
  // 这些只能在 ft-series 网站规则下生效，不能靠全局图片/标题规则兜底。
  const bold = boldPara;
  const center = (text) => textPara(text, { align: 'center' });
  const link = (text, href) => para({
    runs: [{ type: 'link', text, href }],
    text,
  });
  const blank = () => para({ isEmpty: true });

  const result = template.processDocx({
    paragraphs: [
      bold('三、为什么选择上海艾录微发泡片材？'),
      bold('（一）工艺优化，确保食品安全及包装表现'),
      textPara('通过工艺调试，上海艾录成功掌控了材料中气孔尺寸的一致性。'),
      blank(),
      imgPara('foam.jpeg', '96%', 2.69, [{ type: 'txt', text: '发泡后，原本透明或半透明的PP片材会呈现乳白色效果' }]),
      bold('（二）减少材料用量，降低采购成本'),
      textPara('相较传统实体塑料片材方案，上海艾录的微发泡片材单位面积的塑料用量可减少10%~30%。'),
      blank(),

      bold('四、关于上海艾录'),
      imgPara('logo.png', '52%', 1.5075, [{ type: 'txt', text: '上海艾录Logo' }]),
      textPara('上海艾录包装股份有限公司成立于2006年。'),
      blank(),
      textPara('相关阅读：'),
      link('深耕纸包装20年，储备上万种不同纸样材料的上海艾录是谁？', 'https://www.foodtalks.cn/news/53261'),
      link('对看不见的微型塑料说不，什么是上海艾录无塑膜纸基包装？', 'https://www.foodtalks.cn/news/50502'),
      link('纸包装不加塑料，也能防氧防潮？什么是上海艾录ESpeed™ Aishield？', 'https://www.foodtalks.cn/news/61922'),
      blank(),

      bold('五、联系上海艾录'),
      bold('上海艾录包装股份有限公司'),
      textPara('地址1：总部生产基地'),
      textPara('上海市金山区漕廊公路3588号'),
      blank(),
      textPara('电话：+86 021-57293030'),
      textPara('官网：http://www.ailugroup.com/'),
      blank(),
      bold('微信公众号'),
      imgPara('wechat.png', '26%', 1),
      center('（扫码关注上海艾录）'),
      blank(),
      bold('商务合作对接人联系方式'),
      bold('彭辉'),
      bold('上海艾录快消包装销售负责人'),
      textPara('邮箱：jessicapeng@ailugroup.com'),
      textPara('手机号：+86 186-2111-4182'),
      imgPara('bdqr.png', '26%', 1),
      center('（添加请备注：姓名 公司 职位）'),

      bold('六、参考来源'),
      textPara('[1] 中国包装联合会塑料包装分会（2026），《关于塑料包装制品企业成本合理传导的倡议书》'),
      textPara('[2] 中国蒙牛乳业有限公司（2024），《环境目标进展》'),
      textPara('[3] 中塑在线：中国塑料城指数'),
      textPara('[4] Guang-hong Hu, Wang Yue (2012), Microcellular Foam Injection Molding Process'),
      blank(),
      textPara('本文为标注来源的图片均来自上海艾录'),
      textPara('本文作者：Isaac, FoodTalks'),
    ],
    imgCache: {
      'foam.jpeg': 'blob:foam',
      'logo.png': 'blob:logo',
      'wechat.png': 'blob:wechat',
      'bdqr.png': 'blob:bdqr',
    },
    context: siteContext(seriesDocxConfig()),
    isRepost: false,
  });
  const html = result.lines.join('\n');

  assert.match(
    html,
    /乳白色效果<\/span><\/p><\/figcaption><\/figure>\n<h3>\(二\)减少材料用量，降低采购成本<\/h3>/,
    '原生 figure 图注后接 h3 时不得插空行'
  );
  assert.match(html, /src="blob:logo"[^>]*width="300"/, '关于区 logo 图固定宽 300');
  assert.match(
    html,
    /相关阅读：<\/p>\n<p><a href="https:\/\/www\.foodtalks\.cn\/news\/53261"[^>]*>深耕纸包装20年[\s\S]*?<\/p>\n<p><a href="https:\/\/www\.foodtalks\.cn\/news\/50502"/,
    '相关阅读标题与条目、条目之间应紧凑无空行'
  );
  assert.doesNotMatch(html, /<h2>上海艾录包装股份有限公司<\/h2>/, '联系区公司名不得误升 h2');
  assert.doesNotMatch(html, /<h2>商务合作对接人联系方式<\/h2>/, '联系区 BD 标题不得误升 h2');
  assert.match(
    html,
    /<p style="text-align: center;"><strong>上海艾录包装股份有限公司<\/strong><\/p>\n<p style="text-align: center;">地址1：总部生产基地<\/p>\n<p style="text-align: center;">上海市金山区漕廊公路3588号<\/p>/,
    '联系区公司信息应居中且组内紧凑'
  );
  assert.match(html, /<h2>六、参考来源<\/h2>/, '编号参考来源应保留为标题');
  assert.doesNotMatch(html, /参考来源：/, '编号参考来源不应退化为 ref-header 标签文案');
  assert.match(
    html,
    /\[4\][\s\S]*?<\/span><\/p>\n<p><br><\/p>\n<p><em><span style="font-size: 14px; color: #7f7f7f;">本文为标注来源的图片均来自上海艾录/,
    '文末图源说明与上方参考条目之间应有空行，并按 14px 灰斜体渲染'
  );
  assert.match(
    html,
    /本文为标注来源的图片均来自上海艾录<\/span><\/em><\/p>\n<p><em><span style="font-size: 14px; color: #7f7f7f;">本文作者：Isaac, FoodTalks/,
    '图源说明与作者行应组内紧邻换行'
  );
});

test('网站默认包：justify_paragraphs=false 不等于 ft-series 身份', () => {
  // WHY：隔离红线。ft-default 如果仅关闭两端对齐，也不能触发 ft-series 的摘要消费、
  // 联系区归一化、关于区 logo 300 等系列业务规则。
  const result = template.processDocx({
    paragraphs: [
      textPara('少用即环保，以年消耗1000吨塑料测算，可减少约692.0吨碳排放'),
      imgPara('head.jpeg', '96%', 1.333, [{ type: 'txt', text: '盛放食品的塑料托盒' }]),
      boldPara('五、联系上海艾录'),
      boldPara('上海艾录包装股份有限公司'),
      textPara('地址1：总部生产基地'),
    ],
    imgCache: { 'head.jpeg': 'blob:head' },
    context: siteContext({ justify_paragraphs: false, modules: { bottom_blocks: { enabled: false, presets: [] } } }),
    isRepost: false,
  });
  const html = result.lines.join('\n');
  assert.equal(result.summary || '', '', '未显式 site_variant=ft-series 时不得消费摘要');
  assert.match(html, /少用即环保/, 'ft-default 即使 justify=false 也应保留首段正文');
  assert.match(html, /<h2>上海艾录包装股份有限公司<\/h2>/, 'ft-default 不应套用 ft-series 联系区归一化');
});

test('转载稿开头已合成署名时删除文末公众号口径来源/作者，不再黑粗也不再重复（2026-08-18）', () => {
  // WHY：公众号惯例把「来源：/作者：」放文末；FoodTalks 网站开头已经写成
  // 「本文为X原创，作者：Y」。两头都留会和开头重复（数英 DIGITALING / 天下网商）。
  const txt = (text, bold = false) => ({ k: 'txt', runs: [{ type: 'txt', text, bold }] });
  const result = template.processBlocks({
    title: '康普茶样例',
    blocks: [
      txt('奶奶辈土味饮料翻红，一瓶6块9。'),
      txt('门店卖到45元，是两种康普茶生意。'),
      txt('这是第三段正文，讲品牌与渠道。'),
      txt('这是第四段正文，讲供应链。'),
      txt('来源：天下网商（ID：txws2013）', true),
      txt('作者：叶晨，编辑：张洁', true),
    ],
  }, { context: siteContext({ muted_color: '#888888' }), isRepost: true });
  const html = result.lines.join('\n');
  assert.match(html, /本文为天下网商原创，作者：叶晨，编辑：张洁，转载请联系出处。/, '开头应合成网站口径署名行');
  assert.doesNotMatch(html, />来源：天下网商（ID：txws2013）/, '开头已有署名则文末来源行应删除');
  assert.doesNotMatch(html, />作者：叶晨，编辑：张洁/, '开头已有署名则文末作者行应删除');
  assert.doesNotMatch(html, /<strong>来源：天下网商/, '来源行不得保留黑色加粗');
  assert.doesNotMatch(html, /<h2[^>]*>作者：/, '加粗作者行不得被升成 h2');
});

test('图+图注后接 h2 恰好一个空行；接 h3 紧贴无空行（2026-08-17 运营反馈：标题前多空行）', () => {
  const txt = (text) => ({ k: 'txt', runs: [{ type: 'txt', text }] });
  const result = template.processBlocks({
    title: '空行样例',
    blocks: [
      txt('开头正文段。'),
      { k: 'img', src: 'https://mmbiz.qpic.cn/pic-a.png', dataW: 900, dataRatio: 0.6 },
      { k: 'cap', text: '图片来源：微博@星巴克中国' },
      { k: 'h', text: '一、带图注后的大标题' },
      txt('第二段正文。'),
      { k: 'img', src: 'https://mmbiz.qpic.cn/pic-b.png', dataW: 900, dataRatio: 0.6 },
      { k: 'h', text: '二、无图注图片后的大标题' },
      txt('第三段正文。'),
      { k: 'img', src: 'https://mmbiz.qpic.cn/pic-c.png', dataW: 900, dataRatio: 0.6 },
      { k: 'cap', text: '图片来源：微博@喜茶' },
      { k: 'h', text: '（一）图注后的次级标题', level: 3 },
      txt('第四段正文。'),
    ],
  }, { context: siteContext({ muted_color: '#888888' }), isRepost: true });
  const lines = result.lines;
  const isBlank = (l) => /^<p style="text-align: (justify|center);"><br><\/p>$/.test(l || '');
  const idxH2a = lines.findIndex(l => /一、带图注后的大标题/.test(l));
  assert.ok(idxH2a > 1, 'h2 应存在');
  assert.ok(isBlank(lines[idxH2a - 1]), 'h2 前应有一个空行');
  assert.ok(!isBlank(lines[idxH2a - 2]), 'h2 前不得连续两个空行（图注空行不叠加）');
  const idxH2b = lines.findIndex(l => /二、无图注图片后的大标题/.test(l));
  assert.ok(isBlank(lines[idxH2b - 1]) && !isBlank(lines[idxH2b - 2]), '无图注图片后的 h2 前也应恰好一个空行');
  const idxH3 = lines.findIndex(l => /（一）图注后的次级标题/.test(l));
  assert.ok(!isBlank(lines[idxH3 - 1]), 'h3 紧贴上文（图注空行也要吃掉）');
});

test('重复出现的账号名装饰行不升 h2（2026-08-17 天下网商案例，线上成品口径=删除）', () => {
  const txt = (text) => ({ k: 'txt', runs: [{ type: 'txt', text }] });
  const result = template.processBlocks({
    title: '康普茶样例',
    blocks: [
      txt('第一段正文内容。'),
      { k: 'h', text: '天下网商' },
      { k: 'h', text: '年轻人买康普茶，首先因为好奇' },
      txt('第二段正文内容。'),
      { k: 'h', text: '天下网商' },
      { k: 'h', text: '6.9元和45元，是两种康普茶生意' },
      txt('第三段正文内容。'),
      { k: 'h', text: '天下网商' },
      { k: 'h', text: '一、带序号的重复标题' },
      { k: 'h', text: '一、带序号的重复标题' },
      txt('第四段正文内容。'),
    ],
  }, { context: siteContext({ muted_color: '#888888' }), isRepost: true });
  const html = result.lines.join('\n');
  assert.doesNotMatch(html, /<h2[^>]*>天下网商<\/h2>/, '重复账号名装饰行应删除');
  assert.doesNotMatch(html, /(^|>)天下网商(<|$)/, '装饰行不得残留为正文');
  assert.match(html, /<h2[^>]*>年轻人买康普茶，首先因为好奇<\/h2>/, '真标题保留');
  assert.match(html, /<h2[^>]*>一、带序号的重复标题<\/h2>/, '带序号标题即使重复也不删（不误删真标题）');
});

// 2026-11-30 起竖线写的来源、作者也认（红线 17），归一成开头一行署名（细则 §40），不再各留一行灰字。
test('转载稿头部声明行（来源｜、文｜竖线分隔）归一成开头署名（真实文章「文｜范婷婷」形态）', () => {
  const txt = (text, bold = false) => ({ k: 'txt', runs: [{ type: 'txt', text, bold }] });
  const result = template.processBlocks({
    title: '头部声明样例',
    blocks: [
      txt('来源｜天下网商（ID：txws2013）', true),
      txt('文｜范婷婷'),
      txt('这个夏天，康普茶突然变得常见。'),
      txt('第二段正文。'),
      txt('第三段正文。'),
      txt('第四段正文。'),
      txt('第五段正文。'),
      txt('第六段正文。'),
    ],
  }, { context: siteContext({ muted_color: '#888888' }), isRepost: true });
  const html = result.lines.join('\n');
  assert.match(html, /^<p[^>]*><em><span style="font-size: 14px; color: #888888;">本文为天下网商原创，作者：范婷婷，转载请联系出处。/, '开头一行灰字署名');
  assert.doesNotMatch(html, /来源｜天下网商|文｜范婷婷/, '原来的两行并进开头署名，不再单独留着');
});

test('行首阿拉伯序号保留半角点，句中/年份仍转换（2026-09-29 小罐茶网站稿 `1。 金骏眉` 回归）', () => {
  const txt = (runs) => ({ k: 'txt', runs });
  const t = (text, bold = false) => ({ type: 'txt', text, bold });
  const result = template.processBlocks({
    title: '序号标点样例',
    blocks: [
      txt([t('莫兰迪组合茶的茶叶体验如下：')]),
      txt([t('1. 金骏眉：同样是地瓜香，这款温和一点点。')]),
      txt([t('12.滇红茶：温润、柔和。')]),
      txt([t('3', true), t('. 铁观音茶：兰花香型。')]),
      txt([t('产量达到100.下一步再扩产。')]),
      txt([t('2024.这一年很关键。')]),
      txt([t('价格涨了1.5倍。')]),
    ],
  }, { context: siteContext({ muted_color: '#888888' }) });
  const html = result.lines.join('\n');
  assert.match(html, /1\. 金骏眉/);
  assert.match(html, /12\.滇红茶/);
  assert.match(html, /<strong>3<\/strong>\. 铁观音茶/, '序号单独成 run 时仍按段首判断');
  assert.doesNotMatch(html, /\d。 ?(金骏眉|滇红茶|铁观音)/);
  assert.match(html, /100。下一步/, '句中数字后的点仍转全角');
  assert.match(html, /2024。这一年/, '四位年份不算序号');
  assert.match(html, /1\.5倍/, '小数不动');
});

test('英文缩写的点保留半角（2026-10-23 #289 `Salt Co。和` 回归）', () => {
  const txt = (runs) => ({ k: 'txt', runs });
  const t = (text, bold = false) => ({ type: 'txt', text, bold });
  const result = template.processBlocks({
    title: '缩写标点样例',
    blocks: [
      txt([t('Jacobsen Salt Co.和Counter Culture Coffee等品牌正在推动产地故事的普及，而Row 7 Seed Co.的罐装农产品则着重展示产地。')]),
      txt([t('Apple Inc. 发布新品，Nestlé S.A.旗下品牌跟进，'), t('U.S', true), t('.市场反应平平。')]),
      txt([t('这个品牌叫Oatly.它来自瑞典，它卖到了Taco.然后扩张。')]),
    ],
  }, { context: siteContext({ muted_color: '#888888' }) });
  const html = result.lines.join('\n');
  assert.match(html, /Salt Co\.和Counter/);
  assert.match(html, /Seed Co\.的罐装/);
  assert.match(html, /Apple Inc\. 发布/);
  assert.match(html, /S\.A\.旗下/);
  assert.match(html, /<strong>U\.S<\/strong>\.市场/, '缩写跨 run 时按段内前文判断');
  assert.match(html, /Oatly。它来自瑞典/, '普通英文词后的点仍是句末');
  assert.match(html, /Taco。然后/, '词尾恰好是 co 不算缩写');
});

test("词中撇号统一成英文 '（2026-10-15 tea'stone 茶馆稿：原文 ' 与 ’ 混用）", () => {
  const txt = (runs) => ({ k: 'txt', runs });
  const t = (text, bold = false) => ({ type: 'txt', text, bold });
  const result = template.processBlocks({
    title: '撇号样例',
    blocks: [
      txt([t('但这个少数就包含了'), t("tea'stone", true), t('。')]),
      txt([t('把中国文化融进现代产品，tea’stone是做得最好的。')]),
      txt([t('他说‘美’是关键。')]),
    ],
  }, { context: siteContext({ muted_color: '#888888' }) });
  const html = result.lines.join('\n');
  assert.ok(html.includes("<strong>tea'stone</strong>"), "原文英文 ' 原样保留");
  assert.ok(html.includes("，tea'stone是做得最好的"), '原文 U+2019 词中撇号改成英文');
  assert.ok(html.includes('‘美’'), '中文单引号对不动');
  assert.ok(!html.includes('tea’stone'));
});
