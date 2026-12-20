// 補示範資料入口的輸出規則（#1091）：repo 與 Actions 的紀錄是公開的，失敗時只印例外類別與錯誤碼，不印例外訊息。
// 這裡只做讀檔的靜態檢查（skill-flow-tests 不安裝套件）。spawn 入口的連線失敗測試在 src/lib/demo-seed/backfill/demo-backfill-output.test.ts。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const SCRIPT = new URL('../demo-backfill.mjs', import.meta.url);

test('入口程式不印例外訊息（error.message），只有訊息固定的 BackfillError 例外', async () => {
  const text = await readFile(SCRIPT, 'utf8');
  const uses = text.split('\n').filter((l) => /\.message/.test(l) && !/^\s*\/\//.test(l));
  assert.equal(uses.length, 1, uses.join('\n'));
  assert.match(uses[0], /error\.message/);
  assert.match(text, /error instanceof BackfillError/);
});
