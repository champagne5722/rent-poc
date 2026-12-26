import { appendAudit } from '../audit';
import { actForCurrentHandler } from '../case-store/acting-handler';
import { lockCase } from '../case-store/case-lock';
import { dbNow } from '../pg/clock';
import type { OrgTx } from '../pg/with-tx';
import { LINK_PLACEHOLDER } from './content';
import { deliveryLinkUrl } from './link';
import { IN_ORG, newLinkCode, recordDeliveryEvent, revokeLinks } from './store';
import { consentMailEnabled } from './target';

// 交付信的派送（#1053），由 notifications/dispatch.ts 在寄信前後呼叫。

interface MailedDelivery {
  id: string;
  case_id: string;
  recipient_party_id: string;
}

async function deliveryOfEmail(tx: OrgTx, emailId: string): Promise<MailedDelivery | null> {
  const { rows } = await tx.query<MailedDelivery>(
    `SELECT id, case_id, recipient_party_id FROM org.sublease_consent_deliveries WHERE notification_email_id = $1 AND org_id = ${IN_ORG}`,
    [emailId],
  );
  return rows[0] ?? null;
}

/**
 * 寄信前產生連結，回要寄出的內文。每次嘗試都換新的連結碼：失敗的那次沒有人收到。
 * 先前的連結這時還有效，信真的寄出之後才作廢（recordConsentMailSent），寄送失敗時收件人手上的連結仍能用。
 * 下列情況回 null，這封信不再寄：
 * - 收件人已不是這件案件有效的承租人或共同承租人，或 email 已更正；合約已被拒簽或撤回；案件已放棄。
 * - 業者已對同一位收件人重寄或取得連結（寄了會讓剛轉交的連結失效）。
 * - 排信之後平台改成不寄信（不得寫成已寄出）。
 */
export async function composeConsentMail(tx: OrgTx, emailId: string, storedText: string, env: Readonly<Record<string, string | undefined>> = process.env): Promise<string | null> {
  const origin = env.APP_ORIGIN;
  const delivery = await deliveryOfEmail(tx, emailId);
  if (!delivery || !origin || !consentMailEnabled(env)) return null;
  // 先鎖經手紀錄再鎖案件，順序和其他寫入相同（#1594）
  await actForCurrentHandler(tx, { kind: 'case', id: delivery.case_id });
  await lockCase(tx, delivery.case_id);
  const { rows } = await tx.query<{ ok: boolean }>(
    `SELECT org.sublease_consent_delivery_valid(org_id, id)
            AND NOT EXISTS (SELECT 1 FROM org.sublease_consent_deliveries n
                             WHERE n.org_id = v.org_id AND n.case_id = v.case_id AND n.recipient_party_id = v.recipient_party_id AND n.id > v.id) AS ok
       FROM org.sublease_consent_deliveries v WHERE v.id = $1 AND v.org_id = ${IN_ORG}`,
    [delivery.id],
  );
  if (rows[0]?.ok !== true) return null;
  const { code, codeHash } = newLinkCode();
  await tx.query(`UPDATE org.sublease_consent_deliveries SET code_hash = $2 WHERE id = $1 AND org_id = ${IN_ORG}`, [delivery.id, codeHash]);
  return storedText.replaceAll(LINK_PLACEHOLDER, deliveryLinkUrl(origin, code));
}

/** 交付信真的寄出之後：作廢這位收件人先前的連結，寫案件事件與稽核事件。寄信途中業者新取得的連結不受影響。 */
export async function recordConsentMailSent(tx: OrgTx, emailId: string): Promise<void> {
  const delivery = await deliveryOfEmail(tx, emailId);
  if (!delivery) return;
  await actForCurrentHandler(tx, { kind: 'case', id: delivery.case_id });
  await lockCase(tx, delivery.case_id);
  await revokeLinks(tx, delivery.case_id, delivery.recipient_party_id, delivery.id);
  await recordDeliveryEvent(tx, delivery.case_id, { status: 'sent', deliveryId: delivery.id, now: await dbNow(tx) });
  await appendAudit(tx, { action: 'sublease_consent_delivery.send', object: { type: 'case', id: delivery.case_id }, payload: { delivery_id: delivery.id } });
}
