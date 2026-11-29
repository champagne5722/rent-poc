// 修繕的動作：承租人報修、建立與處理修繕紀錄。
import { ALL_ROLES, ALL_STATES, OPERATING, WRITE_ROLES, type ActionRule } from './rules';

export const repairActions = {
  // 承租人報修：承租人與共同承租人的修繕權限只有報修。
  'repair.report': {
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
  // 建立與處理修繕紀錄：代管案件的屋主是，代管業者限委託範圍修繕。
  'repair.manage': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], master_lease: ['lessor'], lease_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'repair',
  },
  // 讀修繕紀錄（MIL-133）：主辦組織全部角色，與出租人、承租人、共同承租人。轉租案件的所有權人讀不到。結案後仍可讀。
  // 內部備註另在資料庫用政策擋：承租人與共同承租人讀不到。
  'repair.read': {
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
  // 記一筆「已轉知屋主」（MIL-133 決定 7）：只有代管案件的主辦組織（代管業者）。
  // 委託範圍不含修繕時，業者不能處理修繕（repair.manage 被拒），但能記下收到報修並已轉知屋主。
  // 不是代操作：它不替屋主做任何事，只記錄業者自己做了什麼，所以不查委託範圍。
  'repair.forward': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { lease_managed: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
