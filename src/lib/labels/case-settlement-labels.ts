// 案件詳情「系統外結算」區段的文字與錯誤碼對照（MIL-243 畫面段）。純常數與純函式，畫面與測試共用。
// 用詞以 GLOSSARY.md 的「系統外結算紀錄」為準：不寫「押金結算單」。系統不經手款項，文字不得暗示平台處理押金。

export const SETTLEMENT_TAB_LABEL = '系統外結算';

/** 結算方式。現在只有 external，之後金流接同一個節點時在這裡加值。 */
export const SETTLEMENT_METHOD_LABELS: Record<string, string> = {
  external: '系統外結算',
};

export const settlementMethodLabel = (method: string): string => SETTLEMENT_METHOD_LABELS[method] ?? method;

export const SETTLEMENT_TEXT = {
  loading: '正在載入系統外結算',
  formTitle: '記錄系統外結算',
  /** 表單旁固定的說明。押金與款項不經過系統。 */
  formNotice: '押金與款項的結算在系統外完成。這裡只記錄結算日與備註，系統不經手款項。',
  settledOn: '結算日',
  settledOnHint: '不能晚於今天。',
  note: '備註',
  noteHint: '請寫結算的結果與方式。不要填身分證字號與帳號。',
  noteCounter: (length: number, max: number) => `${length} / ${max}`,
  evidence: '證明檔（選填）',
  evidenceHint: '支援 PDF、JPEG、PNG，5 MB 以內。',
  evidenceRemove: '移除檔案',
  submit: '記錄並結案',
  recorded: '已記錄系統外結算，案件已結案。',
  confirmTitle: '記錄系統外結算並結案',
  confirmBody: '結案後案件變成唯讀，不能再寫入。紀錄寫入後不能修改或刪除。請確認結算日與備註無誤。',
  confirmOk: '記錄並結案',
  confirmCancel: '再檢查一下',

  recordTitle: '已記錄的系統外結算',
  recordSettledOn: '結算日',
  recordNote: '備註',
  recordMethod: '結算方式',
  recordRecordedAt: '記錄時間',
  recordEvidence: '證明檔',
  recordNoEvidence: '沒有附證明檔',
  evidenceDownload: (name: string) => `下載 ${name}`,
  evidenceDownloadFallback: '下載證明檔',

  /** 沒有紀錄也不能記錄時的說明。依案件狀態選一句。 */
  notYetSettling: '案件進入結算中後，才能在這裡記錄系統外結算。',
  noPermission: '只有主辦組織的管理員與業務人員能記錄系統外結算。',
  closedWithoutRecord: '這個案件沒有系統外結算紀錄。',

  subleasesTitle: '底下還有未結束的轉租案件',
  subleasesLead: (total: number) => `共 ${total} 筆。請先結束這些轉租案件，再記錄系統外結算。`,
  subleasesTruncated: (shown: number, total: number) => `只列出前 ${shown} 筆，全部共 ${total} 筆。`,
  subleaseLink: (shortId: string) => `轉租案件 ${shortId}`,
} as const;

export const SETTLEMENT_FIELD_ERRORS = {
  settledOnRequired: '請填結算日。',
  settledOnFuture: '結算日不能晚於今天。',
  noteRequired: '請填備註。',
  noteTooLong: (max: number) => `備註最多 ${max} 字。`,
  evidenceType: '證明檔只收 PDF、JPEG 與 PNG。',
  evidenceSize: '證明檔不能超過 5 MB。',
} as const;

const FALLBACK = '記錄失敗，請稍後再試。輸入的內容仍保留在表單。';

/**
 * 記錄失敗的固定文字。依錯誤碼對照，沒有對到時依狀態碼，最後用保底說明。
 * 伺服器的 400 訊息是固定的檢查說明（例如備註長度），可以直接顯示。
 */
export function settlementErrorText(status: number, code: string | null, serverMessage?: string): string {
  switch (code) {
    case 'wrong_state':
      return '案件目前不在結算中，不能記錄。請重新整理頁面確認案件狀態。';
    case 'not_applicable':
      return '委託管理案件沒有結算，不能記錄。';
    case 'mandate_still_valid':
      return '委託仍然有效，由業者照常處理。';
    case 'settled_on_in_future':
      return '結算日不能晚於今天，請改填今天或更早的日期。';
    // 伺服器的訊息寫了哪幾期、收了多少、誰可以取消、去哪裡按（#1784），直接顯示
    case 'periods_pending_cancellation':
    case 'termination_date_unusable':
      return serverMessage && serverMessage !== '' ? `${serverMessage}。` : '終止日之後還有沒取消的應收期別。請先取消應收期別，再記錄結算。';
    case 'open_subleases':
      return '包租案件底下還有未結束的轉租案件，請先結束這些轉租案件。';
    case 'unsettled_reason_required':
      return '押金餘額不是 0，請填未結原因。';
  }
  if (status === 0) return '網路連線失敗，請檢查連線後再試。輸入的內容仍保留在表單。';
  if (status === 404 || status === 403) return '找不到這個案件，或你沒有記錄結算的權限。';
  if (status === 413) return '證明檔不能超過 5 MB，請換較小的檔案。';
  if (status === 400 && serverMessage) return serverMessage;
  return FALLBACK;
}
