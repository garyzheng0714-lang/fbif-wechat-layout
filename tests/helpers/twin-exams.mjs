// Go/网页各写一份的判定，两边读同一份考卷 api/testdata/twin-exams/*.json（Go 那一半见 api/twin_exam_test.go）。
// 每行 in 是输入，out 按实现列出今天的结果；go.* 由 Go 考，js.* 由这里考。两边不一样的照实记（用户 2026-12 定「先不统一」），
// 成对的两列不一样时那行要写 drift 说明；谁再变，考卷就红。
import { readFile, readdir } from 'node:fs/promises';
import { DOMParser } from 'linkedom';

import { validateBehaviorRegexDocument, validateBehaviorRegexSource } from '../../public/js/rule-behavior-utils.js';
import {
  HEAD_CREDIT_SCAN,
  compileSiteRegex,
  creditLineTester,
  extractRepostSource,
  isOwnAccountName,
  matchesRefHeader,
  stripWechatTrailer,
} from '../../public/js/rule-behavior-foodtalks.js';
import { SITE_BEHAVIOR } from '../../public/js/rule-defaults.gen.js';
import {
  decideSiteHeadings,
  headingLevels,
  isBoldHeading,
  isSecondaryNumberedText,
} from '../../public/js/heading-detect.js';
import { separatesWithBlankLines } from '../../public/js/paragraph-breaks.js';
import { validateFooterHTML } from '../../public/js/footer-html-policy.js';
import { classifyDocxArticle } from '../../public/js/docx-article-model.js';

export const TWIN_EXAM_DIR = new URL('../../api/testdata/twin-exams/', import.meta.url);

export async function loadTwinExams() {
  const names = (await readdir(TWIN_EXAM_DIR)).filter(f => f.endsWith('.json')).sort();
  return Promise.all(names.map(async name => ({
    name: name.slice(0, -'.json'.length),
    exam: JSON.parse(await readFile(new URL(name, TWIN_EXAM_DIR), 'utf8')),
  })));
}

const ok = fn => { try { fn(); return true; } catch { return false; } };
const p = text => ({ k: 'p', runs: [{ type: 'txt', text }] });
const bold = text => [{ type: 'txt', text, bold: true }];
const siteRefHeaderRe = compileSiteRegex(SITE_BEHAVIOR.ref_header_regex);
const noCaptionLead = { captionLeadRe: /$^/ };
const docxPara = text => ({
  runs: [{ type: 'txt', text }], text, isEmpty: false, hasImg: false, align: 'left', isList: false, styleId: '', styleName: '',
  contextualSpacing: false, spacing: {}, hasOutlineLevel: false, hasHeadingStyle: false, hasHL: false,
});

export const JS_TWIN_IMPLS = {
  'regex-safety': {
    'js.validateBehaviorRegexSource': src => ok(() => validateBehaviorRegexSource(src)),
    'js.regexKey': key => !ok(() => validateBehaviorRegexDocument({ [key]: '(a+)+$' })),
  },
  'credit-line': {
    'js.creditLineTester': text => creditLineTester({})(p(text)),
    'js.HEAD_CREDIT_SCAN': () => HEAD_CREDIT_SCAN,
  },
  'wechat-trailer': {
    'js.stripWechatTrailer': lines => stripWechatTrailer(lines.map(p), undefined, undefined, undefined, siteRefHeaderRe).elems.length,
  },
  'heading-numbers': {
    'js.sectionNumberHeading': text => !decideSiteHeadings([{ k: 'h', text }, { k: 'h', text: '渠道下沉的打法' }])
      .some(e => e.text === text),
    'js.isSecondaryNumberedText': text => isSecondaryNumberedText(text),
    'js.isTopHeading': texts => headingLevels(texts.map(text => ({ k: 'h', text }))).map(level => level === 2),
  },
  'heading-sentence-end': {
    'js.isBoldHeading': text => isBoldHeading(bold(text)),
  },
  'paragraph-breaks': {
    'js.separatesWithBlankLines': paras => separatesWithBlankLines(paras.map(x => ({
      text: x.text, blankBefore: !x.tight, body: x.kind !== 'h',
    }))),
  },
  'footer-html': {
    'js.validateFooterHTML': html => validateFooterHTML(html, {
      parseDocument: source => new DOMParser().parseFromString(source, 'text/html'),
    }) === '',
  },
  'ref-header': {
    'js.siteRefHeader': text => matchesRefHeader(text, siteRefHeaderRe),
    'js.docxRefSection': text => classifyDocxArticle([docxPara('正文。'), docxPara(text), docxPara('[1] 某报告')], {}, {})
      .elems.some(e => e.k === 'refH'),
  },
  provenance: {
    'js.isOwnAccountName': name => isOwnAccountName(name),
    'js.repostDisclosure': text => stripWechatTrailer([p('正文。'), p('提示：'), p(text)], [], [], [], siteRefHeaderRe).elems.length === 1,
    'js.extractRepostSource': lines => extractRepostSource(lines.map(p)),
  },
  'caption-credit': {
    'js.captionLead': text => isBoldHeading(bold(text), noCaptionLead) && !isBoldHeading(bold(text)),
  },
};

// 这几份的网页一半在 frontend/tests/（vitest）：char-count → char-count-exam.test.ts。
export const VITEST_TWIN_EXAMS = new Set(['char-count']);
