import { actForCurrentHandler } from '../case-store/acting-handler';
import { insertCaseEvent } from '../case-store/repository';
import { buildCaseEvent } from '../cases';
import type { OrgTx } from '../pg/with-tx';

// 通知出租人的案件事件（ADR-0112 決議 7）。寄出或記錄書面通知時寫一筆，案件停在原本的狀態。
// payload 只放方式，不放收件人、通知內容與次承租人的資料。

export async function recordLessorNotified(tx: OrgTx, caseId: string, channel: 'electronic' | 'paper', options: { now?: Date; actorPartyId?: string | null } = {}): Promise<void> {
  const { rows } = await tx.query<{ state: never }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true)`, [caseId]);
  if (!rows[0]) return;
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('lessor_notified', options.now ?? new Date(), { channel }),
    fromState: rows[0].state,
    toState: rows[0].state,
    actorPartyId: options.actorPartyId ?? null,
  });
}

/** email 真的寄出之後呼叫。不是通知出租人的 email 時什麼都不做。 */
export async function recordLessorNotifiedByEmail(tx: OrgTx, notificationEmailId: string): Promise<void> {
  const { rows } = await tx.query<{ case_id: string }>(
    `SELECT case_id FROM org.sublease_owner_notices WHERE notification_email_id = $1 AND org_id = current_setting('app.org_id', true)`,
    [notificationEmailId],
  );
  if (!rows[0]) return;
  await actForCurrentHandler(tx, { kind: 'case', id: rows[0].case_id });
  await recordLessorNotified(tx, rows[0].case_id, 'electronic');
}
