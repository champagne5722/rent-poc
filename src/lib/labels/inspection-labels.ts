// 入住點交畫面的文字與錯誤碼對照（MIL-135 畫面段）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 為準：點交紀錄、補充紀錄。命名用 inspection，不用 handover（移交包）。
// 平台不代承租人確認，也沒有自動確認的機制。這個檔不寫任何自動確認的說法。

import type { HandoverRecordState } from '../tenancy-records/handover-record';

export const INSPECTION_TAB_LABEL = '入住點交';

export const INSPECTION_STATE_LABELS: Record<HandoverRecordState, string> = {
  draft: '草稿',
  pending_lessee_confirmation: '待承租人確認',
  confirmed: '已確認',
  deemed_completed: '視為完成',
};

/** 標籤色：沿用 antd Tag 的語意色，來源是 DESIGN.md 的 semantic-* 與 primary。 */
export const INSPECTION_STATE_TAG_COLORS: Record<HandoverRecordState, 'default' | 'processing' | 'success' | 'warning'> = {
  draft: 'default',
  pending_lessee_confirmation: 'processing',
  confirmed: 'success',
  // 視為完成不是承租人確認，用不同的顏色（MIL-136，條例第 12 條第 1 項）
  deemed_completed: 'warning',
};

export const SUPPLEMENT_SIDE_LABELS = {
  lessor_side: '出租人',
  lessee_side: '承租人',
} as const;

export const SUPPLEMENT_STANCE_LABELS = {
  note: '補充說明',
  disagree: '不同意',
} as const;

export const METER_FIELD_LABELS = {
  electricity: '電表度數',
  gas: '瓦斯表度數',
  water: '水表度數（選填）',
} as const;

export const INSPECTION_TEXT = {
  loading: '正在讀取點交紀錄',
  unavailable: '目前無法操作',
  unavailableDetail: '這個案件的點交現在讀不到，可能是你的帳號沒有權限，或系統還不支援這個案件的點交。請稍後再試，或洽平台客服。',
  emptyTitle: '還沒有入住點交',
  emptyDetail: '合約完成後，出租人在這裡建立入住點交，記錄電表、瓦斯表、設備狀態與照片，送出後由承租人確認。',
  createButton: '建立入住點交',
  readOnlyEmpty: '出租人還沒有建立入住點交。',
  draftNotice: '草稿只有出租人看得到。送出後，承租人才會收到通知。',
  readOnlyDraft: '出租人還在填寫，尚未送出。',
  waitingTitle: '等待承租人確認',
  waitingDetail: '承租人用自己的 email 登入後確認。平台不代承租人確認。',
  confirmedTitle: '全部承租人都已確認',
  confirmedDetail: '點交紀錄已鎖定。要補充說明或照片，請新增補充紀錄。',
  submitConfirmTitle: '送出入住點交',
  submitConfirmBody: '送出後內容不能修改，只能新增補充紀錄。',
  submitConfirmOk: '確認送出',
  submitConfirmCancel: '再檢查一下',
  saveDraft: '儲存草稿',
  submit: '送出',
  draftSaved: '草稿已儲存',
  submitted: '已送出，等待承租人確認',
  supplementTitle: '新增補充紀錄',
  supplementBody: '補充說明',
  supplementHint: '補充紀錄只能新增，不能修改或刪除。',
  supplementSubmit: '新增補充紀錄',
  supplementAdded: '已新增補充紀錄',
  supplementsTitle: '補充紀錄',
  supplementsEmpty: '還沒有補充紀錄。',
  confirmationsTitle: '承租人確認',
  confirmationPending: '尚未確認',
  confirmationDone: '已確認',
  photosTitle: '點交照片',
  photosEmpty: '沒有照片。',
  photoRule: '照片只收 JPEG 與 PNG，每張 10 MB 以內，每份點交紀錄最多 40 張。',
  supplementPhotoRule: '最多 3 張，JPEG 或 PNG，每張 10 MB 以內。',
  photoCaption: '照片說明（選填）',
  photoRow: '對應設備（選填）',
  photoRowNone: '不指定',
  photoPick: '選擇照片',
  photoRemove: '刪除照片',
  photoRemoveConfirm: '刪除這張照片？',
  photoRemoved: '已刪除照片',
  photoUploaded: '已上傳照片',
  rowsTitle: '設備逐列狀態',
  rowsEmpty: '合約沒有設備附件，不需要逐列填寫。',
  rowCondition: '狀態',
  rowNote: '備註',
  rowConditionHint: '例如：正常、損壞',
  note: '整體備註',
  inspectedOn: '點交日期',
  genericError: '操作沒有成功，請稍後再試',
  submitErrorsTitle: '還不能送出',
} as const;

/** API 回的錯誤碼對照文字（src/lib/inspection-records/route-support.ts）。 */
export const INSPECTION_ERROR_TEXT: Record<string, string> = {
  already_exists: '這個案件已經有入住點交了。',
  wrong_state: '案件必須在生效中，才能建立入住點交。',
  no_completed_contract: '合約尚未完成簽署，還不能建立入住點交。',
  not_applicable: '委託管理案件沒有承租人，不適用入住點交。',
  kind_not_supported: '目前只能建立入住點交。',
  equipment_too_large: '合約的設備附件列數超過上限，不能建立入住點交。',
  immutable_use_supplement: '已送出的點交紀錄不能修改，請新增補充紀錄。',
  unknown_row: '有一列設備不在這份點交紀錄裡，請重新整理頁面。',
  incomplete: '還有必填欄位沒有填。',
  invalid_transition: '這份點交紀錄已經送出了。',
  no_lessee: '案件沒有有效的承租人，沒有人能確認。',
  record_is_draft: '草稿不接受補充紀錄，請直接修改內容。',
  too_many: '照片張數已達上限。',
  too_many_photos: '補充紀錄最多 3 張照片。',
};

/** 建立入住點交之前，就不該顯示按鈕的錯誤碼。這些情況按了也不會成功。 */
export const CREATE_BLOCKED_CODES = ['not_applicable', 'wrong_state', 'kind_not_supported', 'equipment_too_large'] as const;

/** 錯誤碼對應的文字。碼不認得時用伺服器回的訊息，沒有訊息時用通用文字。 */
export function inspectionErrorText(code: string | null | undefined, serverMessage?: string | null): string {
  if (code && code in INSPECTION_ERROR_TEXT) return INSPECTION_ERROR_TEXT[code];
  return serverMessage && serverMessage !== '' ? serverMessage : INSPECTION_TEXT.genericError;
}

/**
 * 案件現在能不能建立入住點交，只看畫面已經有的案件種類與狀態。回 null 代表可以按。
 * 租賃、包租、轉租案件在生效中（active）才能建立。委託管理案件沒有承租人。
 * 合約是否已完成簽署由伺服器判斷，按下去才會回 no_completed_contract。
 */
export function createBlockedCode(caseKind: string, caseState: string): (typeof CREATE_BLOCKED_CODES)[number] | null {
  if (caseKind === 'management') return 'not_applicable';
  if (caseState !== 'active') return 'wrong_state';
  return null;
}
