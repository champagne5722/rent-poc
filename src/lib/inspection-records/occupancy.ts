import type { OrgTx } from '../pg/with-tx';

// 承租人有沒有入住的紀錄（#1603）。發起退租的共同入口與終止通知的自動推進讀同一份判斷，不各寫一份。
// 這個檔不引用發起退租與終止通知的模組：兩邊都讀它。

/**
 * 已經入住：入住點交雙方都確認了。續約案件的承租人本來就住在裡面，沒有入住點交，新租期開始就算。
 * 租期開始了但沒有入住點交紀錄的案件不猜：回 false，由經手方完成入住點交，或在發起退租時聲明承租人已經入住。
 * termStart 是租期起日（沒有時傳 null，續約案件就不算已入住），today 是台灣日期。
 */
export async function hasMovedIn(tx: OrgTx, caseId: string, termStart: string | null, today: string): Promise<boolean> {
  const { rows } = await tx.query<{ moved_in: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM org.inspection_records r WHERE r.org_id = k.org_id AND r.case_id = k.id AND r.kind = 'move_in' AND r.state = 'confirmed')
            OR ($2::boolean AND EXISTS (SELECT 1 FROM org.case_renewals n WHERE n.org_id = k.org_id AND n.case_id = k.id)) AS moved_in
       FROM org.cases k WHERE k.org_id = current_setting('app.org_id', true) AND k.id = $1`,
    [caseId, termStart !== null && termStart <= today],
  );
  return rows[0]?.moved_in === true;
}

/** 這件案件是不是續約案件（承租人本來就住在裡面，沒有入住點交）。 */
export async function isRenewalCase(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(`SELECT 1 FROM org.case_renewals n WHERE n.org_id = current_setting('app.org_id', true) AND n.case_id = $1 LIMIT 1`, [caseId]);
  return rows.length > 0;
}
