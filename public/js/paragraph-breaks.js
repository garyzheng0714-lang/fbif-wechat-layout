// 这篇稿子靠什么分段（红线#18）：
//   · 用空行分段（莫特、「什么是」系列的稿子）：段与段之间空一行，没空行连着的几行是一组（网址、目录、联系方式），排紧；
//   · 靠段距分段（2026-11-02 EZ 豆腐稿）：飞书、Word 里每段自带段距，段与段之间不空行，每段都要留空。
// 只看长段（≥30 字）之间：短行连着多是有意排紧的一组，不代表作者的分段习惯。
// 2026-11-02 拿 11 篇飞书稿核对：用空行分段的长段之间 91%–100% 空了一行，EZ 稿只有 15%。

const PROSE_MIN_CHARS = 30;

// paragraphs：按原文顺序 [{ text, blankBefore, body }]；body=false（标题、图、列表）打断相邻。
// 没有相邻长段时按用空行分段（原来的排法）。
export function separatesWithBlankLines(paragraphs) {
  let pairs = 0;
  let blank = 0;
  let prevProse = false;
  for (const p of paragraphs || []) {
    const prose = !!(p && p.body) && String(p.text || '').replace(/\s+/g, '').length >= PROSE_MIN_CHARS;
    if (prose && prevProse) {
      pairs++;
      if (p.blankBefore) blank++;
    }
    prevProse = prose;
  }
  return pairs === 0 || blank * 2 >= pairs;
}

// 公众号两个模板（fbif.js、foodtalks-series.js）的连续正文排紧：相邻两段正文（kind 在 bodyKinds 里，
// 两边块名不同）都来自 Word/飞书、之间没有原文空段，且同属列表、同样式带 contextualSpacing，
// 或段后、段前距都 ≤160 时不留 gap。
export function isCompactDocxPair(a, b, bodyKinds) {
  if (!a || !b) return false;
  if (!bodyKinds.includes(a.k) || !bodyKinds.includes(b.k)) return false;
  if (!a.fromDocx || !b.fromDocx || b.blankBefore) return false;
  if (a.isList && b.isList) return true;
  if (sameDocxStyle(a, b) && (a.contextualSpacing || b.contextualSpacing)) return true;
  // 靠段距分段的稿（段与段之间不空行）每段都留空，小段距不算一组。
  if (a.blankLineBreaks === false) return false;
  const after = Number(a.spacing && a.spacing.after);
  const before = Number(b.spacing && b.spacing.before);
  return Number.isFinite(after) && after <= 160 &&
    (!Number.isFinite(before) || before <= 160);
}

function sameDocxStyle(a, b) {
  if (a.styleId && b.styleId) return a.styleId === b.styleId;
  if (a.styleName && b.styleName) return a.styleName === b.styleName;
  return false;
}
