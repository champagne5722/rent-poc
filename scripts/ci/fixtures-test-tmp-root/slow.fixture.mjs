// test-tmp-root.test.mjs 的整合案例用：先建一個暫存檔，通知測試「我建好了」，然後等「放行檔」出現才醒來，檢查暫存檔還在
// （別條線的清理不能刪到它）。不靠固定秒數決定先後：放行檔由測試在要放行的那一刻才建；沒人建時最多等 60 秒就失敗。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

test('等放行檔出現期間暫存還在', async () => {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'fixture-slow-')), 'x');
  writeFileSync(file, 'x');
  writeFileSync(process.env.FIXTURE_READY_FILE, 'ready');
  const end = Date.now() + 60_000;
  while (!existsSync(process.env.FIXTURE_RELEASE_FILE)) {
    assert.ok(Date.now() < end, '等了 60 秒仍沒有放行檔');
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(existsSync(file), '暫存檔被別條線刪掉了');
});
