import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAssetReferenceIndex } from '../public/js/asset-library-rule-editor.js';

test('素材库引用索引能扫描规则模块里的 #id 与旧 usage token', () => {
  const index = buildAssetReferenceIndex([{
    id: 'rule-a',
    name: '规则 A',
    config: {
      modules: {
        bottom_blocks: { blocks: { card: { fields: { image: '{{asset#card_a}}' } } } },
        fbif_footer: { segments: { logo: { html_lines: ['<img src="{{asset:logo}}">'] } } },
      },
    },
  }], [
    { id: 'card_a', usage: 'avatar' },
    { id: 'logo_a', usage: 'logo' },
  ]);

  assert.equal(index.card_a.length, 1);
  assert.equal(index.logo_a.length, 1);
  assert.equal(index.card_a[0].presetName, '规则 A');
  assert.match(index.logo_a[0].path, /fbif_footer/);
});
