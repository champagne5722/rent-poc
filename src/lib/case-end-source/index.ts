import type { OrgTx } from '../pg/with-tx';

// 案件結束的來源（#1556，規格 #1553「結束的來源」）。
// 租賃案件結案時記下它是到期、提前終止、續約而結束，還是起租前解除。
//
// 值只有四種：
//   expiry                    到期（走退租結案，發起退租時選到期）
//   early_termination         提前終止（走退租結案，發起退租時選提前終止）
//   renewal                   續約。新約起租日到了由系統寫入（#1557，src/lib/case-store/renewal-settlement.ts）
//   before_start_cancellation 起租前解除。由 #1554 寫入，這裡只定義
// 沒有來源是 null：走退租結案但發起退租時沒有填原因、舊案件沒有紀錄時，不猜。
//
// 來源記在結案事件的內容（payload.endSource）。系統外結算與「結束此案件」的兩種案件都用 moveOutEndSource 取值寫入（#1784），
// 值是有效的那一筆發起退租的結束原因。
// 哪一筆有效由資料庫函式 org.case_move_out 判斷（migration 0631），和終止日、租賃單位履歷採同一筆；先後確定不了時是 null。
// 讀的規則集中在資料庫函式 org.case_end_source（migration 0481、0631）：結案事件有來源就用它。
// 沒有值的舊事件才回查發起退租那一筆，不看從哪個出口結案（#1784）；兩邊都沒有是 null。
// 已經結案的舊案件走同一個函式，所以回答與新案件一致。
// 租賃單位的履歷（registry.rental_unit_history）用同一個來源，多「續約」這個值；別種案件既有的結束原因不變。
// 履歷的對照寫在 registry.write_back_on_case_end（最新版在 migration 0640，以 0631 的本體為底），是另外一份，不呼叫 org.case_end_source。來源的值或對照改動時，兩處必須一起改。
//
// 只有主辦組織讀得到。別的組織的成員、承租人與沒有關係的組織一律是 null。

export const CASE_END_SOURCES = ['expiry', 'early_termination', 'renewal', 'before_start_cancellation'] as const;
export type CaseEndSource = (typeof CASE_END_SOURCES)[number];

/** 這件案件有效的那一筆發起退租記的結束原因，對應成來源。沒有、沒有填原因、先後確定不了時是 null。只讀目前組織脈絡內的案件事件。 */
export async function moveOutEndSource(tx: OrgTx, caseId: string): Promise<CaseEndSource | null> {
  const { rows } = await tx.query<{ source: CaseEndSource | null }>('SELECT org.case_move_out_end_source($1) AS source', [caseId]);
  return rows[0]?.source ?? null;
}

/** 案件結束的來源。案件不是主辦組織自己的、還沒結案或沒有紀錄時是 null。 */
export async function readCaseEndSource(tx: OrgTx, caseId: string): Promise<CaseEndSource | null> {
  const { rows } = await tx.query<{ source: CaseEndSource | null }>(
    `SELECT org.case_end_source(k.org_id, k.id) AS source FROM org.cases k WHERE k.id = $1 AND k.org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return rows[0]?.source ?? null;
}
