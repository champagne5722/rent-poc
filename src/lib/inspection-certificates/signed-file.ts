import type { CaseMemberTx } from '../case-store';
import { listCertificateIdsSignedByReader, type CertificateAudience } from './repository';

// 已簽點交證明 PDF 的檔案紀錄（MIL-138 段二決定 10）。案件成員下載用：在 withCaseMemberTx 內呼叫，
// 交易已切到案件所在的組織，所以能讀到簽署任務的文件紀錄（成員政策只開放合約的檔案）。
// 查詢同時核對證明屬於這個案件、讀的人是這一份的簽署人、已完成簽署，承租人讀不到還沒送簽的證明。
// 不是簽署人的案件成員（例如送簽之後才加入的共同承租人）和證明不存在是同一個結果。

export interface SignedCertificateRecord {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

export type SignedCertificateLookup =
  | { kind: 'not_found' }
  | { kind: 'not_completed' }
  | { kind: 'none' }
  | { kind: 'file'; record: SignedCertificateRecord };

export async function findSignedCertificatePdf(
  tx: CaseMemberTx,
  certificateId: string,
  audience: CertificateAudience,
): Promise<SignedCertificateLookup> {
  const { rows: certs } = await tx.query<{ state: string }>(
    `SELECT state FROM org.inspection_certificates
      WHERE id = $1 AND case_id = $2 AND org_id = current_setting('app.org_id', true) ${audience === 'lessee' ? 'AND sent_at IS NOT NULL' : ''}`,
    [certificateId, tx.caseId],
  );
  const cert = certs[0];
  if (!cert || !(await listCertificateIdsSignedByReader(tx)).has(certificateId)) return { kind: 'not_found' };
  if (cert.state !== 'completed') return { kind: 'not_completed' };
  const { rows } = await tx.query<{ object_key: string; sha256: string; file_name: string; content_type: string | null }>(
    `SELECT f.object_key, f.sha256, f.file_name, f.content_type
       FROM org.sign_task_files f JOIN org.sign_tasks t ON t.id = f.sign_task_id AND t.org_id = f.org_id
      WHERE t.subject_type = 'handover_certificate' AND t.subject_id = $1 AND t.org_id = current_setting('app.org_id', true)
        AND f.kind = 'signed_pdf' AND f.status = 'saved' AND f.object_key IS NOT NULL AND f.sha256 IS NOT NULL
      ORDER BY f.saved_at DESC LIMIT 1`,
    [certificateId],
  );
  const r = rows[0];
  if (!r) return { kind: 'none' };
  return { kind: 'file', record: { objectKey: r.object_key, sha256: r.sha256, fileName: r.file_name, contentType: r.content_type ?? 'application/pdf' } };
}
