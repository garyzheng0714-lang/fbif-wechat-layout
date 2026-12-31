import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseHTML } from 'linkedom'

// 实际 initApp、输入版本门的调用、规则事件、排队和激活。模板只记录收到的块，宿主提供当前稿的合成块。
const source = readFileSync(new URL('../../public/js/editor-session.js', import.meta.url), 'utf8')
const start = source.indexOf('const INTERNAL_ERR_RE')
assert.ok(start > 0)
const noop = () => {}
const identity = x => x
function gate() {
  let epoch = 0
  return {
    invalidate() { epoch++ },
    capture() { const current = epoch; return { stale: () => current !== epoch } },
  }
}

async function opened(text, reprint = false) {
  const window = new EventTarget()
  const { document } = parseHTML('<main></main>')
  const root = document.querySelector('main')
  const inputs = []
  let live = null
  let hold
  const inputGate = gate()
  const renderGate = gate()
  const deps = {
    window, document, console: { ...console, log: noop },
    EDITOR_EVENTS: Object.fromEntries('inputStarted inputFailed sessionActivated textReady cleared rulesReady moreArticlesReset'.split(' ').map(x => [x, x])),
    kernel: { copiesToFoodTalksCms: () => true },
    createCopySession: () => ({
      articleInputGate: inputGate, renderCommitGate: renderGate, moreArticlesGate: gate(),
      resetForNewArticle() { inputGate.invalidate(); renderGate.invalidate() },
      resetForPreviewCommit: noop,
    }),
    normalizeCopyHtml: (_, html) => html, createRenderContext: () => ({}),
    normalizeFooterVisibilityOverride: identity,
    normalizeArticleArtifactOverride: identity, normalizeArticleFooterProfileOverride: identity,
    makeFreshUploadCards: () => [], saveMoreArticlesCards: noop, refreshLocalPreviewImages: noop,
    discardPreparedPreviewContent: noop,
    renderArticleInputWith: async (_, __, input) => {
      inputs.push(input)
      if (hold) await hold.promise
      return { lines: input.payload.blocks.map(x => '<p>' + x + '</p>'), imgN: 0, headingN: 0 }
    },
    renderPreviewContent: (el, html) => { el.innerHTML = html; return el },
  }
  const { initApp, initialChromeState } = Function(...Object.keys(deps),
    source.slice(start).replace(/^export /gm, '') + '\nreturn { initApp, initialChromeState }')(...Object.values(deps))
  const state = initialChromeState()
  const app = initApp({ id: 'article', formats: ['.doc'], processBlocks: noop }, {
    contentArea: root,
    get: () => state,
    set: patch => Object.assign(state, patch),
    readSiteBody: id => {
      assert.equal(id, app.getArticleSession().articleId)
      return live
    },
  })
  const raw = { blocks: [text], byline: '原作者' }
  if (text !== null) assert.equal(await app.handleBlocks(raw, { bodyOnly: true }), true, state.error)
  return {
    app, window, root, raw, inputs,
    set(text, original = false) {
      root.innerHTML = '<p>' + text + '</p>'
      live = original ? null : { blocks: [text], reprint, textFixes: [] }
    },
    pause() { hold = Promise.withResolvers(); return hold.resolve },
  }
}

test('主动重排取手改正文，撤销后可再用原始输入，新稿不继承上稿内容', async () => {
  const x = await opened('甲')
  x.set('甲改')
  assert.equal((await x.app.rerenderWithStatus()).status, 'committed')
  assert.deepEqual(x.inputs.at(-1).payload.blocks, ['甲改'])
  assert.deepEqual(x.raw, { blocks: ['甲'], byline: '原作者' })
  assert.equal(x.root.innerHTML, '<p>甲改</p>')
  assert.equal(x.app.getArticleSession().articleId, 1)
  x.set('甲', true)
  await x.app.rerender()
  assert.deepEqual(x.inputs.at(-1).payload, x.raw)
  assert.equal(x.app.getArticleSession().articleId, 1)
  assert.equal(await x.app.handleBlocks({ blocks: ['乙'] }, { bodyOnly: true }), true)
  assert.deepEqual([x.root.innerHTML, x.app.getArticleSession().articleId], ['<p>乙</p>', 2])
})

test('转载首次换版已用校对结果，全撤后重排按当前正文，不能沿用旧的校对结果', async () => {
  const x = await opened('正甲', true)
  x.set('错甲')
  assert.equal(await x.app.rerender(), true)
  assert.deepEqual(x.inputs.at(-1).payload.blocks, ['错甲'])
  assert.deepEqual([x.root.innerHTML, x.app.getArticleSession().articleId], ['<p>错甲</p>', 1])
})

test('乙的文件校验失败，排队的规则重排在消费时读取甲的最后一次修改', async () => {
  const x = await opened('甲')
  x.set('甲改一')
  const read = Promise.withResolvers()
  const file = { name: '乙.doc', size: 8, slice: () => ({ arrayBuffer: () => read.promise }) }
  const uploading = x.app.handleFile(file)
  x.window.dispatchEvent(new Event('rulesReady'))
  assert.equal(x.inputs.length, 1)
  x.set('甲改二')
  read.resolve(new TextEncoder().encode('ABCDEFGH').buffer)
  assert.equal(await uploading, false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(x.inputs.length, 2)
  assert.deepEqual(x.inputs.at(-1).payload.blocks, ['甲改二'])
  assert.deepEqual([x.root.innerHTML, x.app.getArticleSession().articleId], ['<p>甲改二</p>', 1])
})

test('重排未提交时再次改字，迟到的结果不能覆盖最新正文', async () => {
  const x = await opened('甲')
  x.set('改一')
  const resume = x.pause()
  const rendering = x.app.rerender()
  x.set('改二')
  resume()
  assert.equal(await rendering, true)
  assert.deepEqual([x.inputs.at(-1).payload.blocks, x.root.innerHTML], [['改二'], '<p>改二</p>'])
})

// 等重排时配图加载完、定位高亮到时消失，只动临时标记。当成改稿就会重排两次仍不提交，切版式没反应。
test('重排未提交时只是配图加载完、高亮消失，照常提交，手改还在', async () => {
  const x = await opened('甲')
  x.set('甲改')
  x.root.innerHTML = '<p class="ed-site-flash">甲改</p><img src="a.png" class="wx-img-loading"><img src="b.png" class="wx-img-loading">'
  const clear = selector => {
    const el = x.root.querySelector(selector)
    el.removeAttribute('class')
  }
  for (const selector of ['.ed-site-flash', '.wx-img-loading']) {
    const resume = x.pause()
    const count = x.inputs.length
    const rendering = x.app.rerenderWithStatus()
    clear(selector)
    resume()
    assert.equal((await rendering).status, 'committed', selector)
    assert.equal(x.inputs.length, count + 1, '一次就提交，不用重排第二次')
    assert.equal(x.root.innerHTML, '<p>甲改</p>')
    x.root.innerHTML = '<p>甲改</p><img src="b.png" class="wx-img-loading">'
  }
})

const variantOptions = { origin: 'reprint-variant-switch', rulesAlreadyReady: true }
const variantInput = text => ({ kind: 'blocks', payload: { blocks: [text] }, bodyOnly: true, isRepost: true })

for (const text of ['150元', '17元', '15元']) {
  test('转载首次换版未完成时撤销或改字，保留屏幕上的' + text, async () => {
    const x = await opened(null, true)
    x.set('15元')
    const resume = x.pause()
    const rendering = x.app.importArticleInput(variantInput('15元'), variantOptions)
    assert.equal(x.inputs.length, 1)
    if (text !== '15元') x.set(text)
    resume()
    const committed = await rendering
    assert.equal(x.root.innerHTML, '<p>' + text + '</p>')
    assert.equal(committed, text === '15元')
    // 首次换版失败后，回滚规则和下一次换版均不能再取旧价格。
    if (!committed) {
      assert.equal(x.app.getLastRenderInput(), null)
      assert.equal((await x.app.rerenderWithStatus()).status, 'noop')
      assert.equal(await x.app.importArticleInput(variantInput(text), variantOptions), true)
    }
    assert.equal(x.root.innerHTML, '<p>' + text + '</p>')
    assert.deepEqual(x.app.getLastRenderInput().payload.blocks, [text])
  })
}

test('首次换版中途又切换，旧渲染不能占用新文章的输入', async () => {
  const x = await opened(null, true)
  x.set('15元')
  const resume = x.pause()
  const first = x.app.importArticleInput(variantInput('15元'), variantOptions)
  x.set('150元')
  x.app.invalidatePendingWork()
  const pending = x.app.getLastRenderInput()
  const next = x.app.importArticleInput(variantInput('150元'), variantOptions)
  resume()
  assert.equal(await first, false)
  assert.equal(await next, true)
  assert.equal(pending, null)
  assert.equal(x.root.innerHTML, '<p>150元</p>')
  assert.deepEqual(x.app.getLastRenderInput().payload.blocks, ['150元'])
})
