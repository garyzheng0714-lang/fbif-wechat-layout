import { lazy, Suspense } from 'react'

// 在页面上标毛病的工具（Agentation）：本机开发版一直带着，线上网址后面加 ?review 才加载；
// 标注交给本机的标注服务，检查的人和改的人都从那里读。
const enabled = import.meta.env.DEV || (typeof location !== 'undefined' && new URLSearchParams(location.search).has('review'))
const Agentation = enabled ? lazy(() => import('agentation').then(m => ({ default: m.Agentation }))) : null

export function ReviewTool() {
  return Agentation ? (
    <Suspense fallback={null}>
      <Agentation endpoint="http://localhost:4747" />
    </Suspense>
  ) : null
}
