import { dispatchNotificationEmail } from '../notifications';
import { withTx } from '../pg/database';
import { systemWork } from '../pg/with-tx';
import { IN_ORG } from './store';

/**
 * 交易提交之後，馬上派送這件案件還在排隊的交付信（#1053）。契約書簽訂時就要交付，不等排程。
 * 失敗只寫 log，不影響呼叫端的結果：派送失敗的列留在 outbox，由排程重試。沒有排隊的信時什麼都不做。
 */
export async function dispatchConsentMails(orgId: string, caseId: string): Promise<void> {
  try {
    const queued = await withTx(systemWork(orgId), async (tx) =>
      (
        await tx.query<{ id: string }>(
          `SELECT o.id FROM org.sublease_consent_deliveries v
             JOIN org.outbox o ON o.org_id = v.org_id AND o.action = 'send_email' AND o.subject_type = 'notification_email' AND o.subject_id = v.notification_email_id
            WHERE v.case_id = $1 AND v.org_id = ${IN_ORG} AND o.status = 'pending' ORDER BY v.id`,
          [caseId],
        )
      ).rows,
    );
    for (const { id } of queued) await dispatchNotificationEmail(orgId, id);
  } catch (error) {
    console.error('[sublease-consent-delivery] 交付信派送失敗', error);
  }
}
