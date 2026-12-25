import type { OrgTx, SystemRecordRef } from '../pg/with-tx';

/**
 * 這個交易接下來寫的稽核、站內通知與信，記在這件案件現在的經手方（#1593，ADR-0122 決議 6）。
 *
 * 成員與系統的動作都在資料所在組織的交易裡執行。換手之後不呼叫這一個，前一手會從自己的稽核紀錄與通知看到之後的動作。
 * 案件沒有換過手時什麼都不變。
 * - 案件成員的交易：withCaseMemberTx 已經呼叫。
 * - 系統工作（withTx 的 `system: true`）：知道是哪件案件的那一刻呼叫，或把 `record` 寫進脈絡。同一個交易換處理另一件案件時再呼叫一次。
 */
export async function actForCurrentHandler(tx: OrgTx, record: SystemRecordRef): Promise<void> {
  await tx.query('SELECT org.act_for_current_handler($1, $2)', [record.kind, record.id]);
}
