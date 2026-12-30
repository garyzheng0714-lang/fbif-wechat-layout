import { assert, it } from 'vitest'
import { createSiteEditor, type SiteDeps } from '../src/editor/site'

function editor() {
  let articleId = 0
  const reposts: boolean[] = []
  const engine = {
    getArticleSession: () => articleId ? { articleId } : null,
    setArticleRepost: (repost: boolean) => reposts.push(repost),
  }
  const site = createSiteEditor({
    k: { ruleModulesOf: () => ({}), isBottomBlocksReady: () => false } as unknown as SiteDeps['k'],
    engine: () => engine as unknown as ReturnType<SiteDeps['engine']>,
    pack: () => ({ id: 'ft' }) as ReturnType<SiteDeps['pack']>,
    ruleReady: () => true,
    activeConfig: () => ({}),
    currentUrl: () => '',
    storage: {} as Storage,
    setChromeTitle() {},
    onChange() {},
    sync() {},
  })
  const start = () => site.inputStarted({ source: 'blocks' })
  const activate = (id: number) => {
    articleId = id
    site.sessionActivated({ articleId, input: { articleId, kind: 'blocks', payload: { blocks: [] } } })
  }
  start()
  activate(1)
  return { site, start, activate, reposts }
}

it('等待导入时提交的旧段不应阻止新稿预填转载策略', () => {
  const { site, start, activate, reposts } = editor()
  start()
  site.setBodyEdited(true)
  assert.equal(site.draftState().bodyEdited, true)
  activate(2)
  site.applyPrefill({ strategy: 'repost' })
  assert.deepEqual(reposts, [true])
  assert.equal(site.view().bodyEdited, false)
  assert.equal(site.draftState().bodyEdited, false)
})

it('等待时保存旧稿要保留已有手改，导入失败也要保留等待时的新改动', () => {
  const { site, start } = editor()
  site.setBodyEdited(true)
  start()
  assert.equal(site.draftState().bodyEdited, true)
  site.inputFailed()
  site.setBodyEdited(false)
  start()
  site.setBodyEdited(true)
  site.inputFailed()
  assert.equal(site.draftState().bodyEdited, true)
})

it('旧稿在等待时已全撤，导入失败不得把旧编辑标记恢复回来', () => {
  const { site, start, reposts } = editor()
  site.setBodyEdited(true)
  start()
  site.setBodyEdited(false)
  site.inputFailed()
  site.applyPrefill({ strategy: 'repost' })
  assert.deepEqual(reposts, [true])
  assert.equal(site.view().bodyEdited, false)
})

it('粘贴新文失败时仍保留旧稿正文的编辑状态', () => {
  const { site, start } = editor()
  site.setBodyEdited(true)
  site.beforeImportText()
  start()
  site.inputFailed()
  assert.equal(site.draftState().bodyEdited, true)
})

it('取消新输入后仍重排同一编号的稿件，载荷引用更换也不清除手改', () => {
  const { site, start, activate, reposts } = editor()
  start()
  site.setBodyEdited(true)
  activate(1)
  site.applyPrefill({ strategy: 'repost' })
  assert.deepEqual(reposts, [])
  assert.equal(site.draftState().bodyEdited, true)
})

it('新稿自己的编辑经过同稿重排和草稿恢复后仍阻止策略覆盖', () => {
  const { site, start, activate, reposts } = editor()
  start()
  activate(2)
  site.setBodyEdited(true)
  activate(2)
  const saved = site.draftState()
  assert.equal(saved.bodyEdited, true)
  start()
  site.restored({ host_state: { site: saved }, closure_state: { article_session: { input: { articleId: 2 } } } })
  activate(2)
  site.applyPrefill({ strategy: 'repost' })
  assert.deepEqual(reposts, [])
  assert.equal(site.view().bodyEdited, true)
  site.importCleared()
  assert.equal(site.draftState().bodyEdited, false)
})
