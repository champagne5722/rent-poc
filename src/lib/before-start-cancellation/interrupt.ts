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

const CAUSE: Readonly<Record<InterruptedBy, string>> = {
  receipt: '等承租人同意的期間登錄了入帳',
  move_in_submitted: '等承租人同意的期間送出了入住點交',
  case_left_active: '案件已經離開生效中',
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
      body: `${CAUSE[row.interrupted_by]}，所以這一份解除不再有效。仍要解除時，請確認案件的情況後重新送出。`,
      linkPath: `/cases/${caseId}`,
    });
    await appendAudit(tx, { action: 'before_start_cancellation.interrupt', object: { type: 'case', id: caseId }, payload: { caseId, cancellationId: row.id, cause: row.interrupted_by } });
  }
}
