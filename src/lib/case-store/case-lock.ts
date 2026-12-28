import type { OrgTx } from '../pg/with-tx';

/**
 * 鎖住案件列。同一件案件的送簽、複製合約、刪除草稿、附件二的送簽、交付、派送、重寄與取得連結依序進行。
 * 用 FOR NO KEY UPDATE：它和自己互斥，所以上述的呼叫仍然依序；但不和外鍵檢查的 FOR KEY SHARE 衝突，
 * 其他表寫入指向案件的外鍵（案件事件、成員、稽核關聯）時不必等這把鎖，也就不會和持鎖的交易互等。
 * 上鎖順序固定是經手紀錄、合約、案件、押金台帳、稽核鏈，和簽署結果進來時相同，否則兩個交易會互等。經手紀錄在授權時就鎖了（ADR-0122 決議 4）。
 * 寫案件的帳（入帳確認、取消應收期別、結案、續約的押金移轉）一律先呼叫這個函式，再鎖押金台帳（#1721，規則在 src/lib/ledger/README.md
 * 的「鎖的順序」，由 src/lib/ledger/lock-order.guard.test.ts 守住）：
 * - 會產生交付的寫入（加入共同承租人、更正 email）、複製合約、刪除草稿與單獨重送附件二，必須在寫任何東西之前就呼叫。
 * - 送簽（onContractSentForCase）先寫自己的合約，再呼叫，之後才寫案件。
 * - 合約先鎖，因為寫入交付時外鍵會鎖合約列。
 */
export async function lockCase(tx: OrgTx, caseId: string): Promise<void> {
  await tx.query(
    `SELECT 1 FROM org.contracts WHERE org_id = current_setting('app.org_id', true) AND id = org.case_contract_id(current_setting('app.org_id', true), $1) FOR KEY SHARE`,
    [caseId],
  );
  await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true) FOR NO KEY UPDATE`, [caseId]);
}
