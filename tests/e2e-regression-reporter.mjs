// 单一汇总 Reporter：在 Playwright 主进程收集各并行 worker 通过 attachment 上报的回归结果，
// 结束后原子写出一次 regression-report.json，避免并行 worker 互相覆盖报告。
import fs from 'fs';
import path from 'path';

export const REGRESSION_ATTACHMENT_NAME = 'fbif-regression-result';

export function sortRegressionResults(results) {
  return [...results].sort((a, b) => {
    const s = String(a?.scenario || '').localeCompare(String(b?.scenario || ''));
    if (s !== 0) return s;
    return String(a?.breakpoint || '').localeCompare(String(b?.breakpoint || ''));
  });
}

export default class RegressionReportReporter {
  constructor(options = {}) {
    this.reportPath = path.resolve(options.outputFile || 'tests/e2e-screenshots/regression-report.json');
    this.byTestId = new Map();
  }

  onTestEnd(test, testResult) {
    const items = [];
    for (const attachment of testResult?.attachments || []) {
      if (attachment?.name !== REGRESSION_ATTACHMENT_NAME) continue;
      let raw = '';
      if (attachment.body) raw = Buffer.isBuffer(attachment.body) ? attachment.body.toString('utf8') : String(attachment.body);
      else if (attachment.path && fs.existsSync(attachment.path)) raw = fs.readFileSync(attachment.path, 'utf8');
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) items.push(...parsed);
      else items.push(parsed);
    }
    if (items.length > 0) {
      // 按 test.id 覆盖，重试通过时只保留最终一次尝试的结果。
      this.byTestId.set(test.id, items);
    }
  }

  onEnd() {
    if (this.byTestId.size === 0) return;
    const merged = sortRegressionResults([...this.byTestId.values()].flat());
    fs.mkdirSync(path.dirname(this.reportPath), { recursive: true });
    const tmpPath = `${this.reportPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.reportPath);
    console.log(`\n=== 测试报告已保存: ${this.reportPath} (${merged.length} 项) ===`);
  }
}
