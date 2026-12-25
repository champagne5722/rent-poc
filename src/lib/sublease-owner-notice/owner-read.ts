import type { OrgTx } from '../pg/with-tx';

// 屋主讀轉租通知的四項（#1025，ADR-0112 決議 8）。入口與條件在資料庫（migration 0327，租賃範圍與沒有門牌的物件的取值在 0525）。
// 依據：住宅包租契約應約定及不得約定事項第 11 點第 1 項第 4 款。屋主不是轉租契約的當事人，只讀這四項，讀不到契約全文。
// 讀不到的一切情形（不是自己的案件、通知還沒記錄、合約還沒簽完）都是 null，不說原因。

/** 四項：轉租標的範圍（地址加全部或一部）、租賃期間、次承租人姓名、次承租人通訊地址。沒有其他欄位。 */
export interface SubleaseNoticeForOwner {
  propertyAddress: string;
  scope: 'whole' | 'part';
  scopeNote: string | null;
  startDate: string;
  endDate: string;
  subtenantName: string;
  subtenantAddress: string;
}

/**
 * 誰能呼叫：已在 `inOrgTx`（帶 party）內的屋主。案件編號以外的條件由資料庫判定，呼叫者不能指定案件所在的組織。
 */
export async function getSubleaseNoticeForOwner(tx: OrgTx, caseId: string): Promise<SubleaseNoticeForOwner | null> {
  const { rows } = await tx.query<{
    property_address: string | null;
    scope: 'whole' | 'part';
    scope_note: string | null;
    start_date: string | null;
    end_date: string | null;
    subtenant_name: string | null;
    subtenant_address: string;
  }>('SELECT * FROM org.owner_sublease_notice($1)', [caseId]);
  const r = rows[0];
  if (!r) return null;
  return {
    propertyAddress: r.property_address ?? '',
    scope: r.scope,
    scopeNote: r.scope_note,
    startDate: r.start_date ?? '',
    endDate: r.end_date ?? '',
    subtenantName: r.subtenant_name ?? '',
    subtenantAddress: r.subtenant_address,
  };
}
