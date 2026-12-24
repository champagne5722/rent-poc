// 部署後驗收：委託終止，以及「業者不能代為處理修繕時，屋主推進同一筆修繕」（#1188，接 #1045 與 #1083）。
// 兩項都用種子備好的驗收專用資料（src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts）：
// - 委託終止：代管業者（驗收專用，管理員 xu.manager@example.com）名下生效中的委託管理案件，每次驗收用掉一件（終止不能復原）。
// - 屋主推進修繕：同一家業者名下一件已終止委託之下的代管租賃案件。委託已經無效，業者不能代為處理，由屋主（su@example.com）處理；
//   每次驗收用掉一筆「已報修」的修繕（屋主按「開始處理」，狀態變成處理中，業者端讀到同一個狀態）。
// 備好的資料用完，或驗收帳號還沒建，必須判失敗（不得略過）：失敗訊息寫出補資料的做法。
// 動作都經畫面按；只有「找出驗收專用的案件」與「讀回結果」走 API（和既有的驗收項目一樣只呼叫示範站自己的 API）。
// 本檔是獨立的 Node 模組，不 import 應用程式碼。page 與 api 由呼叫端傳入，所以單元測試能用假的。

import { repairRecords, waitUntil } from './demo-acceptance-lifecycle.mjs';

/** 畫面上的字。改畫面用字時，demo-acceptance-mandate.test.mjs 會失敗。 */
export const UI = {
  terminate: {
    title: '終止委託',
    reasonLabel: '終止原因（必填）',
    confirm: '確認終止',
    endedTitle: '委託已結束',
  },
  ownerRepair: {
    tab: '點交與修繕',
    view: '查看',
    viewMid: '修繕紀錄：',
    start: '開始處理',
    startConfirm: '確認開始',
  },
};

/**
 * 修繕列表的分頁器（antd 的 Table 分頁，字來自 AppConfigProvider 的 zh_TW 語系，不在 src 裡，所以不放進 UI）。
 * 「下一頁」是分頁器 li 的 title；到最後一頁時 aria-disabled 是 true。
 */
export const PAGER = { next: '下一頁' };

/** 驗收專用的報修內容固定開頭，與種子的 ACCEPTANCE_REPAIR_PREFIX 相同。 */
export const REPAIR_PREFIX = '修繕';

// 補示範資料補到「還能用的有 ACCEPTANCE_TERMINATION_COUNT、ACCEPTANCE_REPAIR_COUNT 件」為止，不用先改數字；剩下不到下限時 ci-deploy 會自動啟動（#1340）
export const FIXTURE_HINT = '到 GitHub Actions 執行 demo-backfill（分支 demo）補驗收專用的委託案件，補到還能用的有 src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts 的 ACCEPTANCE_TERMINATION_COUNT 與 ACCEPTANCE_REPAIR_COUNT 件為止（docs/deployment.md「補示範資料」）';

export const NO_TERMINABLE_CASE = `驗收專用的委託管理案件已用完，或示範站還沒補：${FIXTURE_HINT}`;
export const NO_REPAIR_CASE = `驗收專用的代管租賃案件還沒補：${FIXTURE_HINT}`;
export const NO_REPAIR_RECORD = `驗收專用的報修已用完：${FIXTURE_HINT}`;

const ok = (res, what) => {
  if (res.status !== 200) throw new Error(`${what}回應 ${res.status} ${String(res.body?.error ?? '').slice(0, 120)}`.trim());
  return res.body;
};

const terminableCases = (rows) => (Array.isArray(rows) ? rows : []).filter((c) => c?.caseKind === 'management' && c?.state === 'active' && c?.isHost !== false);

/** 業者組織的案件列表裡，生效中的委託管理案件。業者組織只有驗收專用的案件，所以第一件就是。 */
export function pickTerminableCase(rows) {
  return terminableCases(rows)[0] ?? null;
}

/** 代管租賃案件：生效中、業者主辦。 */
export function pickManagedLease(rows) {
  return (Array.isArray(rows) ? rows : []).find((c) => c?.caseKind === 'lease' && c?.state === 'active' && c?.isHost !== false) ?? null;
}

const reportedRepairs = (views) => repairRecords(views).filter((r) => r.state === 'reported' && String(r.description ?? '').startsWith(REPAIR_PREFIX));

/** 驗收專用、還是「已報修」的修繕。 */
export function pickReportedRepair(views) {
  return reportedRepairs(views)[0] ?? null;
}

/** 列表上「查看」按鈕的可存取名稱：與 RepairList 的 viewLabel 相同，內容超過 20 個字時截斷加刪節號。 */
export function viewButtonName(description) {
  const chars = [...String(description).trim().replace(/\s+/g, ' ')];
  const summary = chars.length <= 20 ? chars.join('') : `${chars.slice(0, 20).join('')}…`;
  return `${UI.ownerRepair.view}${UI.ownerRepair.viewMid}${summary}`;
}

/**
 * 委託終止：業者管理員在案件頁概況按「終止委託」，填原因並確認。完成條件是案件狀態讀回來是 terminated。
 * api.cases() 回 { status, body }（GET /api/cases）；api.caseDetail(id) 回 GET /api/cases/[id]。
 * onRemaining(n)（選填）：先數剩幾件能終止的（用完時是 0），再取案件；用完時照樣先呼叫再失敗（#1340）。
 */
export async function terminateFlow({ page, api, poll, onRemaining }) {
  const rows = terminableCases(ok(await api.cases(), '案件列表')?.data);
  onRemaining?.(rows.length);
  const target = rows[0];
  if (!target) throw new Error(NO_TERMINABLE_CASE);
  await page.goto(`/cases/${target.id}`);
  await page.locator('h1').first().waitFor({ timeout: 20_000 });
  const section = page.getByRole('region', { name: UI.terminate.title, exact: true });
  await section.getByRole('button', { name: UI.terminate.title, exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('textbox', { name: UI.terminate.reasonLabel }).fill('驗收：委託雙方協議終止');
  await dialog.getByRole('button', { name: UI.terminate.confirm, exact: true }).click();
  await page.getByRole('region', { name: UI.terminate.endedTitle, exact: true }).waitFor({ timeout: 30_000 });
  await waitUntil(
    async () => ok(await api.caseDetail(target.id), '案件')?.data?.case?.state === 'terminated',
    () => '畫面顯示委託已結束，但案件狀態不是 terminated',
    poll,
  );
  return { remaining: rows.length, detail: `委託已終止，案件狀態是 terminated；驗收前還有 ${rows.length} 件` };
}

/**
 * 修繕列表一頁 20 筆、新的在前、已處理的紀錄留在清單裡，所以驗收專用的修繕補得越多、用掉得越多，目標越可能落在後面的頁（#1419）。
 * 先等列表出現（任何一個「查看」按鈕），再從第 1 頁起找目標的「查看」按鈕，沒有就按「下一頁」，到最後一頁為止。
 * 找不到時回傳原本的按鈕：呼叫端的 click 逾時，失敗訊息照舊寫出等的是哪個元件（#1355）。不改清單的排序、每頁筆數與篩選。
 */
async function viewButtonOnSomePage(page, name) {
  const target = page.getByRole('button', { name }).first();
  await page.getByRole('button', { name: new RegExp(`^${UI.ownerRepair.view}${UI.ownerRepair.viewMid}`) }).first().waitFor({ timeout: 20_000 });
  const next = page.getByTitle(PAGER.next, { exact: true });
  while ((await target.count()) === 0) {
    if ((await next.count()) === 0 || (await next.getAttribute('aria-disabled')) === 'true') break;
    await next.click();
  }
  return target;
}

/**
 * 屋主推進修繕：屋主在自己的案件頁開修繕紀錄，按「開始處理」並確認。完成條件是屋主端與業者端讀到同一筆修繕的狀態都是處理中。
 * api.cases()：業者組織的案件列表。api.hostRepairs(caseId)、api.ownerRepairs(caseId)：GET /api/cases/[id]/repairs，分別用業者與屋主的身分。
 * onRemaining(n)（選填）：先數剩幾筆已報修的驗收專用修繕（用完時是 0），再取修繕；用完時照樣先呼叫再失敗（#1340）。
 */
export async function ownerRepairFlow({ ownerPage, api, poll, onRemaining }) {
  const lease = pickManagedLease(ok(await api.cases(), '案件列表')?.data);
  if (!lease) throw new Error(NO_REPAIR_CASE);
  const reported = reportedRepairs(ok(await api.hostRepairs(lease.id), '業者端修繕列表')?.data);
  onRemaining?.(reported.length);
  const repair = reported[0];
  if (!repair) throw new Error(NO_REPAIR_RECORD);
  // 屋主端的清單必須標示由屋主處理（業者不能代為處理），否則畫面不會出現處理按鈕
  const ownerList = ok(await api.ownerRepairs(lease.id), '屋主端修繕列表');
  if (ownerList?.meta?.canOwnerHandle !== true) throw new Error('屋主端的修繕列表沒有標示由屋主處理（meta.canOwnerHandle 不是 true）：業者仍能代為處理，或屋主不是這件案件的出租人');

  await ownerPage.goto(`/owner/cases/${lease.id}`);
  await ownerPage.locator('h1').first().waitFor({ timeout: 20_000 });
  await ownerPage.getByRole('tab', { name: UI.ownerRepair.tab, exact: true }).click();
  await viewButtonOnSomePage(ownerPage, viewButtonName(repair.description)).then((button) => button.click());
  await ownerPage.getByRole('button', { name: UI.ownerRepair.start, exact: true }).click();
  await ownerPage.getByRole('dialog').getByRole('button', { name: UI.ownerRepair.startConfirm, exact: true }).click();

  const stateOf = async (call) => repairRecords(ok(await call(lease.id), '修繕列表')?.data).find((r) => r.id === repair.id)?.state;
  await waitUntil(
    async () => (await stateOf(api.ownerRepairs)) === 'in_progress' && (await stateOf(api.hostRepairs)) === 'in_progress',
    () => '畫面按了開始處理，但屋主端或業者端讀到的修繕狀態不是處理中',
    poll,
  );
  return { remaining: reported.length, detail: `屋主已把報修推進成處理中，業者端讀到同一個狀態；驗收前還有 ${reported.length} 筆` };
}
