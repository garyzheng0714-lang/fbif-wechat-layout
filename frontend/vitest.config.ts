import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// 测试沿用构建的插件和别名（vite.config.ts），只补测试自己的设置。
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['tests/setup.ts'],
      include: ['tests/**/*.test.{ts,tsx}'],
      css: false,
    },
  }),
);
