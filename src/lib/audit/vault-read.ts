import { AUDIT_EVENT_TABLES, keepTxWrites } from '../pg/with-tx';

/**
 * 保留寫入（#1720）：開啟原檔的稽核事件（vault.read）。
 * 事件在讀檔之前寫入：沒有紀錄就沒有讀取。之後才發現檔案遺失或內容與登記時不同，請求回 404 或 409，
 * 這次開啟仍然要留紀錄，所以不算被拒絕的操作留下的半套寫入。只放行稽核事件的表。
 * 每一個「先寫 vault.read 再回檔案位置」的函式都呼叫它。
 */
export function keepVaultReadAudit(): void {
  keepTxWrites('開啟原檔的稽核事件（vault.read）在讀檔之前寫入。檔案遺失或內容不符而回 404、409 時，這次開啟仍然要留紀錄', AUDIT_EVENT_TABLES);
}
