import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { kernelGraphPlugin } from './scripts/kernel-graph.mjs';
import { ADMIN_KERNEL, AUTH_KERNEL, EDITOR_KERNEL } from './src/lib/kernel-roots';

const here = import.meta.dirname;
// 开机要取的内核模块图，构建时算好交给页面（src/lib/kernel.ts preloadKernel）。
const kernelGraph = kernelGraphPlugin({ jsDir: resolve(here, '../public/js'), versionFile: resolve(here, '../public/version.json'), editor: EDITOR_KERNEL, admin: ADMIN_KERNEL, auth: AUTH_KERNEL });

export default defineConfig({
  plugins: [react(), kernelGraph],
  resolve: {
    alias: {
      '@': resolve(here, 'src'),
      'lark-design': resolve(here, 'src/lark-design/index.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    css: false,
  },
});
