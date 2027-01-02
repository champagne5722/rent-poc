// 部署後驗收的生命週期步驟（#1045、#1772）：純函式（畫面讀值的判斷）、流程順序、登記與前置關係，以及「驗收腳本的字串對得上畫面的字串」。
// 需要真畫面的步驟由部署後驗收本身跑；這裡守的是「畫面上的值不對時會判失敗」。
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isPdf, runCheck } from './demo-acceptance-core.mjs';
import { ACCEPTANCE_NO_CASE, addDays, CHECKS, daysInMonth, depositBlock, inspectionOf, LEASE_FAULTS, moveInFlow, parseMoney, partialReceipts, periodMismatch, periodRow, periodsAfterCancel, prorateRent, registerLeaseChecks, repairRecords, SEND_ON_SCREEN_CHECK, sendOnScreen, taipeiToday, tenantFeedbackFlow, terminationDateOf, UI, UNCOVERED_LEASE_EXAMPLES, uncoveredCounts, waitUntil } from './demo-acceptance-lifecycle.mjs';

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
function fakePage({ response } = {}) {
  const log = [];
  const make = (path) =>
    new Proxy(() => {}, {
      get(_t, prop) {
        if (prop === 'all') return async () => [];
        if (prop === 'count') return async () => 0;
        if (prop === 'inputValue') return async () => '';
        if (prop === 'allInnerTexts') return async () => ['概況'];
        if (prop === 'waitForResponse') {
          return async (predicate) => {
            log.push(`${path}.waitForResponse`);
            if (response) {
              assert.equal(predicate(response.good), true, 'waitForResponse 必須匹配預期的送簽 POST');
              for (const bad of response.bad ?? []) assert.equal(predicate(bad), false, 'waitForResponse 不得匹配非送簽請求');
              return response.good;
            }
            return { status: () => 200, json: async () => ({ data: {} }) };
          };
        }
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
// 2027-01（31 天，5 天）：round(18000*5/31) = 2903；2027-05（31 天，10 天）：round(18000*10/31) = 5806
const YEAR = [period('2027-01-27', '2027-01-31', 2903), period('2027-02-01', '2027-02-28', 18000), period('2027-03-01', '2027-03-31', 18000), period('2027-04-01', '2027-04-30', 18000), period('2027-05-01', '2027-05-10', 5806)];

test('periodMismatch：期別蓋滿租期、整月是月租、不足月照日數比例才算對；缺一期、少一天、金額錯都講出來', () => {
  const terms = { startDate: '2027-01-27', endDate: '2027-05-10', rent: 18000 };
  assert.equal(periodMismatch(YEAR, terms), null);
  assert.match(periodMismatch([], terms), /沒有任何應收期別/);
  assert.match(periodMismatch(YEAR.slice(1), terms), /第一期/);
  assert.match(periodMismatch(YEAR.slice(0, -1), terms), /最後一期/);
  assert.match(periodMismatch([YEAR[0], YEAR[1], YEAR[3], YEAR[4]], terms), /沒有接著上一期/);
  assert.match(periodMismatch(YEAR.map((p, i) => (i === 2 ? { ...p, amount: 17000 } : p)), terms), /月租是 \$18,000/);
  // 不足月首末期金額錯（只大於 0 但不符日數比例）也要抓出來
  assert.match(periodMismatch(YEAR.map((p, i) => (i === 0 ? { ...p, amount: 1 } : p)), terms), /2027-01.*2,903/);
  assert.match(periodMismatch(YEAR.map((p, i) => (i === 4 ? { ...p, amount: 6000 } : p)), terms), /2027-05.*5,806/);
});

test('periodMismatch 反例 CE1a：整年壓成單一 12 個月期別金額 $1 必須判不符', () => {
  const terms = { startDate: '2027-02-01', endDate: '2028-01-31', rent: 18000 };
  assert.notEqual(periodMismatch([period('2027-02-01', '2028-01-31', 1)], terms), null);
});

test('periodMismatch 反例 CE1b：2027-01-02 種子的整月首期或末期金額為 $0 必須判不符', () => {
  const terms = { startDate: '2027-02-01', endDate: '2028-01-31', rent: 18000 };
  const fullYear = [
    period('2027-02-01', '2027-02-28', 18000),
    period('2027-03-01', '2027-03-31', 18000),
    period('2027-04-01', '2027-04-30', 18000),
    period('2027-05-01', '2027-05-31', 18000),
    period('2027-06-01', '2027-06-30', 18000),
    period('2027-07-01', '2027-07-31', 18000),
    period('2027-08-01', '2027-08-31', 18000),
    period('2027-09-01', '2027-09-30', 18000),
    period('2027-10-01', '2027-10-31', 18000),
    period('2027-11-01', '2027-11-30', 18000),
    period('2027-12-01', '2027-12-31', 18000),
    period('2028-01-01', '2028-01-31', 18000),
  ];
  assert.equal(periodMismatch(fullYear, terms), null);
  assert.notEqual(periodMismatch(fullYear.map((p, i) => (i === 0 ? { ...p, amount: 0 } : p)), terms), null);
  assert.notEqual(periodMismatch(fullYear.map((p, i) => (i === fullYear.length - 1 ? { ...p, amount: 0 } : p)), terms), null);
});

test('periodMismatch 反例 CE1c：任一期迄日早於起日必須判不符', () => {
  const terms = { startDate: '2027-01-27', endDate: '2027-05-10', rent: 18000 };
  const inverted = [
    period('2027-01-27', '2027-01-31', 2903),
    { ...period('2027-02-01', '2027-02-28', 18000), end: '2027-01-31' },
    period('2027-02-01', '2027-02-28', 18000),
    period('2027-03-01', '2027-03-31', 18000),
    period('2027-04-01', '2027-04-30', 18000),
    period('2027-05-01', '2027-05-10', 5806),
  ];
  assert.notEqual(periodMismatch(inverted, terms), null);
});

test('periodMismatch：跨月底、跨年與 2028 閏年全日期掃描（2026-11-01..2029-03-01 × 5 種月租，共 4,260 組）零誤判', () => {
  // 與產品公式對照，確保日數比例算式沒有漂移
  const productPeriods = readFileSync(join(ROOT, 'src/lib/receivables/periods.ts'), 'utf8');
  assert.ok(productPeriods.includes('Math.floor((2 * monthlyRent * days + monthDays) / (2 * monthDays))'), '產品的日數比例算式已變動，請同步更新 prorateRent');
  const buildPeriods = (startDate, endDate, rent) => {
    const out = [];
    let y = Number(startDate.slice(0, 4));
    let m = Number(startDate.slice(5, 7));
    const endY = Number(endDate.slice(0, 4));
    const endM = Number(endDate.slice(5, 7));
    const startD = Number(startDate.slice(8, 10));
    const endD = Number(endDate.slice(8, 10));
    while (y < endY || (y === endY && m <= endM)) {
      const monthDays = daysInMonth(y, m);
      const firstDay = y === Number(startDate.slice(0, 4)) && m === Number(startDate.slice(5, 7)) ? startD : 1;
      const lastDay = y === endY && m === endM ? endD : monthDays;
      const ym = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
      const start = `${ym}-${String(firstDay).padStart(2, '0')}`;
      const end = `${ym}-${String(lastDay).padStart(2, '0')}`;
      out.push(period(start, end, prorateRent(rent, lastDay - firstDay + 1, monthDays)));
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return out;
  };

  const rents = [15000, 16000, 17000, 18000, 19000];
  let tested = 0;
  for (let today = '2026-11-01'; today <= '2029-03-01'; today = addDays(today, 1)) {
    const startDate = addDays(today, 30);
    const endDate = addDays(startDate, 364);
    for (const rent of rents) {
      tested += 1;
      const periods = buildPeriods(startDate, endDate, rent);
      assert.equal(periodMismatch(periods, { startDate, endDate, rent }), null, `${today} rent=${rent}`);
      const termDate = terminationDateOf(periods);
      assert.ok(termDate >= startDate && termDate <= endDate, `${today} termDate=${termDate}`);
      const cancelled = periods.map((p) => (p.start > termDate ? { ...p, status: UI.ledger.cancelled } : p));
      assert.ok(cancelled.some((p) => p.status === UI.ledger.cancelled), `${today} 應有可取消期別`);
      assert.equal(periodsAfterCancel(periods, cancelled, termDate), null, `${today} cancel`);
      const plan = partialReceipts(periods[0].amount, periods[1].amount);
      assert.ok(plan.a > 0 && plan.firstShort > 0 && plan.secondPaid > 0 && plan.secondShort > 0, `${today} rent=${rent}`);
    }
  }
  assert.equal(tested, 4260);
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

test('periodsAfterCancel 反例 CE4：保留期別的狀態被改壞或變動必須判不符', () => {
  const before = YEAR.map((p, i) => (i === 0 ? { ...p, status: '已入帳' } : i === 1 ? { ...p, status: '部分入帳' } : p));
  const date = terminationDateOf(before);
  const cancelled = before.map((p) => (p.start > date ? { ...p, status: '已取消' } : p));
  assert.equal(periodsAfterCancel(before, cancelled, date), null);
  assert.notEqual(periodsAfterCancel(before, cancelled.map((p, i) => (i === 0 ? { ...p, status: '異常狀態' } : p)), date), null);
  assert.notEqual(periodsAfterCancel(before, cancelled.map((p, i) => (i === 0 ? { ...p, status: '未入帳' } : p)), date), null);
  assert.notEqual(periodsAfterCancel(before.map((p, i) => (i === 2 ? { ...p, status: '未知' } : p)), cancelled.map((p, i) => (i === 2 ? { ...p, status: '未知' } : p)), date), null);
});

test('tenantFeedbackFlow：承租人送出當下沒看到已送出就失敗', async () => {
  await assert.rejects(tenantFeedbackFlow({ journey: { tenantSawDone: false } }), /表單沒有收起/);
  await assert.rejects(tenantFeedbackFlow({ journey: {} }), /沒有出現「已送出報修」/);
  assert.match((await tenantFeedbackFlow({ journey: { tenantSawDone: true } })).detail, /已送出報修/);
});

// 必驗檢查清單（獨立於 CHECKS）：實際註冊的檢查少一項或多一項就紅。
const REQUIRED_LEASE_CHECKS = [
  '下載已簽 PDF',
  '案件生命週期：生效後自動建立押金與應收',
  '案件生命週期：入住點交',
  '案件生命週期：承租人自己報修，屋主收到通知',
  '案件生命週期：承租人送出報修後看到已送出',
  '案件生命週期：報修處理',
  '案件生命週期：收租登錄',
  '案件生命週期：退租取消後再發起',
  '案件生命週期：取消終止日之後的應收',
  '案件生命週期：超收記預收租金',
  '案件生命週期：退租到結案',
];

const VALID_CONTRACT_RESPONSE = {
  status: 200,
  body: { data: { fields: { tenantEmail: 'tenant01@example.com', rent: 18000, deposit: 36000, startDate: '2027-02-01', endDate: '2028-01-31' } } },
};

async function runWithFakeFlows({ lease = { caseId: 'K1', contractId: 'C1' }, afterResult = { ok: true }, failFlows = [] } = {}) {
  const results = [{ name: '生效', ...afterResult }];
  const names = [];
  const called = [];
  const failSet = new Set(failFlows);
  const flows = Object.fromEntries(
    Object.keys(CHECKS).map((key) => [
      key,
      async () => {
        called.push(CHECKS[key]);
        if (failSet.has(key)) throw new Error(`模擬失敗：${key}`);
        return { detail: 'ok' };
      },
    ]),
  );
  await registerLeaseChecks({
    check: async (name, fn, requires) => {
      names.push(name);
      await runCheck(results, name, fn, { requires });
    },
    after: '生效',
    lease: () => lease,
    ownerPage: () => fakePage().page,
    signInAs: async () => fakePage().page,
    get: async (_page, path) => (path.startsWith('/api/contracts/') ? VALID_CONTRACT_RESPONSE : { status: 200, body: { data: [] } }),
    post: async () => ({ status: 201, body: { data: {} } }),
    readFile: async () => Buffer.alloc(0),
    isPdf: () => false,
    flows,
  });
  return { results: results.slice(1), names, called };
}

test('必驗檢查清單：實際註冊的檢查與必驗清單一致，少一項或多一項就紅', async () => {
  const allOk = await runWithFakeFlows();
  assert.deepEqual(allOk.names, REQUIRED_LEASE_CHECKS);
  assert.deepEqual(Object.values(CHECKS), REQUIRED_LEASE_CHECKS);
  assert.ok(allOk.results.every((r) => r.ok && !r.skipped));
  assert.deepEqual(allOk.called, REQUIRED_LEASE_CHECKS);
});

test('registerLeaseChecks：前置失敗或這次沒驗時，所有相依項目都標成沒做，不會顯示通過', async () => {
  const byName = (results) => Object.fromEntries(results.map((r) => [r.name, r]));

  // 「生效」沒通過：全部略過且算失敗，沒有任何流程被執行
  const blocked = await runWithFakeFlows({ lease: null, afterResult: { ok: false } });
  assert.ok(blocked.results.every((r) => !r.ok && r.skipped));
  assert.deepEqual(blocked.called, []);

  // 「生效」這次沒驗（例如額度滿）：全部傳遞成這次沒驗，不執行、不顯示通過
  const unverified = await runWithFakeFlows({ lease: null, afterResult: { ok: false, unverified: true } });
  assert.ok(unverified.results.every((r) => !r.ok && r.unverified));
  assert.deepEqual(unverified.called, []);

  // 沒有驗收案件：全部判失敗
  const noCase = await runWithFakeFlows({ lease: null, afterResult: { ok: true } });
  assert.equal(noCase.results[0].detail, ACCEPTANCE_NO_CASE);
  assert.ok(noCase.results.every((r) => !r.ok && !r.unverified));

  // 承租人報修失敗 → 送出回饋必須標成沒做（skipped），不執行、不顯示通過
  const rTenant = await runWithFakeFlows({ failFlows: ['tenantRepair'] });
  const mTenant = byName(rTenant.results);
  assert.equal(mTenant[CHECKS.tenantFeedback].ok, false);
  assert.equal(mTenant[CHECKS.tenantFeedback].skipped, true);
  assert.ok(!rTenant.called.includes(CHECKS.tenantFeedback));
  assert.equal(mTenant[CHECKS.repair].ok, true);

  // 入住點交失敗 → 退租相關 4 項（restart、cancelPeriods、prepaid、settle）都標成沒做
  const rMoveIn = await runWithFakeFlows({ failFlows: ['moveIn'] });
  const mMoveIn = byName(rMoveIn.results);
  for (const dep of [CHECKS.restart, CHECKS.cancelPeriods, CHECKS.prepaid, CHECKS.settle]) {
    assert.equal(mMoveIn[dep].ok, false, `${dep} 不得顯示通過`);
    assert.equal(mMoveIn[dep].skipped, true, `${dep} 必須標成略過未做`);
    assert.ok(!rMoveIn.called.includes(dep), `${dep} 不得被執行`);
  }
  assert.equal(mMoveIn[CHECKS.receipt].ok, true);

  // 退租取消後再發起失敗 → cancelPeriods、prepaid、settle 必須標成沒做
  const rRestart = await runWithFakeFlows({ failFlows: ['restart'] });
  const mRestart = byName(rRestart.results);
  for (const dep of [CHECKS.cancelPeriods, CHECKS.prepaid, CHECKS.settle]) {
    assert.equal(mRestart[dep].ok, false);
    assert.equal(mRestart[dep].skipped, true);
    assert.ok(!rRestart.called.includes(dep));
  }

  // 取消應收期別失敗 → prepaid、settle 必須標成沒做
  const rCancel = await runWithFakeFlows({ failFlows: ['cancelPeriods'] });
  const mCancel = byName(rCancel.results);
  for (const dep of [CHECKS.prepaid, CHECKS.settle]) {
    assert.equal(mCancel[dep].ok, false);
    assert.equal(mCancel[dep].skipped, true);
    assert.ok(!rCancel.called.includes(dep));
  }
});

test('送簽守門：demo-acceptance.mjs 一定經畫面 sendOnScreen 送簽，不得改回直接打 /send API', async () => {
  const main = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8');
  assert.match(main, /import\s*\{[^}]*\bsendOnScreen\b[^}]*\}\s*from\s*['"]\.\/demo-acceptance-lifecycle\.mjs['"]/);
  assert.match(main, /send:\s*\([^)]*\)\s*=>\s*sendOnScreen\(/);
  assert.doesNotMatch(main, /(?:apiPost|apiPostJson|request\.post|fetch)\([^)]*\/api\/contracts\/[^)]*\/send/);

  // sendOnScreen 本身必須真的開合約頁、按「送簽」與確認視窗的「確認送簽」，並等 POST /api/contracts/:id/send
  const makeRes = (method, url, status = 200, body = { data: { id: 'C1' } }) => ({
    request: () => ({ method: () => method }),
    url: () => url,
    status: () => status,
    json: async () => body,
  });
  const { page, log } = fakePage({
    response: {
      good: makeRes('POST', 'https://demo.example/api/contracts/C1/send', 200, { data: { ok: true } }),
      bad: [
        makeRes('GET', 'https://demo.example/api/contracts/C1/send'),
        makeRes('POST', 'https://demo.example/api/contracts/C2/send'),
        makeRes('POST', 'https://demo.example/api/contracts/C1/resend'),
      ],
    },
  });
  const out = await sendOnScreen(page, 'C1');
  assert.deepEqual(out, { status: 200, body: { data: { ok: true } } });
  const at = (needle) => log.findIndex((l) => l.includes(needle));
  assert.ok(at('goto(/contracts/C1)') >= 0);
  assert.ok(at(UI.contract.send) > at('goto(/contracts/C1)'));
  assert.ok(at(UI.contract.confirmSend) > at(UI.contract.send));
  assert.ok(at('waitForResponse') >= 0);
});

test('故意弄壞條件清單守門：畫面送簽與 11 項租期流程各自至少登記一個條件且對應現有 API（只守清單，不取代實際執行驗證流程會失敗）', async () => {
  const allTargets = [SEND_ON_SCREEN_CHECK, ...REQUIRED_LEASE_CHECKS];
  const covered = new Set(LEASE_FAULTS.map((f) => f.check));
  for (const target of allTargets) {
    assert.ok(covered.has(target), `缺少「${target}」的故意弄壞條件`);
  }
  for (const f of LEASE_FAULTS) {
    assert.ok(allTargets.includes(f.check), `未知的檢查名稱：${f.check}`);
    assert.ok(typeof f.what === 'string' && f.what.length > 0, `${f.check} 缺少條件說明`);
    assert.ok(['GET', 'POST', 'PATCH', 'DELETE'].includes(f.method), `${f.check} HTTP 方法不合法：${f.method}`);
    assert.ok(f.pattern instanceof RegExp, `${f.check} 缺少攔截樣式`);
    assert.equal(typeof f.handle, 'function', `${f.check} 缺少攔截處理函式`);
    assert.match(f.samplePath, f.pattern, `${f.check} samplePath 與 pattern 不符`);
    // 對應到實際存在的 Next.js API route 檔，避免路徑寫錯或過時
    const routeFile = join(
      ROOT,
      'src/app',
      f.samplePath
        .replace(/^\/api\/contracts\/[^/]+/, 'api/contracts/[id]')
        .replace(/^\/api\/tenant\/cases\/[^/]+/, 'api/tenant/cases/[id]')
        .replace(/^\/api\/cases\/[^/]+\/inspections\/[^/]+/, 'api/cases/[id]/inspections/[inspectionId]')
        .replace(/^\/api\/cases\/[^/]+/, 'api/cases/[id]'),
      'route.ts',
    );
    assert.ok(existsSync(routeFile), `${f.check} 的攔截路徑找不到對應的 API 檔：${routeFile}`);
  }

  // 抽驗三個條件處理函式的回應格式（只驗條件本身，各流程是否真會失敗由本機／CI 故意弄壞執行驗證）
  const pdfFault = LEASE_FAULTS.find((f) => f.check === CHECKS.pdf);
  let pdfFulfilled = null;
  await pdfFault.handle({ fulfill: (arg) => { pdfFulfilled = arg; } });
  assert.equal(isPdf(Buffer.from(pdfFulfilled.body)), false);

  const openedFault = LEASE_FAULTS.find((f) => f.check === CHECKS.opened);
  let openedFulfilled = null;
  await openedFault.handle({
    fetch: async () => ({ json: async () => ({ data: { periods: YEAR.map((p) => ({ ...p })) } }) }),
    fulfill: async (arg) => { openedFulfilled = arg; },
  });
  assert.notEqual(periodMismatch(openedFulfilled.json.data.periods, { startDate: '2027-01-27', endDate: '2027-05-10', rent: 18000 }), null);

  const fbFault = LEASE_FAULTS.find((f) => f.check === CHECKS.tenantFeedback);
  let fetched = false;
  let fbFulfilled = null;
  await fbFault.handle({
    fetch: async () => { fetched = true; },
    fulfill: async (arg) => { fbFulfilled = arg; },
  });
  assert.equal(fetched, true, 'tenantFeedback 的故意弄壞條件必須先讓報修送進伺服器，只讓前端收錯而不顯示提示');
  assert.equal(fbFulfilled.status, 500);
});

test('沒涵蓋例子與摘要同步：8 個例子分「做好了、這次沒驗」與「產品還沒做」，與 docs/deployment.md 一致且兩個數字傳給 renderSummary', () => {
  const expectedIds = ['F05-C04 E03', 'F06-C04 E04', 'F06-C03 E02', 'F06-C04 E03', 'F06-C04 E06', 'F06-C05 E04', 'F06-C03 E03', 'F06-C03 E04'];
  assert.deepEqual(UNCOVERED_LEASE_EXAMPLES.map((e) => e.id), expectedIds);
  for (const ex of UNCOVERED_LEASE_EXAMPLES) {
    assert.ok(['not_verified', 'not_built'].includes(ex.status), `${ex.id} 缺少明確狀態分類`);
  }
  assert.deepEqual(uncoveredCounts(), { notVerified: 3, notBuilt: 5 });

  // 明確鎖住容易寫反的項目（F06-C04 E04 產品已擋下，#1746）
  const e04 = UNCOVERED_LEASE_EXAMPLES.find((e) => e.id === 'F06-C04 E04');
  assert.equal(e04?.status, 'not_verified');
  assert.equal(e04?.ticket, 1746);
  assert.match(e04?.note ?? '', /產品已擋下，這次沒從畫面驗/);

  const doc = readFileSync(join(ROOT, 'docs/deployment.md'), 'utf8');
  assert.ok(doc.includes('產品已擋下，這次沒從畫面驗（#1746'));
  assert.ok(doc.includes('做好了、這次沒驗 3 個；產品還沒做 5 個'));
  for (const ex of UNCOVERED_LEASE_EXAMPLES) {
    assert.ok(doc.includes(ex.id), `docs/deployment.md 缺少未涵蓋例子 ${ex.id}`);
    if (ex.ticket) assert.ok(doc.includes(`#${ex.ticket}`), `docs/deployment.md 缺少 ${ex.id} 的票號 #${ex.ticket}`);
  }
  const main = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8');
  assert.match(main, /renderSummary\(results,\s*ORIGIN,\s*\{\s*uncovered:\s*uncoveredCounts\(\)\s*\}\)/);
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
