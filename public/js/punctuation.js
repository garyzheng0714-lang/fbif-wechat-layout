// Smart CJK punctuation converter.
//
// Rules:
//   1. Paragraphs with < 20% CJK characters are treated as English and left alone.
//   2. Chinese paragraphs convert ASCII punctuation to full-width, EXCEPT where
//      both neighboring non-space chars are ASCII alphanumeric (protects `Co., Ltd.`,
//      numbers like `35,000`, decimals, etc.).
//   2b. Parentheses are the one exception to rule 2: inside a Chinese paragraph
//      `(` / `)` ALWAYS become `（` / `）`, even when flanked by ASCII
//      (`FoodTech (NYSE: FDN)` → `FoodTech（NYSE: FDN）`). Editorial rule: a
//      Chinese paragraph must not carry halfwidth parens. Punctuation *inside*
//      an English parenthetical is still protected by rule 2, and masked
//      regions (rule 5) are still exempt, so URLs and code keep their parens.
//   2c. A line-start Arabic ordinal (`1.`, `12.`) keeps its halfwidth period —
//      it is a list/heading marker, not a sentence end (`1. “洗茶”` must not
//      become `1。 “洗茶”`). Only 1–3 digits at line start: mid-sentence
//      `达到100.下一步` and a 4-digit year `2024.` still convert.
//   2d. An English abbreviation keeps its period even when Chinese follows
//      with no space (`Salt Co.和`, `U.S.市场`); see ABBREVIATION_TAIL_RE.
//   3. Double and single quotes strictly alternate open → close → open → ...
//      per type, independently. The emitted direction depends only on the
//      direction of the previous same-type quote in the paragraph; context
//      (surrounding punctuation, whitespace) is never used to guess. Pre-existing
//      curly quotes are normalized to ASCII first, then re-emitted by the same
//      rule — Word / WPS frequently stores every quote as the same direction,
//      so trusting the input direction is unsafe. A mid-word apostrophe
//      (`tea'stone`, `it’s`) is emitted as ASCII `'` without flipping state:
//      U+2019 renders full-width in CJK fonts and reads as a Chinese closing
//      quote (2026-10-15 user report: `tea'stone` → `tea’stone`).
//   4. Alternation state resets on paragraph breaks (two or more consecutive
//      newlines) so an unclosed quote in one paragraph does not corrupt the next.
//   5. Fenced/inline code, URLs, emails, and HTML tags are masked before conversion
//      and restored after, so their contents are never modified. URL masks stop at
//      trailing CJK punctuation like `。，；：？！、）】」』》` so a Chinese period
//      after a URL is never eaten.
//   6. Whitespace probes (neighbor lookup) skip ` \t\n\r\u3000\u00A0` so pairing
//      does not break on fullwidth / no-break spaces or soft line breaks.

const CJK_THRESHOLD = 0.20;

// ---- Public API ----

export function convertText(text, { locale = 'auto' } = {}) {
  if (!text) return text;
  const lang = locale === 'auto' ? detectLanguage(text) : locale;
  if (lang === 'en') return text;

  // Split on hard paragraph breaks (two+ newlines, spaces allowed between) and
  // convert each paragraph in isolation so the quote stack resets.
  // The split pattern is captured, so separators are preserved in the rejoin.
  const parts = text.split(/(\r?\n[ \t]*(?:\r?\n[ \t]*)+)/);
  if (parts.length === 1) return convertSingleParagraph(text);
  return parts.map((part, i) => (i % 2 === 1 ? part : convertSingleParagraph(part))).join('');
}

function convertSingleParagraph(text) {
  if (!text) return text;
  const { masked, slots } = mask(text);
  let out = masked;
  out = convertEllipsisAndDash(out);
  out = convertQuotes(out);
  const protectedIndexes = englishFragmentProtectedIndexes(out);
  for (const i of leadingOrdinalPeriodIndexes(out)) protectedIndexes.add(i);
  out = convertBasicPunct(out, protectedIndexes);
  out = tidyParenSpacing(out);
  return unmask(out, slots);
}

// `Oatly (Sweden) 进入中国` localizes to `Oatly （Sweden） 进入中国`, leaving the
// original ASCII spaces hugging a fullwidth paren — visually loose and wrong for
// Chinese typesetting. Runs before unmask, so spaces inside masked URLs/code
// (already sentinels at this point) are never touched.
function tidyParenSpacing(text) {
  return text
    .replace(/[ \t]+（/g, '（')
    .replace(/（[ \t]+/g, '（')
    .replace(/[ \t]+）/g, '）')
    .replace(/）[ \t]+/g, '）');
}

export function convertRuns(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return runs;
  const textRuns = runs.filter(r => r && r.type === 'txt' && typeof r.text === 'string');
  if (textRuns.length === 0) return runs;

  const joined = textRuns.map(r => r.text).join('');
  const lang = detectLanguage(joined);
  if (lang === 'en') return runs;

  const converted = convertText(joined, { locale: 'zh' });

  // Fast path: joined conversion preserved codepoint count (1:1 per char).
  // We can slice `converted` back into the original run boundaries while
  // keeping cross-run quote pairing (e.g. quote opens in one bold run and
  // closes in the next).
  const origCount = Array.from(joined).length;
  const convCount = Array.from(converted).length;
  if (convCount === origCount) {
    const codePoints = Array.from(converted);
    let cursor = 0;
    return runs.map(r => {
      if (r && r.type === 'txt' && typeof r.text === 'string') {
        const len = Array.from(r.text).length;
        const next = { ...r, text: codePoints.slice(cursor, cursor + len).join('') };
        cursor += len;
        return next;
      }
      return r;
    });
  }

  // Slow path: codepoint count changed (e.g. `...` → `……` collapses 3→2, or
  // mask sentinels inflated an HTML fragment). Previously we bailed with an
  // unconverted copy — that silently dropped every quote in the paragraph.
  // Instead, convert each text run independently. Cross-run quote pairing is
  // lost in this mode, but per-run quotes, ellipses and basic punctuation
  // still get converted, which is strictly better than no conversion.
  return runs.map(r => {
    if (r && r.type === 'txt' && typeof r.text === 'string') {
      return { ...r, text: convertText(r.text, { locale: 'zh' }) };
    }
    return r;
  });
}

export function detectLanguage(text) {
  const ratio = cjkRatio(text);
  return ratio >= CJK_THRESHOLD ? 'zh' : 'en';
}

// ---- Language detection ----

function cjkRatio(text) {
  if (!text) return 0;
  let cjk = 0, total = 0;
  for (const ch of text) {
    if (/\s/.test(ch)) continue;
    total++;
    if (isCJK(ch)) cjk++;
  }
  return total === 0 ? 0 : cjk / total;
}

function isCJK(ch) {
  const code = ch.codePointAt(0);
  return (
    (code >= 0x4E00 && code <= 0x9FFF) ||
    (code >= 0x3400 && code <= 0x4DBF) ||
    (code >= 0x20000 && code <= 0x2A6DF) ||
    (code >= 0x3000 && code <= 0x303F) ||
    (code >= 0xFF00 && code <= 0xFFEF)
  );
}

// ---- Mask / Unmask ----
// Replace protected regions with placeholders so their contents are never
// touched by punctuation passes.
//
// Sentinels use a 2-codepoint prefix (U+E000 U+E001) + 4-digit zero-padded
// index + 2-codepoint suffix (U+E002 U+E003), all in the Private Use Area.
// A stray single PUA char in the input (rare but real — some legacy Chinese
// fonts use U+E000) cannot collide with the multi-codepoint sentinel. If an
// out-of-range sentinel does appear, unmask preserves the raw chars instead
// of silently dropping them.

const MASK_OPEN = '\uE000\uE001';
const MASK_CLOSE = '\uE002\uE003';
const MASK_INDEX_WIDTH = 4;

function maskSlot(index) {
  return `${MASK_OPEN}${String(index).padStart(MASK_INDEX_WIDTH, '0')}${MASK_CLOSE}`;
}

function mask(text) {
  const slots = [];
  const patterns = [
    /```[\s\S]*?```/g,
    /`[^`\n]+`/g,
    /<[^<>]+>/g,
    // Stop URL at whitespace, angle brackets, ASCII quotes, AND trailing CJK
    // punctuation so a sentence-ending `。` after a URL is never eaten.
    /https?:\/\/[^\s<>"'，。；：？！、）】」』》〉]+/g,
    /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
  ];
  let out = text;
  for (const re of patterns) {
    out = out.replace(re, (m) => {
      const i = slots.length;
      slots.push(m);
      return maskSlot(i);
    });
  }
  return { masked: out, slots };
}

function unmask(text, slots) {
  const re = new RegExp(`${MASK_OPEN}(\\d{${MASK_INDEX_WIDTH}})${MASK_CLOSE}`, 'g');
  return text.replace(re, (match, n) => {
    const idx = Number(n);
    if (idx < 0 || idx >= slots.length) return match;
    return slots[idx];
  });
}

// ---- Basic punctuation conversion ----

const BASIC_MAP = {
  ',': '，',
  '.': '。',
  ';': '；',
  ':': '：',
  '!': '！',
  '?': '？',
  '(': '（',
  ')': '）',
};

// Parens are always localized in a Chinese paragraph — they never take the
// "both neighbors are ASCII" escape hatch that protects `Co., Ltd.` and `35,000`.
const ALWAYS_FULLWIDTH = new Set(['(', ')']);

function convertBasicPunct(text, protectedIndexes = new Set()) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const full = BASIC_MAP[ch];
    if (full) {
      if (protectedIndexes.has(i)) { out += ch; continue; }
      if (!ALWAYS_FULLWIDTH.has(ch) && bothSidesAscii(text, i)) { out += ch; continue; }
      // Abbreviation / sentence-end guard: `.` after ASCII letter and followed
      // immediately by whitespace (or end-of-text) is an English period — keep.
      // Covers `Ltd. 的`, `Inc. 成立`, `etc. 还有`, `The quick brown fox.` etc.
      if (ch === '.' && i > 0 && /[A-Za-z]/.test(text[i - 1]) &&
          (i + 1 >= text.length || /\s/.test(text[i + 1]))) {
        out += ch; continue;
      }
      if (ch === '.' && endsWithEnglishAbbreviation(text.slice(0, i))) { out += ch; continue; }
      out += full;
    } else {
      out += ch;
    }
  }
  return out;
}

// Rule 2d (2026-10-23: #289 shipped `Salt Co。和`). `before` is the text up to
// the `.`. normalizeChinesePunctuation (FoodTalks renderer) applies the same list.
const ABBREVIATION_TAIL_RE = /(?:^|[^A-Za-z0-9.])(?:(?:Co|Corp|Inc|Ltd|Ltda|Bros|Mfg|Intl|Pty|Mr|Mrs|Ms|Dr|Prof|Jr|Sr|St|Mt|vs|etc|approx)|(?:[A-Za-z]\.)+[A-Za-z])$/i;

function endsWithEnglishAbbreviation(before) {
  return ABBREVIATION_TAIL_RE.test(before);
}

// Rule 2c: a line-start ordinal is 1–3 digits after optional spaces.
// LEADING_ORDINAL_RE finds the index of the `.` after each one; `(?!\d)` leaves
// decimals like `1.5亿` to the both-sides-ASCII rule.
const LEADING_ORDINAL = String.raw`(?:^|\n)[ \t\u3000\u00a0]*\d{1,3}`;
const LEADING_ORDINAL_RE = new RegExp(LEADING_ORDINAL + String.raw`(?=\.(?!\d))`, 'g');

function leadingOrdinalPeriodIndexes(text) {
  const indexes = new Set();
  for (const m of text.matchAll(LEADING_ORDINAL_RE)) indexes.add(m.index + m[0].length);
  return indexes;
}

const PROTECTED_INNER_PUNCT = new Set(['.', ',', ';', ':', '!', '?']);

// Only the punctuation INSIDE an English parenthetical is protected. The
// delimiters themselves are never added here — see ALWAYS_FULLWIDTH.
function englishFragmentProtectedIndexes(text) {
  const protectedIndexes = new Set();
  for (const pair of englishLikePairs(text)) {
    for (let i = pair.start + 1; i < pair.end; i++) {
      if (PROTECTED_INNER_PUNCT.has(text[i])) protectedIndexes.add(i);
    }
  }
  return protectedIndexes;
}

function englishLikePairs(text) {
  const pairs = [];
  const stack = [];
  const openToClose = new Map([
    ['(', ')'],
    ['（', '）'],
    ['“', '”'],
    ['‘', '’'],
  ]);
  const closeToOpen = new Map(Array.from(openToClose, ([open, close]) => [close, open]));

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (openToClose.has(ch)) {
      stack.push({ ch, i });
      continue;
    }
    const open = closeToOpen.get(ch);
    if (!open) continue;
    for (let j = stack.length - 1; j >= 0; j--) {
      if (stack[j].ch !== open) continue;
      const start = stack[j].i;
      stack.splice(j, 1);
      const content = text.slice(start + 1, i);
      if (!isEnglishFragment(content)) break;
      pairs.push({ start, end: i });
      break;
    }
  }
  return pairs;
}

function isEnglishFragment(text) {
  if (!text || hasHan(text)) return false;
  let latin = 0;
  for (const ch of text) {
    if (/[A-Za-z]/.test(ch)) latin++;
  }
  return latin > 0;
}

function hasHan(text) {
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x4E00 && code <= 0x9FFF) ||
      (code >= 0x3400 && code <= 0x4DBF) ||
      (code >= 0x20000 && code <= 0x2A6DF)
    ) return true;
  }
  return false;
}

function bothSidesAscii(text, i) {
  return isAsciiTight(neighbor(text, i, -1)) && isAsciiTight(neighbor(text, i, +1));
}

// "Tight" ASCII: any printable ASCII non-space char. Keeps `Co., Ltd.`, `3.14`,
// `35,000`, `f(x,y)` untouched inside Chinese paragraphs.
function isAsciiTight(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return c >= 0x21 && c <= 0x7E;
}

// Skip horizontal space, tab, line breaks, fullwidth space, and no-break space.
const NEIGHBOR_SKIP = /[ \t\n\r\u3000\u00A0]/;

function neighbor(text, i, dir) {
  let j = i + dir;
  while (j >= 0 && j < text.length) {
    const c = text[j];
    if (!NEIGHBOR_SKIP.test(c)) return c;
    j += dir;
  }
  return '';
}

// ---- Ellipsis and em-dash ----

function convertEllipsisAndDash(text) {
  return text
    .replace(/\.{3,}/g, '……')
    .replace(/(?<![\w-])-{2,}(?![\w-])/g, '——');
}

// ---- Smart quote pairing ----
// Strict alternation per quote type: the direction of each quote is decided
// only by the direction of the previous same-type quote in the paragraph.
// No context sniffing (no isOpeningPunct, no whitespace heuristics) — those
// guesses misfire on inputs like `"山姆的豆腐。"` where the closing quote sits
// after `。`, which looks like an "opening context" but clearly isn't.
//
// Pre-existing curly quotes are normalized back to ASCII first, so Word /
// WPS outputs with uniformly-wrong direction still get paired correctly.
//
// Mid-word `'` (including U+2019 normalized from Word's auto-apostrophe) is
// emitted as ASCII `'` and does NOT flip alternation state.

function convertQuotes(text) {
  const normalized = text
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");
  const chars = Array.from(normalized);
  const out = [];
  // Per-type next-direction: false = emit opening, true = emit closing.
  const nextIsClose = { '"': false, "'": false };

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];

    if (ch === '"' || ch === "'") {
      // Mid-word apostrophe: `it's`, `don't`, `tea'stone`. Emit ASCII `'`
      // without touching alternation state — it is not a quote.
      if (ch === "'") {
        const prev = neighborArr(chars, i, -1);
        const next = neighborArr(chars, i, +1);
        if (isWordChar(prev) && isWordChar(next)) {
          out.push("'");
          continue;
        }
      }

      if (nextIsClose[ch]) {
        out.push(ch === '"' ? '\u201D' : '\u2019');
      } else {
        out.push(ch === '"' ? '\u201C' : '\u2018');
      }
      nextIsClose[ch] = !nextIsClose[ch];
      continue;
    }

    out.push(ch);
  }

  return out.join('');
}

function neighborArr(chars, i, dir) {
  let j = i + dir;
  while (j >= 0 && j < chars.length) {
    const c = chars[j];
    if (!NEIGHBOR_SKIP.test(c)) return c;
    j += dir;
  }
  return '';
}

// ASCII word chars only. CJK is intentionally excluded — `男's` is not a real
// construct; CJK + ASCII apostrophe pairs via plain alternation instead.
function isWordChar(ch) {
  return /[A-Za-z0-9_]/.test(ch);
}

// ---- 逐字口径（FoodTalks 网站渲染器）----
// 与上面的整段口径（convertText/convertRuns）分开：不看整段中英文比例，一个半角标点挨着中文
// （左右跳过空白后）才换全角；括号成对换（pairedParens）。行首序号（规则 2c）、英文缩写（规则 2d）、
// 词中撇号（规则 3）与整段口径用同一份定义。
const LEADING_ORDINAL_TAIL_RE = new RegExp(LEADING_ORDINAL + '$');

function isAsciiLetter(ch) { return !!ch && /[a-zA-Z]/.test(ch); }
function isDigit(ch) { return !!ch && /[0-9]/.test(ch); }

// 第 i 个字左右（跳过任何空白 \s，比 NEIGHBOR_SKIP 宽）挨着的字。chars 是逐个 UTF-16 码元。
function neighborChar(chars, i, step) {
  let j = i + step;
  while (j >= 0 && j < chars.length && /\s/.test(chars[j])) j += step;
  return j >= 0 && j < chars.length ? chars[j] : '';
}
function touchesChineseAt(chars, i) {
  return isCJK(neighborChar(chars, i, -1)) || isCJK(neighborChar(chars, i, +1));
}

// 成对的半角括号一起转或都不转：左右哪一半挨着中文，两半都换全角；都不挨就都留半角。
// 以前一个字一个字判断，「“必胜”(Kitto Katsu)谐音」只把右半边换了，成了「(Kitto Katsu）谐音」
// （2026-12-03 投稿复刻 news/7401）。按整段（跨加粗、链接片段）配对，返回 位置 → 该写的括号；没配上的不在里面。
export function pairedParens(text) {
  const chars = String(text || '').split('');
  const out = new Map();
  const open = [];
  chars.forEach((ch, i) => {
    if (ch === '(') open.push(i);
    else if (ch === ')' && open.length) {
      const o = open.pop();
      const full = touchesChineseAt(chars, o) || touchesChineseAt(chars, i);
      out.set(o, full ? '（' : '(');
      out.set(i, full ? '）' : ')');
    }
  });
  return out;
}

// leading 是同段此前各片的文本（序号可能单独成片，如加粗）。
// parens/offset：整段的括号配对（pairedParens）和这一片在整段里从第几个字开始；不给就只在这一片里配对。
export function normalizeChinesePunctuation(text, leading = '', parens = null, offset = 0) {
  const chars = String(text || '').split('');
  const pairs = parens || pairedParens(text);
  return chars.map((ch, i) => {
    const prev = neighborChar(chars, i, -1);
    const next = neighborChar(chars, i, +1);
    // 词中撇号（`tea’stone`、`Peet’s`）统一成英文 `'`：中文字体里 U+2019 是全角，
    // 读起来像中文引号（2026-10-15 用户反馈；规则 3）。
    if ((ch === '’' || ch === '‘') && isWordChar(prev) && isWordChar(next)) {
      return "'";
    }
    if ((ch === '(' || ch === ')') && pairs.has(offset + i)) return pairs.get(offset + i);
    if (!touchesChineseAt(chars, i)) return ch;
    if (ch === ',') return '，';
    if (ch === ':') return '：';
    if (ch === ';') return '；';
    if (ch === '?') return '？';
    if (ch === '!') return '！';
    if (ch === '(') return '（';
    if (ch === ')') return '）';
    if (ch === '.') {
      if ((isDigit(prev) && isDigit(next)) || (isAsciiLetter(prev) && isAsciiLetter(next))) {
        return ch;
      }
      const before = leading + chars.slice(0, i).join('');
      if (!isDigit(chars[i + 1]) && LEADING_ORDINAL_TAIL_RE.test(before)) {
        return ch;
      }
      if (endsWithEnglishAbbreviation(before)) return ch;
      return '。';
    }
    return ch;
  }).join('');
}
