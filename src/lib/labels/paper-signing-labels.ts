// 紙本簽署業者端畫面的文字與純函式（MIL-250 畫面段甲，spec MIL-207）。畫面與測試共用，沒有 I/O，client 端也能引用。
// 用詞照 GLOSSARY：紙本簽署、確認連結、掃描檔。畫面一律用「對方已確認」，不用「電子簽署」「已簽署」稱呼確認。
// 掃描檔的上限、三項聲明的文字與版本取自 GET /api/contracts/[id]/paper-signing 的 upload，這裡不另寫一份。
// 錯誤碼對應的文字集中在 PAPER_HOST_ERRORS。API 的碼清單在 src/lib/paper-signing/host.ts 的 HOST_REFUSALS。
// 每句 40 字以內。

import type { HostRefusalCode } from '../paper-signing/host';

export type SigningMethodChoice = 'online' | 'paper';

/** 送簽方式的選擇。沒有預設：新草稿是「還沒選」，選了之後才能送簽（#1137）。 */
export const SIGNING_METHOD_TEXT = {
  title: '簽署方式',
  /** 還沒選時「送簽前還差」的第一項。送簽前檢查與續編頁的即時判斷共用。 */
  required: '選簽署方式',
  /** 還沒選時，簽署區預覽上方的一句。 */
  previewUnchosen: '選好簽署方式後，下方預覽會換成那一種方式的版面。',
  online: '線上簽署',
  onlineHint: '對方收到點點簽的通知，在線上完成簽署。',
  paper: '紙本簽署',
  paperHint: '合約列印後，雙方在紙本上簽章，再由你上傳掃描檔。',
  paperStepsTitle: '選紙本簽署後，有三步：',
  paperSteps: ['列印合約 PDF。', '雙方在紙本上簽章。', '上傳掃描檔，並把確認連結交給每位對方。'],
  paperNoMail: '平台不寄信。確認連結由你自己交給對方。',
  paperSent: '已用紙本方式送出。請列印合約，雙方簽章後上傳掃描檔。',
  /** 選紙本時，建約精靈第 3 步的標題與說明（#785）。紙本不放簽名框。 */
  paperGuideTitle: '列印與簽章說明',
  paperNoFields: '紙本不用放簽名框。印出的合約已有「立契約書人」簽署欄，雙方在上面簽章。',
  /** 第 1 步選了紙本、之後改回線上時的提醒。 */
} as const;

export type PaperStage = 'awaiting_scan' | 'awaiting_confirmation' | 'completed' | 'declined' | 'voided';
export type PaperSeatStatus = 'no_link' | 'pending' | 'expired' | 'confirmed' | 'declined';

/** 階段的文字。待上傳掃描檔與待對方確認是業者看到的兩個待辦。 */
export const PAPER_STAGE_LABELS: Record<PaperStage, string> = {
  awaiting_scan: '待上傳掃描檔',
  awaiting_confirmation: '待對方確認',
  completed: '對方已全部確認',
  declined: '對方已否認',
  voided: '已撤回',
};

export const PAPER_STAGE_COLORS: Record<PaperStage, 'default' | 'processing' | 'success' | 'error'> = {
  awaiting_scan: 'processing',
  awaiting_confirmation: 'processing',
  completed: 'success',
  declined: 'error',
  voided: 'default',
};

export const PAPER_SEAT_STATUS_LABELS: Record<PaperSeatStatus, string> = {
  no_link: '沒有連結',
  pending: '待確認',
  expired: '已過期',
  confirmed: '已確認',
  declined: '已否認',
};

/** 狀態標籤的色調。只用狀態呈現表的色調，不引入新色。 */
export const PAPER_SEAT_STATUS_COLORS: Record<PaperSeatStatus, 'default' | 'processing' | 'warning' | 'success' | 'error'> = {
  no_link: 'default',
  pending: 'processing',
  expired: 'warning',
  confirmed: 'success',
  declined: 'error',
};

export const PAPER_SIGNING_TEXT = {
  title: '紙本簽署',
  loading: '正在讀取紙本簽署的狀態。',
  loadFailed: '讀取紙本簽署的狀態失敗，請稍後再試。',
  reload: '重新讀取',
  // 待上傳掃描檔
  scanIntro: '請列印合約，雙方簽章後，在下方上傳掃描檔。',
  downloadPdf: '下載列印用 PDF',
  uploadTitle: '上傳掃描檔',
  fileLabel: '掃描檔（PDF）',
  fileHelp: (maxMb: number) => `只收 PDF，檔案不得超過 ${maxMb} MB。`,
  signedOnLabel: '簽署日',
  signedOnHelp: '填紙本上雙方簽署的日期，不得晚於今天。',
  declarationsLegend: '請勾選下列三項聲明',
  submit: '上傳掃描檔',
  // 送出前的確認：傳錯檔不可逆
  uploadConfirmTitle: '要上傳這份掃描檔嗎？',
  uploadConfirmBody: '上傳後沒有替換功能。傳錯檔時，必須先撤回合約，再複製成新草稿重做。',
  uploadConfirmAction: '確認上傳',
  uploadConfirmCancel: '回去檢查',
  uploadDone: '已上傳掃描檔，已產生確認連結。',
  // 傳錯檔
  wrongFile: '傳錯檔時，請先撤回合約，再複製成新草稿重做。系統不提供替換掃描檔。',
  // 確認連結
  linksTitle: '確認連結',
  linksOnce: '連結只保留到你離開這個頁面，請現在取得並交給對方。',
  linksNoMail: '平台不寄信，請你自己把連結交給對方。',
  linkExpires: '期限',
  // 對方的確認狀態
  seatsTitle: '對方的確認狀態',
  seatsSummary: (confirmed: number, total: number) => `對方已確認 ${confirmed} 位，共 ${total} 位。`,
  colParty: '對方',
  colStatus: '狀態',
  colExpires: '期限',
  colOutcomeAt: '確認或否認的時間',
  colActions: '操作',
  reissue: '重發連結',
  reissueConfirm: '新連結只顯示一次，目前未作廢的舊連結會立刻失效。要重發嗎？',
  reissueDone: '已重發確認連結。',
  revoke: '作廢連結',
  revokeConfirm: '作廢後，這個連結立刻失效，對方不能再用它確認。要作廢嗎？',
  revokeDone: '已作廢確認連結。',
  confirmOk: '確定',
  confirmCancel: '取消',
  empty: '沒有需要確認的對方。',
  // 掃描檔的摘要（結案之後仍能查）
  scanTitle: '掃描檔',
  scanSignedOn: '簽署日',
  scanUploadedAt: '上傳時間',
  scanSize: '檔案大小',
  // 結果
  completed: '對方已全部確認。',
  declined: '有對方否認這份契約。掃描檔仍然保留。',
  voided: '合約已撤回。',
  eventResendFailed: '對方的確認結果還沒有送進簽署流程，系統會在下次讀取時再試。',
  noValue: '無',
} as const;

/** 詳情頁「下一步」區塊在紙本簽署時的文字。線上送簽的文字不變。 */
export const PAPER_NEXT_STEP: Record<'awaiting_scan' | 'awaiting_confirmation', { headline: string; detail: string }> = {
  awaiting_scan: {
    headline: '上傳雙方簽章後的掃描檔',
    detail: '請列印合約，雙方簽章後，在「紙本簽署」區塊上傳掃描檔。',
  },
  awaiting_confirmation: {
    headline: '等待對方確認',
    detail: '請把確認連結交給每位對方。每位對方確認後，合約才算完成。',
  },
};

/** 上傳表單欄位的錯誤。送出後才顯示。 */
export const PAPER_UPLOAD_FIELD_ERRORS = {
  fileRequired: '請選擇掃描檔。',
  fileTooLarge: (maxMb: number) => `掃描檔不得超過 ${maxMb} MB，請壓縮後再選。`,
  notPdf: '掃描檔必須是 PDF，請改選 PDF 檔。',
  signedOnRequired: '請選擇簽署日。',
  signedOnFuture: '簽署日不得晚於今天，請選擇今天或更早的日期。',
  declarationsRequired: '請勾選全部三項聲明。',
} as const;

/** API 回的錯誤碼對應的固定文字。畫面不顯示伺服器的原文。 */
export const PAPER_HOST_ERRORS = {
  form_invalid: '送出的內容格式有誤，請重新整理頁面後再試。',
  file_required: PAPER_UPLOAD_FIELD_ERRORS.fileRequired,
  file_too_large: '掃描檔太大，請壓縮後再選。',
  not_pdf: PAPER_UPLOAD_FIELD_ERRORS.notPdf,
  signed_on_invalid: '簽署日不是有效的日期，請重新選擇。',
  signed_on_future: PAPER_UPLOAD_FIELD_ERRORS.signedOnFuture,
  declarations_required: PAPER_UPLOAD_FIELD_ERRORS.declarationsRequired,
  declaration_stale: '聲明的文字已更新。請重新整理頁面，讀過後再上傳。',
  not_paper_task: '這份合約不是用紙本方式送簽。',
  task_not_in_progress: '簽署任務已結束，或合約不在簽署中。',
  paper_not_supported: '這份合約的分流條件不支援紙本簽署。',
  paper_no_counterparty: '這份合約沒有需要確認的對方，不能用紙本簽署。',
  scan_already_uploaded: '掃描檔已上傳過。傳錯檔時，請先撤回合約，再複製成新草稿。',
  scan_not_uploaded: '還沒有上傳掃描檔。',
  seat_not_found: '找不到這位對方。請重新整理頁面。',
  link_not_found: '找不到這個確認連結。請重新整理頁面。',
  seat_already_answered: '這位對方已經確認或否認，不能重發連結。',
  link_not_active: '這個連結已經作廢或已有結果，不能再作廢。',
} as const satisfies Record<HostRefusalCode, string>;

const STATUS_ERRORS: Record<number, string> = {
  0: '無法連線到伺服器，請檢查網路後再試。',
  401: '登入已逾時，請重新登入後再試。',
  403: '你沒有權限做這個操作。',
  404: '找不到這份合約。',
};

export const PAPER_FALLBACK_ERROR = '操作失敗，請稍後再試。';

function isHostCode(code: unknown): code is HostRefusalCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(PAPER_HOST_ERRORS, code);
}

/** API 失敗回應的文字。先看原因碼，再看狀態碼，最後用固定的後備句。 */
export function paperErrorText(status: number, code: unknown): string {
  if (isHostCode(code)) return PAPER_HOST_ERRORS[code];
  return STATUS_ERRORS[status] ?? PAPER_FALLBACK_ERROR;
}

/** 確認連結的完整網址：目前的網域加 API 回的站內路徑。 */
export function confirmationUrl(origin: string, path: string): string {
  return `${origin.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`;
}

/** 檔案上限的 MB 數，給畫面的說明用。 */
export function maxMegabytes(maxBytes: number): number {
  return Math.round(maxBytes / (1024 * 1024));
}
