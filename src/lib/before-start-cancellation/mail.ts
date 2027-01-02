import { EVIDENCE_TYPES, getFileStore, parseObjectKey, sha256Hex, type EvidenceContentType } from '../file-store';
import type { MailAttachment } from '../mailer/types';
import type { OrgTx } from '../pg/with-tx';
import { CANCELLATION_MAIL_KINDS } from './notice-text';
import type { EvidenceRef } from './read';

// 起租前解除的完成信附上雙方簽名的掃描檔（#1561，ADR-0125 決議 11），承租人不必向出租人索取。
// 由 notifications/dispatch.ts 呼叫：交易內讀位置，提交後才讀檔（withTx 規則 2）。檔案內容不進資料庫的寄件列。

export const isCancellationMail = (kind: string): boolean => (Object.values(CANCELLATION_MAIL_KINDS) as string[]).includes(kind);

/** 這封信要附的掃描檔。不是完成信時是 null。完成信找不到掃描檔時是 'missing'：信裡寫了有附件，不得寄出沒有附件的信。 */
export async function evidenceOfMail(tx: OrgTx, email: { id: string; kind: string }): Promise<EvidenceRef | 'missing' | null> {
  if (email.kind !== CANCELLATION_MAIL_KINDS.agreed) return null;
  const { rows } = await tx.query<{ evidence_key: string; evidence_sha256: string; evidence_name: string; evidence_content_type: string }>(
    `SELECT c.evidence_key, c.evidence_sha256, c.evidence_name, c.evidence_content_type
       FROM org.before_start_cancellation_notices n
       JOIN org.before_start_cancellation_consents c ON c.org_id = n.org_id AND c.cancellation_id = n.cancellation_id AND c.party_id = n.party_id
      WHERE n.org_id = current_setting('app.org_id', true) AND n.notification_email_id = $1`,
    [email.id],
  );
  const row = rows[0];
  if (!row) return 'missing';
  return { objectKey: row.evidence_key, sha256: row.evidence_sha256, fileName: row.evidence_name, contentType: row.evidence_content_type };
}

/** 讀出掃描檔並核對 SHA-256。檔名用固定的字，不用出租人上傳時的檔名。讀不到或被改過就丟錯，這封信算寄送失敗。 */
export async function evidenceAttachment(ref: EvidenceRef | 'missing'): Promise<MailAttachment> {
  if (ref === 'missing') throw new Error('找不到要附上的簽名文件');
  const bytes = await getFileStore('general').read(parseObjectKey(ref.objectKey));
  if (!bytes) throw new Error('簽名的掃描檔已遺失');
  if (sha256Hex(bytes) !== ref.sha256) throw new Error('簽名的掃描檔和記錄時不同');
  return { filename: `起租前解除簽名文件.${EVIDENCE_TYPES[ref.contentType as EvidenceContentType]}`, contentType: ref.contentType, content: new Uint8Array(bytes) };
}
