import { findCurrentLessee } from '../case-store/current-lessee';
import { getCase } from '../case-store/repository';
import type { CaseRecord } from '../case-store/types';
import type { TenantRelation } from '../cases';
import { getContract } from '../contracts';
import { isMockMailerMode } from '../mailer';
import type { OrgTx } from '../pg/with-tx';
import { isMailableOwnerEmail } from '../sublease-owner-notice/recipient';
import { enclosedCopySources } from '../tenant/enclosed-copies';
import { selectEnclosedCopies } from '../tenant/queries';
import { isSigningStatus, type Contract } from '../types';

// 附件二現在要交給誰、能不能交付、怎麼交付（#1053）。只讀。自動交付、重寄、取得連結與讀狀態都用這一份，答案才會相同。

/** 不能寄交付信的原因。no_file 時連結也不能用：紙本簽的附件二沒有自己的電子檔，業者要交付紙本。 */
export type DeliveryBlock = 'no_file' | 'no_email' | 'mail_off';

export interface ConsentRecipient {
  /** 空的代表合約上的承租人沒有 email，所以沒有當事人資料，也不是案件成員。只能取得連結轉交。 */
  partyId: string | null;
  relation: TenantRelation;
  name: string;
  /** 可寄的 email。沒有時是 null。 */
  email: string | null;
  /** 現在能寄交付信是 null。 */
  block: DeliveryBlock | null;
}

export interface DeliveryTarget {
  record: CaseRecord;
  contract: Extract<Contract, { contract_type: 'sublease' }>;
  /** 出租人已簽完、有保存檔案的附件二，取最新完成的一份。沒有時是 null。 */
  documentId: string | null;
  /** 承租人在前，共同承租人依加入順序。同一個人只列一次。 */
  recipients: ConsentRecipient[];
}

/**
 * 平台現在寄不寄得出帶連結的信。示範站與本機的寄信是 log adapter，信不會到任何人手上，
 * 所以不排信、不寫成已寄出，照實記成由業者取得連結轉交。沒有 APP_ORIGIN 時組不出完整網址，也不寄。
 */
export const consentMailEnabled = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => !isMockMailerMode(env) && Boolean(env.APP_ORIGIN);

/** 不是轉租案件、契約書還沒送簽或已被拒簽、撤回，案件已放棄、別的組織的案件回 null。 */
export async function deliveryTargetOf(tx: OrgTx, caseId: string): Promise<DeliveryTarget | null> {
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'sublease' || record.state === 'draft' || record.state === 'aborted' || record.currentContractId === null) return null;
  const contract = await getContract(tx, record.currentContractId);
  if (!contract || contract.contract_type !== 'sublease' || !(isSigningStatus(contract.status) || contract.status === 'completed')) return null;
  const copies = await selectEnclosedCopies(tx, { orgId: record.orgId, caseId }, enclosedCopySources('sublease'));
  const documentId = copies.find((copy) => copy.documentType === 'sublease_consent' && copy.file !== null)?.id ?? null;
  const recipients = (await recipientsOf(tx, caseId, contract.fields)).map((person): ConsentRecipient => {
    const email = isMailableOwnerEmail(person.email) ? person.email : null;
    return { ...person, email, block: documentId === null ? 'no_file' : email === null ? 'no_email' : !consentMailEnabled() ? 'mail_off' : null };
  });
  return { record, contract, documentId, recipients };
}

interface Person {
  partyId: string | null;
  relation: TenantRelation;
  name: string;
  email: string | null;
}

/**
 * 這份合約的承租人，與有效的共同承租人。
 * 「誰是收件人」的規則同時寫在 db/migrations/0420 的 before_insert 觸發器與 org.sublease_consent_delivery_valid，改規則時三處一起改。
 * 承租人不能只看有效的 `lessee` 成員：#1268 之前換過承租人的案件，上一位的成員列沒有關閉，案件會有兩位。
 * 所以從合約的乙方 email 出發找現在的人（findCurrentLessee）。
 */
async function recipientsOf(tx: OrgTx, caseId: string, fields: { tenantName: string; tenantEmail: string }): Promise<Person[]> {
  const { rows: members } = await tx.query<{ party_id: string; relation: TenantRelation; name: string; email: string }>(
    `SELECT m.party_id, m.relation, p.display_name AS name, p.email
       FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
      WHERE m.case_id = $1 AND m.relation IN ('lessee', 'co_lessee') AND upper_inf(m.valid_period) ORDER BY m.id`,
    [caseId],
  );
  const lesseeId = (await findCurrentLessee(tx, caseId, fields.tenantEmail))?.partyId ?? null;
  const person = (m: (typeof members)[number]): Person => ({ partyId: m.party_id, relation: m.relation, name: m.name, email: m.email });
  const lessee = members.find((m) => m.relation === 'lessee' && m.party_id === lesseeId);
  return [
    lessee ? person(lessee) : { partyId: null, relation: 'lessee', name: fields.tenantName, email: null },
    ...members.filter((m) => m.relation === 'co_lessee' && m.party_id !== lesseeId).map(person),
  ];
}
