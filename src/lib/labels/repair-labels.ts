// 修繕紀錄畫面的文字與錯誤碼對照（MIL-133 畫面段）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 為準：修繕紀錄。平台只記錄，不判斷期限是否相當，也不判斷費用該由誰負擔。
// 這個檔不寫預設天數，不寫「逾期」「違約」「應由」這類判斷的說法。

import type { RepairPayer, RepairState } from '../tenancy-records';
import type { LiabilityBasis, RepairChannel, RepairRecordKind, ReporterRelation, SettlementMethod } from '../repairs/types';
import type { RepairResponsibility } from '../types';

export const REPAIR_TAB_LABEL = '修繕紀錄';

export const REPAIR_STATE_LABELS: Record<RepairState, string> = {
  reported: '已報修',
  in_progress: '處理中',
  completed: '已完成',
  cancelled: '已取消',
};

/** 標籤色：沿用 antd Tag 的語意色，來源是 legacy-antd-theme.yaml 的 semantic-* 與 primary。 */
export const REPAIR_STATE_TAG_COLORS: Record<RepairState, 'default' | 'processing' | 'success' | 'warning'> = {
  reported: 'warning',
  in_progress: 'processing',
  completed: 'success',
  cancelled: 'default',
};

/** 「已轉知屋主」的紀錄不走狀態，標籤用自己的文字。 */
export const REPAIR_FORWARDED_LABEL = '已轉知屋主';
export const REPAIR_FORWARDED_NOTE = '業者只轉知，不處理修繕';

export function repairStateLabel(kind: RepairRecordKind, state: RepairState): string {
  return kind === 'forwarded_to_owner' ? REPAIR_FORWARDED_LABEL : REPAIR_STATE_LABELS[state];
}

export function repairStateTagColor(kind: RepairRecordKind, state: RepairState): 'default' | 'processing' | 'success' | 'warning' {
  return kind === 'forwarded_to_owner' ? 'default' : REPAIR_STATE_TAG_COLORS[state];
}

export const REPAIR_CHANNEL_LABELS: Record<RepairChannel, string> = {
  platform: '平台',
  phone: '電話',
  message: '訊息',
  email: 'Email',
  in_person: '當面',
  registered_letter: '存證信函',
  other: '其他',
};

export const REPORTER_RELATION_LABELS: Record<ReporterRelation, string> = {
  lessee: '承租人',
  co_lessee: '共同承租人',
  host: '主辦組織代為登錄',
};

export const REPAIR_PAYER_LABELS: Record<RepairPayer, string> = {
  lessor: '出租人',
  owner: '屋主',
  lessee: '承租人',
  other: '其他',
};

export const LIABILITY_BASIS_LABELS: Record<LiabilityBasis, string> = {
  contract_term: '合約條款',
  annex_item: '設備附件的修繕責任',
  custom: '雙方另外的約定',
  tenant_attributable: '損壞與承租人的使用有關',
  other: '其他',
};

export const SETTLEMENT_METHOD_LABELS: Record<SettlementMethod, string> = {
  reimbursement: '償還',
  rent_deduction: '從租金扣除',
  other: '其他',
};

export const REPAIR_RESPONSIBILITY_TEXT: Record<RepairResponsibility, string> = {
  landlord: '出租人',
  tenant: '承租人',
};

export const REPAIR_TEXT = {
  loading: '正在讀取修繕紀錄',
  unavailable: '目前無法操作',
  unavailableDetail: '這個案件的修繕紀錄現在讀不到，可能是你的帳號沒有權限，或系統還不支援這個案件的修繕。請稍後再試，或洽平台客服。',
  emptyTitle: '還沒有修繕紀錄',
  emptyDetail: '承租人報修後，或你代為登錄後，會列在這裡。',
  readOnlyEmpty: '承租人報修後，會列在這裡。',
  recordOnlyNote: '平台只記錄，不判斷期限是否相當。',
  listTitle: '修繕紀錄列表',
  createButton: '登錄修繕',
  forwardButton: '記錄已轉知屋主',
  forwardHint: '這個案件的委託範圍不含修繕。業者收到報修後，只記錄已轉知屋主。',
  readOnlyNotice: '你只能查看修繕紀錄。',
  ownerHandleNotice: '業者目前不能代為處理這個案件的修繕，由你推進處理狀態。業者端看到的是同一筆紀錄。',
  ownerHandleHostNotice: '業者目前不能代為處理這個案件的修繕，由屋主推進處理狀態。你只能查看。',
  closedNotice: '案件已不在營運中，修繕紀錄只能查看。',
  viewButton: '查看',
  closeButton: '關閉',
  cancelButton: '取消',
  columnReportedOn: '報修日',
  columnReporter: '報修人',
  columnLocation: '部位',
  columnDescription: '內容',
  columnState: '狀態',
  columnAction: '操作',
  noLocation: '未填',
  detailTitle: '修繕紀錄',
  basicTitle: '報修內容',
  processTitle: '處理過程',
  forwardDataTitle: '轉知資料',
  completionTitle: '完成資料',
  cancellationTitle: '取消資料',
  photosTitle: '修繕照片',
  photosEmpty: '沒有照片。',
  photoRule: '照片只收 JPEG 與 PNG，每張 10 MB 以內，每筆最多 20 張。',
  photoPick: '選擇照片',
  photoCaption: '照片說明（選填）',
  photoUpload: '上傳照片',
  photoUploaded: '已上傳照片',
  photoAltFallback: '修繕照片',
  notesTitle: '內部備註',
  notesHint: '只有你的組織看得到。',
  notesEmpty: '還沒有內部備註。',
  noteLabel: '備註內容',
  noteSubmit: '新增內部備註',
  noteAdded: '已新增內部備註',
  noteImmutable: '備註只能新增，不能修改或刪除。',
  annexRowLabel: '對應設備',
  annexRowNone: '不指定',
  annexRowText: (name: string, quantity: number, responsibility: string) => `${name}，數量 ${quantity}，修繕責任：${responsibility}`,
  annexRowDataNote: '修繕責任是合約記載的資料，平台不推論誰該付費。',
  // 登錄表單
  createTitle: '登錄修繕',
  fieldDescription: '報修內容',
  fieldLocation: '損壞部位（選填）',
  fieldChannel: '報修管道',
  fieldReportedOn: '報修日',
  fieldReporter: '報修人',
  reporterHost: '主辦組織代為登錄',
  createSubmit: '登錄',
  created: '已登錄修繕紀錄',
  createPartialTitle: '修繕紀錄已建立，部分照片沒有上傳成功',
  createPartialRetry: '重試失敗的照片',
  createPartialDone: '完成',
  createRequiredHint: '請填報修內容',
  // 處理過程
  fieldLiabilityBasis: '責任依據',
  fieldLessorNotifiedOn: '通知出租人的日期',
  fieldLessorNotifiedVia: '通知出租人的方式',
  fieldDemandOn: '催告日',
  fieldDemandVia: '催告方式',
  fieldDemandDeadline: '催告所定期限',
  fieldLessorRespondedOn: '出租人回應日',
  fieldLessorResponse: '出租人回應',
  fieldEntryNoticeOn: '入內修繕通知日',
  fieldImpactScope: '影響居住的範圍',
  fieldImpactFrom: '影響居住的起日',
  fieldImpactTo: '影響居住的迄日',
  fieldLesseeTerminatedOn: '承租人終止租約日',
  processSave: '儲存處理過程',
  processSaved: '已儲存處理過程',
  processEmpty: '還沒有記錄。',
  processSelfReport: '處理過程的欄位是處理者的自述。所定期限是否相當，平台不判斷。',
  none: '不指定',
  // 狀態轉移
  startButton: '開始處理',
  completeButton: '完成',
  completeSubmit: '送出完成資料',
  cancelRecordButton: '取消這筆紀錄',
  started: '已開始處理',
  completed: '已完成',
  cancelled: '已取消',
  startConfirmTitle: '開始處理這筆修繕',
  startConfirmBody: '狀態會改成處理中。',
  startConfirmOk: '確認開始',
  startConfirmBack: '先不開始',
  completeTitle: '完成修繕',
  completeIrreversible: '完成後不能再修改。照片、處理過程與費用都會鎖定。',
  completeConfirmTitle: '確認完成這筆修繕',
  completeConfirmBody: '完成後不能再修改。',
  completeConfirmOk: '確認完成',
  completeConfirmBack: '再檢查一下',
  cancelTitle: '取消修繕紀錄',
  cancelIrreversible: '取消後不能再修改。',
  cancelConfirmTitle: '確認取消這筆修繕',
  cancelConfirmBody: '取消後不能再修改。',
  cancelConfirmOk: '確認取消',
  cancelConfirmBack: '先不取消',
  fieldCost: '費用（新台幣元，得為 0）',
  fieldPayer: '付款方',
  fieldCompletedOn: '完成日（選填，沒填用今天）',
  fieldRepairedBy: '完成人（選填）',
  fieldAdvancedBy: '墊付人（選填）',
  fieldSettlementMethod: '償還方式（選填）',
  fieldSettlementOn: '償還日（選填）',
  fieldCancelReason: '取消原因（選填）',
  costPrefix: '新台幣',
  costUnit: '元',
  immutableNotice: '已完成或已取消的紀錄不能修改。',
  // 轉知
  forwardTitle: '記錄已轉知屋主',
  fieldForwardDescription: '轉知的報修內容',
  fieldForwardRelated: '對應的修繕紀錄（選填）',
  fieldLessorNotifiedOnForward: '轉知日（選填，沒填用今天）',
  fieldLessorNotifiedViaForward: '轉知方式（選填）',
  fieldForwardRespondedOn: '屋主回覆日（選填）',
  fieldForwardResponse: '屋主回覆（選填）',
  forwardSubmit: '記錄',
  forwarded: '已記錄轉知',
  // 轉租的修繕紀錄匯出（#1041）
  exportDownload: '下載修繕紀錄 PDF',
  exportSend: '寄給承租人',
  exportSendTitle: '寄出修繕紀錄',
  exportSendBody: '會把修繕紀錄的 PDF 寄給案件目前有效的每位承租人與共同承租人。寄出後不能收回，5 分鐘內不能重寄同一份。PDF 不含內部備註。',
  exportSendOk: '確認寄出',
  exportSendBack: '先不寄',
  exportSending: '寄出中…',
  exportSent: (n: number) => `已寄給 ${n} 位承租人`,
  exportPartial: (sent: number, failed: number) => `已寄給 ${sent} 位承租人，${failed} 位沒有寄成功`,
  exportAuditWarning: '信已寄出，但寄送結果沒有寫進稽核紀錄，請通知平台客服。',
  // 新版修繕區（#1107）
  processEdit: '編輯處理過程',
  processEditTitle: '編輯處理過程',
  processEditBack: '關閉',
  processNothingChanged: '沒有要儲存的變動',
  photoUploadConfirmTitle: '上傳這些照片',
  photoUploadConfirmBody: (n: number) => `會上傳 ${n} 張照片到這筆修繕紀錄。上傳後不能刪除，也不能更換。`,
  photoUploadConfirmOk: '確認上傳',
  photoUploadConfirmBack: '再檢查一下',
  photoUploading: '上傳中…',
  photoPicked: (n: number) => `已選 ${n} 張`,
  noteConfirmTitle: '新增這則內部備註',
  noteConfirmBody: '備註只能新增，不能修改或刪除。',
  noteConfirmOk: '確認新增',
  noteConfirmBack: '再檢查一下',
  forwardConfirmTitle: '記錄已轉知屋主',
  forwardConfirmBody: '記錄寫入後不能修改，也沒有照片。',
  forwardConfirmOk: '確認記錄',
  forwardConfirmBack: '再檢查一下',
  reloadFailed: '重新載入失敗，畫面顯示的是上一次讀到的資料。',
  reloadRetry: '重新載入',
  exportDownloading: '下載中…',
  genericError: '操作沒有成功，請稍後再試',
  imageOf: (n: number) => `修繕照片 ${n}`,
} as const;

/** API 回的錯誤碼對照文字（src/lib/repairs/route-support.ts）。 */
export const REPAIR_ERROR_TEXT: Record<string, string> = {
  not_applicable: '委託管理案件沒有承租人，不適用修繕紀錄。',
  no_completed_contract: '合約尚未完成簽署，還不能連結設備附件的列。',
  unknown_annex_row: '設備附件沒有這一列，請重新整理頁面。',
  unknown_reporter: '報修人必須是案件目前有效的承租人或共同承租人。',
  unknown_related: '對應的修繕紀錄必須是同一個案件的紀錄。',
  too_many_photos: '修繕紀錄最多 20 張照片。',
  too_many: '照片張數已達上限。',
  not_a_repair: '「已轉知屋主」的紀錄寫入後不能修改，也沒有照片。',
  immutable: '已完成或已取消的修繕紀錄不能修改。',
  inconsistent_dates: '日期互相矛盾，請檢查催告日、所定期限與影響居住的起迄日。',
  invalid_transition: '修繕狀態只能往前：已報修、處理中、已完成。未完成的紀錄得取消。',
  cost_required: '完成時必須填費用，費用得為 0。',
  invalid_cost: '費用必須是 0 以上的整數新台幣元。',
  payer_required: '完成時必須填付款方。',
  invalid_payer: '付款方必須是出租人、屋主、承租人或其他。',
  completed_before_reported: '完成日不能早於報修日。',
  duplicate_export: '5 分鐘內已經寄過同一份修繕紀錄，內容沒有變動，不再重複寄出。',
  no_records: '這個案件還沒有修繕紀錄。',
  no_recipient: '這個案件沒有能收到信的承租人，請改下載 PDF 後以其他方式交付。',
  attachment_too_large: '修繕紀錄的 PDF 超過信件附件的大小上限，請改下載後以其他方式交付。',
  send_failed: '寄信失敗，請稍後再試。',
};

/** 權限類的 404 與案件、紀錄不存在是同一個回應，畫面分不出原因，一律寫「目前無法操作」。 */
export const REPAIR_UNAVAILABLE_ERROR = '目前無法操作。可能是你的帳號沒有權限，或紀錄不存在。';

/** 錯誤碼對應的文字。碼不認得時，404 用「目前無法操作」，其他用伺服器回的訊息，沒有訊息時用通用文字。 */
export function repairErrorText(code: string | null | undefined, serverMessage?: string | null, status?: number): string {
  if (code && code in REPAIR_ERROR_TEXT) return REPAIR_ERROR_TEXT[code];
  if (status === 404) return REPAIR_UNAVAILABLE_ERROR;
  return serverMessage && serverMessage !== '' ? serverMessage : REPAIR_TEXT.genericError;
}

/** 費用顯示：整數新台幣元，加千分位。 */
export function formatRepairCost(cost: number): string {
  return `${REPAIR_TEXT.costPrefix} ${cost.toLocaleString('en-US')} ${REPAIR_TEXT.costUnit}`;
}
