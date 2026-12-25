import { defineConfig } from '@playwright/test';

import { BASE as baseURL, E2E_DATA_DIR as e2eDataDir, E2E_PORT as e2ePort } from './tests/e2e-env.mjs';

// 视觉回归（架构体检 S5，2026-07-10）：
// - webServer 自动起当前工作树的 Go API；默认不复用已有端口，避免静默测到别的 worktree。
// - toHaveScreenshot 像素基线对比。基线【不入库】（24 张页面截图共 ~23M，入库会让
//   git 历史随每次改版重建失控膨胀）——它是开发机上的跨会话本地防线，且像素绑定
//   macOS 字体渲染，不进 CI 部署门禁。
// - 动画一律禁用，降低像素抖动；单测内对日期等易变区用 mask；两个抓取场景已用
//   route 桩确定性化（不打真实外网）。
// - CI 用 E2E_SKIP_VISUAL=1 跑完整交互与溢出检查；像素基线仍绑定本机渲染。
// 首次/改版后建基线：npm run test:e2e:baseline；日常对比：npm run test:e2e。
// 默认 updateSnapshots=none，干净 checkout 缺基线会失败，不会拿候选自己当基线。
const apiCommand = process.env.E2E_API_BIN
  ? `"${process.env.E2E_API_BIN}" -port ${e2ePort}`
  : `go run . -port ${e2ePort}`;

export default defineConfig({
  testDir: './tests',
  testMatch: '**/e2e-*.spec.mjs',
  timeout: 120000,
  workers: process.env.CI ? 2 : undefined,
  retries: process.env.CI ? 1 : 0,
  globalSetup: './tests/e2e-global-setup.mjs',
  outputDir: 'test-results/e2e',
  updateSnapshots: process.env.E2E_UPDATE_BASELINE === '1' ? 'all' : 'none',
  snapshotPathTemplate: '{testDir}/e2e-baselines/{arg}{ext}',
  webServer: {
    // 编辑器要求先登录：生产里入口写 X-FBIF-User；这里直接起 Go，用例给请求带上这个头（tests/e2e-login.mjs）。
    // 每次运行都从空库起：规则、绑定与用户库都会被用例写脏，留到下一次运行会让
    // 「复制出的规则不得重名」这类断言依赖上一轮的残留数据，红绿不可复现。
    command: `rm -rf ${e2eDataDir} && mkdir -p ${e2eDataDir} && cd api && AUTH_SESSION_SECRET=local-e2e-session-secret-for-tests RULES_STORE_PATH=../${e2eDataDir}/rules.json ${apiCommand}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: false,
    timeout: 90000,
  },
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.02,
      animations: 'disabled',
    },
  },
  use: {
    baseURL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    video: process.env.CI ? 'retain-on-failure' : 'off',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  reporter: [['list'], ['json', { outputFile: 'tests/e2e-screenshots/regression-results.json' }], ['./tests/e2e-regression-reporter.mjs']],
});
