export interface Layer {
  restore: HTMLElement | null
  panel: () => HTMLElement | null
  takesFocus: boolean
  doc?: Document | null
}

const stacks = new WeakMap<Document, Layer[]>()

function resolveDoc(doc?: Document | null): Document | null {
  return doc ?? (typeof document !== 'undefined' ? document : null)
}

function stackOf(doc?: Document | null): Layer[] {
  const key = resolveDoc(doc)
  if (!key) return []
  let list = stacks.get(key)
  if (!list) {
    list = []
    stacks.set(key, list)
  }
  return list
}

export function openLayer(layer: Layer): Layer {
  const doc = resolveDoc(layer.doc ?? layer.panel()?.ownerDocument)
  layer.doc = doc
  stackOf(doc).push(layer)
  return layer
}

export function isTopLayer(layer: Layer): boolean {
  const list = stackOf(layer.doc ?? layer.panel()?.ownerDocument)
  return list[list.length - 1] === layer
}

export function topLayerPanel({ focusOnly = false, doc }: { focusOnly?: boolean; doc?: Document | null } = {}) {
  const list = stackOf(doc)
  for (let i = list.length - 1; i >= 0; i--) {
    if (!focusOnly || list[i].takesFocus) return list[i].panel()
  }
}

export function closeLayer(layer: Layer) {
  const doc = resolveDoc(layer.doc ?? layer.panel()?.ownerDocument)
  const list = stackOf(doc)
  const i = list.indexOf(layer)
  if (i < 0) return
  list.splice(i, 1)
  const panel = layer.panel()
  if (i < list.length) {
    for (const above of list.slice(i)) if (above.restore && panel?.contains(above.restore)) above.restore = layer.restore
    return
  }
  const active = doc?.activeElement ?? null
  const inside = (active && panel?.contains(active)) || (layer.takesFocus && (!active || active === doc?.body))
  if (inside && layer.restore?.isConnected) layer.restore.focus({ preventScroll: true })
}
