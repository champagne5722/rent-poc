import { jsonError } from './http';

// 送簽處理中不得改草稿（#1589），也不得放棄案件（#1664）。不動產說明書送簽處理中，也不得換檔案（#1641）、換簽署人、放棄案件或刪除租約草稿（#1654）；簽署中也不得改派經紀人。附件二送簽處理中，也不得放棄案件（#1667）。
// 點交證明送簽處理中，不得改承租人、共同承租人與他們的姓名（#1783）。
// 擋下的是資料庫（migration 0521、0523、0526、0527、0528、0611），契約的錯誤代碼固定是 CS001，不動產說明書是 CS002，附件二是 CS003，點交證明是 CS004。
// 這裡把它轉成使用者看得懂的 409。寫草稿與上傳不動產說明書的 route 都經過 inOrgTxAs（org-route.ts），委託人與放棄案件的 route 自己接。

export const CONTRACT_SENDING_SQLSTATE = 'CS001';
export const CONTRACT_SENDING_CODE = 'contract_sending';
export const CONTRACT_SENDING_MESSAGE = '這份合約正在送簽，暫時不能修改或刪除，請稍後重新整理再試';

/** 放棄案件時用這一句：使用者按的是放棄，不是改合約。代碼相同。 */
export const ABANDON_WHILE_SENDING_MESSAGE = '合約正在送簽，暫時不能放棄案件，請稍後重新整理再試';

export const DISCLOSURE_SENDING_SQLSTATE = 'CS002';
export const DISCLOSURE_SENDING_CODE = 'disclosure_sending';
export const DISCLOSURE_SENDING_MESSAGE = '不動產說明書正在送簽，暫時不能做這項變更，請稍後重新整理再試';

export const CONSENT_SENDING_SQLSTATE = 'CS003';
export const CONSENT_SENDING_CODE = 'sublease_consent_sending';
export const CONSENT_SENDING_MESSAGE = '附件二正在送簽，暫時不能放棄案件，請稍後重新整理再試';

// 點交證明送簽處理中，不得改承租人、共同承租人與他們的姓名（#1783，migration 0611）：簽署人的姓名已經印在送出的證明上
export const CERTIFICATE_SENDING_SQLSTATE = 'CS004';
export const CERTIFICATE_SENDING_CODE = 'certificate_sending';
export const CERTIFICATE_SENDING_MESSAGE = '點交證明正在送簽，暫時不能修改承租人與共同承租人，請稍後重新整理再試';

const sqlstateOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

export const contractSendingResponse = (message: string = CONTRACT_SENDING_MESSAGE): Response => jsonError(409, message, CONTRACT_SENDING_CODE);

/** 資料庫因為送簽處理中而擋下時，回給使用者的 409。其他錯誤回 null。contractMessage 是合約送簽處理中的說明。 */
export function sendingResponseOf(error: unknown, contractMessage: string = CONTRACT_SENDING_MESSAGE): Response | null {
  if (sqlstateOf(error) === CONTRACT_SENDING_SQLSTATE) return contractSendingResponse(contractMessage);
  if (sqlstateOf(error) === DISCLOSURE_SENDING_SQLSTATE) return jsonError(409, DISCLOSURE_SENDING_MESSAGE, DISCLOSURE_SENDING_CODE);
  if (sqlstateOf(error) === CONSENT_SENDING_SQLSTATE) return jsonError(409, CONSENT_SENDING_MESSAGE, CONSENT_SENDING_CODE);
  if (sqlstateOf(error) === CERTIFICATE_SENDING_SQLSTATE) return jsonError(409, CERTIFICATE_SENDING_MESSAGE, CERTIFICATE_SENDING_CODE);
  return null;
}
