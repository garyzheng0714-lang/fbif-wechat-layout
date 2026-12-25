import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import RegressionReportReporter, { REGRESSION_ATTACHMENT_NAME } from './e2e-regression-reporter.mjs';
import { ensureRuleAdminInitialized, RULE_ADMIN } from './e2e-login.mjs';

test('RegressionReportReporter merges parallel worker attachments once in deterministic order and keeps final retry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-reg-rep-'));
  const reportPath = path.join(dir, 'regression-report.json');
  try {
    const reporter = new RegressionReportReporter({ outputFile: reportPath });
    reporter.onTestEnd(
      { id: 't2' },
      {
        attachments: [
          {
            name: REGRESSION_ATTACHMENT_NAME,
            body: Buffer.from(JSON.stringify([{ scenario: '2-docx-upload', breakpoint: 'tablet-768', issues: ['transient'] }])),
          },
        ],
      },
    );
    // 重试后以最终一次结果覆盖同 test.id
    reporter.onTestEnd(
      { id: 't2' },
      {
        attachments: [
          {
            name: REGRESSION_ATTACHMENT_NAME,
            body: Buffer.from(JSON.stringify([{ scenario: '2-docx-upload', breakpoint: 'tablet-768', issues: [] }])),
          },
        ],
      },
    );
    reporter.onTestEnd(
      { id: 't1' },
      {
        attachments: [
          {
            name: REGRESSION_ATTACHMENT_NAME,
            body: Buffer.from(JSON.stringify([{ scenario: '1-empty-state', breakpoint: 'desktop-1440', issues: [] }])),
          },
        ],
      },
    );
    reporter.onEnd();

    const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    assert.deepEqual(parsed, [
      { scenario: '1-empty-state', breakpoint: 'desktop-1440', issues: [] },
      { scenario: '2-docx-upload', breakpoint: 'tablet-768', issues: [] },
    ]);

    // 没有 regression attachment 的其他 spec 不得清空已有报告
    const otherReporter = new RegressionReportReporter({ outputFile: reportPath });
    otherReporter.onTestEnd({ id: 'other' }, { attachments: [] });
    otherReporter.onEnd();
    assert.equal(JSON.parse(fs.readFileSync(reportPath, 'utf8')).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureRuleAdminInitialized promotes admin atomically even under concurrent callers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-admin-init-'));
  const authPath = path.join(dir, 'auth-users.json');
  const server = http.createServer((req, res) => {
    if (req.url === '/api/auth/me') {
      if (!fs.existsSync(authPath)) {
        fs.writeFileSync(
          authPath,
          JSON.stringify({ users: [{ id: `account:${RULE_ADMIN.username}`, role: 'user' }] }, null, 2),
        );
      }
      const doc = JSON.parse(fs.readFileSync(authPath, 'utf8'));
      const user = doc.users.find(u => u.id === `account:${RULE_ADMIN.username}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ user: { id: user.id, capabilities: { rule_admin: user.role === 'admin' } } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await Promise.all([
      ensureRuleAdminInitialized({ baseURL: `http://127.0.0.1:${port}`, authUsersPath: authPath }),
      ensureRuleAdminInitialized({ baseURL: `http://127.0.0.1:${port}`, authUsersPath: authPath }),
      ensureRuleAdminInitialized({ baseURL: `http://127.0.0.1:${port}`, authUsersPath: authPath }),
    ]);
    const finalDoc = JSON.parse(fs.readFileSync(authPath, 'utf8'));
    assert.equal(finalDoc.users[0].role, 'admin');
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
