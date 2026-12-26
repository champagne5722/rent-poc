import { appendAudit } from '../audit';
import { lockCase } from '../case-store/case-lock';
import { getOrgName } from '../case-store/repository';
import { notify } from '../notifications/notify';
import { dbNow } from '../pg/clock';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { buildConsentDeliveryMail, CONSENT_DELIVERY_KIND } from './content';
import { deliveryLinkPath } from './link';
import { readDeliveries, type AutoDeliveryOrigin, type ConsentRecipientStatus } from './reads';
import { IN_ORG, newLinkCode, recordDeliveryEvent, revokeLinks } from './store';
import { deliveryTargetOf, type ConsentRecipient, type DeliveryBlock, type DeliveryTarget } from './target';

// 把附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」交給轉租案件的每一位承租人與共同承租人（#1053，條例第 29 條第 2 項，ADR-0112 決議 5）。
//
// 系統自動交付（deliverMissingConsents）：送簽時、送簽後加入共同承租人時、更正 email 時，生效時只補漏。
// 業者操作：重寄、取得連結自己轉交。這兩個由 route 先 authorize。
// - 收件人只由伺服器端決定（target.ts），呼叫端只能從現在的收件人裡指定一位。資料庫的觸發器再檢查一次。
// - 寄信沿用 notify() 與 outbox：與呼叫端的業務資料同一個交易提交或回滾，提交後才派送。連結在派送當下才產生（mail.ts）。
// - 每一次交付寫一列、一筆案件事件與一筆稽核事件。

/** 同一位收件人 24 小時內最多重寄幾次，防止人員反覆寄信給他（同通知屋主的上限）。 */
export const CONSENT_RESEND_LIMIT = 3;

export type DeliveryRefusal = 'not_applicable' | 'recipient_not_found' | 'rate_limited' | DeliveryBlock;

export type ResendResult = { ok: true; deliveryId: string } | { ok: false; reason: DeliveryRefusal };
export type IssueLinkResult = { ok: true; deliveryId: string; linkPath: string; linkExpiresAt: string } | { ok: false; reason: 'not_applicable' | 'recipient_not_found' | 'no_file' };

/** 排入交付信，寫一筆交付。呼叫前必須先確認收件人的 block 是 null。 */
async function queueMail(tx: OrgTx, target: DeliveryTarget, recipient: ConsentRecipient, by: { origin: AutoDeliveryOrigin | 'resend'; partyId: string | null }): Promise<string> {
  const { record, contract } = target;
  const operatorName = ((await getOrgName(tx, record.orgId)) ?? '包租業者').slice(0, 100);
  const mail = buildConsentDeliveryMail({ operatorName, propertyAddress: contract.fields.propertyAddress ?? '' });
  const receipt = await notify(tx, { kind: CONSENT_DELIVERY_KIND, title: mail.subject, body: mail.text, inApp: false, email: { to: recipient.email!, from: operatorName, caseId: record.id } });
  const deliveryId = newUlid();
  await tx.query(
    `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, recipient_party_id, recipient_email, notification_email_id, requested_by_party_id)
     VALUES ($1, ${IN_ORG}, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [deliveryId, record.id, contract.id, target.documentId, by.origin, recipient.partyId, recipient.email, receipt.emailId, by.partyId],
  );
  return deliveryId;
}

async function deliverTo(tx: OrgTx, target: DeliveryTarget, recipient: ConsentRecipient, origin: AutoDeliveryOrigin, now: Date): Promise<void> {
  const caseId = target.record.id;
  let deliveryId: string;
  if (recipient.block === null) {
    deliveryId = await queueMail(tx, target, recipient, { origin, partyId: null });
  } else {
    deliveryId = newUlid();
    await tx.query(
      `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, recipient_party_id, reason) VALUES ($1, ${IN_ORG}, $2, $3, $4, $5, $6, $7)`,
      [deliveryId, caseId, target.contract.id, target.documentId, origin, recipient.partyId, recipient.block],
    );
  }
  const status = recipient.block === null ? 'queued' : recipient.block === 'no_file' ? 'no_file' : 'awaiting_link';
  await recordDeliveryEvent(tx, caseId, { status, deliveryId, now });
  await appendAudit(tx, { action: 'sublease_consent_delivery.create', object: { type: 'case', id: caseId }, payload: { delivery_id: deliveryId, document_id: target.documentId, origin, status } });
}

/** 這位收件人這時要不要由系統交付。還沒有交付的一律要。生效時另外補「送簽時沒寄成，現在能寄」的，每人至多補一次。 */
function needsDelivery(recipient: ConsentRecipientStatus, origin: AutoDeliveryOrigin): boolean {
  if (recipient.deliveries.length === 0) return true;
  if (origin !== 'case_activated' || recipient.mailBlock !== null || recipient.state === 'sending') return false;
  // 看每一次交付，不只看最近一次：曾經寄達或取得連結的人已經拿到，之後的重寄失敗也不補
  return !recipient.deliveries.some((d) => d.result === 'sent' || d.result === 'link_issued' || d.origin === 'case_activated');
}

/** 在 SAVEPOINT 內執行，失敗時只回滾這一段並寫伺服器 log。 */
async function contained(tx: OrgTx, caseId: string, fn: () => Promise<void>): Promise<boolean> {
  await tx.query('SAVEPOINT sublease_consent_delivery');
  try {
    await fn();
    await tx.query('RELEASE SAVEPOINT sublease_consent_delivery');
    return true;
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT sublease_consent_delivery');
    await tx.query('RELEASE SAVEPOINT sublease_consent_delivery');
    console.error(`[sublease-consent-delivery] 案件 ${caseId} 交付附件二失敗：${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** 產生交付出錯的紀錄。讀收件人就出錯時也要記，所以自己查案件的種類與合約，不靠 target。 */
async function recordFailure(tx: OrgTx, caseId: string, now: Date): Promise<void> {
  const { rows } = await tx.query<{ contract_id: string }>(
    `SELECT c.id AS contract_id FROM org.cases k JOIN org.contracts c ON c.org_id = k.org_id AND c.id = org.case_contract_id(k.org_id, k.id)
      WHERE k.id = $1 AND k.org_id = ${IN_ORG} AND k.case_kind = 'sublease' AND c.status <> 'draft'`,
    [caseId],
  );
  if (rows[0]) await recordDeliveryEvent(tx, caseId, { status: 'failed', contractId: rows[0].contract_id, now });
}

/**
 * 交付給還沒有交付的收件人。重複呼叫不會重複交付。不是轉租案件，或契約書還沒送簽時，什麼都不做。
 * 送簽、簽完、加入成員與更正 email 是主要的事，交付失敗不得讓它們回滾：每一位各自包在 SAVEPOINT 內，一位失敗不影響其他人。
 * 失敗寫一筆 `failed` 的案件事件，狀態才和上線前的舊案件分得開。補救是業者在案件頁重寄或取得連結。
 */
export async function deliverMissingConsents(tx: OrgTx, caseId: string, origin: AutoDeliveryOrigin, now: Date): Promise<void> {
  let target: DeliveryTarget | null = null;
  let missing: ConsentRecipient[] = [];
  const read = await contained(tx, caseId, async () => {
    target = await deliveryTargetOf(tx, caseId);
    if (!target) return;
    await lockCase(tx, caseId);
    const { recipients } = await readDeliveries(tx, caseId, target);
    missing = target.recipients.filter((_, index) => needsDelivery(recipients[index], origin));
  });
  // 上面的 callback 指定過值，TypeScript 看不出來
  const at = target as DeliveryTarget | null;
  if (read && !at) return;
  let failed = !read;
  for (const recipient of missing) failed = !(await contained(tx, caseId, () => deliverTo(tx, at!, recipient, origin, now))) || failed;
  if (failed) await contained(tx, caseId, () => recordFailure(tx, caseId, now));
}

/** 業者對一位收件人重寄交付信。信真的寄出之後，他先前的連結才作廢。 */
export async function resendConsent(tx: OrgTx, caseId: string, recipientPartyId: string | null, actorPartyId: string): Promise<ResendResult> {
  await lockCase(tx, caseId);
  const target = await deliveryTargetOf(tx, caseId);
  if (!target) return { ok: false, reason: 'not_applicable' };
  const recipient = target.recipients.find((r) => r.partyId === recipientPartyId);
  if (!recipient) return { ok: false, reason: 'recipient_not_found' };
  if (recipient.block !== null) return { ok: false, reason: recipient.block };
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.sublease_consent_deliveries
      WHERE case_id = $1 AND org_id = ${IN_ORG} AND recipient_party_id = $2 AND origin = 'resend' AND created_at > now() - interval '24 hours'`,
    [caseId, recipient.partyId],
  );
  if (rows[0].n >= CONSENT_RESEND_LIMIT) return { ok: false, reason: 'rate_limited' };
  const deliveryId = await queueMail(tx, target, recipient, { origin: 'resend', partyId: actorPartyId });
  await recordDeliveryEvent(tx, caseId, { status: 'queued', deliveryId, now: await dbNow(tx), actorPartyId });
  await appendAudit(tx, { action: 'sublease_consent_delivery.resend', object: { type: 'case', id: caseId }, payload: { delivery_id: deliveryId, document_id: target.documentId } });
  return { ok: true, deliveryId };
}

/** 業者取得一位收件人的連結自己轉交：他沒有 email，或平台不寄信時的做法（ADR-0100 決議 4）。他先前的連結作廢，還沒寄出的信不再寄。 */
export async function issueConsentLink(tx: OrgTx, caseId: string, recipientPartyId: string | null, actorPartyId: string): Promise<IssueLinkResult> {
  await lockCase(tx, caseId);
  const target = await deliveryTargetOf(tx, caseId);
  if (!target) return { ok: false, reason: 'not_applicable' };
  const recipient = target.recipients.find((r) => r.partyId === recipientPartyId);
  if (!recipient) return { ok: false, reason: 'recipient_not_found' };
  if (target.documentId === null) return { ok: false, reason: 'no_file' };
  await revokeLinks(tx, caseId, recipient.partyId);
  const { code, codeHash } = newLinkCode();
  const deliveryId = newUlid();
  const { rows } = await tx.query<{ link_expires_at: Date }>(
    `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, contract_id, document_id, origin, recipient_party_id, requested_by_party_id, code_hash)
     VALUES ($1, ${IN_ORG}, $2, $3, $4, 'link', $5, $6, $7) RETURNING link_expires_at`,
    [deliveryId, caseId, target.contract.id, target.documentId, recipient.partyId, actorPartyId, codeHash],
  );
  await recordDeliveryEvent(tx, caseId, { status: 'link_issued', deliveryId, now: await dbNow(tx), actorPartyId });
  await appendAudit(tx, { action: 'sublease_consent_delivery.link_issue', object: { type: 'case', id: caseId }, payload: { delivery_id: deliveryId, document_id: target.documentId } });
  return { ok: true, deliveryId, linkPath: deliveryLinkPath(code), linkExpiresAt: new Date(rows[0].link_expires_at).toISOString() };
}
