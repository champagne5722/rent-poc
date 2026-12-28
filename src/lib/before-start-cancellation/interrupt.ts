import { appendAudit } from '../audit';
import { notify } from '../notifications';
import type { OrgTx } from '../pg/with-tx';
import type { InterruptedBy } from './read';

// 等同意期間發生別的事，這一份解除自動結束（#1561）。
// 結束由資料庫的觸發器做（migration 0600），所以不經過這個檔的寫入也會結束。這裡只補稽核與通知，在同一個交易。
// 這個檔不引用案件與帳務的模組：登錄入帳（ledger/confirm-receipt.ts）與送出點交（inspection-records/repository.ts）都用它。

/** 這件案件是不是已經在起租前解除。呼叫端必須先鎖住案件或押金台帳，讀到的才是同意之後的結果。 */
export async function isCancelledBeforeStart(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(`SELECT 1 FROM org.before_start_cancellations WHERE org_id = current_setting('app.org_id', true) AND case_id = $1 AND status = 'agreed'`, [caseId]);
  return rows.length > 0;
}

/** 發生了什麼，以及屋主現在做得到的下一步。入帳與點交之後不能再送出（before_start_cancellation_blocker），所以不得叫屋主重新送出。 */
const BODY: Readonly<Record<InterruptedBy, string>> = {
  receipt:
    '等承租人同意的期間登錄了入帳，所以這一份解除不再有效。有入帳的案件目前不能再送出起租前解除。租約要繼續時不必做任何事；雙方仍要結束租約時，請在案件頁發起退租。',
  move_in_submitted:
    '等承租人同意的期間送出了入住點交，所以這一份解除不再有效。送出入住點交之後不能再送出起租前解除。租約要繼續時不必做任何事；雙方仍要結束租約時，請在案件頁發起退租。',
  case_left_active: '案件已經離開生效中，所以這一份解除不再有效。請在案件頁照目前的狀態往下做。',
};

/** 這個交易讓一份解除自動結束時，寫稽核並通知主辦組織。沒有就什麼都不做。 */
export async function reportInterruptedCancellation(tx: OrgTx, caseId: string): Promise<void> {
  // now() 是交易開始的時間，所以只找得到這個交易結束的那一份
  const { rows } = await tx.query<{ id: string; interrupted_by: InterruptedBy }>(
    `SELECT id, interrupted_by FROM org.before_start_cancellations
      WHERE org_id = current_setting('app.org_id', true) AND case_id = $1 AND status = 'interrupted' AND ended_at = now()`,
    [caseId],
  );
  for (const row of rows) {
    await notify(tx, {
      kind: 'before_start_cancellation.interrupted',
      title: '起租前解除已自動結束，租約照舊有效',
      body: BODY[row.interrupted_by],
      linkPath: `/cases/${caseId}`,
    });
    await appendAudit(tx, { action: 'before_start_cancellation.interrupt', object: { type: 'case', id: caseId }, payload: { caseId, cancellationId: row.id, cause: row.interrupted_by } });
  }
}
