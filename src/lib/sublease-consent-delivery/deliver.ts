import { appendAudit } from '../audit';
import { getOrgName } from '../case-store/repository';
import { getContract } from '../contracts';
import { notify } from '../notifications/notify';
import { dbNow } from '../pg/clock';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { buildConsentDeliveryMail, CONSENT_DELIVERY_KIND } from './content';
import { deliveryLinkPath } from './link';
import { IN_ORG, lockCase, recordDeliveryEvent, replaceLinkCode } from './store';
import { deliveryTargetOf, type DeliveryBlock, type DeliveryTarget } from './target';

// 把附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」交給次承租人（#1053，條例第 29 條第 2 項，ADR-0112 決議 5）。
//
// 三個入口：案件生效時（系統）、業者重寄、業者取得連結自己轉交。後兩個由 route 先 authorize。
// - 收件人只由伺服器端決定：案件現在的次承租人。資料庫的觸發器再檢查一次。
// - 寄信沿用 notify() 與 outbox：與呼叫端的業務資料同一個交易提交或回滾，提交後才派送。連結在派送當下才產生（mail.ts）。
// - 每一次交付寫一列、一筆案件事件與一筆稽核事件。

/** 同一件案件 24 小時內最多重寄幾次，防止人員反覆寄信給次承租人（同通知屋主的上限）。 */
export const CONSENT_RESEND_LIMIT = 3;

export type DeliveryRefusal = 'not_applicable' | 'rate_limited' | DeliveryBlock;

export type ResendResult = { ok: true; deliveryId: string; outboxId: string } | { ok: false; reason: DeliveryRefusal };
export type IssueLinkResult = { ok: true; deliveryId: string; linkPath: string; linkExpiresAt: string } | { ok: false; reason: 'not_applicable' | 'no_file' };

async function queueMail(tx: OrgTx, target: DeliveryTarget & { recipient: NonNullable<DeliveryTarget['recipient']> }, by: { origin: 'case_activated' | 'resend'; partyId: string | null }) {
  const { record, recipient } = target;
  const operatorName = ((await getOrgName(tx, record.orgId)) ?? '包租業者').slice(0, 100);
  const contract = record.currentContractId === null ? null : await getContract(tx, record.currentContractId);
  const address: unknown = contract?.contract_type === 'sublease' ? contract.fields.propertyAddress : '';
  const mail = buildConsentDeliveryMail({ operatorName, propertyAddress: typeof address === 'string' ? address : '' });
  const receipt = await notify(tx, { kind: CONSENT_DELIVERY_KIND, title: mail.subject, body: mail.text, inApp: false, email: { to: recipient.email, from: operatorName } });
  const deliveryId = newUlid();
  await tx.query(
    `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, document_id, origin, recipient_party_id, recipient_email, notification_email_id, requested_by_party_id)
     VALUES ($1, ${IN_ORG}, $2, $3, $4, $5, $6, $7, $8)`,
    [deliveryId, record.id, target.documentId, by.origin, recipient.partyId, recipient.email, receipt.emailId, by.partyId],
  );
  return { deliveryId, outboxId: receipt.outboxId! };
}

const mailable = (target: DeliveryTarget): target is DeliveryTarget & { recipient: NonNullable<DeliveryTarget['recipient']> } => target.block === null && target.recipient !== null;

async function deliver(tx: OrgTx, target: DeliveryTarget, now: Date): Promise<void> {
  const caseId = target.record.id;
  let deliveryId: string;
  if (mailable(target)) {
    ({ deliveryId } = await queueMail(tx, target, { origin: 'case_activated', partyId: null }));
  } else {
    deliveryId = newUlid();
    await tx.query(
      `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, document_id, origin, reason) VALUES ($1, ${IN_ORG}, $2, $3, 'case_activated', $4)`,
      [deliveryId, caseId, target.documentId, target.block],
    );
  }
  const status = target.block === null ? 'queued' : target.block === 'no_file' ? 'no_file' : 'awaiting_link';
  await recordDeliveryEvent(tx, caseId, { status, deliveryId, now });
  await appendAudit(tx, { action: 'sublease_consent_delivery.create', object: { type: 'case', id: caseId }, payload: { delivery_id: deliveryId, document_id: target.documentId, status } });
}

/**
 * 轉租案件生效時呼叫（case-store/activation.ts）。不是轉租案件時什麼都不做。
 * 整段包在 SAVEPOINT 內：簽完是法律事實，交付失敗不得讓它回滾，只寫伺服器 log。補救是業者在案件頁重寄或取得連結。
 */
export async function deliverConsentOnActivation(tx: OrgTx, caseId: string, now: Date): Promise<void> {
  await tx.query('SAVEPOINT sublease_consent_delivery');
  try {
    const target = await deliveryTargetOf(tx, caseId);
    if (target) await deliver(tx, target, now);
    await tx.query('RELEASE SAVEPOINT sublease_consent_delivery');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT sublease_consent_delivery');
    console.error(`[sublease-consent-delivery] 案件 ${caseId} 交付附件二失敗：${e instanceof Error ? e.message : String(e)}`);
  }
}

/** 業者重寄交付信。新的信寄出時，先前的連結作廢。 */
export async function resendConsent(tx: OrgTx, caseId: string, actorPartyId: string): Promise<ResendResult> {
  await lockCase(tx, caseId);
  const target = await deliveryTargetOf(tx, caseId);
  if (!target) return { ok: false, reason: 'not_applicable' };
  if (!mailable(target)) return { ok: false, reason: target.block ?? 'no_email' };
  const { rows } = await tx.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM org.sublease_consent_deliveries
      WHERE case_id = $1 AND org_id = ${IN_ORG} AND origin = 'resend' AND created_at > now() - interval '24 hours'`,
    [caseId],
  );
  if (rows[0].n >= CONSENT_RESEND_LIMIT) return { ok: false, reason: 'rate_limited' };
  const queued = await queueMail(tx, target, { origin: 'resend', partyId: actorPartyId });
  await recordDeliveryEvent(tx, caseId, { status: 'queued', deliveryId: queued.deliveryId, now: await dbNow(tx), actorPartyId });
  await appendAudit(tx, { action: 'sublease_consent_delivery.resend', object: { type: 'case', id: caseId }, payload: { delivery_id: queued.deliveryId, document_id: target.documentId } });
  return { ok: true, ...queued };
}

/** 業者取得連結自己轉交：次承租人沒有 email，或平台不寄信時的做法（ADR-0100 決議 4）。先前的連結作廢，還沒寄出的信不再寄。 */
export async function issueConsentLink(tx: OrgTx, caseId: string, actorPartyId: string): Promise<IssueLinkResult> {
  await lockCase(tx, caseId);
  const target = await deliveryTargetOf(tx, caseId);
  if (!target) return { ok: false, reason: 'not_applicable' };
  if (target.documentId === null) return { ok: false, reason: 'no_file' };
  const { code, codeHash } = await replaceLinkCode(tx, caseId);
  const deliveryId = newUlid();
  const { rows } = await tx.query<{ link_expires_at: Date }>(
    `INSERT INTO org.sublease_consent_deliveries (id, org_id, case_id, document_id, origin, requested_by_party_id, code_hash)
     VALUES ($1, ${IN_ORG}, $2, $3, 'link', $4, $5) RETURNING link_expires_at`,
    [deliveryId, caseId, target.documentId, actorPartyId, codeHash],
  );
  await recordDeliveryEvent(tx, caseId, { status: 'link_issued', deliveryId, now: await dbNow(tx), actorPartyId });
  await appendAudit(tx, { action: 'sublease_consent_delivery.link_issue', object: { type: 'case', id: caseId }, payload: { delivery_id: deliveryId, document_id: target.documentId } });
  return { ok: true, deliveryId, linkPath: deliveryLinkPath(code), linkExpiresAt: new Date(rows[0].link_expires_at).toISOString() };
}
