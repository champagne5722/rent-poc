// 部署後驗收的生命週期步驟（#1045、#1772）：純函式（畫面讀值的判斷）、流程順序、登記與前置關係，以及「驗收腳本的字串對得上畫面的字串」。
// 需要真畫面的步驟由部署後驗收本身跑；這裡守的是「畫面上的值不對時會判失敗」。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runCheck } from './demo-acceptance-core.mjs';
import { ACCEPTANCE_NO_CASE, addDays, CHECKS, depositBlock, inspectionOf, moveInFlow, parseMoney, partialReceipts, periodMismatch, periodRow, periodsAfterCancel, registerLeaseChecks, repairRecords, taipeiToday, tenantFeedbackFlow, terminationDateOf, UI, waitUntil } from './demo-acceptance-lifecycle.mjs';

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

test('parseMoney、addDays、periodRow：讀畫面上的金額、日期與應收期別的一列', () => {
  assert.equal(parseMoney('$38,000'), 38000);
  assert.equal(parseMoney('—'), 0);
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.deepEqual(periodRow(['2027-01', '2027-01-27 至 2027-01-31', '2027-01-05', '$3,065', '$0', '$3,065', '未入帳']), { key: '2027-01', start: '2027-01-27', end: '2027-01-31', amount: 3065, allocated: 0, outstanding: 3065, status: '未入帳' });
});

const period = (start, end, amount, status = '未入帳') => ({ key: start.slice(0, 7), start, end, amount, allocated: 0, outstanding: amount, status });
const YEAR = [period('2027-01-27', '2027-01-31', 3000), period('2027-02-01', '2027-02-28', 18000), period('2027-03-01', '2027-03-31', 18000), period('2027-04-01', '2027-04-30', 18000), period('2027-05-01', '2027-05-10', 6000)];

test('periodMismatch：期別蓋滿租期、整月是月租才算對；缺一期、少一天、金額錯都講出來', () => {
  const terms = { startDate: '2027-01-27', endDate: '2027-05-10', rent: 18000 };
  assert.equal(periodMismatch(YEAR, terms), null);
  assert.match(periodMismatch([], terms), /沒有任何應收期別/);
  assert.match(periodMismatch(YEAR.slice(1), terms), /第一期/);
  assert.match(periodMismatch(YEAR.slice(0, -1), terms), /最後一期/);
  assert.match(periodMismatch([YEAR[0], YEAR[1], YEAR[3], YEAR[4]], terms), /沒有接著上一期/);
  assert.match(periodMismatch(YEAR.map((p, i) => (i === 2 ? { ...p, amount: 17000 } : p)), terms), /月租是 \$18,000/);
});

test('partialReceipts：第一筆讓第一期部分入帳，第二筆補足第一期再進第二期（30000 的租約是 12000、25000）', () => {
  assert.deepEqual(partialReceipts(30000, 30000), { a: 12000, b: 25000, firstShort: 18000, secondPaid: 7000, secondShort: 23000 });
  const p = partialReceipts(3065, 19000);
  assert.ok(p.a > 0 && p.firstShort > 0 && p.secondPaid > 0 && p.secondShort > 0);
  assert.equal(p.a + p.b, 3065 + p.secondPaid);
});

test('depositBlock：讀押金區塊的約定、已收與尚未收足', () => {
  assert.deepEqual(depositBlock('押金\n約定金額\n$36,000\n累計已收\n$36,000\n尚未收足\n已收足\n狀態\n進行中'), { agreed: 36000, received: 36000, short: '已收足' });
});

test('terminationDateOf 與 periodsAfterCancel：終止日之後開始的期別要取消，其他期別不動', () => {
  const date = terminationDateOf(YEAR);
  assert.equal(date, '2027-03-15');
  assert.throws(() => terminationDateOf(YEAR.slice(0, 3)), /不夠/);
  const cancelled = YEAR.map((p) => (p.start > date ? { ...p, status: '已取消' } : p));
  assert.equal(periodsAfterCancel(YEAR, cancelled, date), null);
  assert.match(periodsAfterCancel(YEAR, YEAR, date), /2027-04/);
  assert.match(periodsAfterCancel(YEAR, cancelled.map((p, i) => (i === 2 ? { ...p, status: '已取消' } : p)), date), /2027-03/);
  assert.match(periodsAfterCancel(YEAR, cancelled.map((p, i) => (i === 2 ? { ...p, amount: 9000 } : p)), date), /應收金額/);
  assert.match(periodsAfterCancel(YEAR, cancelled.slice(1), date), /期數/);
});

test('tenantFeedbackFlow：承租人送出當下沒看到已送出就失敗', async () => {
  await assert.rejects(tenantFeedbackFlow({ journey: { tenantSawDone: false } }), /表單沒有收起/);
  await assert.rejects(tenantFeedbackFlow({ journey: {} }), /沒有出現「已送出報修」/);
  assert.match((await tenantFeedbackFlow({ journey: { tenantSawDone: true } })).detail, /已送出報修/);
});

async function registered({ lease, blocked }) {
  const results = [{ name: '生效', ok: !blocked }];
  const names = [];
  await registerLeaseChecks({
    check: async (name, _fn, requires) => {
      names.push(name);
      await runCheck(results, name, _fn, { requires });
    },
    after: '生效',
    lease: () => lease,
    ownerPage: () => fakePage().page,
    signInAs: async () => fakePage().page,
    get: async () => ({ status: 500, body: null }),
    post: async () => ({ status: 500, body: null }),
    readFile: async () => Buffer.alloc(0),
    isPdf: () => false,
  });
  return { results: results.slice(1), names };
}

test('registerLeaseChecks：每一項都登記；「生效」沒通過時全部略過，沒有驗收案件時判失敗', async () => {
  const blocked = await registered({ lease: null, blocked: true });
  assert.deepEqual(blocked.names, Object.values(CHECKS));
  assert.ok(blocked.results.every((r) => !r.ok && r.skipped));
  const noCase = await registered({ lease: null, blocked: false });
  assert.equal(noCase.results[0].detail, ACCEPTANCE_NO_CASE);
  assert.ok(noCase.results.every((r) => !r.ok && !r.unverified));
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
