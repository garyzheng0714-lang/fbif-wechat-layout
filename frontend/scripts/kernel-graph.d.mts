import type { Plugin } from 'vite'

export interface KernelModule {
  path: string
  versioned: boolean
}
export declare function kernelGraph(jsDir: string, roots: readonly string[]): Promise<KernelModule[]>
export declare function findDuplicateKernelModules(graph: readonly KernelModule[]): string[]
export declare function deployedBuild(versionFile: string): string
export declare function kernelGraphPlugin(roots: { jsDir: string; versionFile: string; editor: readonly string[]; admin: readonly string[]; auth: string }): Plugin
