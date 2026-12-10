// 规则后台存了规则、换了账号用的规则、删了规则以后，告诉编辑页重新读规则、重排预览。
// 同一个标签页走 window 事件，别的标签页（后台和编辑页常开在两个标签）走 BroadcastChannel。

export interface RulesChanged {
  /** 哪个账号的规则变了；不写是都可能变了（比如删了一条规则）。 */
  accountID?: string
}

const EVENT = 'layout:rules-changed'
const CHANNEL = 'layout-rules'

export function emitRulesChanged(detail: RulesChanged = {}) {
  window.dispatchEvent(new CustomEvent<RulesChanged>(EVENT, { detail }))
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(CHANNEL)
  channel.postMessage(detail)
  channel.close()
}

/** 编辑页订阅：返回取消订阅。 */
export function onRulesChanged(listener: (detail: RulesChanged) => void): () => void {
  const local = (event: Event) => listener((event as CustomEvent<RulesChanged>).detail ?? {})
  window.addEventListener(EVENT, local)
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL)
  if (channel) channel.onmessage = event => listener((event.data as RulesChanged) ?? {})
  return () => {
    window.removeEventListener(EVENT, local)
    channel?.close()
  }
}
