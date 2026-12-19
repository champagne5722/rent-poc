import assert from 'node:assert/strict';
import { test } from 'node:test';
import { failedItems, isPdf, parseOtpCode, redact, renderSummary, runCheck } from './demo-acceptance-core.mjs';

const row = (to, code) => `<tr><td>10:00</td><td>${to}</td><td>login</td><td>${code}</td></tr>`;

test('parseOtpCode：取寄給這個 email 的驗證碼，新的在前', () => {
  const html = `<table>${row('b@example.com', '111111')}${row('a@example.com', '222222')}${row('a@example.com', '333333')}</table>`;
  assert.equal(parseOtpCode(html, 'a@example.com'), '222222');
  assert.equal(parseOtpCode(html, 'b@example.com'), '111111');
});

test('parseOtpCode：沒有這個 email 的列、或碼不是 6 位數，回 null', () => {
  assert.equal(parseOtpCode(`<table>${row('b@example.com', '111111')}</table>`, 'a@example.com'), null);
  assert.equal(parseOtpCode(`<table>${row('a@example.com', '12345')}</table>`, 'a@example.com'), null);
  assert.equal(parseOtpCode('', 'a@example.com'), null);
});

test('isPdf：開頭是 %PDF- 才算', () => {
  assert.equal(isPdf(Buffer.from('%PDF-1.7\n...')), true);
  assert.equal(isPdf(Buffer.from('<html>')), false);
  assert.equal(isPdf(Buffer.alloc(0)), false);
});

test('redact：把密碼與它的 base64 從文字中遮掉，空字串不處理', () => {
  const secret = 'S3cretValue';
  const b64 = Buffer.from(`verify:${secret}`).toString('base64');
  const text = `失敗：${secret}，header Basic ${b64}`;
  const out = redact(text, [secret, `verify:${secret}`, '']);
  assert.ok(!out.includes(secret));
  assert.ok(!out.includes(b64));
  assert.match(out, /\*\*\*/);
});

test('runCheck：成功與失敗都記錄，失敗不往外丟，失敗原因取第一行並遮密碼', async () => {
  const results = [];
  await runCheck(results, '成功項', async () => {});
  await runCheck(results, '失敗項', async () => {
    throw new Error('找不到按鈕 pw123\n第二行細節');
  }, { secrets: ['pw123'] });
  assert.equal(results.length, 2);
  assert.deepEqual([results[0].name, results[0].ok], ['成功項', true]);
  assert.deepEqual([results[1].name, results[1].ok], ['失敗項', false]);
  assert.equal(results[1].detail, '找不到按鈕 ***');
});

test('runCheck：前置項目失敗時，相依的項目標為略過並算失敗', async () => {
  const results = [];
  await runCheck(results, '登入', async () => {
    throw new Error('x');
  });
  await runCheck(results, '案件列表', async () => {}, { requires: ['登入'] });
  assert.equal(results[1].ok, false);
  assert.equal(results[1].skipped, true);
  assert.match(results[1].detail, /登入/);
});

test('failedItems 與 renderSummary：列出失敗項目，全部通過時寫通過', () => {
  const results = [
    { name: 'a.admin 登入', ok: true, detail: '', ms: 1200 },
    { name: '前台地圖', ok: false, detail: '地圖載入逾時', ms: 30000 },
  ];
  assert.deepEqual(failedItems(results), ['前台地圖']);
  const md = renderSummary(results, 'https://example.run.app');
  assert.match(md, /失敗 1/);
  assert.match(md, /前台地圖.*地圖載入逾時/);
  assert.match(md, /不回滾/);
  const ok = renderSummary([results[0]], 'https://example.run.app');
  assert.match(ok, /全部通過/);
  assert.ok(!/失敗項目/.test(ok));
});

test('renderSummary：細節裡的直線符號不破壞表格', () => {
  const md = renderSummary([{ name: 'x', ok: false, detail: 'a | b', ms: 1 }], 'o');
  assert.ok(md.includes('a \\| b'));
});
