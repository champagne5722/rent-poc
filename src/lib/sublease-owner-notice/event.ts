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

/**
 * 寄出之前呼叫：留存的收件人現在還是不是這件案件的屋主，地址也沒有變（org.sublease_notice_recipient_valid，migration 0611）。
 * 內文有次承租人的姓名與通訊地址，所以排入之後才離開組織、或屋主換人的，不得再寄。查不到留存的那一列時也不寄。
 */
export async function ownerNoticeStillDeliverable(tx: OrgTx, notificationEmailId: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT org.sublease_notice_recipient_valid(n.org_id, n.case_id, n.owner_party_id, e.to_email) AS ok
       FROM org.sublease_owner_notices n JOIN org.notification_emails e ON e.org_id = n.org_id AND e.id = n.notification_email_id
      WHERE n.notification_email_id = $1 AND n.org_id = current_setting('app.org_id', true)`,
    [notificationEmailId],
  );
  return rows[0]?.ok === true;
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
