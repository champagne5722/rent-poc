// 部署後驗收：委託終止，以及「委託終止後由屋主接手，屋主推進修繕」（#1188，接 #1045 與 #1083）。
// 兩項都用種子備好的驗收專用資料（src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts）：
// - 委託終止：代管業者（驗收專用，管理員 xu.manager@example.com）名下生效中的委託管理案件，每次驗收用掉一件（終止不能復原）。
// - 屋主推進修繕：同一家業者名下一件已終止委託之下的租賃案件。委託終止時案件由屋主（su@example.com）接手（#1594），業者讀不到；
//   每次驗收用掉一筆「已報修」的修繕（屋主按「開始處理」，狀態變成處理中）。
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
    start: '開始處理',
    startConfirm: '確認開始',
  },
};

/** 驗收專用的報修內容固定開頭，與種子的 ACCEPTANCE_REPAIR_PREFIX 相同。 */
export const REPAIR_PREFIX = '修繕';

// 補示範資料補到「還能用的有 ACCEPTANCE_TERMINATION_COUNT、ACCEPTANCE_REPAIR_COUNT 件」為止，不用先改數字；剩下不到下限時 ci-deploy 會自動啟動（#1340）
export const FIXTURE_HINT = '到 GitHub Actions 執行 demo-backfill（分支 demo）補驗收專用的委託案件，補到還能用的有 src/lib/demo-seed/mock-data/seed/acceptance-mandate.ts 的 ACCEPTANCE_TERMINATION_COUNT 與 ACCEPTANCE_REPAIR_COUNT 件為止（docs/deployment.md「補示範資料」）';

export const NO_TERMINABLE_CASE = `驗收專用的委託管理案件已用完，或示範站還沒補：${FIXTURE_HINT}`;
export const NO_REPAIR_CASE = `驗收專用、由屋主接手的租賃案件還沒補：${FIXTURE_HINT}`;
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

/** 委託終止後由屋主接手的租賃案件：在屋主的案件列表裡，生效中、由屋主經手。 */
export function pickHandedOverLease(rows) {
  return (Array.isArray(rows) ? rows : []).find((c) => c?.caseKind === 'lease' && c?.state === 'active' && c?.isHost !== false) ?? null;
}

const reportedRepairs = (views) => repairRecords(views).filter((r) => r.state === 'reported' && String(r.description ?? '').startsWith(REPAIR_PREFIX));

/** 驗收專用、還是「已報修」的修繕。 */
export function pickReportedRepair(views) {
  return reportedRepairs(views)[0] ?? null;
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
 * 屋主推進修繕（#1594 起）：委託終止後案件由屋主經手，所以屋主在案件頁開「點交與修繕」，在那一筆修繕按「開始處理」並確認。
 * 完成條件是屋主讀到這筆修繕是處理中，而且業者讀不到這件案件的修繕（404）。
 * api.cases()、api.ownerRepairs(caseId)：屋主組織的身分讀案件列表與 GET /api/cases/[id]/repairs。api.hostRepairs(caseId)：同一支 API，用業者的身分。
 * onRemaining(n)（選填）：先數剩幾筆已報修的驗收專用修繕（用完時是 0），再取修繕；用完時照樣先呼叫再失敗（#1340）。
 */
export async function ownerRepairFlow({ ownerPage, api, poll, onRemaining }) {
  const lease = pickHandedOverLease(ok(await api.cases(), '案件列表')?.data);
  if (!lease) throw new Error(NO_REPAIR_CASE);
  const list = ok(await api.ownerRepairs(lease.id), '屋主端修繕列表');
  const reported = reportedRepairs(list?.data);
  onRemaining?.(reported.length);
  const repair = reported[0];
  if (!repair) throw new Error(NO_REPAIR_RECORD);
  // 修繕列表必須標示屋主能處理，否則畫面不會出現處理按鈕
  if (list?.meta?.canManage !== true) throw new Error('屋主端的修繕列表沒有標示屋主能處理（meta.canManage 不是 true）：這件案件還沒有由屋主接手');
  const hostRead = await api.hostRepairs(lease.id);
  if (hostRead.status !== 404) throw new Error(`委託終止後，業者讀這件案件的修繕回應 ${hostRead.status}，不是 404`);

  await ownerPage.goto(`/cases/${lease.id}`);
  await ownerPage.locator('h1').first().waitFor({ timeout: 20_000 });
  await ownerPage.getByRole('tab', { name: UI.ownerRepair.tab, exact: true }).click();
  await ownerPage.getByRole('listitem').filter({ hasText: repair.description }).getByRole('button', { name: UI.ownerRepair.start, exact: true }).click();
  await ownerPage.getByRole('alertdialog').getByRole('button', { name: UI.ownerRepair.startConfirm, exact: true }).click();

  await waitUntil(
    async () => repairRecords(ok(await api.ownerRepairs(lease.id), '修繕列表')?.data).find((r) => r.id === repair.id)?.state === 'in_progress',
    () => '畫面按了開始處理，但讀到的修繕狀態不是處理中',
    poll,
  );
  return { remaining: reported.length, detail: `屋主已把報修推進成處理中，業者讀不到；驗收前還有 ${reported.length} 筆` };
}
