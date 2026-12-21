// 把附件二交給轉租案件的承租人與共同承租人的動作（#1053，條例第 29 條第 2 項）：讀交付狀態、重寄與取得連結轉交。
// 只有轉租案件的主辦組織（包租業者）有。次承租人用免登入連結，不經 authorize。屋主不是轉租的當事人，讀不到次承租人的 email。
import { ALL_ROLES, ALL_STATES, OPERATING, WRITE_ROLES, type ActionRule } from './rules';

export const subleaseConsentDeliveryActions = {
  // 讀交付狀態：主辦組織的全部角色。
  'sublease_consent_delivery.read': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: { sublease: ALL_ROLES },
    relations: {},
    onBehalfScope: null,
  },
  // 重寄與取得連結：送簽之後、結案之前。平台不能寄信時，業者要在對方簽名之前轉交，所以含簽署中。
  'sublease_consent_delivery.send': {
    scope: 'case',
    effect: 'write',
    states: ['signing', ...OPERATING],
    hostRoles: { sublease: WRITE_ROLES },
    relations: {},
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
