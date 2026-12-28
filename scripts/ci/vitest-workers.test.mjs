import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkedWorkerOverride, LOCAL_MAX_WORKERS } from './vitest-workers.mjs';

// 守門：不在 CI 時不得把 vitest 的 worker 開到超過本機上限（PE-RENT-012）。

test('沒設定時用設定檔的值', () => {
  assert.equal(checkedWorkerOverride({}), null);
  assert.equal(checkedWorkerOverride({ VITEST_MAX_WORKERS: '' }), null);
});

test('不在 CI：上限以內可以，超過就丟錯並說明原因', () => {
  assert.equal(checkedWorkerOverride({ VITEST_MAX_WORKERS: '1' }), 1);
  assert.equal(checkedWorkerOverride({ VITEST_MAX_WORKERS: String(LOCAL_MAX_WORKERS) }), LOCAL_MAX_WORKERS);
  for (const n of [LOCAL_MAX_WORKERS + 1, 4, 16]) {
    assert.throws(() => checkedWorkerOverride({ VITEST_MAX_WORKERS: String(n) }), /超過本機上限/);
    assert.throws(() => checkedWorkerOverride({ VITEST_MAX_WORKERS: String(n), CI: 'false' }), /超過本機上限/);
  }
});

test('CI=true 時不限制（每一片有自己的機器）', () => {
  assert.equal(checkedWorkerOverride({ VITEST_MAX_WORKERS: '4', CI: 'true' }), 4);
});

test('不是正整數一律丟錯，CI 也一樣', () => {
  for (const raw of ['0', '-1', '2.5', 'abc', '2x']) {
    assert.throws(() => checkedWorkerOverride({ VITEST_MAX_WORKERS: raw }), /必須是正整數/);
    assert.throws(() => checkedWorkerOverride({ VITEST_MAX_WORKERS: raw, CI: 'true' }), /必須是正整數/);
  }
});

test('vitest.config.ts 用這個檢查，設定檔的 worker 數等於本機上限', () => {
  const config = fs.readFileSync(fileURLToPath(new URL('../../vitest.config.ts', import.meta.url)), 'utf8');
  assert.match(config, /checkedWorkerOverride\(process\.env\)/);
  assert.match(config, new RegExp(`maxWorkers: ${LOCAL_MAX_WORKERS}\\b`));
});

test('CI 的 workflow 沒有把 CI 關掉（CI 的測試工作把 worker 開到 4，靠 CI=true 放行）', () => {
  const workflow = fs.readFileSync(fileURLToPath(new URL('../../.github/workflows/ci-deploy.yml', import.meta.url)), 'utf8');
  // GitHub Actions 一律把 CI 設成 true；這裡只確認 workflow 沒有把它關掉
  assert.doesNotMatch(workflow, /^\s*CI:\s*['"]?false/m);
});
