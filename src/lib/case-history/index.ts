import type { OrgTx } from '../pg/with-tx';

// 租賃單位的履歷（#1038，ADR-0094「結束：把結果寫回資產」，data-model 4.1 的 case_history）。
// 案件結束時由資料庫寫入（migration 0401 的 registry.write_back_on_case_end，0481 多「續約」），這裡只讀。
// 誰看得到什麼由 registry.rental_unit_history_for 判定：持有這個單位的組織看全部，案件的主辦組織看自己的案件。
// 別的組織主辦的轉租案件，結束原因文字是空值（#1470，ADR-0112 決議 8，migration 0512）：屋主不是轉租契約的當事人。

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
