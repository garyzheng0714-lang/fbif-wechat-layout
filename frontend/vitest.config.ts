import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// 测试沿用构建的插件和别名（vite.config.ts），只补测试自己的设置。
// 本机默认限制并发 worker 数，避免多代理并行开发时拉满 CPU 和内存；可通过 VITEST_MAX_WORKERS 覆盖。
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['tests/setup.ts'],
      include: ['tests/**/*.test.{ts,tsx}'],
      css: false,
      maxWorkers: process.env.VITEST_MAX_WORKERS
        ? Number(process.env.VITEST_MAX_WORKERS)
        : process.env.CI
          ? undefined
          : 4,
    },
  }),
);
