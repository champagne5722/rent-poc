// test-tmp-root.test.mjs 的整合案例用：在 os.tmpdir() 底下建資料夾，不清理。共用根目錄必須替它收掉。
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('把暫存建在 os.tmpdir() 底下', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'fixture-clean-'));
  writeFileSync(path.join(dir, 'x'), 'x');
  assert.ok(dir.startsWith(process.env.TMPDIR), `${dir} 不在 ${process.env.TMPDIR} 底下`);
});
