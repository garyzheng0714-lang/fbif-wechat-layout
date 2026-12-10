/// <reference types="vite/client" />

// 构建时算好的内核模块图（vite.config.ts 的 kernelGraphPlugin），开机预取用。
declare module 'virtual:kernel-graph' {
  const graph: Record<'editor' | 'admin', { path: string; versioned: boolean }[]>
  export default graph
}
