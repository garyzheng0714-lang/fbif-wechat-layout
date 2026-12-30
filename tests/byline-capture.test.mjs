import test from 'node:test';
import assert from 'node:assert/strict';
import { installRenderGlobals } from './helpers/render-env.mjs';

installRenderGlobals();
const fbif = (await import('../public/js/templates/fbif.js')).default;
const { createRenderContext } = await import('../public/js/render-context.js');

for (const [role, key] of [['作者', 'author'], ['来源', 'source'], ['编辑', 'editor']]) {
  test(role + '规则缺少捕获组或可选组未匹配时仍保留姓名', async () => {
    for (const pattern of ['^' + role + '：', '^' + role + '：(乙)?甲$', '^' + role + '：(.+)$']) {
      const params = { [key + '_line_regex']: { type: 'string', default: pattern } };
      const context = createRenderContext({ rawRule: { behavior: { params } } });
      const text = role + '：甲';
      const md = await fbif.processMd(text + '\n\n正文内容', { context });
      const blocks = [text, '正文内容'].map(value => ({ k: 'txt', runs: [{ type: 'txt', text: value }] }));
      const rich = fbif.processBlocks({ title: '', blocks }, { context });
      for (const result of [md, rich]) assert.match(result.lines.join(''), /甲/, pattern);
    }
  });
}
