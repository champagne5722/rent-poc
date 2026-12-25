import { jsonError } from './http';

// 送簽處理中不得改草稿（#1589），也不得換不動產說明書的檔案（#1641）。
// 擋下的是資料庫（migration 0521、0523），契約的錯誤代碼固定是 CS001，說明書是 CS002。
// 這裡把它轉成使用者看得懂的 409。寫草稿與上傳說明書的 route 都經過 inOrgTxAs（org-route.ts），委託人的 route 自己接。

export const CONTRACT_SENDING_SQLSTATE = 'CS001';
export const CONTRACT_SENDING_CODE = 'contract_sending';
export const CONTRACT_SENDING_MESSAGE = '這份合約正在送簽，暫時不能修改或刪除，請稍後重新整理再試';

export const DISCLOSURE_SENDING_SQLSTATE = 'CS002';
export const DISCLOSURE_SENDING_CODE = 'disclosure_sending';
export const DISCLOSURE_SENDING_MESSAGE = '這份說明書正在送簽，暫時不能更換檔案，請稍後重新整理再試';

const sqlstateOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

export function isContractSendingError(error: unknown): boolean {
  return sqlstateOf(error) === CONTRACT_SENDING_SQLSTATE;
}

export const contractSendingResponse = (): Response => jsonError(409, CONTRACT_SENDING_MESSAGE, CONTRACT_SENDING_CODE);

/** 資料庫因為送簽處理中而擋下時，回給使用者的 409。其他錯誤回 null。 */
export function sendingResponseOf(error: unknown): Response | null {
  if (isContractSendingError(error)) return contractSendingResponse();
  if (sqlstateOf(error) === DISCLOSURE_SENDING_SQLSTATE) return jsonError(409, DISCLOSURE_SENDING_MESSAGE, DISCLOSURE_SENDING_CODE);
  return null;
}
