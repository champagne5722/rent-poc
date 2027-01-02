import type { CaseEventType, CaseInputType, CaseMemberRelation, CaseState } from '../cases';
import { statusLabelMap, statusTagColorMap, type TagColor } from '../status-presentation';
import { TERMS } from './index';

// 案件的畫面標籤（MIL-115）。直接從這個檔案 import，不經 index.ts：index 不 re-export 它，避免循環載入。
// 用詞來源：GLOSSARY「案件與紀錄」「角色與合約地位」，稱謂取自 TERMS。
// 案件狀態與事件的識別字是程式內部的名稱，畫面一律從這裡取字，不直接顯示。

// 案件狀態的名稱與色調只有一份定義，在 src/lib/status-presentation.ts（MIL-172）。這裡是舊呼叫端用的衍生對照。
export const CASE_STATE_LABELS: Record<CaseState, string> = statusLabelMap('case');

/** antd Tag 的顏色，由狀態呈現表的色調衍生。 */
export const CASE_STATE_COLORS: Record<CaseState, TagColor> = statusTagColorMap('case');

export const CASE_MEMBER_RELATION_LABELS: Record<CaseMemberRelation, string> = {
  lessor: TERMS.lessor,
  lessee: TERMS.lessee,
  co_lessee: '共同承租人',
  mandator: TERMS.mandator,
  mandatary: TERMS.mandatary,
  owner: '所有權人',
  practitioner: '簽章人員',
  broker: '經紀業者',
};

export const CASE_EVENT_LABELS: Record<CaseEventType, string> = {
  created: '建立案件',
  succeeded: '承接原租約，建立後繼案件',
  migrated: '由既有合約遷移建立',
  input_rejected: '案件未接受這次操作',
  contract_sent: '合約送簽',
  contract_completed: '合約全員簽署完成',
  contract_declined: '合約被拒簽',
  contract_voided: '合約撤回',
  aborted: '放棄案件',
  move_out_started: '發起退租',
  move_out_cancelled: '取消退租',
  move_out_inspection_completed: '退租點交完成',
  advanced_after_notice: '登錄催告後推進結算',
  closed: '結案',
  terminated: '終止委託',
  expired: '委託到期',
  handed_over: '移交生效',
  member_added: '加入案件成員',
  contract_attached: '掛上合約草稿',
  member_replaced: '更新成員的 email',
  member_ended: '結束案件成員',
  document_sent: '文件送簽',
  document_completed: '文件簽署完成',
  document_declined: '文件被拒簽',
  document_voided: '文件撤回',
  document_attached: '建立文件草稿',
  lessor_notified: '已通知出租人轉租',
  sublease_consent_delivery: '轉租同意確認書交付次承租人',
  assignee_changed: '改派承辦人',
  renewal_started: '已建立續約案件',
  renewed_from: '續約自上一件案件',
};

/** `sublease_consent_delivery` 事件的 payload.status（#1053）：這一筆發生了什麼。 */
export const SUBLEASE_CONSENT_DELIVERY_EVENT_LABELS = {
  queued: '已排入寄送',
  sent: '已寄出交付信',
  awaiting_link: '沒有寄信，待業者取得連結轉交',
  link_issued: '業者已取得連結轉交',
  no_file: '沒有電子檔，待業者交付紙本',
  failed: '系統沒有產生交付，待業者重寄或取得連結轉交',
} as const;
export type SubleaseConsentDeliveryEventStatus = keyof typeof SUBLEASE_CONSENT_DELIVERY_EVENT_LABELS;

/** `input_rejected` 事件的 payload 帶被拒絕的輸入種類，畫面用這張表說明是哪一種操作。 */
export const CASE_INPUT_LABELS: Record<CaseInputType, string> = {
  contract_sent: '合約送簽',
  contract_completed: '合約簽署完成',
  contract_declined: '合約被拒簽',
  contract_voided: '合約撤回',
  document_sent: '文件送簽',
  document_completed: '文件簽署完成',
  document_declined: '文件被拒簽',
  document_voided: '文件撤回',
  abandon: '放棄案件',
  start_move_out: '發起退租',
  cancel_move_out: '取消退租',
  complete_move_out_inspection: '退租點交完成',
  complete_move_out_certificate_external: '點交證明在系統外完成',
  advance_after_notice: '登錄催告後推進結算',
  release_master_lease: '屋主結束包租案件',
  cancel_before_start: '起租前解除',
  close: '結案',
  terminate_mandate: '終止委託',
  mandate_expired: '委託到期',
  handover_effective: '移交生效',
};
