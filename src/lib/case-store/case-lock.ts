import type { OrgTx } from '../pg/with-tx';

/**
 * 鎖住這件租賃案件所依據的委託管理案件（FOR SHARE），到交易結束才放開（#1784）。沒有就什麼都不鎖。
 * 給「業者能不能做，取決於委託是不是有效」而且寫入不能復原的操作用（取消應收期別）：鎖到之後再判斷一次授權，才寫入。
 *
 * 終止、到期與生效都更新委託管理案件那一列的狀態（FOR NO KEY UPDATE），和 FOR SHARE 互斥，所以兩邊排隊：
 * - 委託先終止：這裡等它提交，之後的判斷讀到委託已經無效，拒絕。
 * - 這裡先鎖到：終止等這個交易提交，這次的寫入成立，委託之後才終止。
 * 兩個同樣依據這份委託的操作不互相等待（FOR SHARE 彼此相容）。
 *
 * 上鎖順序：委託管理案件排在最前面，在租賃案件的經手紀錄、合約與案件之前。
 * 委託生效、終止、到期的交易都是先持有委託管理案件，才去動底下的租賃案件（mandate-link.ts、mandate-end.ts），
 * 反過來先鎖租賃案件再等委託，兩邊會互等。所以必須在授權（它會鎖租賃案件的經手紀錄）之前就呼叫：
 * writeAsHostOrMember 與 withCaseMemberTx 的 `lockFirst` 就是這個位置。
 *
 * 哪些委託：和租賃案件連結的（managed_under），以及標的涵蓋同一個租賃單位的。委託有沒有效由資料庫函式
 * registry.on_behalf_mandate 依租賃單位判斷，不看連結，所以兩種都要鎖。已終止、已到期、已放棄的不會再生效，不鎖。
 */
export async function lockMandatesOf(tx: OrgTx, leaseCaseId: string): Promise<void> {
  await tx.query(
    `SELECT 1 FROM org.cases m
      WHERE m.org_id = current_setting('app.org_id', true) AND m.case_kind = 'management' AND m.state NOT IN ('terminated', 'expired', 'abandoned')
        AND (m.id = org.case_prerequisite_id(m.org_id, $1, 'managed_under')
             OR EXISTS (SELECT 1 FROM org.cases l
                         WHERE l.org_id = m.org_id AND l.id = $1
                           AND (l.rental_unit_id = m.rental_unit_id
                                OR EXISTS (SELECT 1 FROM org.case_targets t WHERE t.org_id = m.org_id AND t.case_id = m.id AND t.rental_unit_id = l.rental_unit_id))))
      ORDER BY m.id FOR SHARE OF m`,
    [leaseCaseId],
  );
}

/**
 * 鎖住案件列。同一件案件的送簽、複製合約、刪除草稿、附件二的送簽、交付、派送、重寄與取得連結依序進行。
 * 用 FOR NO KEY UPDATE：它和自己互斥，所以上述的呼叫仍然依序；但不和外鍵檢查的 FOR KEY SHARE 衝突，
 * 其他表寫入指向案件的外鍵（案件事件、成員、稽核關聯）時不必等這把鎖，也就不會和持鎖的交易互等。
 * 上鎖順序固定是經手紀錄、合約、案件、押金台帳、收款帳戶、稽核鏈，和簽署結果進來時相同，否則兩個交易會互等。經手紀錄在授權時就鎖了（ADR-0122 決議 4）。
 * 寫案件的帳（入帳確認、取消應收期別、結案）一律先呼叫這個函式，再鎖押金台帳（#1784、#1781，規則在 src/lib/ledger/README.md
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
