// 轉租簽約後通知屋主的動作（MIL-211 資料段二甲，條例第 29 條第 3 項）：讀通知狀態、補寄、記錄系統外的書面通知（MIL-259）。
// 只有轉租案件的主辦組織（包租業者）有。屋主（owner）、承租人與其他案件成員一律沒有：通知的內文含次承租人的姓名與通訊地址，
// 屋主只經 email 收到那一封法定的通知，在站內與資料庫都讀不到留存的內文。
import { ALL_ROLES, ALL_STATES, OPERATING, WRITE_ROLES, type ActionRule } from './rules';

export const subleaseOwnerNoticeActions = {
  // 讀通知狀態與留存的內文：主辦組織的全部角色。
  'sublease_owner_notice.read': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { sublease: ALL_ROLES },
    relations: {},
    onBehalfScope: null,
  },
  // 補寄：簽完之後、結案之前。簽完前沒有簽約這件事，結案後沒有進行中的義務。
  'sublease_owner_notice.send': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { sublease: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
  // 記錄系統外的書面通知（MIL-259）：通知屋主的第二種完成方式。簽完之後、結案之前，主辦組織的 admin 與 staff。
  // 憑證下載走 sublease_owner_notice.read（含 viewer）。屋主與承租人沒有任何入口讀備註與憑證。
  'sublease_owner_notice.record': {
    scope: 'case',
    effect: 'write',
    states: OPERATING,
    hostRoles: { sublease: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
