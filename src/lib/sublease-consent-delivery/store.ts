import { insertCaseEvent } from '../case-store/repository';
import { buildCaseEvent } from '../cases';
import type { SubleaseConsentDeliveryEventStatus } from '../labels/case-labels';
import type { OrgTx } from '../pg/with-tx';
import { generateDeliveryCode, hashDeliveryCode } from './link';

// 附件二交付的資料列共用的部分（#1053）。查詢一律限定目前的組織。

export const IN_ORG = `current_setting('app.org_id', true)`;

/** 鎖住案件列：同一件案件的派送、重寄與取得連結依序進行，才不會有兩個有效的連結。 */
export async function lockCase(tx: OrgTx, caseId: string): Promise<void> {
  await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND org_id = ${IN_ORG} FOR UPDATE`, [caseId]);
}

/** 產生新的連結碼，並作廢這件案件目前的連結。呼叫前必須先 lockCase。明碼只回傳這一次。 */
export async function replaceLinkCode(tx: OrgTx, caseId: string): Promise<{ code: string; codeHash: string }> {
  await tx.query(
    `UPDATE org.sublease_consent_deliveries SET link_revoked_at = now()
      WHERE case_id = $1 AND org_id = ${IN_ORG} AND code_hash IS NOT NULL AND link_revoked_at IS NULL`,
    [caseId],
  );
  const code = generateDeliveryCode();
  return { code, codeHash: hashDeliveryCode(code) };
}

/** 交付的案件事件。案件停在原本的狀態。payload 只放結果與交付編號，不放收件人。 */
export async function recordDeliveryEvent(
  tx: OrgTx,
  caseId: string,
  entry: { status: SubleaseConsentDeliveryEventStatus; deliveryId: string; now: Date; actorPartyId?: string | null },
): Promise<void> {
  const { rows } = await tx.query<{ state: never }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = ${IN_ORG}`, [caseId]);
  if (!rows[0]) return;
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('sublease_consent_delivery', entry.now, { status: entry.status, deliveryId: entry.deliveryId }),
    fromState: rows[0].state,
    toState: rows[0].state,
    actorPartyId: entry.actorPartyId ?? null,
  });
}
