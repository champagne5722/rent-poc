import { jsonError } from './http';

// 送簽處理中不得改草稿（#1589）。擋下的是資料庫（migration 0521），錯誤代碼固定是 CS001。
// 這裡把它轉成使用者看得懂的 409。寫草稿的 route 都經過 inOrgTxAs（org-route.ts），委託人的 route 自己接。

export const CONTRACT_SENDING_SQLSTATE = 'CS001';
export const CONTRACT_SENDING_CODE = 'contract_sending';
export const CONTRACT_SENDING_MESSAGE = '這份合約正在送簽，暫時不能修改或刪除，請稍後重新整理再試';

export function isContractSendingError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === CONTRACT_SENDING_SQLSTATE;
}

export const contractSendingResponse = (): Response => jsonError(409, CONTRACT_SENDING_MESSAGE, CONTRACT_SENDING_CODE);
