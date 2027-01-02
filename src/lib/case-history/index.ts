import type { OrgTx } from '../pg/with-tx';

// 租賃單位的履歷（#1038，ADR-0094「結束：把結果寫回資產」，data-model 4.1 的 case_history）。
// 案件結束時由資料庫寫入（migration 0401 的 registry.write_back_on_case_end，0481 多「續約」），這裡只讀。
// 誰看得到什麼由 registry.rental_unit_history_for 判定（migration 0513）：自己登錄這個單位的組織（屋主）看全部，其他組織只看自己主辦的案件。
// 業者因為申請而看得到這個單位時，也只看自己主辦的（#1576，ADR-0106 決議 3）。案件結束、申請失效之後照舊看得到自己的。
// 別的組織填的結束原因文字，只給屋主是當事人的四種案件；轉租與日後新增的種類是空值（#1470，ADR-0112 決議 8）。

export type CaseEndReason = 'expiry' | 'early_termination' | 'owner_release' | 'handover' | 'unspecified' | 'renewal' | 'before_start_cancellation';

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
  /** 沒有起租：雙方在起租日之前解除（#1561）。這時期間是原本約定的那一段，沒有人住過。 */
  neverStarted: boolean;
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

const ENTRY_COLUMNS = `h.case_id, h.own, h.case_kind, to_char(h.period_start, 'YYYY-MM-DD') AS period_start, to_char(h.period_end, 'YYYY-MM-DD') AS period_end,
            to_char(h.ended_on, 'YYYY-MM-DD') AS ended_on, h.end_reason, h.end_reason_text`;

const toEntry = (r: Row): CaseHistoryEntry => ({
  caseId: r.case_id,
  own: r.own,
  caseKind: r.case_kind,
  periodStart: r.period_start,
  periodEnd: r.period_end,
  endedOn: r.ended_on,
  endReason: r.end_reason,
  neverStarted: r.end_reason === 'before_start_cancellation',
  endReasonText: r.end_reason_text,
});

/** 租賃單位的履歷，新的在前。 */
export async function listUnitCaseHistory(tx: OrgTx, rentalUnitId: string): Promise<CaseHistoryEntry[]> {
  const { rows } = await tx.query<Row>(`SELECT ${ENTRY_COLUMNS} FROM registry.rental_unit_history_for($1) h`, [rentalUnitId]);
  return rows.map(toEntry);
}

/** 自己主辦的一筆履歷，多了租賃單位：一件案件得有多個租賃單位。 */
export interface OwnCaseHistoryEntry extends CaseHistoryEntry {
  rentalUnitId: string;
}

/**
 * 一件案件的租賃單位的履歷，只有目前組織主辦的那幾筆，新的在前（#1576）。
 * 從案件的標的（org.case_targets）找租賃單位，不經過物件，所以申請失效、讀不到房子之後照舊讀得到。
 * 案件不是目前組織主辦時是空陣列。屋主組織主辦的租賃案件也只回自己的，別人主辦的從物件的履歷讀。
 */
export async function listOwnCaseHistoryOfCase(tx: OrgTx, caseId: string): Promise<OwnCaseHistoryEntry[]> {
  const { rows } = await tx.query<Row & { rental_unit_id: string }>(
    `SELECT t.rental_unit_id, ${ENTRY_COLUMNS}
       FROM org.case_targets t
      CROSS JOIN LATERAL registry.rental_unit_history_for(t.rental_unit_id) h
      WHERE t.org_id = current_setting('app.org_id', true) AND t.case_id = $1 AND t.rental_unit_id IS NOT NULL AND h.own
      ORDER BY h.ended_on DESC, h.case_id DESC, t.rental_unit_id`,
    [caseId],
  );
  return rows.map((r) => ({ ...toEntry(r), rentalUnitId: r.rental_unit_id }));
}
