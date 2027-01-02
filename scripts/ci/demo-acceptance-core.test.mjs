import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { acceptanceOutcome, authHeadersFor, basicAuthHeader, contractToEffectFlow, unverifiedItems, EXHAUSTED, REFILL_FLOOR, REFILL_TARGET, lowKinds, refillLines, signableContracts, NO_ACCOUNT, failedItems, isPdf, parseOtpCode, parseSignLink, quickSign, redact, renderSummary, runCheck, sandboxSigningFlow, shouldSendAuth, signaturePngBase64, signingContractIds } from './demo-acceptance-core.mjs';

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

test('runCheck：瀏覽器操作逾時時，失敗原因帶出等的是哪個元件（#1355）', async () => {
  const results = [];
  await runCheck(results, '逾時項', async () => {
    throw new Error("locator.click: Timeout 15000ms exceeded.\nCall log:\n\u001b[2m  - waiting for getByRole('button', { name: '開始處理', exact: true })\u001b[22m\n  - locator resolved to <button>pw123</button>\n  - waiting for element to be visible");
  }, { secrets: ['pw123'] });
  assert.equal(results[0].detail, "locator.click: Timeout 15000ms exceeded.（等的是 getByRole('button', { name: '開始處理', exact: true })）");
  // 沒有「waiting for」那一行時照舊只取第一行；等的元件裡有密碼或連結時照樣遮掉
  await runCheck(results, '導頁逾時', async () => {
    throw new Error('page.goto: Timeout 30000ms exceeded.\nCall log:\n  - navigating to "https://demo.example/x", waiting until "load"');
  });
  assert.equal(results[1].detail, 'page.goto: Timeout 30000ms exceeded.');
  await runCheck(results, '含密碼', async () => {
    throw new Error("locator.fill: Timeout 1ms exceeded.\nCall log:\n  - waiting for getByText('pw123 https://sign.example/a?code=abc')");
  }, { secrets: ['pw123'] });
  assert.equal(results[2].detail, "locator.fill: Timeout 1ms exceeded.（等的是 getByText('*** ***）");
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

test('sandboxSigningFlow：重寄回 mail_failed（點點簽沙盒寄不出信）記為略過並寫明原因，其他錯誤仍失敗（#1104）', async () => {
  for (const sent of [
    { status: 502, body: { error: '重寄簽署通知失敗：點點簽寄信失敗，請稍後再試，或改用「取得簽署連結」把連結交給簽署人' } },
    { status: 502, body: { error: '點點簽 API /v1/sign_tasks/email_request 失敗（400）：{"error_key":"mail_failed"}' } },
  ]) {
    const out = await sandboxSigningFlow(okSteps({ resend: async () => sent }));
    assert.equal(out.contractId, 'C1');
    assert.equal(out.link, sandboxLink);
    assert.match(out.skip, /點點簽沙盒寄不出信（示範簽署人用保留網域），正式環境照重寄驗證清單驗/);
  }
  for (const sent of [
    { status: 502, body: { error: '點點簽 API /v1/sign_tasks/email_request 失敗（403）：{"error_key":"task_not_accessible"}' } },
    { status: 502, body: { error: '點點簽找不到這位簽署人的待簽關卡（stage_not_found）' } },
    { status: 403, body: { error: '沒有權限' } },
  ]) {
    await assert.rejects(sandboxSigningFlow(okSteps({ resend: async () => sent })), /重寄簽署通知回應/);
  }
});

test('sandboxSigningFlow：重寄略過或失敗時，已取得的簽署連結仍交給呼叫端保留（#1104）', async () => {
  for (const sent of [
    { status: 502, body: { error: '點點簽寄信失敗' } },
    { status: 502, body: { error: '點點簽 API 失敗（403）：task_not_accessible' } },
    { status: 200, body: { data: {} } },
  ]) {
    const kept = [];
    await sandboxSigningFlow(okSteps({ onLink: (url) => kept.push(url), resend: async () => sent })).catch(() => undefined);
    assert.deepEqual(kept, [sandboxLink]);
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


// ---- #1059：在點點簽沙盒簽完一份合約到生效 ----

const jwt = (claims) => `${Buffer.from('{"alg":"HS512"}').toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.c2ln`;
const linkOf = (claims = { task_id: 777, stage_id: 5 }, host = 'sandbox.dottedsign.com') => `https://${host}/task?code=${jwt(claims)}`;

test('parseSignLink：取出 code 與任務編號，API 位址是沙盒的', () => {
  const parsed = parseSignLink(linkOf());
  assert.equal(parsed.taskId, 777);
  assert.equal(parsed.apiBase, 'https://api.sandbox.dottedsign.com');
  assert.match(parsed.code, /^eyJ/);
});

test('parseSignLink：不是沙盒網址、沒有 code、沒有任務編號時失敗，錯誤訊息不含 code 與網址', () => {
  const bad = linkOf({ task_id: 1 }, 'www.dottedsign.com');
  assert.throws(() => parseSignLink(bad), (e) => /不是點點簽沙盒/.test(e.message) && !e.message.includes('eyJ') && !e.message.includes('www.dottedsign.com'));
  assert.throws(() => parseSignLink('https://sandbox.dottedsign.com/task'), /沒有 code/);
  assert.throws(() => parseSignLink(linkOf({ stage_id: 5 })), (e) => /任務編號/.test(e.message) && !e.message.includes('eyJ'));
  assert.throws(() => parseSignLink('not a url'), /不是網址/);
});

test('signaturePngBase64：產生合法的 PNG（簽名檔頭、IHDR、IEND 與每個區塊的 CRC）', async () => {
  const { crc32 } = await import('node:zlib');
  const png = Buffer.from(signaturePngBase64(), 'base64');
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  let offset = 8;
  const types = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('latin1');
    const data = png.subarray(offset + 8, offset + 8 + length);
    assert.equal(png.readUInt32BE(offset + 8 + length), crc32(Buffer.concat([Buffer.from(type), data])), `${type} 的 CRC`);
    types.push(type);
    offset += 12 + length;
  }
  assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND']);
});

/** 假的點點簽沙盒：記下每次呼叫，回傳文件載明的形狀。 */
function fakeSandbox(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const call = { method: init.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : undefined, host: u.host };
    calls.push(call);
    const reply = (status, body) => ({ status, ok: status < 400, json: async () => body });
    const custom = overrides[`${call.method} ${call.path}`];
    if (custom) return custom(call, reply);
    if (call.path === '/v1/sign_tasks/consent') return reply(200, { data: { verify_token: 'VT' } });
    if (call.path === '/v1/sign_tasks/read') {
      return reply(200, { data: { status: 'waiting', current_stage_infos: [{ stage_id: 2, email: 'b@example.com' }], details: [
        { name: 'owner', sequence: 0, status: 'sent' },
        { stage_id: 1, sequence: 1, status: 'done', stage_type: 'sign', email: 'a@example.com', field_settings: [{ field_object_id: 'old', field_type: 'signature' }] },
        { stage_id: 2, sequence: 2, status: 'processing', stage_type: 'sign', email: 'b@example.com', field_settings: [{ field_object_id: 'f1', field_type: 'signature' }, { field_object_id: 'f2', field_type: 'signature' }] },
      ] } });
    }
    if (call.path === '/v1/members/signatures') return reply(200, { data: { signature_id: 4242 } });
    if (call.path === '/v1/sign_tasks/sign') return reply(200, { data: { task_id: 777 } });
    return reply(404, { error_key: 'nope' });
  };
  return { fetchImpl, calls };
}

test('quickSign：照文件的順序走 consent、read、建簽名、sign，每個請求帶 Code 標頭，只簽輪到的簽署人的欄位', async () => {
  const { fetchImpl, calls } = fakeSandbox();
  const link = linkOf();
  await quickSign(link, { fetchImpl });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /v1/sign_tasks/consent', 'GET /v1/sign_tasks/read', 'POST /v1/members/signatures', 'POST /v1/sign_tasks/sign']);
  assert.ok(calls.every((c) => c.host === 'api.sandbox.dottedsign.com'));
  const code = parseSignLink(link).code;
  assert.ok(calls.every((c) => c.headers.Code === code));
  assert.equal(calls[1].query.task_id, '777');
  assert.equal(calls[1].query.verify_token, 'VT');
  assert.equal(calls[2].body.verify_info.verify_token, 'VT');
  assert.ok(calls[2].body.raw.length > 50);
  const sign = calls[3].body;
  assert.equal(sign.task_id, 777);
  assert.equal(sign.verify_info.verify_token, 'VT');
  assert.deepEqual(sign.sign_infos.map((i) => i.field_object_id), ['f1', 'f2']);
  assert.ok(sign.sign_infos.every((i) => i.field_type === 'signature' && i.field_value === 4242 && i.field_value_type === 'signature'));
});

test('quickSign：沒有輪到的簽署欄位時失敗；點點簽回錯誤時只寫步驟、狀態與 error_key，不含 code 與網址', async () => {
  const noStage = fakeSandbox({ 'GET /v1/sign_tasks/read': (_c, reply) => reply(200, { data: { details: [{ name: 'o', sequence: 0 }], current_stage_infos: [] } }) });
  await assert.rejects(quickSign(linkOf(), { fetchImpl: noStage.fetchImpl }), /沒有輪到簽署的欄位/);
  const refused = fakeSandbox({ 'POST /v1/sign_tasks/sign': (_c, reply) => reply(400, { error_key: 'field_content_invalid', error_message: 'https://sandbox.dottedsign.com/task?code=eyJsecret' }) });
  await assert.rejects(quickSign(linkOf(), { fetchImpl: refused.fetchImpl }), (e) => /簽署.*400.*field_content_invalid/.test(e.message) && !e.message.includes('eyJ') && !e.message.includes('http'));
  const member = fakeSandbox({ 'POST /v1/sign_tasks/consent': (_c, reply) => reply(401, { error_key: 'login_required' }) });
  await assert.rejects(quickSign(linkOf(), { fetchImpl: member.fetchImpl }), /同意.*401.*login_required/);
});

/** 假的示範站與時鐘：sleep 只推進時間。signers 依序輪流，webhook 延遲用 lag 次輪詢模擬。 */
function fakeSite({ drafts = [{ id: 'C1', status: 'draft', review_delivered_on: '2026-12-01' }], mock = false, lag = 1, signerCount = 2, overrides = {} } = {}) {
  const state = { status: 'draft', signed: 0, polls: 0, now: 0, sent: [], quick: [], sleeps: 0, pending: 0 };
  const signers = Array.from({ length: signerCount }, (_, i) => ({ role: i === 0 ? 'party_b' : 'party_a', email: `s${i}@example.com` }));
  const steps = {
    now: () => state.now,
    sleep: async (ms) => { state.now += ms; state.sleeps += 1; if (state.pending > 0 && --state.pending === 0) state.signed += 1; },
    meta: async () => ({ status: 200, body: { data: { mock } } }),
    // #1445：送簽前查額度。預設是往回 24 小時用了 3 份，低於門檻
    quota: async () => ({ status: 200, body: { data: { applicable: true, used: 3, limit: 20, automation_threshold: 12, next_release_at: null, release_times: [] } } }),
    listContracts: async () => drafts,
    send: async (id) => { state.sent.push(id); state.status = 'awaiting'; return { status: 200, body: { data: { id } } }; },
    getSignLink: async () => {
      if (state.signed >= signerCount) return { status: 400, body: { error: 'task_not_waiting' } };
      const s = signers[state.signed];
      return { status: 200, body: { data: { role: s.role, email: s.email, sign_link: linkOf({ task_id: 777 }) } } };
    },
    quickSign: async (link) => { state.quick.push(link); state.pending = lag; },
    getContract: async () => ({ status: 200, body: { data: { id: 'C1', status: state.signed >= signerCount ? 'completed' : state.status } } }),
    caseOfContract: async () => ({ id: 'K1', state: state.signed >= signerCount ? 'active' : 'signing' }),
    ...overrides,
  };
  return { steps, state };
}

test('contractToEffectFlow：送簽、每位簽署人以連結簽完、等網站收到完成通知，合約已完成而且案件生效中', async () => {
  const { steps, state } = fakeSite();
  const out = await contractToEffectFlow(steps);
  assert.deepEqual(state.sent, ['C1']);
  assert.equal(state.quick.length, 2);
  assert.equal(out.contractId, 'C1');
  // 後面的生命週期驗收（#1045）用這件案件走入住點交到結案
  assert.equal(out.caseId, 'K1');
  assert.equal(out.skip, undefined);
});

test('contractToEffectFlow：同一位簽署人簽完、網站還沒收到通知時不重簽，等下一位出現', async () => {
  const { steps, state } = fakeSite({ lag: 3 });
  await contractToEffectFlow(steps);
  assert.equal(state.quick.length, 2);
});

test('contractToEffectFlow：待送簽的合約用完時判失敗並寫出補法；只取已記錄交付日的草稿', async () => {
  const none = fakeSite({ drafts: [] });
  await assert.rejects(contractToEffectFlow(none.steps), (e) => e.message === EXHAUSTED && /demo-backfill/.test(e.message) && /ACCEPTANCE_CONTRACT_COUNT/.test(e.message));
  assert.deepEqual(none.state.sent, []);
  const undelivered = fakeSite({ drafts: [{ id: 'D', status: 'draft', review_delivered_on: null }, { id: 'S', status: 'completed', review_delivered_on: '2026-12-01' }] });
  await assert.rejects(contractToEffectFlow(undelivered.steps), /驗收合約已用完/);
});

test('contractToEffectFlow：示範站是 mock 模式、送簽被拒、簽署連結不是沙盒網址時失敗，且不外洩連結', async () => {
  await assert.rejects(contractToEffectFlow(fakeSite({ mock: true }).steps), /mock 模式/);
  const refused = fakeSite({ overrides: { send: async () => ({ status: 409, body: { error: '審閱期還沒滿', code: 'review_period_open' } }) } });
  await assert.rejects(contractToEffectFlow(refused.steps), /送簽.*409.*審閱期還沒滿/);
  // 連結檢查在 quickSign 裡（流程不重複解析）：用真的 quickSign，假的沙盒不該被呼叫
  const evil = fakeSite({ overrides: { quickSign: (link) => quickSign(link, { fetchImpl: async () => { throw new Error('不該呼叫沙盒'); } }), getSignLink: async () => ({ status: 200, body: { data: { role: 'party_b', email: 'x@example.com', sign_link: 'https://evil.example/task?code=eyJabc.def.ghi' } } }) } });
  await assert.rejects(contractToEffectFlow(evil.steps), (e) => /不是點點簽沙盒/.test(e.message) && !e.message.includes('eyJ') && !e.message.includes('evil.example'));
});

test('contractToEffectFlow：網站一直收不到完成通知時逾時失敗，寫出卡在哪一步', async () => {
  const stuck = fakeSite({ overrides: { getContract: async () => ({ status: 200, body: { data: { id: 'C1', status: 'awaiting_tenant' } } }) } });
  stuck.steps.quickSign = async () => {};
  await assert.rejects(contractToEffectFlow(stuck.steps, { timeoutMs: 60_000, intervalMs: 5_000 }), /逾時.*收到完成通知|逾時.*簽署人/);
});

test('contractToEffectFlow：合約完成但案件不是生效中時失敗，寫出案件狀態', async () => {
  const { steps } = fakeSite({ overrides: { caseOfContract: async () => ({ id: 'K1', state: 'signing' }) } });
  await assert.rejects(contractToEffectFlow(steps, { timeoutMs: 60_000, intervalMs: 5_000 }), /案件.*signing.*生效中|生效中.*signing/);
});

test('contractToEffectFlow：Quick Sign 失敗的訊息原樣往外丟（不吞掉），而且 runCheck 寫進摘要前再遮一次連結與 code', async () => {
  const { steps } = fakeSite({ overrides: { quickSign: async () => { throw new Error('簽署回應 400 field_content_invalid https://sandbox.dottedsign.com/task?code=eyJaaa.bbb.ccc'); } } });
  const results = [];
  await runCheck(results, '簽完', () => contractToEffectFlow(steps));
  assert.equal(results[0].ok, false);
  assert.match(results[0].detail, /field_content_invalid/);
  assert.ok(!results[0].detail.includes('eyJ'));
  assert.ok(!results[0].detail.includes('code='));
});

test('contractToEffectFlow：先接著簽「簽署中」的合約，不再送簽新的草稿（上一次中斷的不浪費）', async () => {
  const { steps, state } = fakeSite({ drafts: [{ id: 'D1', status: 'draft', review_delivered_on: '2026-12-01' }, { id: 'C1', status: 'awaiting_landlord', review_delivered_on: '2026-12-01' }] });
  const out = await contractToEffectFlow(steps);
  assert.deepEqual(state.sent, []);
  assert.equal(out.contractId, 'C1');
  assert.ok(state.quick.length > 0);
});

test('contractToEffectFlow：驗收帳號還沒建立時判失敗並寫出補法，不送簽、不碰沙盒', async () => {
  const { steps, state } = fakeSite();
  await assert.rejects(contractToEffectFlow({ ...steps, accountPresent: async () => false }), (e) => e.message === NO_ACCOUNT && /demo-backfill/.test(e.message));
  assert.deepEqual(state.sent, []);
  assert.equal(state.quick.length, 0);
});

test('sandboxSigningFlow：回傳取得的簽署連結（只在記憶體，給下一項只做解析用）', async () => {
  const out = await sandboxSigningFlow(okSteps());
  assert.equal(out.link, sandboxLink);
});

test('前置項目沒有通過時，「簽完到合約生效」是失敗（略過未執行），不是「略過」，而且沒有送簽', async () => {
  const { steps, state } = fakeSite();
  const results = [];
  await runCheck(results, '簽署連結讀得到任務編號', async () => { parseSignLink('https://sandbox.dottedsign.com/task?code=' + jwt({ stage_id: 1 })); });
  await runCheck(results, '簽完到合約生效', () => contractToEffectFlow(steps), { requires: ['簽署連結讀得到任務編號'] });
  assert.equal(results[1].ok, false);
  assert.equal(results[1].skipped, true);
  assert.equal(results[1].skipNote, undefined);
  assert.deepEqual(state.sent, []);
  assert.deepEqual(failedItems(results), ['簽署連結讀得到任務編號', '簽完到合約生效']);
});

test('驗收腳本：後面兩項不以「簽署連結與重寄」通過為前置，重寄略過或失敗時照常執行（#1104）', () => {
  const script = readFileSync(new URL('./demo-acceptance.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(script, /\[SANDBOX_CHECK[,\]]/);
  assert.match(script, /onLink:/);
});

/** 點點簽通知延遲：全部簽完後，過了 delayMs 網站才收到完成通知（#1126）。 */
function delayedSite(delayMs) {
  const site = fakeSite({ lag: 0 });
  let doneAt = null;
  const quick = site.steps.quickSign;
  site.steps.quickSign = async (link) => {
    await quick(link);
    if (site.state.quick.length === 2) doneAt = site.state.now + delayMs;
  };
  site.steps.getSignLink = async () => {
    const left = 2 - site.state.quick.length;
    if (left <= 0) return { status: 400, body: { error: 'task_not_waiting' } };
    site.state.signed = site.state.quick.length;
    return { status: 200, body: { data: { role: 'party_a', email: `s${site.state.quick.length}@example.com`, sign_link: linkOf({ task_id: 777 }) } } };
  };
  site.steps.getContract = async () => ({ status: 200, body: { data: { id: 'C1', status: doneAt !== null && site.state.now >= doneAt ? 'completed' : 'awaiting' } } });
  site.steps.caseOfContract = async () => ({ id: 'K1', state: 'active' });
  return site;
}

test('contractToEffectFlow（#1126）：預設最多等 30 分鐘；通知晚到 20 分鐘仍通過，摘要寫出等了幾秒', async () => {
  const { steps } = delayedSite(20 * 60 * 1000);
  const results = [];
  await runCheck(results, '簽完到合約生效', () => contractToEffectFlow(steps));
  assert.equal(results[0].ok, true);
  assert.match(results[0].detail, /等了 \d+ 秒/);
  const seconds = Number(/等了 (\d+) 秒/.exec(results[0].detail)[1]);
  assert.ok(seconds >= 1200 && seconds < 1260, `等了 ${seconds} 秒`);
});

test('contractToEffectFlow（#1126）：通知超過 30 分鐘還沒到才判失敗，訊息寫出等了幾秒', async () => {
  const { steps } = delayedSite(40 * 60 * 1000);
  await assert.rejects(contractToEffectFlow(steps), /逾時：等了 1800 秒/);
});

test('contractToEffectFlow（#1126）：等待超過 4 分鐘後放慢輪詢，30 分鐘內不超過 160 次', async () => {
  const site = delayedSite(40 * 60 * 1000);
  await assert.rejects(contractToEffectFlow(site.steps));
  assert.ok(site.state.sleeps <= 160, `輪詢 ${site.state.sleeps} 次`);
});

test('驗收腳本：驗收資料用完或帳號沒建時，生命週期各項判失敗，不回傳 { skip }（#1188）', () => {
  // 生命週期各項登記在 demo-acceptance-lifecycle.mjs 的 registerLeaseChecks（#1772）
  const script = readFileSync(new URL('./demo-acceptance-lifecycle.mjs', import.meta.url), 'utf8');
  assert.ok(!/skip:\s*ACCEPTANCE_NO_CASE/.test(script));
  assert.ok(/throw new Error\(ACCEPTANCE_NO_CASE\)/.test(script));
});

// ---- #1340：驗收合約用完時自動補 ----
const draft = (id, delivered = '2026-12-01') => ({ id, status: 'draft', review_delivered_on: delivered });

test('signableContracts：只算草稿而且已記交付日的合約（與送簽時取合約的條件一致）', () => {
  const rows = [draft('A'), draft('B'), draft('C', null), { id: 'D', status: 'completed', review_delivered_on: '2026-12-01' }, { id: 'E', status: 'awaiting_tenant', review_delivered_on: '2026-12-01' }];
  assert.deepEqual(signableContracts(rows).map((c) => c.id), ['A', 'B']);
  assert.deepEqual(signableContracts(null), []);
});

test('目標與下限：合約目標 20 份、下限 10 份，與種子的 ACCEPTANCE_CONTRACT_COUNT 相同；委託終止與修繕各 30 件、下限 10；先備起點的 10 件、下限 5', () => {
  assert.deepEqual(REFILL_FLOOR, { contracts: 10, terminations: 10, repairs: 10, prepared: 5 });
  const seed = readFileSync(new URL('../../src/lib/demo-seed/mock-data/seed/acceptance.ts', import.meta.url), 'utf8');
  const mandate = readFileSync(new URL('../../src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts', import.meta.url), 'utf8');
  assert.deepEqual(REFILL_TARGET, { contracts: 20, terminations: 30, repairs: 30, prepared: 10 });
  const prepared = readFileSync(new URL('../../src/lib/demo-seed/mock-data/seed/acceptance-prepared.ts', import.meta.url), 'utf8');
  assert.ok(prepared.includes(`PREPARED_COUNT = ${REFILL_TARGET.prepared};`));
  assert.ok(seed.includes(`ACCEPTANCE_CONTRACT_COUNT = ${REFILL_TARGET.contracts};`));
  assert.ok(mandate.includes(`ACCEPTANCE_TERMINATION_COUNT = ${REFILL_TARGET.terminations};`));
  assert.ok(mandate.includes(`ACCEPTANCE_REPAIR_COUNT = ${REFILL_TARGET.repairs};`));
  for (const key of Object.keys(REFILL_FLOOR)) assert.ok(REFILL_FLOOR[key] < REFILL_TARGET[key]);
});

test('lowKinds：低於下限的種類才列出；剛好等於下限、沒數到的不列', () => {
  assert.deepEqual(lowKinds({ contracts: 9, terminations: 10, repairs: 0 }), ['contracts', 'repairs']);
  assert.deepEqual(lowKinds({ contracts: 10, terminations: 30, repairs: 11 }), []);
  assert.deepEqual(lowKinds({}), [], '沒數到（前面的項目失敗）時不啟動補資料');
  assert.deepEqual(lowKinds({ contracts: Number.NaN, terminations: undefined, repairs: null }), []);
});

test('contractToEffectFlow：先數剩幾份可送簽的合約再送簽，數量寫在結果裡（只有數字）', async () => {
  const seen = [];
  const drafts = [draft('C1'), draft('C2'), draft('C3'), draft('X', null)];
  const { steps } = fakeSite({ drafts });
  const out = await contractToEffectFlow({ ...steps, onRemaining: (n) => seen.push(n) });
  assert.deepEqual(seen, [3]);
  assert.equal(out.remaining, 3);
  assert.match(out.detail, /可送簽的合約 3 份/);
});

test('contractToEffectFlow：合約用完時仍判失敗，而且先回報剩 0 份（讓呼叫端能啟動補資料）', async () => {
  const seen = [];
  const { steps } = fakeSite({ drafts: [] });
  await assert.rejects(contractToEffectFlow({ ...steps, onRemaining: (n) => seen.push(n) }), (e) => e.message === EXHAUSTED);
  assert.deepEqual(seen, [0]);
});

test('contractToEffectFlow：接著簽「簽署中」的合約時，剩下的份數仍是可送簽的草稿數', async () => {
  const seen = [];
  const { steps } = fakeSite({ drafts: [draft('D1'), { id: 'C1', status: 'awaiting_landlord', review_delivered_on: '2026-12-01' }] });
  await contractToEffectFlow({ ...steps, onRemaining: (n) => seen.push(n) });
  assert.deepEqual(seen, [1]);
});

test('contractToEffectFlow：驗收帳號還沒建立時不回報份數（數不到，不啟動補資料）', async () => {
  const seen = [];
  const { steps } = fakeSite();
  await assert.rejects(contractToEffectFlow({ ...steps, accountPresent: async () => false, onRemaining: (n) => seen.push(n) }), (e) => e.message === NO_ACCOUNT);
  assert.deepEqual(seen, []);
});

test('refillLines：摘要只有份數與類別，低於下限時寫出會啟動補資料；補資料之後的驗收不啟動', () => {
  const text = refillLines({ contracts: 4, terminations: 25, repairs: 12 }, { allowed: true }).join('\n');
  assert.match(text, /合約.*4.*20.*10/);
  assert.match(text, /委託終止.*25/);
  assert.match(text, /修繕.*12/);
  assert.match(text, /啟動補示範資料/);
  const after = refillLines({ contracts: 4 }, { allowed: false }).join('\n');
  assert.doesNotMatch(after, /將啟動|啟動補示範資料/);
  assert.match(after, /補資料之後的驗收不再啟動/);
  assert.doesNotMatch(refillLines({ contracts: 15, terminations: 30, repairs: 30 }, { allowed: true }).join('\n'), /啟動補示範資料/);
  assert.doesNotMatch(text, /https?:|@|token|password/i);
});

test('驗收腳本：份數用 onRemaining 收集，結束時只在可啟動補資料的那次執行寫出 refill=true；不自己呼叫 GitHub API', () => {
  const script = readFileSync(new URL('./demo-acceptance.mjs', import.meta.url), 'utf8');
  assert.match(script, /onRemaining:/);
  // 低於下限的判斷在 acceptanceOutcome（用 lowKinds，#1445 起結束碼也在那裡判斷）
  assert.match(script, /acceptanceOutcome\(/);
  assert.match(script, /DEMO_REFILL_ALLOWED/);
  assert.match(script, /GITHUB_OUTPUT/);
  assert.doesNotMatch(script, /api\.github\.com|dispatches|gh api|actions\/workflows/);
});

// ---- #1445：點點簽沙盒每 24 小時只能建 20 個任務，自動流程保留額度給人 ----

const quotaOf = (data, status = 200) => async () => ({ status, body: status === 200 ? { data } : { error: '查不到電子簽署服務的任務額度，請稍後再試' } });
// 由舊到新每一份的釋出時間（UTC）。第 i 份在 2026-12-24T20:00Z 之後 i 小時釋出
const releases = (n) => Array.from({ length: n }, (_, i) => new Date(Date.parse('2026-12-24T20:00:00Z') + i * 3600_000).toISOString());
const sandboxQuota = (used) => ({ applicable: true, used, limit: 20, automation_threshold: 12, next_release_at: used >= 20 ? releases(used)[used - 20] : null, release_times: releases(used) });

test('contractToEffectFlow：已用數低於門檻時照舊送簽', async () => {
  const { steps, state } = fakeSite({ overrides: { quota: quotaOf(sandboxQuota(11)) } });
  const out = await contractToEffectFlow(steps);
  assert.deepEqual(state.sent, ['C1']);
  assert.equal(out.notVerified, undefined);
});

test('contractToEffectFlow：達到門檻時不呼叫送簽，回「這次沒驗」並寫已用幾份、門檻幾份與最早可再驗的台北時間', async () => {
  const seen = [];
  const { steps, state } = fakeSite({ overrides: { quota: quotaOf(sandboxQuota(14)), onRemaining: (n) => seen.push(n) } });
  const out = await contractToEffectFlow(steps);
  assert.deepEqual(state.sent, []);
  assert.match(out.notVerified, /已建立 14 份/);
  assert.match(out.notVerified, /門檻 12 份/);
  // 要降到 11 份需要釋出 3 份：第 3 份在 2026-12-24T22:00Z（台北 12/25 06:00）
  assert.match(out.notVerified, /最早可在 2026\/12\/25 06:00（台北時間）之後再驗/);
  // 沒送簽就不數份數：「這次沒驗」不啟動補示範資料
  assert.deepEqual(seen, []);
});

test('contractToEffectFlow：查不到額度時不送簽，同樣是「這次沒驗」', async () => {
  for (const quota of [quotaOf(null, 502), quotaOf({ applicable: false }), quotaOf({ applicable: true, used: 1 }), async () => { throw new Error('連線失敗'); }]) {
    const { steps, state } = fakeSite({ overrides: { quota } });
    const out = await contractToEffectFlow(steps);
    assert.deepEqual(state.sent, []);
    assert.match(out.notVerified, /查不到點點簽沙盒的任務額度/);
  }
  // 沒有 quota 這一步（舊的呼叫端）也一樣不送簽
  const { steps, state } = fakeSite();
  delete steps.quota;
  assert.match((await contractToEffectFlow(steps)).notVerified, /查不到/);
  assert.deepEqual(state.sent, []);
});

test('contractToEffectFlow：接著簽「簽署中」的合約時不建新任務，不查額度', async () => {
  const { steps, state } = fakeSite({ drafts: [{ id: 'C1', status: 'awaiting_tenant' }], overrides: { quota: async () => { throw new Error('不該查額度'); } } });
  const out = await contractToEffectFlow(steps);
  assert.equal(out.notVerified, undefined);
  assert.deepEqual(state.sent, []);
});

test('contractToEffectFlow：送簽被點點簽以 over_task_usage 擋下時是「這次沒驗」並寫原因；其他送簽失敗仍是失敗', async () => {
  const blocked = fakeSite({ overrides: { send: async () => ({ status: 429, body: { error: '點點簽測試環境每 24 小時最多送出 20 份，目前已用完，最早可在 2026/12/25 04:18（台北時間）之後再送簽', code: 'task_quota_exceeded' } }) } });
  const out = await contractToEffectFlow(blocked.steps);
  assert.match(out.notVerified, /點點簽拒絕建立任務/);
  assert.match(out.notVerified, /2026\/12\/25 04:18/);
  // 舊版網站把它包成 502 加原始回應
  const legacy = fakeSite({ overrides: { send: async () => ({ status: 502, body: { error: '點點簽 API /v1/sign_tasks 失敗（403）：{"error_code":403032,"error_key":"over_task_usage"}' } }) } });
  assert.match((await contractToEffectFlow(legacy.steps)).notVerified, /任務額度已用完/);
  const other = fakeSite({ overrides: { send: async () => ({ status: 502, body: { error: '點點簽 API /v1/sign_tasks 失敗（500）：{}' } }) } });
  await assert.rejects(contractToEffectFlow(other.steps), /送簽回應 502/);
});

test('contractToEffectFlow：403032 只是別的數字的一部分時不算額度用完（與 src 的 isOverTaskUsage 一致）', async () => {
  for (const text of ['點點簽 API 失敗（500）：訂單 24030320 逾時', '點點簽 API 失敗（500）：第 1403032 筆']) {
    const site = fakeSite({ overrides: { send: async () => ({ status: 502, body: { error: text } }) } });
    await assert.rejects(contractToEffectFlow(site.steps), /送簽回應 502/);
  }
  const exact = fakeSite({ overrides: { send: async () => ({ status: 502, body: { error: '點點簽 API 失敗（403）：error_code 403032' } }) } });
  assert.match((await contractToEffectFlow(exact.steps)).notVerified, /任務額度已用完/);
});

test('runCheck：回 { notVerified } 時是「這次沒驗」，不算通過也不算失敗；依賴它的項目同樣是「這次沒驗」', async () => {
  const results = [];
  await runCheck(results, '點點簽沙盒：簽完到合約生效', async () => ({ notVerified: '已建立 14 份，達到門檻 12 份' }));
  await runCheck(results, '案件生命週期：入住點交', async () => {}, { requires: ['點點簽沙盒：簽完到合約生效'] });
  await runCheck(results, '案件生命週期：退租到結案', async () => {}, { requires: ['點點簽沙盒：簽完到合約生效', '案件生命週期：入住點交'] });
  await runCheck(results, '登入', async () => {});
  assert.deepEqual(results.map((r) => [r.ok, Boolean(r.unverified)]), [[false, true], [false, true], [false, true], [true, false]]);
  assert.match(results[1].detail, /簽完到合約生效/);
  assert.deepEqual(failedItems(results), []);
  assert.deepEqual(unverifiedItems(results), ['點點簽沙盒：簽完到合約生效', '案件生命週期：入住點交', '案件生命週期：退租到結案']);
});

test('runCheck：前置項目有失敗也有沒驗時，相依的項目算失敗', async () => {
  const results = [];
  await runCheck(results, 'A', async () => ({ notVerified: 'x' }));
  await runCheck(results, 'B', async () => { throw new Error('壞了'); });
  await runCheck(results, 'C', async () => {}, { requires: ['A', 'B'] });
  assert.equal(results[2].ok, false);
  assert.equal(results[2].unverified, undefined);
  assert.deepEqual(failedItems(results), ['B', 'C']);
});

test('renderSummary：總結句分開寫通過、失敗、這次沒驗；有沒驗時不寫「全部通過」，表格寫「這次沒驗」與原因', () => {
  const results = [
    { name: '登入', ok: true, detail: '', ms: 1000 },
    { name: '點點簽沙盒：簽完到合約生效', ok: false, unverified: true, detail: '已建立 14 份，達到門檻 12 份', ms: 0 },
    { name: '案件生命週期：入住點交', ok: false, unverified: true, detail: '依賴的項目這次沒驗', ms: 0 },
  ];
  const md = renderSummary(results, 'o');
  assert.match(md, /結果：通過 1 項，失敗 0 項，這次沒驗 2 項/);
  assert.doesNotMatch(md, /全部通過/);
  assert.match(md, /簽完到合約生效 \| 這次沒驗 \|.*達到門檻 12 份/);
  assert.match(md, /這次沒驗的項目：/);
  assert.doesNotMatch(md, /失敗項目：/);
  const mixed = renderSummary([...results, { name: '地圖', ok: false, detail: '逾時', ms: 1 }], 'o');
  assert.match(mixed, /通過 1 項，失敗 1 項，這次沒驗 2 項/);
  assert.match(mixed, /失敗項目：\n- 地圖/);
});

test('renderSummary：帶 uncovered 時另印一行分列「做好了、這次沒驗」與「產品還沒做」兩個數量', () => {
  const okOnly = [{ name: '登入', ok: true, detail: '', ms: 500 }];
  const withGap = renderSummary(okOnly, 'o', { uncovered: { notVerified: 3, notBuilt: 5 } });
  assert.match(withGap, /結果：全部通過（1 項）/);
  assert.match(withGap, /這次沒涵蓋：另有 8 個例子未完整涵蓋（做好了、這次沒驗 3 個；產品還沒做 5 個；.*全部通過不代表全部例子都做得到/);
  const noGap = renderSummary(okOnly, 'o');
  assert.doesNotMatch(noGap, /這次沒涵蓋/);
});

test('acceptanceOutcome：只有「這次沒驗」而沒有失敗時結束碼 0（自動部署不回報失敗），也不啟動補示範資料；有失敗時照舊', () => {
  const unverifiedOnly = [{ name: 'a', ok: true }, { name: 'b', ok: false, unverified: true }];
  assert.deepEqual(acceptanceOutcome(unverifiedOnly, {}, { allowed: true }), { exitCode: 0, refill: false });
  const failed = [...unverifiedOnly, { name: 'c', ok: false }];
  assert.equal(acceptanceOutcome(failed, {}, { allowed: true }).exitCode, 1);
  // 份數低於下限時照舊啟動補資料（份數只在真的送簽或合約用完時才記）
  assert.deepEqual(acceptanceOutcome(failed, { contracts: 0 }, { allowed: true }), { exitCode: 1, refill: true });
  assert.equal(acceptanceOutcome(unverifiedOnly, { contracts: 0 }, { allowed: false }).refill, false);
});

test('驗收腳本：送簽前查額度（/api/signing-quota），結束碼與補資料用 acceptanceOutcome 判斷', () => {
  const script = readFileSync(new URL('./demo-acceptance.mjs', import.meta.url), 'utf8');
  assert.match(script, /quota: async \(\) => asJson\(await apiGet\(page, '\/api\/signing-quota'\)\)/);
  assert.match(script, /acceptanceOutcome\(/);
});
