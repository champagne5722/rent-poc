import type { CertificateLapseReason } from '../inspection-certificates/types';

// 點交證明區塊的文字（MIL-138 畫面段）。區塊的標題、狀態說明、按鈕、確認視窗、失效原因與錯誤碼對照都在這裡。
// 狀態的名稱與色調在 status-presentation.ts 的 inspectionCertificate 種類，這裡不重複。
// 稱謂（承租人、出租人、執業人員）由伺服器的 check 回應帶來，這裡不寫甲方、乙方。
// 用詞照 GLOSSARY：點交證明、專任管理人員、送簽、撤回（簽署中）、放棄（尚未送簽）。「撤回」專指中止簽署任務，尚未送簽時不用它也不用「作廢」。每句 40 字以內。

export const CERTIFICATE_TEXT = {
  title: '點交證明',
  loading: '正在讀取點交證明',
  unavailable: '目前讀不到點交證明。請重新整理頁面。',
  // 狀態說明
  noneDetail: '尚未產出。產出後送交簽署，簽署完成才算點交證明完成。',
  noneDetailMoveOut: '尚未產出。產出後送交簽署，簽署完成後案件進入結算中。',
  generatedDetail: '已產出。內容固定為產出當下的點交紀錄。確認簽署人員後送簽。',
  signingDetail: '已送簽，等待簽署人簽署。簽署中得撤回，撤回後得重新產出。',
  completedDetail: '全部簽署人已完成簽署。',
  lapsedDetail: '這份點交證明已失效。得重新產出，內容取自目前的點交紀錄。',
  lapseReasonLabel: '失效原因',
  // 時間
  generatedAt: '產出時間',
  sentAt: '送簽時間',
  completedAt: '完成時間',
  lapsedAt: '失效時間',
  // 按鈕
  generate: '產出點交證明',
  regenerate: '重新產出',
  send: '送簽',
  preview: '預覽 PDF',
  discard: '放棄這份證明',
  withdraw: '撤回',
  download: '下載已簽 PDF',
  recheck: '重新檢查',
  keep: '保留',
  // 不能按的原因
  caseStateBlocked: '案件在生效中或退租中才能產出與送簽。',
  checkPending: '正在檢查，完成後才能送簽。',
  checkBlocked: '請先處理上方列出的原因。',
  checkFailed: '檢查沒有完成，請按重新檢查。',
  intactBlocked: '內容與產出時不一致，不能使用。',
  // 內容完整性
  notIntactTitle: '點交證明的內容與產出時不一致',
  notIntactDetail: '資料可能被改動。這份證明不能送簽，也不能下載。請聯絡平台營運人員。',
  // 送簽前檢查
  checking: '正在檢查能不能送簽',
  blockedTitle: '目前不能送簽',
  signersTitle: '簽署順序',
  signerLine: (title: string, name: string) => `${title}：${name}`,
  usingContractDefault: '沒有另外選人時，沿用合約上的專任管理人員。',
  practitionerHint: '請選擇簽署的專任管理人員。',
  optionsLoading: '正在讀取專任管理人員的候選清單',
  optionsUnavailable: '讀不到專任管理人員的候選清單。',
  // 確認視窗
  sendConfirmTitle: '確認送簽',
  sendConfirmBody: '送簽後，簽署人依序收到簽署信。簽署中得撤回，撤回後得重新產出。',
  sendConfirmOk: '送簽',
  discardConfirmTitle: '放棄點交證明',
  discardConfirmBody: '放棄後，這份證明不能再送簽。得重新產出新的證明。',
  discardConfirmOk: '放棄',
  withdrawConfirmTitle: '撤回點交證明',
  withdrawConfirmBody: '撤回會中止目前的簽署。重新產出後，全部簽署人必須再簽一次。',
  withdrawConfirmOk: '撤回',
  // 成功訊息
  generateDone: '已產出點交證明',
  sendDone: '已送簽',
  sendDoneMock: '已送簽（模擬簽署）',
  discardDone: '已放棄點交證明',
  withdrawDone: '已撤回點交證明',
  // 簽署輔助（MIL-267）：取得簽署連結與 mock 模式的模擬簽署
  signingUnavailable: '目前讀不到簽署進度。請重新整理頁面。',
  signLinkError: '取得簽署連結失敗',
  mockLabel: '模擬 webhook：',
  // 錯誤
  genericError: '操作失敗，請稍後再試。',
  networkError: '連線失敗，請檢查網路後再試。',
  forbiddenError: '沒有權限，或點交證明不存在。',
} as const;

export const CERTIFICATE_LAPSE_REASON_TEXT: Record<CertificateLapseReason, string> = {
  declined: '有簽署人拒簽',
  voided: '簽署已撤回',
  discarded: '送簽前已放棄',
};

/** 伺服器的錯誤碼對照。沒有對照的碼用伺服器的訊息，再沒有就用通用文字。 */
export const CERTIFICATE_ERROR_TEXT: Record<string, string> = {
  not_certifiable: '點交紀錄還沒確認完成，不能產出點交證明。',
  not_applicable: '這個案件沒有點交證明。',
  already_live: '這筆點交紀錄已有有效的點交證明。請重新整理頁面。',
  photo_hash_missing: '有照片的檔案紀錄查不到，不能產出點交證明。',
  wrong_state: '點交證明的狀態已改變。請重新整理頁面。',
  no_contract: '案件沒有可用的現行合約，不能送簽。',
  no_lessee: '案件沒有有效的承租人，不能送簽。',
};

export function certificateErrorText(code: string | null | undefined, serverMessage?: string | null, status?: number): string {
  if (status === 0) return CERTIFICATE_TEXT.networkError;
  if (code && code in CERTIFICATE_ERROR_TEXT) return CERTIFICATE_ERROR_TEXT[code];
  if (status === 403 || status === 404) return CERTIFICATE_TEXT.forbiddenError;
  return serverMessage && serverMessage !== '' ? serverMessage : CERTIFICATE_TEXT.genericError;
}
