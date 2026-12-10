function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function defaultArticleFooterDefaultsData() {
  return {
    schema_version: 1,
    enabled: true,
    author_aliases: { mote: ['mote', '莫特'] },
    profiles: [{
      id: 'mote_author',
      name: 'Mote 作者默认',
      match: { author_alias_group: 'mote' },
      block_visibility: { byline: false, more_articles: true },
      artifact_visibility: { mote_ref_author_card: false },
      subheading_size: '16',
    }],
  };
}

export function disabledArticleFooterDefaultsData() {
  return {
    schema_version: 1,
    enabled: false,
    author_aliases: {},
    profiles: [],
  };
}

export function articleFooterDefaultsSeedForAccount(accountID) {
  const id = String(accountID || '').trim().toLowerCase();
  return id === 'fbif'
    ? defaultArticleFooterDefaultsData()
    : disabledArticleFooterDefaultsData();
}

export function articleFooterDefaultsFromPreset(preset) {
  const raw = preset && preset.config && preset.config.modules && preset.config.modules.article_footer_defaults;
  if (isObj(raw)) return clone(raw);
  return disabledArticleFooterDefaultsData();
}

export function normalizeArticleFooterDefaultsData(raw) {
  const input = isObj(raw) ? raw : {};
  const base = input.enabled === false ? disabledArticleFooterDefaultsData() : defaultArticleFooterDefaultsData();
  const out = { ...base, ...clone(input) };
  out.schema_version = 1;
  out.enabled = out.enabled !== false;
  if (!isObj(out.author_aliases)) out.author_aliases = {};
  if (!Array.isArray(out.profiles)) out.profiles = [];
  return out;
}
