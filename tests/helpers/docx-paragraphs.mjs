// Word 段落对象（parser.js buildParagraph / buildTableBlock 产出的形状），
// 给直接调模板 processDocx、classifyDocxArticle 的测试造输入。

export function para(overrides = {}) {
  return {
    runs: [], text: '', isEmpty: false, hasImg: false, align: 'left',
    isList: false, styleId: '', styleName: '', styleChain: [],
    contextualSpacing: false, spacing: {}, hasOutlineLevel: false,
    hasHeadingStyle: false, hasHL: false, allBold: false, fontSizes: [],
    ...overrides,
  };
}

// 一段字；extra 可以换掉任何字段（比如给 runs、spacing、hasHeadingStyle）。
export function textPara(text, extra = {}) {
  return para({ text, runs: text ? [{ type: 'txt', text }] : [], isEmpty: !String(text || '').trim(), ...extra });
}

// 整段加粗的一段字。
export function boldPara(text, extra = {}) {
  return textPara(text, { runs: [{ type: 'txt', text, bold: true }], allBold: true, ...extra });
}

// 一张图：w 是 Word 里的显示宽度，aspect 是宽高比，after 是同一段里跟在图后面的字。
export function imgPara(file, w = '100%', aspect = 0, after = []) {
  return para({
    runs: [{ type: 'img', file, w, aspect }, ...after],
    text: after.map(run => run.text || '').join(''),
    hasImg: true,
  });
}

export const tableCell = (text, header = false) => ({ runs: [{ type: 'txt', text }], header });

export function tablePara(rows, colWidths = []) {
  return para({ type: 'table', rows, colWidths });
}
