// 当前账号的排版规则就绪了没有：只有服务端确认过的规则（resolved）才放行复制和发布（红线 26 的前台一半）。
// 状态写在 window._activeRuleState（引擎复制前读它）；编辑器照 ruleStatusMessage 出提示、锁复制键。
const FINAL_RULE_STATE = 'resolved';
const RULE_STATES = new Set(['unresolved', 'loading', FINAL_RULE_STATE, 'stale-cache', 'failed']);

export function ruleStateAllowsFinalOutput(win = window) {
  return !win._activeRuleState || win._activeRuleState === FINAL_RULE_STATE;
}

export function setRuleReadinessState(state, { win = window } = {}) {
  const normalized = RULE_STATES.has(state) ? state : 'failed';
  win._activeRuleState = normalized;
  return normalized;
}

// 规则没确认时给人看的一句话；不用提示（已确认、正在取）返回空串。
export function ruleStatusMessage(state, error = '') {
  if (state === FINAL_RULE_STATE || state === 'loading' || state === 'unresolved') return '';
  const detail = String(error || '').trim();
  const prefix = state === 'stale-cache'
    ? '规则服务暂不可用，当前只显示本机缓存；复制和发布已暂停。'
    : '规则加载失败，复制和发布已暂停。';
  return detail ? `${prefix} ${detail}` : prefix;
}
