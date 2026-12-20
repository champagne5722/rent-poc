// 補示範資料入口的輸出規則（#1091）：repo 與 Actions 的紀錄是公開的，失敗時只印例外類別與錯誤碼，不印例外訊息。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const SCRIPT = new URL('../demo-backfill.mjs', import.meta.url);

test('連線失敗：只印例外類別與錯誤碼，不印連線字串、主機或密碼', () => {
  const result = spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT.pathname], {
    env: { ...process.env, DATABASE_URL: 'postgres://demo_user:s3cret-pw@127.0.0.1:1/rentpoc', PG_POOL_MAX: '1' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  const text = `${result.stdout}${result.stderr}`;
  assert.equal(result.status, 1);
  assert.match(text, /補示範資料失敗：\w+（錯誤碼 ECONNREFUSED）/);
  assert.doesNotMatch(text, /s3cret-pw|127\.0\.0\.1|demo_user|rentpoc/);
});

test('入口程式不印例外訊息（error.message），只有訊息固定的 BackfillError 例外', async () => {
  const text = await readFile(SCRIPT, 'utf8');
  const uses = text.split('\n').filter((l) => /\.message/.test(l) && !/^\s*\/\//.test(l));
  assert.equal(uses.length, 1, uses.join('\n'));
  assert.match(uses[0], /error\.message/);
  assert.match(text, /error instanceof BackfillError/);
});
