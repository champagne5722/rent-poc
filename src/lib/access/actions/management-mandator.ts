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
  // 仲介成交的租約（#855，ADR-0106 決議 8）：經紀業者在自己的委託租賃案件指派經紀人、上傳說明書。只給受託組織的 admin、staff。
  // 案件是不是委託租賃、租約是不是居間自己的案件，由資料庫函式判定。
  'mandate.broker_lease': {
    scope: 'case',
    effect: 'write',
    states: ['active'],
    hostRoles: { management: ['admin', 'staff'] },
    relations: {},
    onBehalfScope: null,
  },
  // 終止委託管理（MIL-245）：案件在生效中才能終止，終止立刻生效，沒有終止日。
  // 受託的業者只有管理員能終止（終止是重大動作）。委託人（屋主）是案件成員，走 withCaseMemberTx。
  // 平台只記錄終止，不判斷事由合不合法。不是委託管理案件的變體沒有列，所以不允許（回應與案件不存在相同）。
  // 委託租賃案件的授權事實載入成委託管理（src/lib/authorize/load-facts.ts），所以同一列也給委託租賃（#1039，民法第 549 條第 1 項）。
  'mandate.terminate': {
    scope: 'case',
    effect: 'write',
    states: ['active'],
    hostRoles: { management: ['admin'] },
    relations: { management: ['mandator'] },
    onBehalfScope: null,
  },
} as const satisfies Record<string, ActionRule>;
