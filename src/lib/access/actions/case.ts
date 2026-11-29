// 案件本身的動作：讀租期與狀態、案件清單、案件成員管理。
import { ALL_ROLES, ALL_STATES, OPEN, WRITE_ROLES, type ActionRule } from './rules';

export const caseActions = {
  // 讀租期與狀態：所有成員，含轉租案件的所有權人（P0-09 AC5）。
  'case.read_summary': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: {
      lease_self_managed: ALL_ROLES,
      master_lease: ALL_ROLES,
      lease_managed: ALL_ROLES,
      sublease: ALL_ROLES,
      management: ALL_ROLES,
    },
    relations: {
      lease_self_managed: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      master_lease: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      lease_managed: ['lessor', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      sublease: ['lessor', 'owner', 'lessee', 'co_lessee', 'practitioner', 'broker'],
      management: ['mandator', 'mandatary', 'practitioner'],
    },
    onBehalfScope: null,
  },
  // 案件成員管理：共同承租人、簽章人員、經紀業者的指派，承租人 email 更新（ADR-0023 決議 5）。
  'case_member.manage': {
    scope: 'case',
    effect: 'write',
    states: OPEN,
    hostRoles: {
      lease_self_managed: WRITE_ROLES,
      master_lease: WRITE_ROLES,
      lease_managed: WRITE_ROLES,
      sublease: WRITE_ROLES,
      management: WRITE_ROLES,
    },
    relations: {},
    onBehalfScope: null,
  },
  // 記錄系統外結算並結案（MIL-243）：結算中的租賃、包租、轉租案件，主辦組織的 admin、staff。承租人、屋主與別的組織都不能。
  // relations 空：別的組織的成員（例如代管案件的屋主）寫不進主辦組織的資料。onBehalfScope 是 null：
  // 委託終止後的結算中案件仍要能結案。hostRoles 含委託管理，只為了讓 route 能回 not_applicable（409）。委託管理沒有結算中，states 永遠不放行。
  'case.close': {
    scope: 'case',
    effect: 'write',
    states: ['settling'],
    hostRoles: {
      lease_self_managed: WRITE_ROLES,
      master_lease: WRITE_ROLES,
      lease_managed: WRITE_ROLES,
      sublease: WRITE_ROLES,
      management: WRITE_ROLES,
    },
    relations: {},
    onBehalfScope: null,
  },
  // 讀系統外結算紀錄與下載證明檔（MIL-243）：只有主辦組織的成員。屋主與承租人只看到案件已結案。
  // 紀錄在結案時寫入，所以任何狀態都能讀。viewer 能讀，與讀帳務相同。
  'case.read_settlement': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: {
      lease_self_managed: ALL_ROLES,
      master_lease: ALL_ROLES,
      lease_managed: ALL_ROLES,
      sublease: ALL_ROLES,
    },
    relations: {},
    onBehalfScope: null,
  },
  // 案件清單（MIL-115）：列出目前組織主辦的案件，加上自己是成員的別組織案件。所有角色可讀。
  // 清單內每一列能看到什麼，由 RLS 的成員讀取政策決定；進入單一案件另走 case.read_summary。
  'case.list': { scope: 'org', effect: 'read', orgRoles: ALL_ROLES },
} as const satisfies Record<string, ActionRule>;
