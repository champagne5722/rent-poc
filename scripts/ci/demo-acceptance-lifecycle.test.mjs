// 部署後驗收的生命週期步驟（#1045）：純函式、流程順序、完成條件，以及「驗收腳本的字串對得上畫面的字串」。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ACCEPTANCE_NO_CASE, inspectionOf, moveInFlow, moveOutFlow, receiptFlow, repairFlow, repairRecords, taipeiToday, UI, waitUntil } from './demo-acceptance-lifecycle.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

test('taipeiToday：用台北日期，換日在台北午夜而不是 UTC 午夜', () => {
  assert.equal(taipeiToday(Date.parse('2026-12-21T15:59:00Z')), '2026-12-21');
  assert.equal(taipeiToday(Date.parse('2026-12-21T16:00:00Z')), '2026-12-22');
});

test('inspectionOf 與 repairRecords：照種類找，排除撤回的點交與只記轉知的修繕', () => {
  const views = [
    { record: { kind: 'move_out', state: 'withdrawn' } },
    { record: { kind: 'move_in', state: 'confirmed' } },
    { record: { kind: 'move_out', state: 'draft' } },
  ];
  assert.equal(inspectionOf(views, 'move_in').state, 'confirmed');
  assert.equal(inspectionOf(views, 'move_out').state, 'draft');
  assert.equal(inspectionOf(null, 'move_in'), null);
  assert.deepEqual(repairRecords([{ record: { kind: 'forwarded_to_owner', state: 'reported' } }, { record: { kind: 'repair', state: 'completed' } }]).map((r) => r.state), ['completed']);
});

test('waitUntil：條件成立就回傳；逾時丟出說明', async () => {
  let t = 0;
  const clock = { now: () => t, sleep: async (ms) => { t += ms; } };
  let n = 0;
  assert.equal(await waitUntil(async () => ++n >= 3, () => 'x', { ...clock, timeoutMs: 10_000, intervalMs: 1_000 }), true);
  await assert.rejects(waitUntil(async () => false, () => '一直不成立', { ...clock, timeoutMs: 3_000, intervalMs: 1_000 }), /一直不成立/);
});

// 假的 page：任何 locator 方法都回自己，並把動作記下來；all() 回空、count() 回 0、inputValue() 回空字串。
function fakePage() {
  const log = [];
  const make = (path) =>
    new Proxy(() => {}, {
      get(_t, prop) {
        if (prop === 'all') return async () => [];
        if (prop === 'count') return async () => 0;
        if (prop === 'inputValue') return async () => '';
        if (prop === 'allInnerTexts') return async () => ['概況'];
        if (prop === 'then') return undefined;
        return (...args) => {
          log.push(`${path}.${String(prop)}(${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(',')})`);
          return ['click', 'fill', 'waitFor', 'goto', 'selectOption'].includes(String(prop)) ? Promise.resolve() : make(`${path}.${String(prop)}(${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(',')})`);
        };
      },
    });
  return { page: make('page'), log };
}
const res = (data, status = 200) => ({ status, body: { data } });
const FAST = { timeoutMs: 20, intervalMs: 1, sleep: async () => {}, now: ((t) => () => (t += 10))(0) };

test('moveInFlow：點交紀錄讀回來不是已確認時失敗，說明畫面與資料不一致', async () => {
  const { page } = fakePage();
  const api = { inspections: async () => res([{ record: { kind: 'move_in', state: 'pending_lessee_confirmation' } }]) };
  await assert.rejects(moveInFlow({ page, api, caseId: 'K1', today: '2026-12-21', poll: FAST }), /不是已確認/);
  const good = { inspections: async () => res([{ record: { kind: 'move_in', state: 'confirmed' } }]) };
  assert.equal((await moveInFlow({ page, api: good, caseId: 'K1', today: '2026-12-21', poll: FAST })).detail, '入住點交已確認');
});

test('moveInFlow：先開「點交與修繕」頁籤，再建立、填表、送出、記錄現場確認', async () => {
  const { page, log } = fakePage();
  await moveInFlow({ page, api: { inspections: async () => res([{ record: { kind: 'move_in', state: 'confirmed' } }]) }, caseId: 'K1', today: '2026-12-21', poll: FAST });
  const at = (needle) => log.findIndex((l) => l.includes(needle));
  assert.ok(log[0].includes('/cases/K1'));
  assert.ok(at(UI.tabs.handover) > 0 && at(UI.tabs.handover) < at(UI.moveIn.create));
  assert.ok(at(UI.moveIn.create) < at(`fill(2026-12-21`));
  assert.ok(at(`fill(2026-12-21`) < at(UI.moveIn.confirmSubmit));
  assert.ok(at(UI.moveIn.confirmSubmit) < at(UI.moveIn.onSite));
});

test('repairFlow：沒有已完成的修繕紀錄時失敗', async () => {
  const { page } = fakePage();
  await assert.rejects(repairFlow({ page, api: { repairs: async () => res([{ record: { kind: 'repair', state: 'in_progress' } }]) }, caseId: 'K1', poll: FAST }), /沒有已完成/);
  assert.match((await repairFlow({ page, api: { repairs: async () => res([{ record: { kind: 'repair', state: 'completed' } }]) }, caseId: 'K1', poll: FAST })).detail, /完成/);
});

test('receiptFlow：先備好收款帳戶；入帳紀錄沒有增加時失敗', async () => {
  const { page } = fakePage();
  const calls = [];
  const base = { ensureAccount: async () => calls.push('account') };
  await assert.rejects(receiptFlow({ page, api: { ...base, ledger: async () => res({ receipts: [{}] }) }, caseId: 'K1', poll: FAST }), /入帳紀錄沒有增加/);
  assert.deepEqual(calls, ['account']);
  let n = 0;
  await receiptFlow({ page, api: { ...base, ledger: async () => res({ receipts: n++ === 0 ? [] : [{}] }) }, caseId: 'K1', poll: FAST });
});

test('moveOutFlow：案件讀回來不是已結案時失敗；已結案時通過', async () => {
  const { page } = fakePage();
  await assert.rejects(moveOutFlow({ page, api: { caseDetail: async () => res({ case: { state: 'settling' } }) }, caseId: 'K1', today: '2026-12-21', poll: FAST }), /不是 closed/);
  assert.match((await moveOutFlow({ page, api: { caseDetail: async () => res({ case: { state: 'closed' } }) }, caseId: 'K1', today: '2026-12-21', poll: FAST })).detail, /結案/);
});

test('API 非 200 時，錯誤寫出是哪一個讀取', async () => {
  const { page } = fakePage();
  await assert.rejects(moveInFlow({ page, api: { inspections: async () => ({ status: 403, body: { error: '沒有權限' } }) }, caseId: 'K1', today: '2026-12-21', poll: FAST }), /點交列表回應 403 沒有權限/);
});

test('ACCEPTANCE_NO_CASE 說明案件從哪來', () => {
  assert.match(ACCEPTANCE_NO_CASE, /簽完到合約生效/);
});

// 驗收腳本寫死的字串必須出現在畫面的原始檔裡。畫面改字，這裡先失敗，才不會等到部署後才發現。
function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.|\.pg\.test\./.test(name)) out.push(path);
  }
  return out;
}
const SOURCE = sourceFiles(join(ROOT, 'src')).map((p) => readFileSync(p, 'utf8')).join('\n');
const strings = (node, path = []) => Object.entries(node).flatMap(([k, v]) => (typeof v === 'string' ? [[[...path, k].join('.'), v]] : strings(v, [...path, k])));

for (const [name, text] of strings(UI)) {
  test(`畫面字串：UI.${name}「${text}」出現在應用程式的原始檔`, () => {
    assert.ok(SOURCE.includes(text), `src 裡找不到「${text}」，畫面可能改字了：同步改 scripts/ci/demo-acceptance-lifecycle.mjs 的 UI.${name}`);
  });
}
