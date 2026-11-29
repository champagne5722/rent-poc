// 委託人自己填自己的資料（MIL-212 資料段二，公告應記載事項第 15 點：戶籍地址、通訊地址、聯絡電話）。
// 只給委託管理案件的委託人（mandator）。主辦組織（受託的業者）沒有這個動作：這三個欄位只由委託人填，業者讀得到但不能改。
// 寫入走 `withCaseMemberTx`：委託人是屋主組織的成員，寫的是業者組織的合約草稿。
import { ALL_STATES, type ActionRule } from './rules';

export const managementMandatorActions = {
  // 填戶籍地址、通訊地址與聯絡電話：只在案件是草稿時（合約還沒送出）。送出之後這三個欄位凍結在合約裡。
  'management.fill_mandator_contact': {
    scope: 'case',
    effect: 'write',
    states: ['draft'],
    hostRoles: {},
    relations: { management: ['mandator'] },
    onBehalfScope: null,
  },
  // 讀自己填的三個欄位：任何狀態。
  'management.read_mandator_contact': {
    scope: 'case',
    effect: 'read',
    states: ALL_STATES,
    hostRoles: {},
    relations: { management: ['mandator'] },
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
