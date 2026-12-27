// 終止通知的動作（#1603，規格 #1585「終止通知」）。
import { ALL_ROLES, ALL_STATES, WRITE_ROLES, type ActionRule } from './rules';

export const terminationNoticeActions = {
  // 登記與更正：和發起退租同一種範圍（點交）。承租人沒有，承租人的通知由經手方代為登記。
  // 屋主只有代管案件：業者的委託範圍不含點交時由屋主登記，條件在 termination-notices/record.ts 判定（授權當下屋主的交易沒有組織脈絡，讀不到委託）。
  // 包租的屋主自己記包租結束是 #1604，這裡不開。狀態含退租中是給更正用的，第一次登記只在生效中（record.ts 與資料庫檢查）。
  'termination_notice.record': {
    scope: 'case',
    effect: 'write',
    states: ['active', 'move_out'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_managed: ['lessor'] },
    onBehalfScope: 'inspection',
  },
  // 讀：記錄方、契約另一方、委託的屋主與經手的組織。案件成員只讀得到有效那一筆的種類、日期與原因（route 過濾）。結案後仍可讀。
  'termination_notice.read': {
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
} as const satisfies Record<string, ActionRule>;
