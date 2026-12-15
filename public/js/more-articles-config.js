import { MORE_ARTICLES_DEFAULT_CARDS } from './rule-defaults.gen.js';

const DEFAULT_CROP = Object.freeze({ x: 0.5, y: 0.5, scale: 1 });

export const SYSTEM_DEFAULT_RECOMMENDED_CARDS = Object.freeze(MORE_ARTICLES_DEFAULT_CARDS.map(card => Object.freeze({
  href: card.href,
  imgurl: card.imgurl,
  title: card.title,
})));

function normalizeUrl(value) {
  if (typeof value !== 'string') return '';
  const url = String(value || '').trim();
  if (url.startsWith('//')) return `https:${url}`;
  return url;
}

function normalizeText(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function normalizeImageUrls(values) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const result = [];
  for (const value of values) {
    const url = normalizeUrl(value);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    result.push(url);
  }
  return result;
}

function normalizeCrop(value) {
  if (!value || typeof value !== 'object') return { ...DEFAULT_CROP };
  const cropNumber = (raw, fallback, min, max) => {
    if (typeof raw !== 'number' && typeof raw !== 'string') return fallback;
    if (typeof raw === 'string' && raw.trim() === '') return fallback;
    const number = Number(raw);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, number));
  };
  return {
    x: cropNumber(value.x, DEFAULT_CROP.x, 0, 1),
    y: cropNumber(value.y, DEFAULT_CROP.y, 0, 1),
    scale: cropNumber(value.scale, DEFAULT_CROP.scale, 0.5, 3),
  };
}

export function emptyMoreArticleCard() {
  return {
    href: '',
    title: '',
    imgurl: '',
    image_urls: [],
    cover_data_url: null,
    crop: { ...DEFAULT_CROP },
  };
}

export function normalizeMoreArticleDefaultCard(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    href: normalizeUrl(source.href),
    title: normalizeText(source.title),
    imgurl: normalizeUrl(source.imgurl),
    image_urls: normalizeImageUrls(source.image_urls),
    cover_data_url: null,
    crop: normalizeCrop(source.crop),
  };
}

export function hasMoreArticleCardContent(card) {
  if (!card || typeof card !== 'object') return false;
  return Boolean(
    normalizeUrl(card.href)
    || normalizeText(card.title)
    || normalizeUrl(card.imgurl)
    || normalizeText(card.cover_data_url)
    || normalizeImageUrls(card.image_urls).length
  );
}

export function normalizeMoreArticleDefaultCards(
  rawCards,
  fallback = SYSTEM_DEFAULT_RECOMMENDED_CARDS
) {
  const cards = Array.isArray(rawCards) ? rawCards : fallback;
  return cards
    .map(normalizeMoreArticleDefaultCard)
    .filter(hasMoreArticleCardContent);
}

export function moveMoreArticleDefaultCard(cards, index, delta) {
  if (!Array.isArray(cards)) return [];
  const next = cards.map(card => ({ ...card }));
  const from = Number(index);
  const offset = Number(delta);
  if (!Number.isInteger(from) || !Number.isInteger(offset) || !next[from] || offset === 0) {
    return next;
  }
  const to = Math.max(0, Math.min(next.length - 1, from + offset));
  if (to === from) return next;
  const [card] = next.splice(from, 1);
  next.splice(to, 0, card);
  return next;
}

export function moreArticleCardsForRule(config = {}) {
  if (config.more_articles_enabled === false) return [];
  return normalizeMoreArticleDefaultCards(config.more_articles_default_cards);
}
