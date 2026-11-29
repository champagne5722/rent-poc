// 入住與退租點交紀錄的動作：讀取、建立與送出（MIL-135，事實檔 F1），退租的催告與視為完成（MIL-136）。
// 承租人的確認走 `inspection.confirm`（move-out.ts），這裡不含承租人的寫入。
import { ALL_ROLES, ALL_STATES, OPERATING, WRITE_ROLES, type ActionRule } from './rules';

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
  // 記催告（MIL-136，條例第 12 條第 1 項）：退租點交送出後，承租人不配合時，出租方定期限催告。只在 move_out。
  // 與 inspection.record 同一批人。承租人沒有。代管案件的業者是代操作，範圍 inspection。
  'inspection.demand_notice': {
    scope: 'case',
    effect: 'write',
    states: ['move_out'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], master_lease: ['lessor'], lease_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'inspection',
  },
  // 標記視為完成（MIL-136）：催告的所定期限屆至後，出租方標記依條例第 12 條第 1 項視為完成點交。只在 move_out。
  // 期限與催告由 repository 與資料庫的觸發器檢查，這裡只管誰能做。
  'inspection.deem_complete': {
    scope: 'case',
    effect: 'write',
    states: ['move_out'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], master_lease: ['lessor'], lease_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'inspection',
  },
  // 承租人新增補充紀錄（MIL-141）：承租人與共同承租人，含標示不同意。結算中也能補充，讓承租人在結算期間留下意見。
  // 與 inspection.confirm 分開：確認的案件狀態只有 active 與 move_out，也有主辦組織的角色。補充只給承租人，hostRoles 是空的。
  // 結案後（closed、aborted、terminated、expired）不在狀態內，一律拒絕。
  'inspection.supplement': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: {},
    relations: {
      lease_self_managed: ['lessee', 'co_lessee'],
      master_lease: ['lessee', 'co_lessee'],
      lease_managed: ['lessee', 'co_lessee'],
      sublease: ['lessee', 'co_lessee'],
    },
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
