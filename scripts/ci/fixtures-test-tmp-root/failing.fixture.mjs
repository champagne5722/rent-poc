// test-tmp-root.test.mjs 的整合案例用：建了暫存之後測試失敗。根目錄仍然要刪掉。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('建暫存後失敗', () => {
  mkdtempSync(path.join(os.tmpdir(), 'fixture-failing-'));
  assert.fail('故意失敗');
});
