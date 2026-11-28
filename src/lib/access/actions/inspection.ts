// 入住與退租點交紀錄的動作：讀取、建立與送出（MIL-135，事實檔 F1）。
// 承租人的確認走 `inspection.confirm`（move-out.ts），這裡不含承租人的寫入。
import { ALL_ROLES, ALL_STATES, WRITE_ROLES, type ActionRule } from './rules';

export const inspectionActions = {
  // 讀點交紀錄：出租方、承租人、共同承租人與主辦組織全部角色。轉租案件的所有權人讀不到。結案後仍可讀。
  'inspection.read': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { lease_self_managed: ALL_ROLES, master_lease: ALL_ROLES, lease_managed: ALL_ROLES, sublease: ALL_ROLES },
    relations: {
      lease_self_managed: ['lessor', 'lessee', 'co_lessee'],
      master_lease: ['lessor', 'lessee', 'co_lessee'],
      lease_managed: ['lessor', 'lessee', 'co_lessee'],
      sublease: ['lessor', 'lessee', 'co_lessee'],
    },
    onBehalfScope: null,
  },
  // 建立、改草稿、送出、出租方補充：出租方，與委託範圍含點交的代管業者。承租人沒有這個動作，只有確認與補充。
  // 案件狀態放 active 與 move_out：入住點交只能在 active 建立（repository 檢查），但 move_out 時仍可補完草稿與補充。
  'inspection.record': {
    scope: 'case',
    effect: 'write',
    states: ['active', 'move_out'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], master_lease: ['lessor'], lease_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'inspection',
  },
} as const satisfies Record<string, ActionRule>;
