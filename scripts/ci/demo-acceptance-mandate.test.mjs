// 部署後驗收的委託終止與屋主推進修繕（#1188）：選案件的規則、流程順序、完成條件、資料用完時判失敗，以及「驗收腳本的字串對得上畫面的字串」。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXTURE_HINT, NO_REPAIR_CASE, NO_REPAIR_RECORD, NO_TERMINABLE_CASE, ownerRepairFlow, pickManagedLease, pickReportedRepair, pickTerminableCase, REPAIR_PREFIX, terminateFlow, UI, viewButtonName } from './demo-acceptance-mandate.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const FAST = { timeoutMs: 20, intervalMs: 1, sleep: async () => {}, now: ((t) => () => (t += 10))(0) };

function fakePage() {
  const log = [];
  const make = (path) =>
    new Proxy(() => {}, {
      get(_t, prop) {
        if (prop === 'then') return undefined;
        return (...args) => {
          const entry = `${path}.${String(prop)}(${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(',')})`;
          log.push(entry);
          return ['click', 'fill', 'waitFor', 'goto'].includes(String(prop)) ? Promise.resolve() : make(entry);
        };
      },
    });
  return { page: make('page'), log };
}
const res = (body, status = 200) => ({ status, body });
const mandate = (over = {}) => ({ id: 'M1', caseKind: 'management', state: 'active', isHost: true, ...over });
const lease = (over = {}) => ({ id: 'L1', caseKind: 'lease', state: 'active', isHost: true, ...over });
const view = (over = {}) => ({ record: { id: 'R1', kind: 'repair', state: 'reported', description: `${REPAIR_PREFIX}01：水龍頭滴水`, ...over } });

test('pickTerminableCase：只取業者主辦、生效中的委託管理案件', () => {
  assert.equal(pickTerminableCase([lease(), mandate({ id: 'M0', state: 'terminated' }), mandate({ id: 'M2', isHost: false }), mandate()]).id, 'M1');
  assert.equal(pickTerminableCase([mandate({ state: 'terminated' })]), null);
  assert.equal(pickTerminableCase(null), null);
});

test('pickManagedLease 與 pickReportedRepair：只取生效中的租賃案件與驗收專用、已報修的修繕', () => {
  assert.equal(pickManagedLease([mandate(), lease({ state: 'closed' }), lease()]).id, 'L1');
  assert.equal(pickReportedRepair([view({ state: 'in_progress' }), view({ id: 'R2', description: '別人建的報修' }), view({ id: 'R3' })]).id, 'R3');
  assert.equal(pickReportedRepair([view({ state: 'completed' })]), null);
});

test('viewButtonName：與列表的「查看」按鈕名稱相同，超過 20 字時截斷加刪節號', () => {
  assert.equal(viewButtonName('水龍頭滴水'), '查看修繕紀錄：水龍頭滴水');
  assert.equal(viewButtonName('一'.repeat(25)), `查看修繕紀錄：${'一'.repeat(20)}…`);
});

test('terminateFlow：沒有生效中的委託管理案件時判失敗（不略過），訊息寫出補資料的做法', async () => {
  const { page } = fakePage();
  await assert.rejects(terminateFlow({ page, api: { cases: async () => res({ data: [mandate({ state: 'terminated' })] }) }, poll: FAST }), (e) => e.message === NO_TERMINABLE_CASE && e.message.includes('demo-backfill'));
});

test('terminateFlow：開案件頁，在「終止委託」區按鈕、填原因、確認；案件讀回不是 terminated 時失敗', async () => {
  const { page, log } = fakePage();
  const api = { cases: async () => res({ data: [mandate()] }), caseDetail: async () => res({ data: { case: { state: 'active' } } }) };
  await assert.rejects(terminateFlow({ page, api, poll: FAST }), /不是 terminated/);
  assert.ok(log[0].includes('/cases/M1'));
  const at = (needle) => log.findIndex((l) => l.includes(needle));
  assert.ok(at(UI.terminate.reasonLabel) > 0 && at(UI.terminate.reasonLabel) < at(UI.terminate.confirm));
  assert.match((await terminateFlow({ page, api: { ...api, caseDetail: async () => res({ data: { case: { state: 'terminated' } } }) }, poll: FAST })).detail, /terminated/);
});

test('ownerRepairFlow：沒有代管租賃案件、沒有已報修的修繕時各自判失敗', async () => {
  const { page: ownerPage } = fakePage();
  await assert.rejects(ownerRepairFlow({ ownerPage, api: { cases: async () => res({ data: [mandate()] }) }, poll: FAST }), (e) => e.message === NO_REPAIR_CASE);
  const api = { cases: async () => res({ data: [lease()] }), hostRepairs: async () => res({ data: [view({ state: 'in_progress' })] }) };
  await assert.rejects(ownerRepairFlow({ ownerPage, api, poll: FAST }), (e) => e.message === NO_REPAIR_RECORD);
});

test('ownerRepairFlow：屋主端沒有標示由屋主處理時失敗', async () => {
  const { page: ownerPage } = fakePage();
  const api = { cases: async () => res({ data: [lease()] }), hostRepairs: async () => res({ data: [view()] }), ownerRepairs: async () => res({ data: [view()], meta: { canOwnerHandle: false } }) };
  await assert.rejects(ownerRepairFlow({ ownerPage, api, poll: FAST }), /canOwnerHandle/);
});

test('ownerRepairFlow：屋主端與業者端有一邊不是處理中就失敗；兩邊都是處理中才通過', async () => {
  const { page: ownerPage, log } = fakePage();
  const base = { cases: async () => res({ data: [lease()] }) };
  const list = (state) => async () => res({ data: [view({ state })], meta: { canOwnerHandle: true } });
  const api = { ...base, hostRepairs: async () => res({ data: [view({ state: 'reported' })] }), ownerRepairs: list('in_progress') };
  await assert.rejects(ownerRepairFlow({ ownerPage, api, poll: FAST }), /不是處理中/);
  let n = 0;
  const hostAfter = async () => res({ data: [view({ state: n++ === 0 ? 'reported' : 'in_progress' })] });
  const done = await ownerRepairFlow({ ownerPage, api: { ...base, hostRepairs: hostAfter, ownerRepairs: list('in_progress') }, poll: { ...FAST, timeoutMs: 1000 } });
  assert.match(done.detail, /業者端讀到同一個狀態/);
  const at = (needle) => log.findIndex((l) => l.includes(needle));
  assert.ok(log[0].includes('/owner/cases/L1'));
  assert.ok(at(UI.ownerRepair.tab) < at(UI.ownerRepair.start) && at(UI.ownerRepair.start) < at(UI.ownerRepair.startConfirm));
});

// ---- #1340：先數剩幾件，用完時仍判失敗 ----
test('terminateFlow：先回報剩幾件生效中的委託管理案件（只算業者主辦、生效中）；用完時回報 0 再判失敗', async () => {
  const seen = [];
  const { page } = fakePage();
  const api = { cases: async () => res({ data: [mandate(), mandate({ id: 'M2' }), mandate({ id: 'M3', state: 'terminated' }), mandate({ id: 'M4', isHost: false }), lease()] }), caseDetail: async () => res({ data: { case: { state: 'terminated' } } }) };
  const out = await terminateFlow({ page, api, poll: FAST, onRemaining: (n) => seen.push(n) });
  assert.deepEqual(seen, [2]);
  assert.equal(out.remaining, 2);
  assert.match(out.detail, /驗收前還有 2 件/);
  const none = [];
  await assert.rejects(terminateFlow({ page, api: { cases: async () => res({ data: [mandate({ state: 'terminated' })] }) }, poll: FAST, onRemaining: (n) => none.push(n) }), (e) => e.message === NO_TERMINABLE_CASE);
  assert.deepEqual(none, [0]);
});

test('ownerRepairFlow：先回報剩幾筆驗收專用、已報修的修繕；用完時回報 0 再判失敗', async () => {
  const seen = [];
  const { page: ownerPage } = fakePage();
  const cases = async () => res({ data: [lease()] });
  const exhausted = { cases, hostRepairs: async () => res({ data: [view({ state: 'in_progress' }), view({ id: 'R9', description: '別人建的報修' })] }) };
  await assert.rejects(ownerRepairFlow({ ownerPage, api: exhausted, poll: FAST, onRemaining: (n) => seen.push(n) }), (e) => e.message === NO_REPAIR_RECORD);
  assert.deepEqual(seen, [0]);
  const some = [];
  const api = { cases, hostRepairs: async () => res({ data: [view(), view({ id: 'R2', description: `${REPAIR_PREFIX}02：水龍頭滴水` }), view({ id: 'R3', state: 'in_progress' })] }), ownerRepairs: async () => res({ data: [view()], meta: { canOwnerHandle: false } }) };
  await assert.rejects(ownerRepairFlow({ ownerPage, api, poll: FAST, onRemaining: (n) => some.push(n) }), /canOwnerHandle/);
  assert.deepEqual(some, [2]);
});

test('FIXTURE_HINT 寫出補資料的 workflow 與要加大的常數', () => {
  assert.match(FIXTURE_HINT, /demo-backfill/);
  assert.match(FIXTURE_HINT, /ACCEPTANCE_TERMINATION_COUNT/);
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
    assert.ok(SOURCE.includes(text), `src 裡找不到「${text}」，畫面可能改字了：同步改 scripts/ci/demo-acceptance-mandate.mjs 的 UI.${name}`);
  });
}

test('驗收專用報修的固定開頭與種子相同', () => {
  const seed = readFileSync(join(ROOT, 'src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts'), 'utf8');
  assert.ok(seed.includes(`ACCEPTANCE_REPAIR_PREFIX = '${REPAIR_PREFIX}'`));
});

test('驗收帳號的 email 與種子相同', () => {
  const seed = readFileSync(join(ROOT, 'src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts'), 'utf8');
  const script = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8');
  for (const [constant, key] of [['ACCEPTANCE_HOST_EMAIL', 'mandateHost'], ['ACCEPTANCE_OWNER_EMAIL', 'mandateOwner']]) {
    const email = seed.match(new RegExp(`${constant} = '([^']+)'`))?.[1];
    assert.ok(email, `種子沒有 ${constant}`);
    assert.ok(script.includes(`${key}: '${email}'`), `demo-acceptance.mjs 的 ${key} 要與種子的 ${constant} 相同`);
  }
});

test('驗收資料用完時判失敗，不是略過：demo-acceptance.mjs 沒有為這兩項回傳 skip', () => {
  const script = readFileSync(join(ROOT, 'scripts/ci/demo-acceptance.mjs'), 'utf8');
  const block = script.slice(script.indexOf('async function loginForMandate'), script.indexOf("await check('前台租屋頁的地圖載入完成'"));
  assert.ok(block.length > 0);
  assert.ok(!/skip\s*:/.test(block), '委託終止與屋主推進修繕不得回傳 { skip }');
});
