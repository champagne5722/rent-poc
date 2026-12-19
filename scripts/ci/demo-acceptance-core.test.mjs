import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authHeadersFor, basicAuthHeader, failedItems, isPdf, parseOtpCode, redact, renderSummary, runCheck, sandboxSigningFlow, shouldSendAuth, signingContractIds } from './demo-acceptance-core.mjs';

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

test('shouldSendAuth：只有 scheme、host、port 都相同的請求才加 Authorization', () => {
  const origin = 'https://demo.example.run.app';
  assert.equal(shouldSendAuth('https://demo.example.run.app/login', origin, 'pw'), true);
  assert.equal(shouldSendAuth('https://demo.example.run.app/_next/static/a.js?x=1', origin, 'pw'), true);
  assert.equal(shouldSendAuth('http://demo.example.run.app/login', origin, 'pw'), false);
  assert.equal(shouldSendAuth('https://demo.example.run.app:8443/login', origin, 'pw'), false);
  assert.equal(shouldSendAuth('https://demo.example.run.app.evil.test/login', origin, 'pw'), false);
  assert.equal(shouldSendAuth('https://tiles.example.com/1/2/3.png', origin, 'pw'), false);
  assert.equal(shouldSendAuth('not a url', origin, 'pw'), false);
});

test('shouldSendAuth：沒有密碼時一律不加', () => {
  assert.equal(shouldSendAuth('https://demo.example.run.app/login', 'https://demo.example.run.app', ''), false);
  assert.equal(shouldSendAuth('http://127.0.0.1:3000/login', 'http://127.0.0.1:3000', undefined), false);
});

test('shouldSendAuth：預設埠與明寫的埠視為相同 origin', () => {
  assert.equal(shouldSendAuth('https://demo.example.run.app:443/login', 'https://demo.example.run.app', 'pw'), true);
});

test('basicAuthHeader：Basic 加 user:password 的 base64', () => {
  assert.equal(basicAuthHeader('verify', 'pw'), `Basic ${Buffer.from('verify:pw').toString('base64')}`);
});

test('authHeadersFor：同 origin 回 Authorization，其他回空物件', () => {
  const cfg = { origin: 'https://demo.example.run.app', user: 'verify', password: 'pw' };
  assert.deepEqual(authHeadersFor('https://demo.example.run.app/demo/otp', cfg), { Authorization: basicAuthHeader('verify', 'pw') });
  assert.deepEqual(authHeadersFor('https://other.test/', cfg), {});
  assert.deepEqual(authHeadersFor('https://demo.example.run.app/', { ...cfg, password: '' }), {});
});

// 點點簽沙盒的簽署連結與重寄（#1026）。傳進來的函式是假的服務端，不碰網路。
const SIGNING = { id: 'C1', status: 'awaiting_tenant' };
const sandboxLink = 'https://sandbox.dottedsign.com/task?code=abc';
const okSteps = (over = {}) => ({
  meta: async () => ({ status: 200, body: { data: { mock: false } } }),
  listContracts: async () => [{ id: 'D0', status: 'draft' }, SIGNING],
  getSignLink: async () => ({ status: 200, body: { data: { sign_link: sandboxLink, email: 'a@example.com' } } }),
  resend: async () => ({ status: 200, body: { data: { resent_to: 'a@example.com' } } }),
  ...over,
});

test('signingContractIds：只取簽署中的合約', () => {
  const ids = signingContractIds([
    { id: 'a', status: 'draft' },
    { id: 'b', status: 'awaiting_tenant' },
    { id: 'c', status: 'awaiting_practitioner' },
    { id: 'd', status: 'awaiting_landlord' },
    { id: 'e', status: 'completed' },
  ]);
  assert.deepEqual(ids, ['b', 'c', 'd']);
});

test('sandboxSigningFlow：取得簽署連結後重寄，兩步都成功才通過，回傳走過的合約', async () => {
  const calls = [];
  const out = await sandboxSigningFlow(okSteps({
    getSignLink: async (id) => { calls.push(['link', id]); return { status: 200, body: { data: { sign_link: sandboxLink } } }; },
    resend: async (id) => { calls.push(['resend', id]); return { status: 200, body: { data: { resent_to: 'a@example.com' } } }; },
  }));
  assert.deepEqual(calls, [['link', 'C1'], ['resend', 'C1']]);
  assert.equal(out.contractId, 'C1');
});

test('sandboxSigningFlow：示範站是 mock 模式時失敗，並說明要開點點簽', async () => {
  await assert.rejects(sandboxSigningFlow(okSteps({ meta: async () => ({ status: 200, body: { data: { mock: true } } }) })), /mock 模式.*DOTTEDSIGN_ENABLED/);
});

test('sandboxSigningFlow：沒有簽署中的合約時失敗', async () => {
  await assert.rejects(sandboxSigningFlow(okSteps({ listContracts: async () => [{ id: 'D0', status: 'draft' }] })), /沒有簽署中的合約/);
});

test('sandboxSigningFlow：簽署連結不是點點簽的網址時失敗', async () => {
  const getSignLink = async () => ({ status: 200, body: { data: { sign_link: 'https://evil.example/task' } } });
  await assert.rejects(sandboxSigningFlow(okSteps({ getSignLink })), /不是點點簽/);
});

test('sandboxSigningFlow：取得連結回非 200 時，換下一份合約，全部失敗才失敗並帶最後的原因', async () => {
  const seen = [];
  const out = await sandboxSigningFlow(okSteps({
    listContracts: async () => [{ id: 'X', status: 'awaiting_tenant' }, { id: 'Y', status: 'awaiting_tenant' }],
    getSignLink: async (id) => { seen.push(id); return id === 'X' ? { status: 502, body: { error: '點點簽 API 失敗' } } : { status: 200, body: { data: { sign_link: sandboxLink } } }; },
  }));
  assert.deepEqual(seen, ['X', 'Y']);
  assert.equal(out.contractId, 'Y');
  await assert.rejects(sandboxSigningFlow(okSteps({ getSignLink: async () => ({ status: 502, body: { error: '點點簽 API 失敗' } }) })), /502.*點點簽 API 失敗/);
});

test('sandboxSigningFlow：重寄回非 200 時失敗，並寫出狀態碼與原因（#1026 的舊錯誤是 403036）', async () => {
  const resend = async () => ({ status: 502, body: { error: '點點簽 API /v1/sign_tasks/resend 失敗（403）：task_not_accessible' } });
  await assert.rejects(sandboxSigningFlow(okSteps({ resend })), /重寄.*502.*task_not_accessible/);
});

test('sandboxSigningFlow：重寄的回應沒有 resent_to 時失敗', async () => {
  await assert.rejects(sandboxSigningFlow(okSteps({ resend: async () => ({ status: 200, body: { data: {} } }) })), /resent_to/);
});

test('sandboxSigningFlow：/api/meta 回非 200 或沒有 mock 欄位時，寫「取不到網站模式」，不誤判成 mock', async () => {
  await assert.rejects(sandboxSigningFlow(okSteps({ meta: async () => ({ status: 502, body: null }) })), /取不到網站模式.*502/);
  await assert.rejects(sandboxSigningFlow(okSteps({ meta: async () => ({ status: 200, body: { data: {} } }) })), /取不到網站模式/);
});

test('sandboxSigningFlow：重寄遇到 429 或 request_too_frequently 記為略過（點點簽頻率限制），不失敗', async () => {
  for (const sent of [
    { status: 429, body: { error: 'x' } },
    { status: 502, body: { error: '點點簽限制寄信頻率，寄信太頻繁，請稍後再按重寄' } },
    { status: 502, body: { error: '點點簽 API 失敗（429）：{"error_key":"request_too_frequently"}' } },
  ]) {
    const out = await sandboxSigningFlow(okSteps({ resend: async () => sent }));
    assert.equal(out.contractId, 'C1');
    assert.match(out.skip, /點點簽頻率限制/);
  }
});

test('runCheck：回傳 { skip } 時記為略過，算通過，摘要寫略過與原因', async () => {
  const results = [];
  await runCheck(results, '沙盒', async () => ({ skip: '點點簽頻率限制' }));
  await runCheck(results, '下一項', async () => {}, { requires: ['沙盒'] });
  assert.equal(results[0].ok, true);
  assert.equal(results[0].skipNote, '點點簽頻率限制');
  assert.equal(results[1].ok, true);
  assert.deepEqual(failedItems(results), []);
  const md = renderSummary(results, 'o');
  assert.match(md, /沙盒 \| 略過 \|.*點點簽頻率限制/);
  assert.match(md, /全部通過/);
});
