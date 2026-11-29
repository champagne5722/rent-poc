// 「點交證明在系統外完成」的文字與錯誤碼對照（MIL-254 畫面段）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 的「點交證明在系統外完成紀錄」為準。平台只記錄業者說的事實，文字不寫「視為完成」，也不判斷證明的效力。
// 每句 40 字以內。錯誤碼的清單來自資料段：src/lib/inspection-external-completion/route-support.ts 與 scan/route.ts。

export const EXTERNAL_COMPLETION_TEXT = {
  /** 入口與紀錄的名稱。 */
  title: '證明在系統外完成',
  loading: '正在讀取點交證明的記錄',

  // 入口
  openButton: '記錄證明在系統外完成',
  openHint: '承租人拒簽或一直不簽時，業者在系統外完成證明，回來記錄一筆。',
  signingBlocked: '線上的證明簽署中，要先撤回才能記錄。',

  // 視窗
  dialogTitle: '記錄證明在系統外完成',
  dialogNotice: '平台只記錄你說的事實，不判斷證明的效力。',
  completedOn: '完成日期',
  completedOnHint: '證明在系統外完成的日期。不能晚於今天。',
  note: '備註',
  noteHint: '請寫證明如何完成。不要填身分證字號與帳號。',
  noteCounter: (length: number, max: number) => `${length} / ${max}`,
  scan: '掃描檔（選填）',
  scanHint: '只收 PDF，10 MB 以內。',
  scanRemove: '移除檔案',
  // 視窗裡固定列出的後果。每一條一句。
  consequenceTitle: '記錄之後',
  consequences: [
    '記錄不能修改，也不能刪除。',
    '案件進入結算中。',
    '這筆點交不能再產生線上的證明。',
  ],
  submit: '記錄',
  cancel: '再檢查一下',
  recorded: '已記錄證明在系統外完成，案件進入結算中。',

  // 唯讀的顯示
  recordCompletedOn: '完成日期',
  recordNote: '備註',
  recordRecordedAt: '記錄時間',
  recordScan: '掃描檔',
  recordNoScan: '沒有附掃描檔',
  scanDownload: (name: string) => `下載 ${name}`,
  scanDownloadFallback: '下載掃描檔',
  /** 承租人與出租人看到的說明。沒有備註與掃描檔。 */
  partyDetail: '業者記錄了點交證明在系統外完成。',
  /** 主辦組織看到的說明。 */
  hostDetail: '點交證明在系統外完成，案件已進入結算中。這筆點交不能再產生線上的證明。',
} as const;

export const EXTERNAL_COMPLETION_FIELD_ERRORS = {
  completedOnRequired: '請填完成日期。',
  completedOnFuture: '完成日期不能晚於今天。',
  noteRequired: '請填備註。',
  noteTooLong: (max: number) => `備註最多 ${max} 字。`,
  scanType: '掃描檔只收 PDF。',
  scanSize: '掃描檔不能超過 10 MB。',
} as const;

/** 伺服器的錯誤碼對照。沒有對照的碼用狀態碼，再沒有就用保底說明。 */
export const EXTERNAL_COMPLETION_ERROR_TEXT: Record<string, string> = {
  not_applicable: '租賃自管與委託管理案件沒有點交證明，不能記錄。',
  wrong_state: '案件目前不在退租中，不能記錄。請重新整理頁面確認案件狀態。',
  not_move_out: '只有退租點交能記錄證明在系統外完成。',
  inspection_not_confirmed: '退租點交還沒有確認，不能記錄。',
  certificate_signing: '線上的證明簽署中，要先撤回才能記錄。',
  certificate_completed: '線上的證明已經簽完，不需要記錄。請重新整理頁面。',
  already_recorded: '這筆退租點交已經記錄過。請重新整理頁面。',
  completed_on_in_future: '完成日期不能晚於今天，請改填今天或更早的日期。',
  scan_not_pdf: '掃描檔只收 PDF，請換檔案。',
  // 下載掃描檔
  no_scan: '這筆記錄沒有掃描檔。',
  file_missing: '掃描檔遺失。請聯絡平台營運人員。',
  file_corrupted: '掃描檔的內容與記錄不符，不能下載。請聯絡平台營運人員。',
};

const FALLBACK = '記錄失敗，請稍後再試。輸入的內容仍保留在表單。';

/**
 * 記錄失敗的固定文字。依錯誤碼對照，沒有對到時依狀態碼，最後用保底說明。
 * 伺服器的 400 訊息是固定的檢查說明（例如備註長度），可以直接顯示。
 */
export function externalCompletionErrorText(status: number, code: string | null, serverMessage?: string | null): string {
  if (code && Object.prototype.hasOwnProperty.call(EXTERNAL_COMPLETION_ERROR_TEXT, code)) return EXTERNAL_COMPLETION_ERROR_TEXT[code];
  if (status === 0) return '網路連線失敗，請檢查連線後再試。輸入的內容仍保留在表單。';
  if (status === 404 || status === 403) return '找不到這筆點交紀錄，或你沒有記錄的權限。';
  if (status === 413) return EXTERNAL_COMPLETION_FIELD_ERRORS.scanSize;
  if (status === 400 && serverMessage) return serverMessage;
  return FALLBACK;
}
