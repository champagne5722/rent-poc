// 入住與退租點交畫面的文字與錯誤碼對照（MIL-135、MIL-136 畫面段）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 為準：點交紀錄、補充紀錄。命名用 inspection，不用 handover（移交包）。
// 平台不代承租人確認，也沒有自動確認或自動視為完成的機制。這個檔不寫任何自動確認的說法。
// 退租點交的視為完成：出租人自己標記，平台不判斷所定期限是否相當（條例第 12 條第 1 項）。

import type { HandoverRecordState } from '../tenancy-records/handover-record';

export const INSPECTION_TAB_LABEL = '入住點交';

export const INSPECTION_STATE_LABELS: Record<HandoverRecordState, string> = {
  draft: '草稿',
  pending_lessee_confirmation: '待承租人確認',
  confirmed: '已確認',
  deemed_completed: '視為完成',
};

/** 標籤色：沿用 antd Tag 的語意色，來源是 legacy-antd-theme.yaml 的 semantic-* 與 primary。 */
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
  confirmationMe: '你',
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
  rowCurrent: '現在的設備',
  rowNotInUnit: '不在這個租賃單位',
  rowCondition: '狀態',
  rowNote: '備註',
  rowConditionHint: '例如：正常、損壞',
  note: '整體備註',
  inspectedOn: '點交日期',
  genericError: '操作沒有成功，請稍後再試',
  submitErrorsTitle: '還不能送出',
} as const;

/** 兩種點交各自的標題、空狀態與按鈕。其餘的字（表單、唯讀、補充紀錄）兩種共用。 */
export const INSPECTION_KIND_TEXT = {
  move_in: {
    label: INSPECTION_TAB_LABEL,
    emptyTitle: INSPECTION_TEXT.emptyTitle,
    emptyDetail: INSPECTION_TEXT.emptyDetail,
    createButton: INSPECTION_TEXT.createButton,
    readOnlyEmpty: INSPECTION_TEXT.readOnlyEmpty,
    submitConfirmTitle: INSPECTION_TEXT.submitConfirmTitle,
  },
  move_out: {
    label: '退租點交',
    emptyTitle: '還沒有退租點交',
    emptyDetail: '出租人在這裡建立退租點交，記錄電表、瓦斯表、設備狀態與照片，並與入住點交對照，送出後由承租人確認。',
    createButton: '建立退租點交',
    readOnlyEmpty: '出租人還沒有建立退租點交。',
    submitConfirmTitle: '送出退租點交',
  },
} as const;

/** API 回的錯誤碼對照文字（src/lib/inspection-records/route-support.ts）。 */
export const INSPECTION_ERROR_TEXT: Record<string, string> = {
  already_exists: '這個案件已經有入住點交了。',
  wrong_state: '案件必須在生效中，才能建立入住點交。',
  no_completed_contract: '合約尚未完成簽署，還不能建立入住點交。',
  not_applicable: '委託管理案件沒有承租人，不適用入住點交。',
  kind_not_supported: '不支援這種點交，請重新整理頁面。',
  equipment_too_large: '合約的設備附件列數超過上限，不能建立入住點交。',
  immutable_use_supplement: '已送出的點交紀錄不能修改，請新增補充紀錄。',
  current_unavailable: '選的設備不在這個租賃單位，或已不再使用。請重新整理頁面後再選。',
  unknown_row: '有一列設備不在這份點交紀錄裡，請重新整理頁面。',
  incomplete: '還有必填欄位沒有填。',
  invalid_transition: '這份點交紀錄已經送出了。',
  party_required: '案件有多位承租人，請指定要記錄哪一位。',
  not_a_lessee: '這個人不是案件目前有效的承租人，請重新整理頁面。',
  no_lessee: '案件沒有有效的承租人，沒有人能確認。',
  record_is_draft: '草稿不接受補充紀錄，請直接修改內容。',
  too_many: '照片張數已達上限。',
  too_many_photos: '補充紀錄最多 3 張照片。',
  not_in_move_out: '案件必須在退租中，才能建立或送出退租點交。請先發起退租。',
  inspection_submitted: '退租點交已經送出，不能取消退租。',
  not_move_out: '只有退租點交能記催告與標記視為完成。',
  noticed_in_future: '催告日不得晚於今天。',
  deadline_not_in_future: '所定期限必須在今天之後。期限已過就不能再記這一筆催告。',
  no_demand_notice: '還沒有催告，不能標記視為完成。',
  deadline_not_passed: '催告的所定期限還沒屆至，期限過了之後才能標記視為完成。',
  already_confirmed: '全部承租人已經確認，不需要標記視為完成。',
};

/** 退租點交的錯誤文字。同一個碼在退租點交的說法不同時，這裡的字優先。 */
export const MOVE_OUT_ERROR_TEXT: Record<string, string> = {
  already_exists: '這個案件已經有退租點交了。',
  no_completed_contract: '合約尚未完成簽署，還不能建立退租點交。',
  not_applicable: '委託管理案件沒有承租人，不適用退租點交。',
  equipment_too_large: '合約的設備附件列數超過上限，不能建立退租點交。',
  wrong_state: '案件必須在退租中，才能建立退租點交。',
  invalid_transition: '退租點交必須已經送出，而且承租人還沒有確認，才能記催告或標記視為完成。',
};

/** 發起與取消退租的錯誤文字。wrong_state 在這兩個動作的意思與建立點交不同，所以分開。 */
export const MOVE_OUT_ACTION_ERROR_TEXT = {
  start: {
    wrong_state: '案件必須在生效中，才能發起退租。請重新整理頁面。',
    not_applicable: '委託管理案件沒有退租。',
  },
  cancel: {
    wrong_state: '案件不在退租中，不能取消退租。請重新整理頁面。',
    not_applicable: '委託管理案件沒有退租。',
  },
} as const;

export type MoveOutAction = keyof typeof MOVE_OUT_ACTION_ERROR_TEXT;

/** 發起或取消退租失敗時的文字。碼不認得時用伺服器回的訊息，沒有訊息時用通用文字。 */
export function moveOutActionErrorText(action: MoveOutAction, code: string | null | undefined, serverMessage?: string | null): string {
  const table: Record<string, string> = MOVE_OUT_ACTION_ERROR_TEXT[action];
  if (code && code in table) return table[code];
  return serverMessage && serverMessage !== '' ? serverMessage : INSPECTION_TEXT.genericError;
}

/** 重新檢查時還缺的前提（API 的 missing，src/lib/tenancy-records/settling.ts 的 SettlingPrerequisite）。寫明缺什麼、誰要做什麼。 */
export const REEVALUATE_MISSING_TEXT: Record<string, string> = {
  move_out_record_missing: '還沒有退租點交，請先建立並送出。',
  lessor_unconfirmed: '退租點交還沒有送出，請先送出。',
  lessee_unconfirmed: '承租人還沒有全部確認退租點交。請承租人確認，或記錄現場確認；承租人不配合時，記催告，期限過後標記視為完成。',
  certificate_incomplete: '點交證明還沒有完成。請完成點交證明的簽署，或記錄點交證明在系統外完成。',
};

/** 重新檢查被擋下時顯示的文字。missing 是 API 回的代碼，用逗號分開；認不得的代碼用伺服器的訊息。 */
export function reevaluateFailureText(code: string | null | undefined, missing: string | null | undefined, serverMessage?: string | null): string {
  if (code === 'prerequisites_missing' && missing) {
    const known = missing.split(',').map((m) => REEVALUATE_MISSING_TEXT[m.trim()]).filter((t): t is string => typeof t === 'string');
    if (known.length > 0) return `${MOVE_OUT_TEXT.reevaluateMissingLead}${known.join('')}`;
  }
  if (code === 'not_in_move_out') return '案件已經不在退租中，請重新整理頁面。';
  return serverMessage && serverMessage !== '' ? serverMessage : INSPECTION_TEXT.genericError;
}

/** 建立入住點交之前，就不該顯示按鈕的錯誤碼。這些情況按了也不會成功。 */
export const CREATE_BLOCKED_CODES = ['not_applicable', 'wrong_state', 'kind_not_supported', 'equipment_too_large', 'not_in_move_out'] as const;

/** 錯誤碼對應的文字。碼不認得時用伺服器回的訊息，沒有訊息時用通用文字。 */
export function inspectionErrorText(code: string | null | undefined, serverMessage?: string | null, kind: InspectionKind = 'move_in'): string {
  // 所定期限的日期只在伺服器的訊息裡，有訊息時用它
  if (code === 'deadline_not_passed' && serverMessage && serverMessage !== '') return serverMessage;
  if (kind === 'move_out' && code && code in MOVE_OUT_ERROR_TEXT) return MOVE_OUT_ERROR_TEXT[code];
  if (code && code in INSPECTION_ERROR_TEXT) return INSPECTION_ERROR_TEXT[code];
  return serverMessage && serverMessage !== '' ? serverMessage : INSPECTION_TEXT.genericError;
}

/**
 * 案件現在能不能建立入住點交，只看畫面已經有的案件種類與狀態。回 null 代表可以按。
 * 租賃、包租、轉租案件在生效中（active）才能建立。委託管理案件沒有承租人。
 * 合約是否已完成簽署由伺服器判斷，按下去才會回 no_completed_contract。
 */
export function createBlockedCode(caseKind: string, caseState: string, kind: InspectionKind = 'move_in'): (typeof CREATE_BLOCKED_CODES)[number] | null {
  if (caseKind === 'management' || caseKind === 'letting_mandate') return 'not_applicable';
  // 退租點交要案件在退租中（先發起退租）。入住點交要案件在生效中
  if (kind === 'move_out') return caseState === 'move_out' ? null : 'not_in_move_out';
  if (caseState !== 'active') return 'wrong_state';
  return null;
}

export type InspectionKind = 'move_in' | 'move_out';

export const DEMAND_METHOD_LABELS = {
  registered_letter: '存證信函',
  email: 'email',
  sms: '簡訊',
  other: '其他',
} as const;

/** 退租點交專用的文字：發起與取消退租、催告、標記視為完成、對照、等待點交證明。 */
export const MOVE_OUT_TEXT = {
  // 發起與取消退租
  startTitle: '還沒有發起退租',
  startDetail: '發起後，案件進入退租中，才能建立退租點交。',
  startDraftKept: '先前的退租點交草稿會保留。',
  startButton: '發起退租',
  startConfirmTitle: '發起退租',
  startConfirmBody: '發起後，案件進入退租中，才能建立退租點交。退租點交送出後，不能取消退租。',
  startConfirmOk: '確認發起',
  startDone: '已發起退租',
  startReadOnly: '案件還在生效中。出租人發起退租後，才會有退租點交。',
  notActive: '案件生效後，才能發起退租。',
  noRecord: '這個案件沒有退租點交。',
  cancelButton: '取消退租',
  cancelConfirmTitle: '取消退租',
  cancelConfirmBody: '取消後，案件回到生效中。退租點交還是草稿時會保留，重新發起退租後沿用；已送出、等承租人確認的會撤回，承租人不能再確認。',
  cancelConfirmOk: '確認取消退租',
  cancelBusy: '取消中…',
  cancelHint: '取消後案件回到生效中，之後能再次發起。',
  cancelDone: '已取消退租',
  cancelBlocked: '退租點交已確認完成，不能取消退租。',
  keepButton: '先不要',
  // 重新檢查（#1720）：退租點交已完成、案件卻還在退租中時的出口
  reevaluateTitle: '重新檢查退租進度',
  reevaluateHint: '退租點交已經完成，案件還停在退租中時，按這裡讓系統重新檢查。條件都齊了，案件就進入結算中。',
  reevaluateButton: '重新檢查',
  reevaluateBusy: '檢查中…',
  reevaluateMissingLead: '還不能進入結算中：',
  // 催告
  demandTitle: '催告紀錄',
  demandEmpty: '還沒有催告紀錄。',
  demandOnly: '催告只能新增，不能修改或刪除。',
  demandUnmet: '出租人記錄：一方未會同。',
  demandFormTitle: '記催告',
  demandNoticedOn: '催告日',
  demandDeadlineOn: '所定期限',
  demandMethod: '送達方式',
  demandMethodPlaceholder: '請選擇送達方式',
  demandContent: '催告內容',
  demandDeadlineHint: '所定期限由你決定。平台不判斷期限是否相當。',
  demandNoticedHint: '催告日不得晚於今天。',
  demandSubmit: '記催告',
  demandAdded: '已記催告',
  demandRecordedBy: '記錄人',
  demandNoticedLabel: '催告日',
  demandDeadlineLabel: '所定期限',
  demandMethodLabel: '送達方式',
  demandErrorsTitle: '還不能記催告',
  // 標記視為完成
  deemButton: '標記視為完成',
  deemConfirmTitle: '標記視為完成',
  deemConfirmBody:
    '依租賃住宅市場發展及管理條例第 12 條第 1 項，標記這份退租點交視為完成。平台不判斷所定期限是否相當，請你自行確認。標記後不能撤銷，案件進入結算中。',
  deemConfirmOk: '確認標記',
  deemConfirmCancel: '取消',
  deemDone: '已標記視為完成',
  deemBlockedNoNotice: '還沒有催告，不能標記視為完成。',
  deemBlockedNotDue: (deadlineOn: string) => `催告的所定期限（${deadlineOn}）還沒屆至，期限過了之後才能標記。`,
  deemBlockedOther: '現在不能標記視為完成。',
  // 視為完成之後
  deemedTitle: '承租人沒有確認。依催告視為完成點交',
  deemedBasis: '依據的催告',
  deemedAt: '標記時間',
  deemedDetail: '案件已進入結算中。',
  // 確認之後
  awaitCertificateTitle: '點交已確認。等待點交證明完成後，案件進入結算中',
  settlingNote: '案件已進入結算中。',
  // 逐列對照
  comparisonTitle: '與入住點交對照',
  comparisonDraftNote: '對照的是已儲存的草稿。儲存草稿後更新。',
  comparisonAnnexNote: '沒有入住點交，對照合約的設備附件',
  comparisonMoveIn: '入住時',
  comparisonMoveOut: '退租時',
  comparisonNone: '無',
  comparisonUnfilled: '未填',
  comparisonRowAdded: '入住點交沒有這一列',
  comparisonRowMissing: '退租點交沒有這一列',
  comparisonEmpty: '沒有設備列可對照。',
  comparisonMeters: '度數',
  comparisonNoBaseline: '無入住度數可比',
  comparisonDelta: '差',
  comparisonCounts: (c: { unchanged: number; changed: number; added: number; missing: number }) =>
    `相同 ${c.unchanged} 列，有變動 ${c.changed} 列，新增 ${c.added} 列，缺少 ${c.missing} 列`,
} as const;

export const COMPARISON_ROW_LABELS = {
  unchanged: '相同',
  changed: '有變動',
  added: '新增',
  missing: '缺少',
} as const;

export const COMPARISON_ROW_TAG_COLORS = {
  unchanged: 'default',
  changed: 'warning',
  added: 'processing',
  missing: 'warning',
} as const;

export const COMPARISON_METER_LABELS = {
  same: '相同',
  increased: '增加',
  decreased: '減少',
  not_comparable: '無入住度數可比',
} as const;

export const METER_SHORT_LABELS = {
  electricity: '電表',
  gas: '瓦斯表',
  water: '水表',
} as const;

/** 現在的那一件設備：種類、型號與目前的數量。 */
export const currentMovableText = (m: { name: string; model: string | null; quantity: number }): string => `${m.name}${m.model ? `（${m.model}）` : ''}，數量 ${m.quantity}`;
