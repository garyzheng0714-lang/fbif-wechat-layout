// 载体（2026-10-27 用户裁定：「在旁边做一个胶囊，例如 文章 贴图，只有选择公众号的时候才可以切换」
// 「文章是自己的排版规则，贴图是贴图的规则」）。只在公众号编辑器出现，排在账号旁边。
//
// 载体决定用哪个模板排：文章 = 当前账号自己的模板与规则；贴图 = 独立的 templates/sticker.js，与账号无关。
// 它是界面偏好，不是排版规则（不走 /api/rules/*），存在 localStorage，切账号、刷新都保留。
// 切换只换模板并按缓存的原文重排（onChange 由页面接到 loadTemplate），过期的切换不提交（latest-wins）。

export const CARRIER_STORAGE_KEY = 'layout_carrier';

// 载体 → 显示名与固定模板；templateId 为 null 表示用账号自己的模板。
const CARRIERS = {
  article: { label: '文章', templateId: null },
  sticker: { label: '贴图', templateId: 'sticker' },
};
const ORDER = Object.keys(CARRIERS);
const DEFAULT_CARRIER = 'article';

export function readStoredCarrier(storage) {
  let stored = null;
  try { stored = storage && storage.getItem(CARRIER_STORAGE_KEY); } catch {}
  return Object.prototype.hasOwnProperty.call(CARRIERS, stored) ? stored : DEFAULT_CARRIER;
}

function writeStoredCarrier(storage, carrier) {
  try { if (storage) storage.setItem(CARRIER_STORAGE_KEY, carrier); } catch {}
}

// onChange({ stale }) → Promise<boolean>：换好模板并重排；stale() 为 true 时不得再提交。
// onValue(carrier)：当前载体变了（先乐观切过去，失败再回原载体），界面照它画单选组。
export function createCarrier({ storage, onChange, onValue } = {}) {
  let current = readStoredCarrier(storage);
  let committed = current;
  let generation = 0;

  function setCurrent(carrier) {
    current = carrier;
    writeStoredCarrier(storage, carrier);
    if (onValue) onValue(carrier);
  }

  async function select(next) {
    if (!Object.prototype.hasOwnProperty.call(CARRIERS, next) || next === current) return 'noop';
    const mine = ++generation;
    const stale = () => mine !== generation;
    setCurrent(next);
    try {
      const applied = await (onChange ? onChange({ stale }) : true);
      if (stale()) return 'superseded';
      if (applied === false) throw new Error('载体切换未完成');
      committed = next;
      return 'committed';
    } catch (err) {
      if (stale()) return 'superseded';
      setCurrent(committed);
      console.warn('[carrier] switch failed', err);
      return 'failed';
    }
  }

  return {
    get value() { return current; },
    templateFor(accountTemplateId) { return CARRIERS[current].templateId || accountTemplateId; },
    select,
  };
}

export const CARRIER_OPTIONS = ORDER.map(id => ({ value: id, label: CARRIERS[id].label }));
