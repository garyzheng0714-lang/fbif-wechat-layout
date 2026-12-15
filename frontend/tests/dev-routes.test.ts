import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { GO_PATHS, UI_ASSETS_DIR, UI_PAGES, isAppRoute } from '../src/lib/ui-routes'

// 本机开发服务器（src/lib/ui-routes.ts）照抄了 Go 发哪些页面、哪些静态文件和接口；Go 加一条、这边漏一条，本机就打不开。
const ROOT = join(__dirname, '../..')
const goSources = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'testdata' || name === 'data' ? [] : goSources(path)
    return name.endsWith('.go') && !name.endsWith('_test.go') ? [readFileSync(path, 'utf8')] : []
  })
const go = goSources(join(ROOT, 'api'))
const staticFiles = readFileSync(join(ROOT, 'api/static_files.go'), 'utf8')
const vitePages = UI_PAGES.map(page => `${page}.html`)

const appPatterns = () => {
  const block = staticFiles.match(/serveApp := serveHTMLPage\(publicDir, "app\.html"\)\s*for _, pattern := range \[\]string\{([\s\S]*?)\}/)
  expect(block, 'registerChannelRoutes 的写法变了，改这条测试').not.toBeNull()
  return [...block![1].matchAll(/"GET (\/[^"]*)"/g)].map(m => m[1].replace(/\{[^}]+\}/g, 'sample'))
}

it('Go 发的整页就是 vite 构建的页面', () => {
  const htmlPages = readFileSync(join(ROOT, 'api/site_base.go'), 'utf8').match(/var htmlPages = \[\]string\{([^}]*)\}/)
  expect(htmlPages).not.toBeNull()
  expect([...htmlPages![1].matchAll(/"([^"]+)"/g)].map(m => m[1]).sort()).toEqual([...vitePages].sort())
})

it('Go 发编辑器和后台的地址，本机开发也发 app.html', () => {
  const patterns = appPatterns()
  expect(patterns.length).toBeGreaterThan(0)
  // /app.html 本机由 vite 直接发
  for (const path of patterns) expect(isAppRoute(path) || vitePages.includes(path.slice(1)), path).toBe(true)
  // Go 的 / 跳去公众号编辑器，本机直接发编辑器
  expect(staticFiles).toMatch(/"GET \/\{\$\}"[\s\S]*?"\/mp\/fbif"/)
  expect(isAppRoute('/')).toBe(true)
  for (const path of ['/api/auth/me', '/js/engine.js', '/distribute.html', '/preview/publish/1']) expect(isAppRoute(path), path).toBe(false)
})

it('Go 发的接口和 public 下的文件，本机开发都转给 Go', () => {
  const covered = (path: string) => GO_PATHS.some(p => path === p || path.startsWith(p + '/'))
  const appPaths = new Set(appPatterns().map(p => '/' + p.split('/')[1]))
  const routes = new Set(
    go.flatMap(text => [...text.matchAll(/\.Handle(?:Func)?\("(?:[A-Z]+ )?(\/[^/"{ ]+)/g)].map(m => m[1])),
  )
  const missingRoutes = [...routes].filter(p => !appPaths.has(p) && !vitePages.includes(p.slice(1)) && !covered(p))
  // index.html 只被 Go 跳回 ./（site_base.go htmlPages 的说明），不用转
  const builtOutputs = new Set([...vitePages, UI_ASSETS_DIR, 'index.html'])
  const missingFiles = readdirSync(join(ROOT, 'public'))
    .filter(name => !builtOutputs.has(name) && !name.startsWith('.'))
    .map(name => '/' + name)
    .filter(p => !covered(p))
  expect({ missingRoutes, missingFiles }).toEqual({ missingRoutes: [], missingFiles: [] })
})

it('转给 Go 的每一类地址 Go 都还在发', () => {
  const publicEntries = new Set(readdirSync(join(ROOT, 'public')).map(name => '/' + name))
  const stale = GO_PATHS.filter(p => !publicEntries.has(p) && !go.some(text => text.includes(`"${p}/`) || text.includes(` ${p}/`) || text.includes(`"${p}"`)))
  expect(stale).toEqual([])
})
