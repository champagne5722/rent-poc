// 部署後驗收的委託終止與屋主推進修繕（#1188）：選案件的規則、流程順序、完成條件、資料用完時判失敗，以及「驗收腳本的字串對得上畫面的字串」。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXTURE_HINT, NO_REPAIR_CASE, PAGER, NO_REPAIR_RECORD, NO_TERMINABLE_CASE, ownerRepairFlow, pickManagedLease, pickReportedRepair, pickTerminableCase, REPAIR_PREFIX, terminateFlow, UI, viewButtonName } from './demo-acceptance-mandate.mjs';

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
          if (String(prop) === 'count') return Promise.resolve(1);
          if (String(prop) === 'getAttribute') return Promise.resolve(null);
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

// ---- #1419：目標不在修繕清單第一頁時，翻頁找到它 ----
// 會翻頁的假畫面：pages 是每一頁上有的「查看」按鈕名稱。只模擬這一支流程用到的元件：
// 查看按鈕（getByRole button）、分頁的「下一頁」（getByTitle）、其餘的點擊只記錄。
function paginatedPage(pages) {
  const log = [];
  let current = 0;
  const onPage = (name) => pages[current].includes(name);
  const button = (name) => {
    const target = { first: () => target };
    return Object.assign(target, {
      count: async () => (name instanceof RegExp ? pages[current].filter((n) => name.test(n)).length : onPage(name) ? 1 : 0),
      waitFor: async () => {
        if (!(name instanceof RegExp ? pages[current].some((n) => name.test(n)) : onPage(name))) throw new Error(`locator.waitFor: Timeout exceeded. waiting for getByRole('button', { name: ${String(name)} })`);
      },
      click: async () => {
        log.push(`click:${String(name)}@${current + 1}`);
        if (!onPage(name)) throw new Error(`locator.click: Timeout 15000ms exceeded. waiting for getByRole('button', { name: '${String(name)}' }).first()`);
      },
    });
  };
  const next = {
    count: async () => 1,
    getAttribute: async () => (current >= pages.length - 1 ? 'true' : 'false'),
    click: async () => {
      log.push('click:下一頁');
      if (current < pages.length - 1) current += 1;
    },
  };
  const noop = () => ({ click: async () => log.push('click'), waitFor: async () => {}, getByRole: () => ({ click: async () => log.push('click') }) });
  const page = {
    goto: async (path) => log.push(`goto:${path}`),
    locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
    getByRole: (role, opts) => (role === 'button' && opts?.name !== UI.ownerRepair.start ? button(opts.name) : noop()),
    getByTitle: (text) => (text === PAGER.next ? next : { count: async () => 0 }),
  };
  return { page, log, at: () => current + 1 };
}
const repairApi = (target) => ({
  cases: async () => res({ data: [lease()] }),
  hostRepairs: async () => res({ data: [view({ id: 'R19', description: target })] }),
  ownerRepairs: async () => res({ data: [view({ id: 'R19', description: target })], meta: { canOwnerHandle: true } }),
});

test('ownerRepairFlow：目標在第 2 頁時，翻到第 2 頁才按「查看」（#1419）', async () => {
  const target = `${REPAIR_PREFIX}19：水龍頭滴水`;
  const first = Array.from({ length: 20 }, (_, i) => viewButtonName(`${REPAIR_PREFIX}${String(41 - i)}：水龍頭滴水`));
  const { page, log, at } = paginatedPage([first, [viewButtonName(target)]]);
  await ownerRepairFlow({ ownerPage: page, api: repairApi(target), poll: FAST }).catch((e) => {
    if (!/不是處理中/.test(e.message)) throw e;
  });
  assert.equal(at(), 2);
  assert.ok(log.indexOf('click:下一頁') >= 0, '沒有翻頁');
  assert.ok(log.indexOf('click:下一頁') < log.findIndex((l) => l.startsWith(`click:${viewButtonName(target)}`)));
});

test('ownerRepairFlow：目標在第 1 頁時不翻頁，照舊（#1419）', async () => {
  const target = `${REPAIR_PREFIX}30：水龍頭滴水`;
  const { page, log } = paginatedPage([[viewButtonName(target)], [viewButtonName('別頁')]]);
  await ownerRepairFlow({ ownerPage: page, api: repairApi(target), poll: FAST }).catch((e) => {
    if (!/不是處理中/.test(e.message)) throw e;
  });
  assert.ok(!log.includes('click:下一頁'));
  assert.ok(log.some((l) => l.startsWith(`click:${viewButtonName(target)}@1`)));
});

test('ownerRepairFlow：每一頁都找不到目標時，翻到最後一頁就停，失敗訊息仍寫出等的是哪個元件（#1355 不變）', async () => {
  const target = `${REPAIR_PREFIX}19：水龍頭滴水`;
  const { page, log } = paginatedPage([[viewButtonName('甲')], [viewButtonName('乙')], [viewButtonName('丙')]]);
  await assert.rejects(ownerRepairFlow({ ownerPage: page, api: repairApi(target), poll: FAST }), (e) => /waiting for getByRole\('button'/.test(e.message) && e.message.includes(target));
  assert.equal(log.filter((l) => l === 'click:下一頁').length, 2);
});

// 這組測試在 CI 不安裝套件時執行，所以不 require antd；對照的是原始檔寫的事實：
// 畫面用 antd 繁中語系，修繕清單用的表格不覆寫分頁器的文字、每頁 LIST_PAGE_SIZE 筆。
test('畫面的分頁器用 antd 繁中語系且不覆寫文字；修繕清單用 ListTable，每頁 20 筆、只有一頁時隱藏分頁器', () => {
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');
  const provider = read('src/components/AppConfigProvider.tsx');
  assert.match(provider, /import zhTW from 'antd\/locale\/zh_TW'/);
  assert.match(provider, /<ConfigProvider locale=\{zhTW\}/);
  const listTable = read('src/components/page/ListTable.tsx');
  const pagination = listTable.slice(listTable.indexOf('pagination={{'), listTable.indexOf('}}', listTable.indexOf('pagination={{')));
  assert.ok(pagination.includes('pageSize: LIST_PAGE_SIZE'));
  assert.ok(pagination.includes('hideOnSinglePage: true'));
  assert.ok(!/\blocale\b/.test(pagination), '分頁器的文字不得在 ListTable 覆寫，否則「下一頁」不再是語系的值');
  assert.match(listTable, /export const LIST_PAGE_SIZE = 20;/);
  const repairList = read('src/components/repairs/RepairList.tsx');
  assert.match(repairList, /import ListTable from '@\/components\/page\/ListTable'/);
  assert.match(repairList, /<ListTable<RepairView>/);
});

test('FIXTURE_HINT 寫出補資料的 workflow 與目標數的常數', () => {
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
