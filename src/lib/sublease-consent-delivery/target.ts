import { findActiveMemberIdentity, getCase } from '../case-store/repository';
import type { CaseRecord } from '../case-store/types';
import { isMockMailerMode } from '../mailer';
import type { OrgTx } from '../pg/with-tx';
import { isMailableOwnerEmail } from '../sublease-owner-notice/recipient';
import { enclosedCopySources } from '../tenant/enclosed-copies';
import { selectEnclosedCopies } from '../tenant/queries';

// 附件二現在能不能交付、怎麼交付（#1053）。只讀。生效時自動產生、重寄、取得連結與讀狀態都用這一份，答案才會相同。

/** 不能寄交付信的原因。no_file 時連結也不能用：紙本簽的附件二沒有自己的電子檔，業者要交付紙本。 */
export type DeliveryBlock = 'no_file' | 'no_email' | 'mail_off';

export interface DeliveryTarget {
  record: CaseRecord;
  /** 出租人已簽完、有保存檔案的附件二。沒有時是 null。 */
  documentId: string | null;
  recipient: { partyId: string; name: string; email: string } | null;
  /** 現在能寄交付信是 null。 */
  block: DeliveryBlock | null;
}

/**
 * 平台現在寄不寄得出帶連結的信。示範站與本機的寄信是 log adapter，信不會到任何人手上，
 * 所以不排信、不寫成已寄出，照實記成由業者取得連結轉交。沒有 APP_ORIGIN 時組不出完整網址，也不寄。
 */
export const consentMailEnabled = (env: Readonly<Record<string, string | undefined>> = process.env): boolean => !isMockMailerMode(env) && Boolean(env.APP_ORIGIN);

const NOT_IN_EFFECT: readonly string[] = ['draft', 'signing', 'aborted'];

/** 不是轉租案件、還沒生效、別的組織的案件回 null。 */
export async function deliveryTargetOf(tx: OrgTx, caseId: string): Promise<DeliveryTarget | null> {
  const record = await getCase(tx, caseId);
  if (!record || record.caseKind !== 'sublease' || NOT_IN_EFFECT.includes(record.state)) return null;
  const copies = await selectEnclosedCopies(tx, { orgId: record.orgId, caseId }, enclosedCopySources('sublease'));
  const consent = copies.find((copy) => copy.documentType === 'sublease_consent' && copy.file !== null);
  const lessee = await findActiveMemberIdentity(tx, caseId, 'lessee');
  const recipient = lessee && isMailableOwnerEmail(lessee.email) ? { partyId: lessee.partyId, name: lessee.displayName, email: lessee.email } : null;
  const block = !consent ? 'no_file' : !recipient ? 'no_email' : !consentMailEnabled() ? 'mail_off' : null;
  return { record, documentId: consent?.id ?? null, recipient, block };
}
