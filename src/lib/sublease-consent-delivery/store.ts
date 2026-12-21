import { insertCaseEvent } from '../case-store/repository';
import { buildCaseEvent } from '../cases';
import type { SubleaseConsentDeliveryEventStatus } from '../labels/case-labels';
import type { OrgTx } from '../pg/with-tx';
import { generateDeliveryCode, hashDeliveryCode } from './link';

// 附件二交付的資料列共用的部分（#1053）。查詢一律限定目前的組織。

export const IN_ORG = `current_setting('app.org_id', true)`;

/**
 * 鎖住案件列：同一件案件的交付、派送、重寄與取得連結依序進行，才不會重複交付或留下多餘的有效連結。
 * 用 FOR NO KEY UPDATE：它和自己互斥，所以上述的呼叫仍然依序；但不和外鍵檢查的 FOR KEY SHARE 衝突，
 * 其他表寫入指向案件的外鍵（案件事件、成員、稽核關聯）時不必等這把鎖，也就不會和持鎖的交易互等。
 * 上鎖順序固定是合約、案件、稽核鏈，和簽署結果進來時相同，否則兩個交易會互等：
 * - 會產生交付的寫入（加入共同承租人、更正 email）必須在寫任何東西之前就呼叫。
 * - 送簽（onContractSentForCase）先寫自己的合約，再呼叫，之後才寫案件。
 * - 合約先鎖，因為寫入交付時外鍵會鎖合約列。
 */
export async function lockCase(tx: OrgTx, caseId: string): Promise<void> {
  await tx.query(`SELECT 1 FROM org.contracts WHERE org_id = ${IN_ORG} AND id = org.case_contract_id(${IN_ORG}, $1) FOR KEY SHARE`, [caseId]);
  await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND org_id = ${IN_ORG} FOR NO KEY UPDATE`, [caseId]);
}

/** 產生新的連結碼。明碼只回傳這一次。 */
export function newLinkCode(): { code: string; codeHash: string } {
  const code = generateDeliveryCode();
  return { code, codeHash: hashDeliveryCode(code) };
}

/** 作廢這位收件人在 `before` 這次交付之前的連結。沒給 `before` 是全部。呼叫前必須先 lockCase。 */
export async function revokeLinks(tx: OrgTx, caseId: string, recipientPartyId: string | null, before: string | null = null): Promise<void> {
  await tx.query(
    `UPDATE org.sublease_consent_deliveries SET link_revoked_at = now()
      WHERE case_id = $1 AND org_id = ${IN_ORG} AND recipient_party_id IS NOT DISTINCT FROM $2 AND code_hash IS NOT NULL AND link_revoked_at IS NULL
        AND ($3::text IS NULL OR id < $3)`,
    [caseId, recipientPartyId, before],
  );
}

/** 收件人的 email 更正了：這位收件人先前的交付全部作廢，連結打不開，還沒寄出的信不再寄。和更正同一個交易。 */
export async function endRecipientDeliveries(tx: OrgTx, caseId: string, recipientPartyId: string): Promise<void> {
  await tx.query(
    `UPDATE org.sublease_consent_deliveries SET recipient_ended_at = now()
      WHERE case_id = $1 AND org_id = ${IN_ORG} AND recipient_party_id = $2 AND recipient_ended_at IS NULL`,
    [caseId, recipientPartyId],
  );
}

/** 交付的案件事件。案件停在原本的狀態。payload 只放結果與編號，不放收件人的姓名與 email。`failed` 沒有交付編號，改放合約的編號。 */
export async function recordDeliveryEvent(
  tx: OrgTx,
  caseId: string,
  entry: { status: SubleaseConsentDeliveryEventStatus; now: Date; actorPartyId?: string | null } & ({ deliveryId: string } | { contractId: string }),
): Promise<void> {
  const { rows } = await tx.query<{ state: never }>(`SELECT state FROM org.cases WHERE id = $1 AND org_id = ${IN_ORG}`, [caseId]);
  if (!rows[0]) return;
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('sublease_consent_delivery', entry.now, {
      status: entry.status,
      ...('deliveryId' in entry ? { deliveryId: entry.deliveryId } : { contractId: entry.contractId }),
    }),
    fromState: rows[0].state,
    toState: rows[0].state,
    actorPartyId: entry.actorPartyId ?? null,
  });
}
