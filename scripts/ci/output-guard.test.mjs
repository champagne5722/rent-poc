// 步驟輸出的印出前檢查（#1414）。repo 與 Actions 的紀錄是公開的。
// 規則表（判斷寧可多隱藏）：
//   可以印：筆數、類別、「沒有要補的項目」、例外類別與錯誤碼（例如「補示範資料失敗：Error（錯誤碼 ECONNREFUSED）」）。
//   要隱藏：帶帳密的連線字串（任何 scheme://…@）、資料庫類連線字串（postgres、mysql、mongodb、redis 等）、
//          password= 形式的密碼、email、這個步驟拿到的金鑰值（從環境變數比對，含網址編碼後的值）。
//   隱藏時：不印原文，印固定訊息；步驟失敗。檢查程式自己出錯時也不印原文。
// 測試用的值一看就知道是假的。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HIDDEN_MESSAGE, guardOutput } from './output-guard.mjs';

const ENV = { FAKE_SECRET: 'fake-secret-value-0001', FAKE_PROJECT: 'fake-project-id-0002', EMPTY: '', SHORT: 'ab' };
const NAMES = ['FAKE_SECRET', 'FAKE_PROJECT', 'EMPTY', 'SHORT', 'NOT_SET'];

const SAFE = [
  '補示範資料：新增 12 筆，略過 3 筆，失敗 0 筆',
  '沒有要補的項目',
  '補示範資料失敗：Error（錯誤碼 ECONNREFUSED）',
  '種子的登入收不回（錯誤碼 28P01）',
  '',
];
for (const text of SAFE) {
  test(`可以印：${JSON.stringify(text)}`, () => {
    assert.deepEqual(guardOutput(text, ENV, NAMES), { ok: true, text });
  });
}

const HIDE = {
  '帶密碼的連線字串': 'connect postgres://fake_user:fake-pw@127.0.0.1:5432/fakedb failed',
  '只有帳號的連線字串': 'https://fake_user@example.invalid/path',
  '沒有密碼的資料庫連線字串': 'url=postgres://127.0.0.1:5432/fakedb',
  'postgresql scheme': 'postgresql://127.0.0.1/x',
  'redis scheme': 'REDIS://localhost:6379',
  'password= 形式': 'host=127.0.0.1 password=fake-pw dbname=x',
  'email': '寄給 fake.person@example.invalid 失敗',
  '金鑰值': 'client secret is fake-secret-value-0001 ok',
  '專案 ID 值': 'bucket fake-project-id-0002-files-signed',
  '網址編碼後的金鑰值': `x ${encodeURIComponent('fake secret/value 0003')} y`,
};
for (const [name, text] of Object.entries(HIDE)) {
  test(`要隱藏：${name}`, () => {
    const env = { ...ENV, FAKE_ENCODED: 'fake secret/value 0003' };
    const r = guardOutput(text, env, [...NAMES, 'FAKE_ENCODED']);
    assert.equal(r.ok, false);
    assert.equal(r.text, HIDDEN_MESSAGE);
    assert.equal(HIDDEN_MESSAGE, '輸出含連線資訊，已隱藏');
  });
}

test('太短的值（少於 4 個字元）與空值不拿來比對，避免所有輸出都被隱藏', () => {
  assert.equal(guardOutput('ab 與 ab 出現在輸出', ENV, NAMES).ok, true);
});

test('輸入不是字串或環境不是物件時視為隱藏，不丟出例外', () => {
  assert.equal(guardOutput(undefined, ENV, NAMES).ok, false);
  assert.equal(guardOutput('x', null, NAMES).ok, false);
  assert.equal(guardOutput('x', ENV, 'FAKE_SECRET').ok, false);
});
