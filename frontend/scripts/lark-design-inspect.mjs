#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyFile } from './verify-buttons.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const LIB_DIR = resolve(SCRIPT_DIR, '../../..')
const targetDir = resolve(process.argv[2] || process.cwd())

function loadTypeScript() {
  for (const base of [LIB_DIR, targetDir]) {
    try {
      return createRequire(join(base, 'package.json'))('typescript')
    } catch {}
  }
  console.error('找不到 typescript：在组件库或被检查的前端目录里装一下')
  process.exit(1)
}
const ts = loadTypeScript()

const ACTION_VERB_RE = /(?:上传|下载|打印|新建|新增|添加|创建|编辑|修改|提交|保存|确认|确定|完成|删除|移除|移出|发送|撤回|撤销|导入|导出|关联|绑定|发布|拒绝|接受|同意|通过|驳回|退回|还原|恢复|复制|分享|邀请|生成|同步|启用|停用|归档)/
const BANNED_ICON_RE = /^(?:Lucide)?(?:Panel(?:Left|Right|Top|Bottom)|Sidebar)(?:Open|Close)(?:Icon)?$/
const BANNED_ICON_PATH_RE = /^lucide-react\/(?:.*\/)?(?:panel-(?:left|right|top|bottom)|sidebar)-(?:open|close)(?:\.[cm]?[jt]s)?$/
const NON_EXEMPTIBLE_RULES = new Set(['banned-icon'])

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.git' || name === 'lark-design' || name === '__tests__') continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function isTestOrConfigFile(rel) {
  return (
    /\.(?:test|spec)\.[jt]sx?$/.test(rel) ||
    /(?:^|\/)test-setup\.[jt]sx?$/.test(rel) ||
    /(?:^|\/)[^/]+\.config\.[cm]?[jt]s$/.test(rel)
  )
}

function lineOf(sf, nodeOrPos) {
  const pos = typeof nodeOrPos === 'number' ? nodeOrPos : nodeOrPos.getStart(sf)
  return sf.getLineAndCharacterOfPosition(pos).line + 1
}

function cssLineNo(text, idx) {
  return text.slice(0, idx).split('\n').length
}

function isLarkImport(spec) {
  return spec === 'lark-design' || spec === '@/lark-design' || /(?:^|\/)lark-design(?:\/src(?:\/index(?:\.tsx?)?)?)?$/.test(spec)
}

function jsxTagName(tagName) {
  if (ts.isIdentifier(tagName)) return tagName.text
  if (ts.isPropertyAccessExpression(tagName)) return `${jsxTagName(tagName.expression)}.${tagName.name.text}`
  return ''
}

function unwrapExpr(expr) {
  let cur = expr
  while (cur) {
    if (ts.isParenthesizedExpression(cur) || ts.isAsExpression(cur) || ts.isSatisfiesExpression(cur)) cur = cur.expression
    else break
  }
  return cur
}

function unwrapComponentFn(expr) {
  let cur = unwrapExpr(expr)
  while (cur && ts.isCallExpression(cur) && cur.arguments.length >= 1) {
    const callee = cur.expression.getText()
    if (/^(?:React\.)?(?:memo|forwardRef)$/.test(callee)) {
      cur = unwrapExpr(cur.arguments[0])
    } else {
      break
    }
  }
  if (cur && (ts.isArrowFunction(cur) || ts.isFunctionExpression(cur))) return cur
  return null
}

function evalStatic(expr, constMap) {
  const cur = unwrapExpr(expr)
  if (!cur) return { known: false }
  if (ts.isStringLiteral(cur) || ts.isNoSubstitutionTemplateLiteral(cur)) return { known: true, value: cur.text }
  if (cur.kind === ts.SyntaxKind.TrueKeyword) return { known: true, value: true }
  if (cur.kind === ts.SyntaxKind.FalseKeyword) return { known: true, value: false }
  if (cur.kind === ts.SyntaxKind.NullKeyword) return { known: true, value: null }
  if (ts.isIdentifier(cur)) {
    if (cur.text === 'undefined') return { known: true, value: undefined }
    if (constMap?.has(cur.text)) return constMap.get(cur.text)
    return { known: false, identifier: cur.text }
  }
  if (ts.isObjectLiteralExpression(cur)) {
    const obj = {}
    let complete = true
    for (const prop of cur.properties) {
      if (ts.isPropertyAssignment(prop) && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
        const key = prop.name.text
        const val = evalStatic(prop.initializer, constMap)
        obj[key] = val.known ? val.value : { __dynamic: true }
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        const key = prop.name.text
        const val = constMap?.get(key)
        obj[key] = val?.known ? val.value : { __dynamic: true }
      } else {
        complete = false
      }
    }
    return { known: true, value: obj, complete }
  }
  return { known: false }
}

function possibleValues(expr, constMap) {
  const cur = unwrapExpr(expr)
  if (!cur) return ['__dynamic']
  if (ts.isConditionalExpression(cur)) {
    return [...possibleValues(cur.whenTrue, constMap), ...possibleValues(cur.whenFalse, constMap)]
  }
  if (ts.isBinaryExpression(cur) && (cur.operatorToken.kind === ts.SyntaxKind.BarBarToken || cur.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
    return [...possibleValues(cur.left, constMap), ...possibleValues(cur.right, constMap)]
  }
  const ev = evalStatic(cur, constMap)
  return ev.known ? [ev.value] : ['__dynamic']
}

function isTruthyDragExpr(expr, constMap) {
  const cur = unwrapExpr(expr)
  if (!cur) return false
  if (ts.isConditionalExpression(cur)) {
    return isTruthyDragExpr(cur.whenTrue, constMap) && isTruthyDragExpr(cur.whenFalse, constMap)
  }
  if (ts.isBinaryExpression(cur)) {
    if (cur.operatorToken.kind === ts.SyntaxKind.BarBarToken || cur.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
      return isTruthyDragExpr(cur.left, constMap) || isTruthyDragExpr(cur.right, constMap)
    }
    return false
  }
  if (ts.isObjectLiteralExpression(cur)) return true
  const ev = evalStatic(cur, constMap)
  return ev.known && Boolean(ev.value)
}

function isStaticallyTruthyDrag(attrNode, constMap) {
  if (!attrNode) return false
  if (!attrNode.initializer) return true
  if (!ts.isJsxExpression(attrNode.initializer) || !attrNode.initializer.expression) return false
  return isTruthyDragExpr(attrNode.initializer.expression, constMap)
}

function collectFileConsts(sf) {
  const map = new Map()
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const parent = node.parent
      const isConst = ts.isVariableDeclarationList(parent) && Boolean(parent.flags & ts.NodeFlags.Const)
      if (isConst) {
        const evaluated = evalStatic(node.initializer, map)
        if (evaluated.known) map.set(node.name.text, evaluated)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return map
}

function isExportedNode(node) {
  return Boolean(node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
}

function collectLocalComponents(sf) {
  const comps = new Map()
  const exported = new Set()
  const visit = (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body && /^[A-Z]/.test(node.name.text)) {
      comps.set(node.name.text, node)
      if (isExportedNode(node)) exported.add(node.name.text)
    } else if (ts.isVariableStatement(node)) {
      const exp = isExportedNode(node)
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && /^[A-Z]/.test(decl.name.text) && decl.initializer) {
          const fn = unwrapComponentFn(decl.initializer)
          if (fn) {
            comps.set(decl.name.text, fn)
            if (exp) exported.add(decl.name.text)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { comps, exported }
}

function resolveProps(opening, constMap) {
  const props = {}
  const present = new Set()
  const attrNodes = {}
  const overriddenByDynamicSpread = new Set()
  let hasDynamicSpread = false

  for (const attr of opening.attributes.properties) {
    if (ts.isJsxAttribute(attr)) {
      const name = attr.name.getText()
      present.add(name)
      attrNodes[name] = attr
      overriddenByDynamicSpread.delete(name)
      if (!attr.initializer) {
        props[name] = { known: true, value: true }
      } else if (ts.isStringLiteral(attr.initializer)) {
        props[name] = { known: true, value: attr.initializer.text }
      } else if (ts.isJsxExpression(attr.initializer)) {
        props[name] = evalStatic(attr.initializer.expression, constMap)
      }
    } else if (ts.isJsxSpreadAttribute(attr)) {
      const spreadVal = evalStatic(attr.expression, constMap)
      if (spreadVal.known && spreadVal.value && typeof spreadVal.value === 'object') {
        for (const [k, v] of Object.entries(spreadVal.value)) {
          present.add(k)
          delete attrNodes[k]
          overriddenByDynamicSpread.delete(k)
          if (v && typeof v === 'object' && v.__dynamic) props[k] = { known: false }
          else props[k] = { known: true, value: v }
        }
        if (!spreadVal.complete) {
          hasDynamicSpread = true
          for (const k of present) overriddenByDynamicSpread.add(k)
        }
      } else {
        hasDynamicSpread = true
        for (const k of present) overriddenByDynamicSpread.add(k)
      }
    }
  }
  return { props, present, attrNodes, overriddenByDynamicSpread, hasDynamicSpread }
}

function resolvePropPossibleValues(propName, resolved, constMap) {
  let base = []
  const attrNode = resolved.attrNodes[propName]
  if (attrNode) {
    if (!attrNode.initializer) base = [true]
    else if (ts.isStringLiteral(attrNode.initializer)) base = [attrNode.initializer.text]
    else if (ts.isJsxExpression(attrNode.initializer)) base = possibleValues(attrNode.initializer.expression, constMap)
  } else {
    const p = resolved.props[propName]
    if (p?.known) base = [p.value]
    else if (resolved.present.has(propName)) base = ['__dynamic']
  }
  if (resolved.overriddenByDynamicSpread?.has(propName)) {
    return base.includes('__dynamic') ? base : [...base, '__dynamic']
  }
  return base
}

function hasEffectiveHref(resolved, constMap) {
  if (!resolved.present.has('href')) return false
  const vals = resolvePropPossibleValues('href', resolved, constMap)
  if (!vals.length) return false
  return vals.every((v) => v === '__dynamic' || (typeof v === 'string' && v.trim().length > 0))
}

function extractSingleJsxReturn(fnNode) {
  const returns = []
  const findReturns = (n) => {
    if (n !== fnNode && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n))) return
    if (ts.isReturnStatement(n) && n.expression) returns.push(n.expression)
    ts.forEachChild(n, findReturns)
  }
  if (fnNode.body && ts.isBlock(fnNode.body)) findReturns(fnNode.body)
  else if (fnNode.body) returns.push(fnNode.body)

  const jsxReturns = returns.map(unwrapExpr).filter((r) => r && (ts.isJsxElement(r) || ts.isJsxSelfClosingElement(r)))
  return jsxReturns.length === 1 ? jsxReturns[0] : null
}

function resolveCanonicalFromBindings(tag, larkBindings, larkNamespaces) {
  if (larkBindings.has(tag)) return larkBindings.get(tag)
  const dot = tag.indexOf('.')
  if (dot > 0) {
    const ns = tag.slice(0, dot)
    const member = tag.slice(dot + 1)
    if (larkNamespaces.has(ns)) return member
  }
  return null
}

function resolveLocalWrappers(localComponents, larkBindings, larkNamespaces, constMap, importedWrappers) {
  const wrappers = new Map(importedWrappers || [])
  for (const [name, fnNode] of localComponents) {
    const el = extractSingleJsxReturn(fnNode)
    if (!el) continue
    const opening = ts.isJsxElement(el) ? el.openingElement : el
    const targetLocal = jsxTagName(opening.tagName)
    let canonical = resolveCanonicalFromBindings(targetLocal, larkBindings, larkNamespaces)
    let baseWrapper = null
    if (!canonical && wrappers.has(targetLocal)) {
      baseWrapper = wrappers.get(targetLocal)
      canonical = baseWrapper.canonical
    }
    if (!canonical) continue
    const ownResolved = resolveProps(opening, constMap)
    const merged = mergeProps(baseWrapper, ownResolved)
    wrappers.set(name, { canonical, ...merged, node: el, constMap })
  }
  return wrappers
}

function resolveComponent(tag, larkBindings, larkNamespaces, localWrappers) {
  const direct = resolveCanonicalFromBindings(tag, larkBindings, larkNamespaces)
  if (direct) return { canonical: direct, wrapper: null }
  if (localWrappers.has(tag)) return { canonical: localWrappers.get(tag).canonical, wrapper: localWrappers.get(tag) }
  return { canonical: null, wrapper: null }
}

function insideTypeset(node, ctx) {
  const libSrc = join(LIB_DIR, 'src') + sep
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (!ts.isJsxElement(cur)) continue
    const tag = jsxTagName(cur.openingElement.tagName)
    if (resolveComponent(tag, ctx.larkBindings, ctx.larkNamespaces, ctx.localWrappers).canonical === 'Typeset') return true
    if (ctx.localImports.some((imp) => imp.localName === tag && imp.importedName === 'Typeset' && imp.key.startsWith(libSrc))) return true
  }
  return false
}

function hasRealHref(props) {
  const href = props.href
  if (!href) return false
  if (!href.known) return true
  return typeof href.value === 'string' && !/^(?:#?|javascript:.*)$/is.test(href.value.trim())
}

function mergeProps(wrapper, callProps) {
  if (!wrapper) return callProps
  const props = { ...wrapper.props, ...callProps.props }
  const present = new Set([...wrapper.present, ...callProps.present])
  const attrNodes = { ...wrapper.attrNodes, ...callProps.attrNodes }
  const overriddenByDynamicSpread = new Set(callProps.overriddenByDynamicSpread || [])
  for (const k of Object.keys(callProps.props)) {
    if (!(k in callProps.attrNodes)) delete attrNodes[k]
  }
  return {
    props,
    present,
    attrNodes,
    overriddenByDynamicSpread,
    hasDynamicSpread: wrapper.hasDynamicSpread || callProps.hasDynamicSpread,
  }
}

function meaningfulChildren(jsxEl) {
  if (!ts.isJsxElement(jsxEl)) return []
  return jsxEl.children.filter((c) => {
    if (ts.isJsxText(c)) return c.getText().trim().length > 0
    if (ts.isJsxExpression(c)) return Boolean(c.expression)
    return true
  })
}

function hasVisibleText(jsxEl) {
  const kids = meaningfulChildren(jsxEl)
  if (!kids.length) return false
  for (const k of kids) {
    if (ts.isJsxText(k) && k.getText().trim()) return true
    if (ts.isJsxExpression(k) && k.expression) {
      if (k.expression.kind === ts.SyntaxKind.NullKeyword || k.expression.kind === ts.SyntaxKind.FalseKeyword) continue
      if (ts.isIdentifier(k.expression) && k.expression.text === 'undefined') continue
      return true
    }
    if (ts.isJsxElement(k)) {
      if (hasVisibleText(k)) return true
    }
  }
  return false
}

function extractLabelText(jsxEl, constMap) {
  if (!ts.isJsxElement(jsxEl)) return ''
  const parts = []
  const collect = (n) => {
    if (ts.isJsxText(n)) {
      const t = n.getText().replace(/\s+/g, ' ').trim()
      if (t) parts.push(t)
    } else if (ts.isJsxExpression(n) && n.expression) {
      const expr = unwrapExpr(n.expression)
      if (!expr) return
      if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) parts.push(expr.text)
      else if (ts.isTemplateExpression(expr)) {
        if (expr.head.text) parts.push(expr.head.text)
        for (const span of expr.templateSpans) {
          const ev = evalStatic(span.expression, constMap)
          if (ev.known && typeof ev.value === 'string') parts.push(ev.value)
          if (span.literal.text) parts.push(span.literal.text)
        }
      } else if (ts.isConditionalExpression(expr)) {
        const a = evalStatic(expr.whenTrue, constMap)
        const b = evalStatic(expr.whenFalse, constMap)
        if (a.known && typeof a.value === 'string') parts.push(a.value)
        if (b.known && typeof b.value === 'string') parts.push(b.value)
      } else {
        const ev = evalStatic(expr, constMap)
        if (ev.known && typeof ev.value === 'string') parts.push(ev.value)
      }
    } else if (ts.isJsxElement(n)) {
      for (const ch of n.children) collect(ch)
    }
  }
  for (const ch of jsxEl.children) collect(ch)
  return parts.join(' ').trim()
}

function isBackIconExpr(attrNode) {
  if (!attrNode || !attrNode.initializer || !ts.isJsxExpression(attrNode.initializer)) return false
  const text = attrNode.initializer.expression?.getText() || ''
  return /<\s*(?:Icons\.)?(?:Left|ArrowLeft|ChevronLeft|Back)\b/.test(text)
}

function canBeDefaultColor(resolved, constMap) {
  if (!resolved.present.has('color')) return true
  const vals = resolvePropPossibleValues('color', resolved, constMap)
  if (!vals.length) return true
  return vals.some((v) => v === 'default' || v === undefined || v === '' || v === null)
}

function isSafeStopClick(attrNode, sf) {
  if (!attrNode || !attrNode.initializer || !ts.isJsxExpression(attrNode.initializer) || !attrNode.initializer.expression) return false
  const text = attrNode.initializer.expression.getText(sf).trim()
  return /stopPropagation\s*\(\s*\)\s*;?\s*\}?\s*$/.test(text) || /^(?:stop|stopProp|stopEvent|stopBubble)$/.test(text)
}

function isPurePassThroughWrapper(jsxEl, larkBindings, larkNamespaces, localWrappers) {
  const kids = meaningfulChildren(jsxEl)
  if (!kids.length) return true
  return kids.every((k) => {
    if (ts.isJsxExpression(k) && k.expression) {
      const txt = k.expression.getText().trim()
      return txt === 'children' || txt === 'props.children'
    }
    if (ts.isJsxElement(k) || ts.isJsxSelfClosingElement(k)) {
      const op = ts.isJsxElement(k) ? k.openingElement : k
      const tag = jsxTagName(op.tagName)
      if (/^[A-Z]/.test(tag)) {
        const { canonical } = resolveComponent(tag, larkBindings, larkNamespaces, localWrappers)
        return Boolean(canonical) || tag === 'Tool'
      }
    }
    return false
  })
}

function resolveImportKey(fromFile, spec, targetDir) {
  if (spec.startsWith('@/')) return spec.replace(/\.(tsx|ts|jsx|js)$/, '')
  if (spec.startsWith('.')) return resolve(dirname(fromFile), spec).replace(/\.(tsx|ts|jsx|js)$/, '')
  return null
}

function addFileKeys(map, file, targetDir, value) {
  const noExt = file.replace(/\.(tsx|ts|jsx|js)$/, '')
  map.set(noExt, value)
  if (noExt.endsWith('/index')) map.set(noExt.slice(0, -6), value)
  const relSrc = relative(join(targetDir, 'src'), noExt).replace(/\\/g, '/')
  if (!relSrc.startsWith('..')) {
    map.set(`@/${relSrc}`, value)
    if (relSrc.endsWith('/index')) map.set(`@/${relSrc.slice(0, -6)}`, value)
  }
}

function loadAllowlist(dir) {
  const allowPath = join(dir, '.lark-design-allowlist.json')
  if (!existsSync(allowPath)) return { entries: [], errors: [] }
  try {
    const raw = JSON.parse(readFileSync(allowPath, 'utf8'))
    if (!Array.isArray(raw)) return { entries: [], errors: ['ERROR allowlist: .lark-design-allowlist.json must be a JSON array'] }
    const entries = []
    const errors = []
    for (let i = 0; i < raw.length; i++) {
      const e = raw[i]
      if (
        !e ||
        typeof e.file !== 'string' ||
        !e.file.trim() ||
        typeof e.rule !== 'string' ||
        !e.rule.trim() ||
        typeof e.match !== 'string' ||
        !e.match.trim() ||
        typeof e.date !== 'string' ||
        !e.date.trim() ||
        typeof e.reason !== 'string' ||
        !e.reason.trim()
      ) {
        errors.push(`ERROR allowlist[${i}]: every exception requires non-empty file, rule, match, date, and reason (user quote)`)
      } else if (NON_EXEMPTIBLE_RULES.has(e.rule)) {
        errors.push(`ERROR allowlist[${i}]: rule "${e.rule}" cannot be exempted`)
      } else {
        entries.push({ ...e, _index: i, _hits: 0 })
      }
    }
    return { entries, errors }
  } catch (err) {
    return { entries: [], errors: [`ERROR allowlist: failed to parse .lark-design-allowlist.json (${err.message})`] }
  }
}

function matchAllowlist(allowEntries, rule, relFile, detailText) {
  for (const e of allowEntries) {
    if (e.rule !== rule) continue
    if (e.file !== relFile) continue
    if (!detailText.includes(e.match)) continue
    e._hits += 1
    return e
  }
  return null
}

function isHeaderTagName(tag, ctx) {
  const { canonical } = resolveComponent(tag, ctx.larkBindings, ctx.larkNamespaces, ctx.localWrappers)
  if (canonical === 'Tag') return true
  return tag !== 'EntityTag' && tag !== 'PersonTag' && /Tag$/.test(tag)
}

function resolveCompTarget(tag, ctx, visited) {
  const key = `${ctx.file}::${tag}`
  if (visited.has(key)) return null
  if (ctx.localComponents.has(tag)) {
    return { key, fnNode: ctx.localComponents.get(tag), ctx }
  }
  if (ctx.importedComponents.has(tag)) {
    const ext = ctx.importedComponents.get(tag)
    const extKey = `${ext.ctx.file}::${ext.name}`
    if (visited.has(extKey)) return null
    return { key: extKey, fnNode: ext.fnNode, ctx: ext.ctx }
  }
  return null
}

function countMaxTagsInNode(node, ctx, visited = new Set()) {
  if (!node) return 0
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return countMaxTagsInNode(node.expression, ctx, visited)
  }
  if (ts.isJsxExpression(node)) return countMaxTagsInNode(node.expression, ctx, visited)
  if (ts.isJsxAttribute(node)) return countMaxTagsInNode(node.initializer, ctx, visited)
  if (ts.isConditionalExpression(node)) {
    return Math.max(
      countMaxTagsInNode(node.whenTrue, ctx, new Set(visited)),
      countMaxTagsInNode(node.whenFalse, ctx, new Set(visited)),
    )
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
    return countMaxTagsInNode(node.right, ctx, visited)
  }
  if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.BarBarToken || node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) {
    return Math.max(
      countMaxTagsInNode(node.left, ctx, new Set(visited)),
      countMaxTagsInNode(node.right, ctx, new Set(visited)),
    )
  }
  if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
    const opening = ts.isJsxElement(node) ? node.openingElement : node
    const tag = jsxTagName(opening.tagName)
    let total = 0
    const target = resolveCompTarget(tag, ctx, visited)
    if (target) {
      const nextVisited = new Set(visited)
      nextVisited.add(target.key)
      total += countMaxTagsInNode(target.fnNode.body, target.ctx, nextVisited)
      if (ts.isJsxElement(node)) {
        for (const ch of node.children) total += countMaxTagsInNode(ch, ctx, visited)
      }
      return total
    }
    if (isHeaderTagName(tag, ctx)) total += 1
    if (ts.isJsxElement(node)) {
      for (const ch of node.children) total += countMaxTagsInNode(ch, ctx, visited)
    }
    return total
  }
  if (ts.isJsxFragment(node)) {
    let total = 0
    for (const ch of node.children) total += countMaxTagsInNode(ch, ctx, visited)
    return total
  }
  if (ts.isBlock(node)) {
    let best = 0
    const walkReturns = (n) => {
      if (n !== node && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n))) return
      if (ts.isReturnStatement(n) && n.expression) {
        best = Math.max(best, countMaxTagsInNode(n.expression, ctx, new Set(visited)))
      }
      ts.forEachChild(n, walkReturns)
    }
    walkReturns(node)
    return best
  }
  let sum = 0
  ts.forEachChild(node, (ch) => {
    sum += countMaxTagsInNode(ch, ctx, visited)
  })
  return sum
}

function hasCanonicalInNode(targetCanonical, node, ctx, visited = new Set()) {
  if (!node) return false
  let found = false
  const walk = (n) => {
    if (found || !n) return
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const op = ts.isJsxElement(n) ? n.openingElement : n
      const tag = jsxTagName(op.tagName)
      const { canonical } = resolveComponent(tag, ctx.larkBindings, ctx.larkNamespaces, ctx.localWrappers)
      if (canonical === targetCanonical) {
        found = true
        return
      }
      const target = resolveCompTarget(tag, ctx, visited)
      if (target) {
        const nextVisited = new Set(visited)
        nextVisited.add(target.key)
        if (hasCanonicalInNode(targetCanonical, target.fnNode.body, target.ctx, nextVisited)) {
          found = true
          return
        }
      }
    }
    ts.forEachChild(n, walk)
  }
  walk(node)
  return found
}

function collectExpandedText(node, ctx, visited = new Set()) {
  if (!node) return ''
  let out = node.getText(ctx.sf)
  const walk = (n) => {
    if (!n) return
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) {
      const op = ts.isJsxElement(n) ? n.openingElement : n
      const tag = jsxTagName(op.tagName)
      const target = resolveCompTarget(tag, ctx, visited)
      if (target) {
        const nextVisited = new Set(visited)
        nextVisited.add(target.key)
        out += '\n' + collectExpandedText(target.fnNode.body, target.ctx, nextVisited)
      }
    }
    ts.forEachChild(n, walk)
  }
  walk(node)
  return out
}

console.log(`TARGET: ${targetDir}`)

if (!existsSync(targetDir) || !statSync(targetDir).isDirectory()) {
  console.log(`CHECK target-valid (1):\n  - ERROR target-valid: directory does not exist: ${targetDir}`)
  process.exit(1)
}

const copiedDir = join(targetDir, 'src/lark-design')
const pkgPath = join(targetDir, 'package.json')
const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : null
const hasBaseSdk = Boolean(
  pkg?.dependencies?.['@lark-base-open/base-database-app-sdk'] ||
    pkg?.devDependencies?.['@lark-base-open/base-database-app-sdk'] ||
    (existsSync(join(targetDir, '../package.json')) &&
      readFileSync(join(targetDir, '../package.json'), 'utf8').includes('@lark-base-open/base-database-app-sdk')),
)

let libHead = null
let libSrcTree = null
try {
  libHead = execFileSync('git', ['-C', LIB_DIR, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  libSrcTree = execFileSync('git', ['-C', LIB_DIR, 'rev-parse', 'HEAD:src'], { encoding: 'utf8' }).trim()
} catch {}

const viteConfigFile = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']
  .map((f) => join(targetDir, f))
  .find((f) => existsSync(f))
const tsconfigFile = ['tsconfig.json', 'tsconfig.app.json'].map((f) => join(targetDir, f)).find((f) => existsSync(f))
const hasSourceAlias = Boolean(
  (viteConfigFile && /["']lark-design["']/.test(readFileSync(viteConfigFile, 'utf8'))) ||
    (tsconfigFile && /["']lark-design["']/.test(readFileSync(tsconfigFile, 'utf8'))),
)

if (existsSync(copiedDir)) {
  const metaPath = join(copiedDir, '来源.json')
  const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null
  const synced = meta?.版本 || 'unknown'
  let syncedSrcTree = null
  try {
    if (synced !== 'unknown') syncedSrcTree = execFileSync('git', ['-C', LIB_DIR, 'rev-parse', `${synced}:src`], { encoding: 'utf8' }).trim()
  } catch {}
  const stale = libSrcTree && syncedSrcTree ? syncedSrcTree !== libSrcTree : Boolean(libHead && synced !== libHead)
  console.log(`WIRING: copied (${relative(targetDir, copiedDir)}), commit=${synced.slice(0, 7)}${stale ? ` [OUTDATED: lark-design src changed at ${libHead.slice(0, 7)}, run node scripts/sync-lark-design.mjs]` : ' [UP-TO-DATE]'}`)
} else if (pkg?.dependencies?.['lark-design'] || pkg?.devDependencies?.['lark-design']) {
  console.log(`WIRING: package (${pkg.dependencies?.['lark-design'] || pkg.devDependencies?.['lark-design']})`)
} else if (hasSourceAlias) {
  console.log(`WIRING: source-alias (vite/tsconfig -> lark-design @ ${libHead ? libHead.slice(0, 7) : 'local'})`)
} else {
  console.log('WIRING: unknown (no src/lark-design/, package dependency, or vite/tsconfig alias found)')
}

const allow = loadAllowlist(targetDir)
const activeAllowHits = []

const srcDir = existsSync(join(targetDir, 'src')) ? join(targetDir, 'src') : targetDir
const allFiles = walk(srcDir)
const tsxFiles = allFiles.filter((f) => /\.(tsx|ts|jsx|js)$/.test(f) && !isTestOrConfigFile(relative(targetDir, f)))
const cssFiles = allFiles.filter((f) => /\.css$/.test(f))

console.log(`SCANNED: ${tsxFiles.length} source files, ${cssFiles.length} css files`)
if (tsxFiles.length === 0) {
  console.log(`CHECK target-valid (1):\n  - ERROR target-valid: 0 business source files found in ${srcDir}`)
  process.exit(1)
}

const parsedFiles = []
const barrelMap = new Map()

for (const file of tsxFiles) {
  const rel = relative(targetDir, file)
  const text = readFileSync(file, 'utf8')
  const isJsx = /\.(tsx|jsx)$/.test(file)
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, isJsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  parsedFiles.push({ file, rel, text, isJsx, sf })

  let wildcard = false
  const named = new Map()
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && isLarkImport(stmt.moduleSpecifier.text)) {
      if (!stmt.exportClause) {
        wildcard = true
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const orig = (el.propertyName ?? el.name).text
          named.set(el.name.text, orig)
        }
      }
    }
  }
  if (wildcard || named.size > 0) {
    addFileKeys(barrelMap, file, targetDir, { wildcard, named })
  }
}

const imported = new Set()
const iconLibs = new Set()
const retiredIconSource = /^(?:lucide(?:-react|-static)?|@icon-park\/react|@lucide\/lab|@heroicons\/react|react-icons)(?:\/|$)/
for (const name of Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies })) {
  if (retiredIconSource.test(name)) iconLibs.add(name)
}
const bannedIcons = []
const fileContexts = []
const exportedCompIndex = new Map()
const exportedWrapperIndex = new Map()

for (const pf of parsedFiles) {
  function checkIconSources(node) {
    const arg = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) ? node.arguments[0] : undefined
    if (arg && ts.isStringLiteralLike(arg) && retiredIconSource.test(arg.text)) iconLibs.add(arg.text)
    ts.forEachChild(node, checkIconSources)
  }
  checkIconSources(pf.sf)
  const larkBindings = new Map()
  const larkNamespaces = new Set()
  const lucideNamespaces = new Set()
  const localImports = []

  for (const stmt of pf.sf.statements) {
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text
      if (BANNED_ICON_PATH_RE.test(spec)) {
        bannedIcons.push(`ERROR ${pf.rel}:${lineOf(pf.sf, stmt)} banned icon re-exported from ${spec} — use ChevronsLeft / ChevronsRight instead`)
      } else if (spec === 'lucide-react' && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          const orig = (el.propertyName ?? el.name).text
          if (BANNED_ICON_RE.test(orig)) {
            bannedIcons.push(`ERROR ${pf.rel}:${lineOf(pf.sf, el)} banned icon ${orig} re-exported from lucide-react — use ChevronsLeft / ChevronsRight instead`)
          }
        }
      }
      continue
    }
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
    const spec = stmt.moduleSpecifier.text
    if (BANNED_ICON_PATH_RE.test(spec)) {
      bannedIcons.push(`ERROR ${pf.rel}:${lineOf(pf.sf, stmt)} banned icon imported from ${spec} — use ChevronsLeft / ChevronsRight instead`)
    } else if (spec === 'lucide-react' && stmt.importClause?.namedBindings) {
      const nb = stmt.importClause.namedBindings
      if (ts.isNamespaceImport(nb)) {
        lucideNamespaces.add(nb.name.text)
      } else if (ts.isNamedImports(nb)) {
        for (const el of nb.elements) {
          const orig = (el.propertyName ?? el.name).text
          if (BANNED_ICON_RE.test(orig)) {
            const local = el.name.text
            const aliasNote = local !== orig ? ` as ${local}` : ''
            bannedIcons.push(`ERROR ${pf.rel}:${lineOf(pf.sf, el)} banned icon ${orig}${aliasNote} imported from lucide-react — use ChevronsLeft / ChevronsRight instead`)
          }
        }
      }
    }

    const clause = stmt.importClause
    if (!clause || clause.isTypeOnly) continue

    const isDirect = isLarkImport(spec)
    const key = resolveImportKey(pf.file, spec, targetDir)
    const barrel = !isDirect && key ? barrelMap.get(key) : null

    if (isDirect || barrel) {
      if (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings)) {
        if (isDirect || barrel?.wildcard) larkNamespaces.add(clause.namedBindings.name.text)
      } else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          const impName = (el.propertyName ?? el.name).text
          const orig = isDirect || barrel?.wildcard ? impName : barrel?.named.get(impName)
          if (!orig) continue
          imported.add(orig)
          if (!el.isTypeOnly) larkBindings.set(el.name.text, orig)
        }
      }
    } else if (key) {
      if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          if (el.isTypeOnly) continue
          localImports.push({ key, importedName: (el.propertyName ?? el.name).text, localName: el.name.text })
        }
      }
    }
  }

  const constMap = collectFileConsts(pf.sf)
  const { comps: localComponents, exported: exportedSet } = collectLocalComponents(pf.sf)
  const localWrappers = resolveLocalWrappers(localComponents, larkBindings, larkNamespaces, constMap)

  const ctx = {
    ...pf,
    larkBindings,
    larkNamespaces,
    lucideNamespaces,
    constMap,
    localComponents,
    localWrappers,
    localImports,
    importedComponents: new Map(),
  }
  fileContexts.push(ctx)

  const expComps = new Map()
  const expWraps = new Map()
  for (const name of exportedSet) {
    if (localComponents.has(name)) expComps.set(name, { name, fnNode: localComponents.get(name), ctx })
    if (localWrappers.has(name)) expWraps.set(name, localWrappers.get(name))
  }
  if (expComps.size > 0) addFileKeys(exportedCompIndex, pf.file, targetDir, expComps)
  if (expWraps.size > 0) addFileKeys(exportedWrapperIndex, pf.file, targetDir, expWraps)
}

for (const ctx of fileContexts) {
  const importedWrappers = new Map()
  for (const imp of ctx.localImports) {
    const extComps = exportedCompIndex.get(imp.key)
    if (extComps?.has(imp.importedName)) ctx.importedComponents.set(imp.localName, extComps.get(imp.importedName))
    const extWraps = exportedWrapperIndex.get(imp.key)
    if (extWraps?.has(imp.importedName)) importedWrappers.set(imp.localName, extWraps.get(imp.importedName))
  }
  if (importedWrappers.size > 0) {
    ctx.localWrappers = resolveLocalWrappers(ctx.localComponents, ctx.larkBindings, ctx.larkNamespaces, ctx.constMap, importedWrappers)
  }
}

const rawControls = []
const uploadFindings = []
const bareTextButtons = []
function dropsDirectoryAvatar(node) {
  if (!ts.isArrowFunction(node) || node.parameters.length !== 1) return false
  const map = node.parent
  if (!ts.isCallExpression(map) || !ts.isPropertyAccessExpression(map.expression) || map.expression.name.text !== 'map') return false
  const binding = node.parameters[0].name
  if (!ts.isObjectBindingPattern(binding)) return false
  const rest = binding.elements.find(e => e.dotDotDotToken)
  if (!rest || !binding.elements.some(e => (e.propertyName ?? e.name).text === 'avatar')) return false
  const body = unwrapExpr(node.body)
  if (!ts.isIdentifier(body) || body.text !== rest.name.text) return false
  const fn = ts.findAncestor(map, n => ts.isFunctionLike(n))
  const name = fn?.name ?? fn?.parent?.name
  return /(?:get|fetch|load|list|query|read)/i.test(name?.text ?? '') &&
    /(?:people|person|staff|employee|contact|member|chat|user|directory)/i.test(name.text)
}

function gatesAvatar(node) {
  if (!ts.isPropertyAssignment(node) || node.name.text !== 'avatar') return false
  const expr = unwrapExpr(node.initializer)
  if (!ts.isConditionalExpression(expr) || !/(?:sandbox|demo|mock|production|import\.meta\.env|NODE_ENV)/i.test(expr.condition.getText())) return false
  return [expr.whenTrue, expr.whenFalse].some(branch => {
    const value = evalStatic(branch)
    return value.known && (value.value == null || value.value === '')
  })
}

function inlinePickerRows(attr) {
  const items = unwrapExpr(attr?.initializer?.expression)
  if (!items) return []
  if (ts.isArrayLiteralExpression(items)) return items.elements.filter(ts.isObjectLiteralExpression)
  if (!ts.isCallExpression(items) || !ts.isPropertyAccessExpression(items.expression) || items.expression.name.text !== 'map') return []
  const callback = items.arguments[0]
  if (!callback || !ts.isArrowFunction(callback)) return []
  const row = unwrapExpr(callback.body)
  return ts.isObjectLiteralExpression(row) ? [row] : []
}

function repeatsLabel(component, props, node) {
  const label = component === 'FormItem' ? props.label : props.title
  if (!label?.known || typeof label.value !== 'string') return false
  const normalize = s => s.trim().replace(/[：:。.!！]+$/, '').trim()
  const title = normalize(label.value)
  if (!title) return false
  const detail = component === 'FormItem' ? props.help : props.description
  if (detail?.known && typeof detail.value === 'string' && normalize(detail.value) === title) return true
  if (component !== 'PageSection') return false
  const first = meaningfulChildren(node)[0]
  if (!first || !ts.isJsxElement(first) || !/^h[1-6]$/.test(jsxTagName(first.openingElement.tagName))) return false
  const parts = meaningfulChildren(first)
  return parts.length === 1 && ts.isJsxText(parts[0]) && normalize(parts[0].text) === title
}

const entityPickerFindings = []
const redundantCopy = []
const drawerHeaderFindings = []
const shellFindings = []
const componentDowngrades = []
const modalFindings = []
const hardcodedColors = []
const inlineFlexValign = []
const dotSeparators = []
let callsGetCurrentUser = false

function pushChecked(bucket, rule, rel, msg) {
  const hit = matchAllowlist(allow.entries, rule, rel, msg)
  if (hit) {
    activeAllowHits.push(`${rule} | ${rel} | match="${hit.match}" | ${msg}`)
    return
  }
  bucket.push(msg)
}

for (const ctx of fileContexts) {
  const { rel, text, isJsx, sf, larkBindings, larkNamespaces, lucideNamespaces, constMap, localWrappers } = ctx

  const uploadsWithoutFiles = []

  const findEnclosingFn = (node) => {
    let cur = node.parent
    while (cur) {
      if (ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur) || ts.isArrowFunction(cur)) return cur
      cur = cur.parent
    }
    return sf
  }

  const walkAst = (node) => {
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length >= 1
    ) {
      const firstArg = unwrapExpr(node.arguments[0])
      if (firstArg && (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) && BANNED_ICON_PATH_RE.test(firstArg.text)) {
        bannedIcons.push(
          `ERROR ${rel}:${lineOf(sf, node)} banned icon imported from ${firstArg.text} — use ChevronsLeft / ChevronsRight instead`,
        )
      }
    }
    if (lucideNamespaces.size > 0) {
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        lucideNamespaces.has(node.expression.text) &&
        !(node.parent && ts.isJsxClosingElement(node.parent)) &&
        BANNED_ICON_RE.test(node.name.text)
      ) {
        bannedIcons.push(
          `ERROR ${rel}:${lineOf(sf, node)} banned icon ${node.name.text} accessed via ${node.expression.text}.${node.name.text} — use ChevronsLeft / ChevronsRight instead`,
        )
      } else if (
        ts.isElementAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        lucideNamespaces.has(node.expression.text)
      ) {
        const arg = unwrapExpr(node.argumentExpression)
        if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) && BANNED_ICON_RE.test(arg.text)) {
          bannedIcons.push(
            `ERROR ${rel}:${lineOf(sf, node)} banned icon ${arg.text} accessed via ${node.expression.text}[${JSON.stringify(arg.text)}] — use ChevronsLeft / ChevronsRight instead`,
          )
        }
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer &&
        ts.isIdentifier(unwrapExpr(node.initializer)) &&
        lucideNamespaces.has(unwrapExpr(node.initializer).text)
      ) {
        const nsName = unwrapExpr(node.initializer).text
        for (const el of node.name.elements) {
          const prop =
            el.propertyName && (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName))
              ? el.propertyName.text
              : ts.isIdentifier(el.name)
                ? el.name.text
                : ''
          if (BANNED_ICON_RE.test(prop)) {
            bannedIcons.push(
              `ERROR ${rel}:${lineOf(sf, el)} banned icon ${prop} destructured from ${nsName} — use ChevronsLeft / ChevronsRight instead`,
            )
          }
        }
      }
    }
    if (gatesAvatar(node) || dropsDirectoryAvatar(node)) {
      pushChecked(entityPickerFindings, 'entity-pickers', rel,
        `ERROR ${rel}:${lineOf(sf, node)} 名单读取或选项映射丢失 avatar，请保留来自本人档案的头像`)
    }
    if (ts.isIdentifier(node) && node.text === 'getCurrentUser') {
      callsGetCurrentUser = true
    }

    if (ts.isInterfaceDeclaration(node) && (node.name.text === 'PersonOption' || node.name.text === 'ChatOption')) {
      const hasAvatar = node.members.some((m) => m.name && m.name.getText(sf) === 'avatar')
      if (!hasAvatar) {
        pushChecked(
          entityPickerFindings,
          'entity-pickers',
          rel,
          `ERROR ${rel}:${lineOf(sf, node)} ${node.name.text} missing avatar field — must carry real Feishu avatar URL`,
        )
      }
    }
    if (ts.isTypeAliasDeclaration(node) && (node.name.text === 'PersonOption' || node.name.text === 'ChatOption') && ts.isTypeLiteralNode(node.type)) {
      const hasAvatar = node.type.members.some((m) => m.name && m.name.getText(sf) === 'avatar')
      if (!hasAvatar) {
        pushChecked(
          entityPickerFindings,
          'entity-pickers',
          rel,
          `ERROR ${rel}:${lineOf(sf, node)} ${node.name.text} missing avatar field — must carry real Feishu avatar URL`,
        )
      }
    }

    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      /^(?:PeoplePicker|PersonPicker|PersonPick|ChatPicker|GroupPicker)$/.test(node.name.text) &&
      node.body
    ) {
      const checkPickerBody = (n) => {
        if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
          const { canonical } = resolveComponent(jsxTagName(n.tagName), larkBindings, larkNamespaces, localWrappers)
          if (canonical === 'Select') {
            pushChecked(
              entityPickerFindings,
              'entity-pickers',
              rel,
              `ERROR ${rel}:${lineOf(sf, n)} ${node.name.text} uses plain <Select>; replace with <EntityPicker> (real avatar + subtitle + avatar pill)`,
            )
          }
        }
        ts.forEachChild(n, checkPickerBody)
      }
      checkPickerBody(node.body)
    }

    if (ts.isFunctionDeclaration(node) && node.name?.text === 'Empty' && node.body) {
      let usesLibEmpty = false
      const checkEmpty = (n) => {
        if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
          const { canonical } = resolveComponent(jsxTagName(n.tagName), larkBindings, larkNamespaces, localWrappers)
          if (canonical === 'Empty') usesLibEmpty = true
        }
        ts.forEachChild(n, checkEmpty)
      }
      checkEmpty(node.body)
      if (!usesLibEmpty) {
        pushChecked(
          componentDowngrades,
          'component-downgrade',
          rel,
          `ERROR ${rel}:${lineOf(sf, node)} custom function Empty() does not use lark-design <Empty>`,
        )
      }
    }

    if (ts.isJsxText(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const rawText = ts.isJsxText(node) ? node.getText(sf) : node.text
      if (/(?:\s·|·\s)/.test(rawText)) {
        pushChecked(dotSeparators, 'dot-separators', rel, `${rel}:${lineOf(sf, node)} ${JSON.stringify(rawText.trim().slice(0, 40))}`)
      }
    }

    if (isJsx && (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node
      const tag = jsxTagName(opening.tagName)
      const ln = lineOf(sf, opening)
      const rawProps = resolveProps(opening, constMap)

      if (/^(?:button|input|select|textarea)$/.test(tag)) {
        const lbl = extractLabelText(node, constMap)
        pushChecked(rawControls, 'raw-controls', rel, `ERROR ${rel}:${ln} raw <${tag}>${lbl ? ` label="${lbl.slice(0, 20)}"` : ''} — use lark-design component`)
      } else if (tag === 'a' && !(hasRealHref(rawProps.props) && insideTypeset(node, ctx))) {
        const lbl = extractLabelText(node, constMap)
        pushChecked(rawControls, 'raw-controls', rel, `ERROR ${rel}:${ln} raw <a>${lbl ? ` label="${lbl.slice(0, 20)}"` : ''} — use lark-design <Button variant="link" href=...>`)
      } else if (/^(?:div|span|li|p|section|article)$/.test(tag) && rawProps.props.role?.known && rawProps.props.role.value === 'button') {
        const lbl = extractLabelText(node, constMap)
        pushChecked(
          rawControls,
          'raw-controls',
          rel,
          `ERROR ${rel}:${ln} <${tag} role="button">${lbl ? ` label="${lbl.slice(0, 20)}"` : ''} — use lark-design component (or register explicit allowlist)`,
        )
      } else if (/^(?:div|li|span|p)$/.test(tag) && rawProps.present.has('onClick')) {
        if (!isSafeStopClick(rawProps.attrNodes.onClick, sf) && !isPurePassThroughWrapper(node, larkBindings, larkNamespaces, localWrappers) && hasVisibleText(node)) {
          const lbl = extractLabelText(node, constMap)
          pushChecked(
            rawControls,
            'raw-controls',
            rel,
            `ERROR ${rel}:${ln} clickable <${tag} onClick>${lbl ? ` label="${lbl.slice(0, 20)}"` : ''} — use lark-design component instead of clickable native element`,
          )
        }
      }

      const { canonical, wrapper } = resolveComponent(tag, larkBindings, larkNamespaces, localWrappers)
      const merged = mergeProps(wrapper, rawProps)

      if (canonical === 'EntityPicker') {
        for (const row of inlinePickerRows(merged.attrNodes.items)) {
          if (row.properties.some(p => ts.isSpreadAssignment(p) || ts.isComputedPropertyName(p.name))) continue
          const keys = new Set(row.properties.map(p => p.name.text))
          const missing = ['avatar', 'description'].filter(key => !keys.has(key))
          if (missing.length) pushChecked(entityPickerFindings, 'entity-pickers', rel,
            `ERROR ${rel}:${lineOf(sf, row)} EntityPicker 选项缺少 ${missing.join('、')}`)
        }
      }
      if (['PageSection', 'DetailHeader', 'Empty', 'FormItem'].includes(canonical) && repeatsLabel(canonical, merged.props, node)) {
        pushChecked(redundantCopy, 'redundant-copy', rel,
          `ERROR ${rel}:${ln} ${canonical} 重复展示同一标题或字段名`)
      }

      if (canonical === 'Upload') {
        if (!merged.present.has('files')) {
          uploadsWithoutFiles.push({ node, scope: findEnclosingFn(node), parent: node.parent })
        }

        const guaranteedSurface = isStaticallyTruthyDrag(merged.attrNodes.drag, constMap) || isStaticallyTruthyDrag(merged.attrNodes.paste, constMap)
        if (!guaranteedSurface) {
          const kids = meaningfulChildren(node)
          if (kids.length === 0) {
            pushChecked(
              uploadFindings,
              'upload-misuse',
              rel,
              `ERROR ${rel}:${ln} <Upload> has no guaranteed drag area and no visible Button trigger`,
            )
          } else {
            const first = kids[0]
            if (!(ts.isJsxElement(first) || ts.isJsxSelfClosingElement(first))) {
              pushChecked(
                uploadFindings,
                'upload-misuse',
                rel,
                `ERROR ${rel}:${ln} <Upload> trigger must be drag area or lark-design <Button> (outlined/filled), not bare text/expression`,
              )
            } else {
              const childOpening = ts.isJsxElement(first) ? first.openingElement : first
              const childTag = jsxTagName(childOpening.tagName)
              const childResolved = resolveComponent(childTag, larkBindings, larkNamespaces, localWrappers)
              if (childResolved.canonical !== 'Button') {
                pushChecked(
                  uploadFindings,
                  'upload-misuse',
                  rel,
                  `ERROR ${rel}:${ln} <Upload> trigger <${childTag}> is not a lark-design <Button> (outlined/filled) or drag area`,
                )
              } else {
                const childProps = mergeProps(childResolved.wrapper, resolveProps(childOpening, constMap))
                const childConstMap = childResolved.wrapper?.constMap || constMap
                const variants = resolvePropPossibleValues('variant', childProps, childConstMap)
                const effective = variants.length ? variants : childProps.hasDynamicSpread ? ['__dynamic'] : ['outlined']
                const badVariants = effective.filter((v) => v !== 'outlined' && v !== 'filled')
                if (badVariants.length > 0) {
                  const lbl = extractLabelText(first, constMap)
                  pushChecked(
                    uploadFindings,
                    'upload-misuse',
                    rel,
                    `ERROR ${rel}:${ln} <Upload> wraps <Button variant="${badVariants[0]}">${lbl ? ` label="${lbl.slice(0, 20)}"` : ''}; upload trigger MUST be drag area or Button variant="outlined"/"filled"`,
                  )
                }
              }
            }
          }
        }
      }

      if (canonical === 'Button') {
        const effectiveConstMap = wrapper?.constMap || constMap
        const variants = resolvePropPossibleValues('variant', merged, effectiveConstMap)
        const hasHref = hasEffectiveHref(merged, effectiveConstMap)
        const badTextVariant = variants.find((v) => v === 'text' || v === 'text-secondary' || (v === 'link' && !hasHref))

        if (badTextVariant) {
          const isToggle = merged.present.has('aria-expanded')
          const isBack = isBackIconExpr(merged.attrNodes.icon)
          const visibleText = hasVisibleText(node) || Boolean(wrapper && hasVisibleText(wrapper.node))
          const lbl = extractLabelText(node, constMap) || (wrapper ? extractLabelText(wrapper.node, wrapper.constMap) : '')
          const hasActionVerb = ACTION_VERB_RE.test(lbl)

          if (visibleText && !hasHref) {
            if (hasActionVerb) {
              pushChecked(
                bareTextButtons,
                'bare-text-button',
                rel,
                `ERROR ${rel}:${ln} <Button variant="${badTextVariant}"> label="${lbl.slice(0, 20)}" uses borderless text/link for standalone action — use variant="outlined"/"filled" or audited allowlist`,
              )
            } else if (!isToggle && !isBack && canBeDefaultColor(merged, effectiveConstMap)) {
              pushChecked(
                bareTextButtons,
                'bare-text-button',
                rel,
                `ERROR ${rel}:${ln} <Button variant="${badTextVariant}">${lbl ? ` label="${lbl.slice(0, 20)}"` : ''} renders borderless/backgroundless text/link — use variant="outlined"/"filled" or audited allowlist`,
              )
            }
          }
        }
      }

      if (canonical === 'Select') {
        const optAttr = merged.attrNodes.options
        const optText = optAttr?.initializer?.getText(sf) || ''
        if (/\b(?:chatOptions|peopleOptions|peopleItems|personOptions|memberOptions|userOptions|staffOptions)\b/.test(optText)) {
          pushChecked(
            entityPickerFindings,
            'entity-pickers',
            rel,
            `ERROR ${rel}:${ln} <Select> used for people/chat options; replace with <EntityPicker>`,
          )
        }
        if (/\b(?:chats|people|members|addable)(?:\.data\?\.items)?\.map\([\s\S]{0,60}?label:\s*[a-zA-Z0-9_.]+\.name\b/.test(optText)) {
          pushChecked(
            entityPickerFindings,
            'entity-pickers',
            rel,
            `ERROR ${rel}:${ln} <Select> maps people/chats to plain text label (*.name) without avatar; use <EntityPicker>`,
          )
        }
      }

      if (canonical === 'Shell') {
        if (merged.present.has('tabs')) {
          pushChecked(
            shellFindings,
            'shell-usage',
            rel,
            `WARN  ${rel}:${ln} <Shell> passes tabs=; confirm these are top-level product modules, NOT year/status filters`,
          )
        }
        if (merged.present.has('account') && !/\bavatar\s*:/.test(merged.attrNodes.account?.getText(sf) || '') && !/\bavatar\s*:/.test(text)) {
          pushChecked(
            shellFindings,
            'shell-usage',
            rel,
            `WARN  ${rel}:${ln} <Shell> passes account= but no avatar: property found in ${rel}`,
          )
        }
      }

      if (canonical === 'Drawer') {
        const titleTagMax = merged.attrNodes.title ? countMaxTagsInNode(merged.attrNodes.title, ctx) : 0
        const extraTagMax = merged.attrNodes.extra ? countMaxTagsInNode(merged.attrNodes.extra, ctx) : 0
        const totalMaxTags = titleTagMax + extraTagMax
        if (totalMaxTags >= 2) {
          pushChecked(
            drawerHeaderFindings,
            'drawer-header-pattern',
            rel,
            `ERROR ${rel}:${ln} <Drawer> header stacks ${totalMaxTags} tags across title/extra — keep ONE status Tag in meta line with 1px hairline dividers`,
          )
        }

        const enclosingFn = findEnclosingFn(node)
        const fnName = enclosingFn && ts.isFunctionDeclaration(enclosingFn) && enclosingFn.name ? enclosingFn.name.text : ''
        const expandedTitleText = merged.attrNodes.title ? collectExpandedText(merged.attrNodes.title, ctx) : ''
        const explicitPersonKind = merged.props['data-drawer-kind']?.known && merged.props['data-drawer-kind'].value === 'person'
        const isPersonDrawer =
          explicitPersonKind ||
          /(?:Person|Candidate|Member|Employee|Guest)Drawer/i.test(fnName) ||
          /(?:person|candidate|member|employee|guest)[-_]?drawer/i.test(rel) ||
          /\bfullName\s*\(/.test(expandedTitleText) ||
          /\b(?:candidate|person|member|employee|guest|row|c)\s*\.\s*name\b/.test(expandedTitleText) ||
          /\bdata-drawer-kind\s*=\s*["']person["']/.test(expandedTitleText)

        if (isPersonDrawer) {
          const hasAvatar = merged.attrNodes.title ? hasCanonicalInNode('Avatar', merged.attrNodes.title, ctx) : false
          if (!hasAvatar) {
            pushChecked(
              drawerHeaderFindings,
              'drawer-header-pattern',
              rel,
              `ERROR ${rel}:${ln} person detail <Drawer> header missing <Avatar> — follow Feishu People 范式 B (Avatar + name + single status Tag + hairline meta)`,
            )
          }
        }
      }

      if (canonical === 'Modal') {
        modalFindings.push(`INFO  ${rel}:${ln} uses <Modal>; verify it is a short modal task, not a list detail view (use Drawer instead)`)
      }
    }

    ts.forEachChild(node, walkAst)
  }

  walkAst(sf)

  const reportedMapLines = new Set()
  for (const u of uploadsWithoutFiles) {
    const checkRegion = (regionNode) => {
      if (!regionNode) return
      let regionHasUploadFileList = false
      const customMaps = []

      const scanRegion = (n) => {
        if (!n) return
        if (n !== regionNode && (ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n))) {
          if (!ts.isCallExpression(n.parent)) return
        }
        if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
          const { canonical } = resolveComponent(jsxTagName(n.tagName), larkBindings, larkNamespaces, localWrappers)
          if (canonical === 'UploadFileList') regionHasUploadFileList = true
        }
        if (
          ts.isCallExpression(n) &&
          ts.isPropertyAccessExpression(n.expression) &&
          n.expression.name.text === 'map' &&
          n.arguments.length >= 1
        ) {
          const cbText = n.arguments[0].getText(sf)
          const rendersFileRows =
            /(?:\.\s*(?:name|filename|fileName)\b)/.test(cbText) &&
            /(?:download|preview|FileIcon|预览|下载|hr-mat-file|hr-att-file|onClick|<button\b|role="button")/i.test(cbText)
          if (rendersFileRows) customMaps.push(lineOf(sf, n))
        }
        ts.forEachChild(n, scanRegion)
      }
      scanRegion(regionNode)

      if (!regionHasUploadFileList) {
        for (const mapLine of customMaps) {
          if (reportedMapLines.has(mapLine)) continue
          reportedMapLines.add(mapLine)
          pushChecked(
            uploadFindings,
            'upload-misuse',
            rel,
            `ERROR ${rel}:${mapLine} renders custom .map() file rows alongside <Upload>; use <Upload files={...}> or <UploadFileList>`,
          )
        }
      }
    }

    let branchRoot = u.scope
    let cur = u.parent
    let topJsxInBranch = null
    while (cur && cur !== u.scope) {
      if (ts.isJsxElement(cur) || ts.isJsxFragment(cur)) topJsxInBranch = cur
      if (ts.isConditionalExpression(cur) || (ts.isBinaryExpression(cur) && cur.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)) {
        if (topJsxInBranch) {
          branchRoot = topJsxInBranch
          break
        }
      }
      cur = cur.parent
    }
    checkRegion(branchRoot)
  }
}

for (const file of cssFiles) {
  const rel = relative(targetDir, file)
  const text = readFileSync(file, 'utf8')
  const noComments = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  for (const m of noComments.matchAll(/(#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\()/g)) {
    const msg = `ERROR ${rel}:${cssLineNo(noComments, m.index)} ${m[0]}`
    pushChecked(hardcodedColors, 'hardcoded-colors', rel, msg)
  }
  for (const m of noComments.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const body = m[2]
    if (/\bdisplay\s*:\s*inline-flex\b/.test(body) && /\bvertical-align\s*:\s*middle\b/.test(body)) {
      const sel = m[1].trim().replace(/\s+/g, ' ').slice(0, 60)
      const msg = `ERROR ${rel}:${cssLineNo(noComments, m.index)} ${sel} 用了 inline-flex + vertical-align: middle，在单行控件里会垂直偏下，请改用 display: flex; align-items: center; height: 100%`
      pushChecked(inlineFlexValign, 'inline-flex-valign', rel, msg)
    }
  }
}

console.log(`IMPORTS (${imported.size}): ${[...imported].sort().join(', ') || '(none)'}`)
if (iconLibs.size) {
  componentDowngrades.push(`ERROR icon-mixing: ${[...iconLibs].join(', ')}，图标统一从 lark-design 的 Icons 取用 IconMCP 成品`)
}
if (hasBaseSdk && imported.has('Shell') && !callsGetCurrentUser) {
  shellFindings.push('WARN  Base App SDK detected with <Shell>, but getCurrentUser() is not called — top-right account avatar may fall back to initials')
}

for (const e of allow.entries) {
  if (e._hits > 1) {
    allow.errors.push(
      `ERROR allowlist[${e._index}]: (${e.file} | ${e.rule} | match="${e.match}") matched ${e._hits} violations — must uniquely match 1 control`,
    )
  } else if (e._hits === 0) {
    allow.errors.push(
      `ERROR allowlist[${e._index}]: (${e.file} | ${e.rule} | match="${e.match}") matched 0 violations — remove stale exception or fix match`,
    )
  }
}
console.log(`ALLOWLIST: ${allow.entries.length} configured, ${activeAllowHits.length} matched`)
for (const hit of activeAllowHits) console.log(`  ~ ALLOW ${hit}`)

const report = (label, list) => {
  if (!list.length) {
    console.log(`PASS  ${label}: 0`)
    return
  }
  console.log(`CHECK ${label} (${list.length}):`)
  for (const item of list.slice(0, 30)) console.log(`  - ${item}`)
  if (list.length > 30) console.log(`  ... and ${list.length - 30} more`)
}

if (allow.errors.length) report('allowlist', allow.errors)
report('raw-controls', rawControls)
report('upload-misuse', uploadFindings)
report('bare-text-button', bareTextButtons)
report('entity-pickers', entityPickerFindings)
report('redundant-copy', redundantCopy)
report('drawer-header-pattern', drawerHeaderFindings)
report('hardcoded-colors', hardcodedColors)
report('inline-flex-valign', inlineFlexValign)
report('shell-usage', shellFindings)
report('dot-separators', dotSeparators)
report('component-downgrade', componentDowngrades)
report('banned-icon', bannedIcons)
if (modalFindings.length) report('modal-review', modalFindings)

const hardErrors =
  allow.errors.length +
  rawControls.length +
  uploadFindings.length +
  bareTextButtons.length +
  entityPickerFindings.filter((x) => x.startsWith('ERROR')).length +
  redundantCopy.length +
  drawerHeaderFindings.filter((x) => x.startsWith('ERROR')).length +
  hardcodedColors.length +
  inlineFlexValign.length +
  shellFindings.filter((x) => x.startsWith('ERROR')).length +
  dotSeparators.length +
  componentDowngrades.filter((x) => x.startsWith('ERROR')).length +
  bannedIcons.length

let failed = hardErrors > 0
const accept = process.argv.indexOf('--buttons', 3)
if (accept >= 0) {
  try {
    const matrix = process.argv[accept + 1] === '--matrix'
    const args = process.argv.slice(accept + (matrix ? 2 : 1))
    const withPlan = matrix && args[0] === '--plan'
    const plan = withPlan ? JSON.parse(readFileSync(args[1], 'utf8')) : undefined
    const files = withPlan ? args.slice(2) : args
    if (!files.length) throw Error('缺少按钮实测文件')
    for (const file of files) {
      const { states, total } = verifyFile(file, matrix, plan)
      console.log(`PASS  button-check: ${file}，${states} 个状态，${total} 条逐按钮实测`)
    }
  } catch (e) {
    console.error('ERROR button-check:', e.message)
    failed = true
  }
} else {
  console.log('仅做源码巡检，未检查按钮位置。交付前执行 button-check.js，再用 --buttons 加载实测记录。')
}
process.exitCode = failed ? 1 : 0
