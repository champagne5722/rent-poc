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
  // 記錄點交證明在系統外完成（MIL-254）：退租點交確認後，線上的證明簽不成時的出口。只有主辦組織的 admin、staff，案件在退租中。
  // relations 空：屋主、承租人與別的組織都不能寫。onBehalfScope 是 null：這是主辦組織自己的記錄，不是代屋主操作。
  // hostRoles 含租賃自管，只為了讓 route 能回 not_applicable（409）：自管案件由雙方確認，沒有點交證明。
  'inspection_certificate.record_external': {
    scope: 'case',
    effect: 'write',
    states: ['move_out'],
    hostRoles: { lease_self_managed: WRITE_ROLES, master_lease: WRITE_ROLES, lease_managed: WRITE_ROLES, sublease: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
  // 讀系統外完成的紀錄全文（備註）與下載掃描檔（MIL-254）：只有主辦組織的成員，含 viewer。結案後仍可讀。
  // 承租人與出租人在點交資料看得到「證明在系統外完成」與完成日期，那是點交 API 的白名單欄位，不走這個動作。
  'inspection_certificate.read_external': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { lease_self_managed: ALL_ROLES, master_lease: ALL_ROLES, lease_managed: ALL_ROLES, sublease: ALL_ROLES },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
