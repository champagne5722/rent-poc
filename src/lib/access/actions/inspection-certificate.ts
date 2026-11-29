// 點交證明的動作（MIL-138 段二，ADR-0051 決議 1）。命名用 inspection_certificate：handover 是移交包（ADR-0024）。
// 規則與點交紀錄的動作同一批人（inspection.read、inspection.record），分開登記是為了稽核與日後獨立調整。
import { ALL_ROLES, ALL_STATES, WRITE_ROLES, type ActionRule } from './rules';

export const inspectionCertificateActions = {
  // 讀點交證明與已簽 PDF：出租人、承租人、共同承租人與主辦組織全部角色。轉租案件的所有權人讀不到。結案後仍可讀。
  // 承租人與共同承租人只讀得到已送簽的證明（資料庫政策把關）。
  'inspection_certificate.read': {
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
  // 產出、送簽、作廢與撤回：出租人，與委託範圍含點交的代管業者。承租人沒有這個動作，只有簽署。
  // 案件在 active 或 move_out：入住點交的證明在 active 產出，退租點交的證明在 move_out 產出。
  'inspection_certificate.issue': {
    scope: 'case',
    effect: 'write',
    states: ['active', 'move_out'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: { lease_self_managed: ['lessor'], master_lease: ['lessor'], lease_managed: ['lessor'], sublease: ['lessor'] },
    onBehalfScope: 'inspection',
  },
} as const satisfies Record<string, ActionRule>;
