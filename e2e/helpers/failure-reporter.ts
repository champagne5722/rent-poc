import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

// 失敗的測試一結束就印錯誤訊息（#1222）。
// 原因：list reporter 把所有錯誤留到整次執行結束才印；CI 的工作被逾時中止時看不到任何錯誤訊息。
// 這個 reporter 只多印失敗與逾時的測試，和 list 並用，不取代它。
const ANSI = /\u001b\[[0-9;]*m/g;
const MAX_CHARS = 6000;

export default class FailureReporter implements Reporter {
  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === 'passed' || result.status === 'skipped') return;
    const errors = result.errors.map((e) => (e.message ?? e.value ?? String(e)).replace(ANSI, '').slice(0, MAX_CHARS));
    const lines = [`[失敗] ${test.titlePath().filter(Boolean).join(' > ')}（${result.status}，${(result.duration / 1000).toFixed(1)} 秒）`, ...errors.map((m) => `  ${m.split('\n').join('\n  ')}`)];
    process.stdout.write(`${lines.join('\n')}\n`);
  }
}
