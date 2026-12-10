// 页面上正开着的所有浮层（弹窗、抽屉、下拉、气泡等），后开的排在最后。弹窗类和贴着弹出的那类共用这一份顺序，不各记各的：
// - 退出键只关最上面那一层；
// - 关上时焦点怎么还也按它：只有最上面那层关掉才还焦点；被盖着的层关掉不动焦点，
//   盖在它上面、当初是从它里面打开的那几层，改成关上时把焦点还给它当初记着的那个元素（原来那个跟着它一起没了）。

export interface Layer {
  /** 关上时焦点还给谁。 */
  restore: HTMLElement | null
  /** 这一层自己的元素：看焦点在不在它里面、上面那层是不是从它里面打开的。 */
  panel: () => HTMLElement | null
  /** 打开时焦点被移进这一层（弹窗、抽屉）：关上时焦点掉到了 body 上，也当成是在它里面。 */
  takesFocus: boolean
}

const stack: Layer[] = []

/** 开了一层，排到最上面。 */
export function openLayer(layer: Layer): Layer {
  stack.push(layer)
  return layer
}

/** 这一层是不是最上面那层。 */
export function isTopLayer(layer: Layer): boolean {
  return stack[stack.length - 1] === layer
}

export function topLayerPanel({ focusOnly = false } = {}) {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (!focusOnly || stack[i].takesFocus) return stack[i].panel()
  }
}

/** 关了一层：是最上面那层、焦点还在它里面时，把焦点还回去；被盖着的不动焦点，把要还的元素交给从它里面开出来的那几层。 */
export function closeLayer(layer: Layer) {
  const i = stack.indexOf(layer)
  if (i < 0) return
  stack.splice(i, 1)
  const panel = layer.panel()
  if (i < stack.length) {
    for (const above of stack.slice(i)) if (above.restore && panel?.contains(above.restore)) above.restore = layer.restore
    return
  }
  const active = document.activeElement
  const inside = (active && panel?.contains(active)) || (layer.takesFocus && (!active || active === document.body))
  // 原来那个元素还在页面上才还回去
  if (inside && layer.restore?.isConnected) layer.restore.focus({ preventScroll: true })
}
