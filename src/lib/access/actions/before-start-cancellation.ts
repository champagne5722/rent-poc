// 起租前解除的動作（#1561，規格 #1554）。只有屋主自管的租賃案件；代管、包租與轉租由 #1564 加。
// 包租案件的主辦組織角色必須和自管租賃相同（動作表的規則，decide-access.test.ts），所以這裡列了包租；
// 包租案件送出時由 org.before_start_cancellation_blocker 擋下，回 not_applicable。
import { ALL_ROLES, ALL_STATES, WRITE_ROLES, type ActionRule } from './rules';

export const beforeStartCancellationActions = {
  // 送出、上傳紙本同意、登記不同意與收回。承租人沒有：他的同意是紙本，免登入連結由 #1588 加。
  // 起租日、點交與入帳的條件不在動作表，由 before-start-cancellation/record.ts 與資料庫檢查。
  'before_start_cancellation.manage': {
    scope: 'case',
    effect: 'write',
    states: ['active'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
  // 讀全部的解除與雙方簽名的掃描檔。結案後仍可讀。
  'before_start_cancellation.read': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { lease_self_managed: ALL_ROLES, master_lease: ALL_ROLES },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
