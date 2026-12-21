import { readFileSync } from 'node:fs'

const tuple = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite)
const stepButtons = JSON.parse(readFileSync(new URL('../references/step-buttons.json', import.meta.url), 'utf8'))

export function verify(report) {
  if (report?.version !== 1 || !tuple(report.viewport, 3) || report.viewport.some(n => n <= 0)
      || !Array.isArray(report.buttons) || !report.count || report.buttons.length !== report.count) {
    throw Error('缺少实际窗口、按钮明细或总数不符')
  }
  const errors = []
  for (const [i, b] of report.buttons.entries()) {
    const label = `第 ${i + 1} 个按钮 ${b?.name ?? ''}`
    if (b?.index !== i || !tuple(b.box, 4) || !tuple(b.gaps, 4) || !tuple(b.delta, 2)
        || !Array.isArray(b.issues) || typeof b.distributed !== 'boolean' || typeof b.disabled !== 'boolean'
        || !Array.isArray(b.iconNames) || b.icons !== b.iconNames.length || !b.name || b.inView !== true) {
      errors.push(`${label} 缺少有效测量或未在窗口中展示`)
      continue
    }
    const [x, y, width, height] = b.box
    const [left, right, top, bottom] = b.gaps
    if (width <= 0 || height <= 0 || x < -1 || y < -1 || x + width > report.viewport[0] + 1 || y + height > report.viewport[1] + 1
        || left + right >= width || top + bottom >= height || Math.min(...b.gaps) < -1) errors.push(`${label} 边界异常`)
    const dx = (left - right) / 2
    const dy = (top - bottom) / 2
    if ((!b.distributed && Math.abs(dx) > 0.5) || Math.abs(dy) > 1 || Math.abs(dx - b.delta[0]) > 0.002
        || Math.abs(dy - b.delta[1]) > 0.002) errors.push(`${label} 偏差 ${dx.toFixed(2)} / ${dy.toFixed(2)}px`)
    for (const issue of b.issues) errors.push(`${label} ${issue}`)
  }
  if (report.ok !== true && !errors.length) errors.push('浏览器未通过')
  if (errors.length) throw Error(errors.join('\n'))
  const steps = stepButtons.map(s => report.buttons.filter(b => b.name === s.name))
  if (steps.every(matches => matches.length === 1)) verifyRows(steps.flat(), stepButtons, report.page ?? '')
  return report.count
}

function verifyRows(buttons, plan, key) {
  const rows = new Map()
  for (const [i, { row, name }] of plan.entries()) {
    if (row == null) continue
    const [x, y, width, height] = buttons[i].box
    const center = y + height / 2
    const previous = rows.get(row)
    const min = Math.min(center, previous?.min ?? center)
    const max = Math.max(center, previous?.max ?? center)
    if (previous) {
      const label = key + ' ' + previous.name + ' 与 ' + name
      if (x < previous.x) throw Error(label + ' 左右顺序错误')
      if (x < previous.right - 0.002) throw Error(label + ' 按钮重叠')
      if (max - min > 1) throw Error(key + ' ' + row + ' 同排中线错位')
    }
    rows.set(row, { name, x, right: x + width, min, max })
  }
}

function verifyPlan(records, plan, key) {
  if (!Array.isArray(plan) || !plan.length) throw Error('缺少预期按钮清单')
  if (records.some(r => r.buttons.length !== plan.length)) throw Error(key + ' 按钮数量与清单不符')
  for (const [index, expected] of plan.entries()) {
    const buttons = records.map(r => r.buttons[index])
    const first = buttons[0]
    const label = key + ' ' + expected.name
    if (!expected.name || buttons.some(b => b.name !== expected.name)) throw Error(label + ' 缺少按钮或顺序错误')
    if (expected.stable && buttons.some(b => b.box.some((v, i) => Math.abs(v - first.box[i]) > 1))) {
      throw Error(label + ' 切换时位置或尺寸改变')
    }
    for (const b of buttons) {
      if (b.loading) continue
      if (expected.icons && (b.icons !== 1 || !expected.icons.includes(b.iconNames[0]))) throw Error(label + ' 缺少或用错图标')
      if (expected.position && b.iconPositions?.[0] !== expected.position) throw Error(label + ' 图标位置不符')
    }
    const matches = { enabled: b => !b.disabled && !b.loading, disabled: b => b.disabled && !b.loading,
      loading: b => b.loading, hover: b => b.hover, focus: b => b.focus }
    if (!Array.isArray(expected.states) || !expected.states.length) throw Error(label + ' 未列预期状态')
    for (const state of expected.states) {
      if (!Object.hasOwn(matches, state) || !buttons.some(matches[state])) throw Error(label + ' 缺少状态 ' + state)
    }
  }
  for (const record of records) verifyRows(record.buttons, plan, key)
}

function verifySteps(records, total, key) {
  if (!Number.isSafeInteger(total) || total < 2 || records.some(r =>
    r.stepCount !== total || !Number.isInteger(r.step) || r.step < 1 || r.step > total)) {
    throw Error(key + ' 缺少或混用了实测步数，请用 walkStepButtons 逐步实测')
  }
  let previous = records[0].step
  let direction = previous === 1 ? 1 : -1
  let reachedEnd = false
  for (const { step, buttons } of records) {
    if (buttons[0].disabled !== (step === 1) || buttons[1].disabled !== (step === total)) {
      throw Error(key + ' 第 ' + step + ' 步禁用状态不符')
    }
    if (step !== previous && step - previous !== direction) throw Error(key + ' 未逐步操作，漏测或顺序错误')
    if (step === 1) direction = 1
    if (step === total && direction === 1) {
      direction = -1
      reachedEnd = true
    }
    previous = step
  }
  if (!reachedEnd || previous !== 1) throw Error(key + ' 未从起点逐步到达末端再返回')
}

export function verifyMatrix(states, plan) {
  const views = ['390x844', '1000x760', '1440x900']
  const samePage = new Set(states.map(s => s.page))
  if (samePage.size !== 1 || !states[0]?.page) throw Error('每个独立示例单独验收，不能混用多个页面的记录')
  const groups = new Map()
  const signatures = new Set()
  const palettes = new Map()
  for (const state of states) {
    const { theme, viewport, palette, buttons } = state
    if (!['light', 'dark'].includes(theme) || !palette) throw Error('缺少实测主题或配色')
    if (palettes.has(palette) && palettes.get(palette) !== theme) throw Error('深浅主题的实际配色没有切换')
    palettes.set(palette, theme)
    const key = viewport.slice(0, 2).join('x') + ' ' + theme
    const signature = JSON.stringify(buttons.map(b => [b.name, b.disabled, b.iconNames]))
    signatures.add(signature)
    if (!groups.has(key)) groups.set(key, { signatures: new Set(), records: [] })
    groups.get(key).signatures.add(signature)
    groups.get(key).records.push(state)
  }
  const missing = views.flatMap(size => ['light', 'dark'].map(theme => size + ' ' + theme))
    .filter(key => groups.get(key)?.signatures.size !== signatures.size)
  if (missing.length) throw Error('缺少窗口、主题或按钮状态 ' + missing.join('、'))
  const steps = states.some(r => r.buttons.some(b => stepButtons.some(s => s.name === b.name)))
  const required = plan ?? (steps ? stepButtons : null)
  if (!required) throw Error('请用 --plan 指定独立示例的预期按钮清单')
  const isPair = required.length === stepButtons.length && stepButtons.every((s, i) => required[i]?.name === s.name)
  for (const [key, group] of groups) {
    verifyPlan(group.records, required, key)
    if (isPair) verifySteps(group.records, states[0].stepCount, key)
  }
}

export function verifyFile(file, matrix = false, plan) {
  const states = [JSON.parse(readFileSync(file, 'utf8'))].flat()
  if (!states.length) throw Error('没有实测状态')
  const total = states.map(verify).reduce((sum, n) => sum + n, 0)
  if (matrix) verifyMatrix(states, plan)
  return { states: states.length, total }
}
