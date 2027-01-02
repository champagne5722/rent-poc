import { expireCancellation } from '../../before-start-cancellation/record';
import { actForCurrentHandler } from '../../case-store/acting-handler';
import type { OrgTx } from '../../pg/with-tx';
import type { OrgTimer, TimerFire } from './registry';

// 起租前解除過期（#1561）。送出後 7 天，或起租日前一天結束時，先到者失效，契約照舊有效。
//
// 讀取與同意都用當下的日期判斷有沒有過期，不等這個計時器。這裡只把狀態標成已失效並寫稽核。
// scan：等同意而且最後一天已過的解除。日期是最後一天的隔天，補跑多日是同一把鍵。
// fire：更新時再檢查一次。同意先提交時，這裡更新不到列，什麼都不做；這裡先提交時，同意讀到已失效而被擋下。

export const beforeStartCancellationExpiryTimer: OrgTimer = {
  name: 'before_start_cancellation_expiry',
  scope: 'org',

  async scan(tx: OrgTx, today: string): Promise<TimerFire[]> {
    const { rows } = await tx.query<{ id: string; due: string }>(
      `SELECT id, to_char(expires_on + 1, 'YYYY-MM-DD') AS due FROM org.before_start_cancellations
        WHERE org_id = current_setting('app.org_id', true) AND status = 'pending' AND expires_on < $1::date ORDER BY id`,
      [today],
    );
    return rows.map((row) => ({ subjectId: row.id, event: 'expired', date: row.due }));
  },

  async fire(tx: OrgTx, fire: TimerFire): Promise<void> {
    const { rows } = await tx.query<{ case_id: string }>(`SELECT case_id FROM org.before_start_cancellations WHERE org_id = current_setting('app.org_id', true) AND id = $1`, [fire.subjectId]);
    if (!rows[0]) return;
    await actForCurrentHandler(tx, { kind: 'case', id: rows[0].case_id });
    await expireCancellation(tx, rows[0].case_id, fire.date);
  },
};
