// 端到端测试起的 Go 在哪、数据落在哪：playwright.config.mjs 的 webServer 和用例助手都从这里取。
// 数据目录每次运行从空起（规则、发布任务、用户库都会被用例写脏），不落进开发机的 api/data。
export const E2E_PORT = Number(process.env.E2E_PORT || 19090);
export const BASE = `http://127.0.0.1:${E2E_PORT}`;
export const E2E_DATA_DIR = 'test-results/e2e-data';
