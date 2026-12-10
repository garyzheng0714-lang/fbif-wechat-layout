// active-rule.js — 编辑器当前账号的排版规则：从规则服务取、套进引擎、落本机缓存（离线兜底），不碰界面。
// 两个编辑器共用；渠道差异经参数注入：
//   - fallbackTransform：server 规则落本机缓存前的变换（公众号存结构化原样 raw_config）
//   - afterHydrate：规则套上以后、重排之前的渠道钩子（公众号刷新底部区块面板）
// 每次取规则都拿新版本门：账号又换了、又取了一次，旧回包不套用、不缓存（红线 25）。

export function createActiveRule({
  getPack,
  ruleModule,
  refreshRuleConsumers,
  fallbackTransform = (config) => config,
  afterHydrate = null,
  initialSource = 'default',
}) {
  const {
    loadActiveRulePreset,
    loadLocalRuleConfig,
    loadLocalRulePreset,
    saveLocalRuleConfig,
    saveLocalRulePreset,
    applyActiveRuleConfig,
  } = ruleModule;

  let source = initialSource;
  let generation = 0;

  function cacheServerRuleFallback(config, preset, accountID = getPack().id) {
    const fallbackConfig = fallbackTransform(config, preset);
    if (typeof saveLocalRulePreset === 'function') {
      saveLocalRulePreset({ ...(preset || {}), config: fallbackConfig }, accountID);
    } else {
      saveLocalRuleConfig(fallbackConfig, accountID);
    }
  }

  function localActiveRulePreset(accountID) {
    if (typeof loadLocalRulePreset === 'function') {
      const preset = loadLocalRulePreset(accountID);
      if (preset) return preset;
    }
    return {
      id: 'local',
      name: '本机设置',
      rule_account_id: accountID,
      config: loadLocalRuleConfig(accountID),
    };
  }

  // 取 accountID 的规则并套上、重排预览。返回 { source, preset, accountID, stale, previewSync }。
  async function hydrate(accountID = getPack().id, { rerender = true } = {}) {
    const mine = ++generation;
    const stale = () => mine !== generation || accountID !== getPack().id;
    const loaded = await loadActiveRulePreset(accountID);
    if (stale()) return { ...loaded, accountID, stale: true };
    source = loaded.source;
    applyActiveRuleConfig(loaded.preset.config, loaded.preset);
    if (source === 'server') cacheServerRuleFallback(loaded.preset.config, loaded.preset, accountID);
    if (afterHydrate) await afterHydrate(getPack());
    if (stale()) return { ...loaded, accountID, stale: true };
    const previewSync = await Promise.resolve(refreshRuleConsumers({ rerender }));
    if (stale()) return { ...loaded, accountID, stale: true, previewSync };
    return { ...loaded, accountID, stale: false, previewSync };
  }

  return {
    hydrate,
    cacheServerRuleFallback,
    localActiveRulePreset,
    getSource: () => source,
    setSource(next) { source = next; },
  };
}
