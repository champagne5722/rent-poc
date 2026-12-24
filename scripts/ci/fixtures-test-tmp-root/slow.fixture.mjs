// test-tmp-root.test.mjs 的整合案例用：先建一個暫存檔，睡一段時間，醒來檢查檔案還在（別條線的清理不能刪到它）。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('睡著期間暫存還在', async () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'fixture-slow-')), 'x');
  writeFileSync(file, 'x');
  await new Promise((r) => setTimeout(r, Number(process.env.FIXTURE_SLEEP_MS ?? 2000)));
  assert.ok(existsSync(file), '暫存檔被別條線刪掉了');
});
