import type { OrgTx } from '../pg/with-tx';

// 租賃單位的履歷（#1038，ADR-0094「結束：把結果寫回資產」，data-model 4.1 的 case_history）。
// 案件結束時由資料庫寫入（migration 0401 的 registry.write_back_on_case_end，0481 多「續約」），這裡只讀。
// 誰看得到什麼由 registry.rental_unit_history_for 判定（migration 0513）：自己登錄這個單位的組織（屋主）看全部，其他組織只看自己主辦的案件。
// 業者因為申請而看得到這個單位時，也只看自己主辦的（#1576，ADR-0106 決議 3）。案件結束、申請失效之後照舊看得到自己的。
// 別的組織填的結束原因文字，只給屋主是當事人的四種案件；轉租與日後新增的種類是空值（#1470，ADR-0112 決議 8）。

export type CaseEndReason = 'expiry' | 'early_termination' | 'owner_release' | 'handover' | 'unspecified' | 'renewal';

export interface CaseHistoryEntry {
  /** 自己組織的案件才有，別的組織的案件是 null。 */
  caseId: string | null;
  own: boolean;
  caseKind: 'lease' | 'master_lease' | 'sublease' | 'management' | 'letting_mandate';
  /** 期間的第一天與最後一天（含），YYYY-MM-DD。提前終止時最後一天是終止日。沒有時是 null。 */
  periodStart: string | null;
  periodEnd: string | null;
  /** 案件結束的台北日期。 */
  endedOn: string;
  endReason: CaseEndReason;
  /** 提前終止時業者填的原因。別的組織主辦的轉租案件一律是 null。 */
  endReasonText: string | null;
}

type Row = {
  case_id: string | null;
  own: boolean;
  case_kind: CaseHistoryEntry['caseKind'];
  period_start: string | null;
  period_end: string | null;
  ended_on: string;
  end_reason: CaseEndReason;
  end_reason_text: string | null;
};

/** 租賃單位的履歷，新的在前。 */
export async function listUnitCaseHistory(tx: OrgTx, rentalUnitId: string): Promise<CaseHistoryEntry[]> {
  const { rows } = await tx.query<Row>(
    `SELECT case_id, own, case_kind, to_char(period_start, 'YYYY-MM-DD') AS period_start, to_char(period_end, 'YYYY-MM-DD') AS period_end,
            to_char(ended_on, 'YYYY-MM-DD') AS ended_on, end_reason, end_reason_text
       FROM registry.rental_unit_history_for($1)`,
    [rentalUnitId],
  );
  return rows.map((r) => ({
    caseId: r.case_id,
    own: r.own,
    caseKind: r.case_kind,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    endedOn: r.ended_on,
    endReason: r.end_reason,
    endReasonText: r.end_reason_text,
  }));
}
