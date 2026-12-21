import { appendAudit } from '../audit';
import { dbNow } from '../pg/clock';
import type { OrgTx } from '../pg/with-tx';
import { LINK_PLACEHOLDER } from './content';
import { deliveryLinkUrl } from './link';
import { IN_ORG, lockCase, recordDeliveryEvent, replaceLinkCode } from './store';
import { consentMailEnabled } from './target';

// 交付信的派送（#1053），由 notifications/dispatch.ts 在寄信前後呼叫。

async function deliveryOfEmail(tx: OrgTx, emailId: string): Promise<{ id: string; caseId: string } | null> {
  const { rows } = await tx.query<{ id: string; case_id: string }>(
    `SELECT id, case_id FROM org.sublease_consent_deliveries WHERE notification_email_id = $1 AND org_id = ${IN_ORG}`,
    [emailId],
  );
  return rows[0] ? { id: rows[0].id, caseId: rows[0].case_id } : null;
}

/**
 * 寄信前產生連結，回要寄出的內文。每次嘗試都換新的連結碼：失敗的那次沒有人收到。
 * 下列情況回 null，這封信不再寄：業者已重寄或取得連結（寄了會讓剛轉交的連結失效）；排信之後平台改成不寄信（不得寫成已寄出）。
 */
export async function composeConsentMail(tx: OrgTx, emailId: string, storedText: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<string | null> {
  const origin = env.APP_ORIGIN;
  const delivery = await deliveryOfEmail(tx, emailId);
  if (!delivery || !origin || !consentMailEnabled(env)) return null;
  await lockCase(tx, delivery.caseId);
  const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.sublease_consent_deliveries WHERE case_id = $1 AND org_id = ${IN_ORG} ORDER BY id DESC LIMIT 1`, [delivery.caseId]);
  if (rows[0]?.id !== delivery.id) return null;
  const { code, codeHash } = await replaceLinkCode(tx, delivery.caseId);
  await tx.query(`UPDATE org.sublease_consent_deliveries SET code_hash = $2 WHERE id = $1 AND org_id = ${IN_ORG}`, [delivery.id, codeHash]);
  return storedText.replaceAll(LINK_PLACEHOLDER, deliveryLinkUrl(origin, code));
}

/** 交付信真的寄出之後：寫案件事件與稽核事件。 */
export async function recordConsentMailSent(tx: OrgTx, emailId: string): Promise<void> {
  const delivery = await deliveryOfEmail(tx, emailId);
  if (!delivery) return;
  await recordDeliveryEvent(tx, delivery.caseId, { status: 'sent', deliveryId: delivery.id, now: await dbNow(tx) });
  await appendAudit(tx, { action: 'sublease_consent_delivery.send', object: { type: 'case', id: delivery.caseId }, payload: { delivery_id: delivery.id } });
}
