import type { OrgTx } from '../pg/with-tx';
import { listOrgEmployments } from '../practitioners/applicant';
import type { CertificateKind } from '../registry-rules';
import { isReservedEmail } from '../auth/reserved-email';
import { getAssignments } from './repository';

/**
 * 合約上已指派、持有這種證書的執業人員：姓名與完整證書字號，取自登錄。還沒指派回 null。
 * 只讀自己組織的任職（registry.org_employments），別家的人讀不到。
 */
export async function readSeatPerson(tx: OrgTx, contractId: string, certificateKind: CertificateKind): Promise<{ name: string; certificateNo: string } | null> {
  const assignments = await getAssignments(tx, contractId);
  if (assignments.length === 0) return null;
  const ids = new Set(assignments.map((a) => a.practitionerId));
  const person = (await listOrgEmployments(tx)).find((e) => ids.has(e.id) && e.certificateKind === certificateKind);
  return person ? { name: person.displayName, certificateNo: `${person.number.year}${person.number.word}${person.number.serial}` } : null;
}

/**
 * 合約上已指派的執業人員的帳號 Email（#1317，契約的管理人員電子郵件信箱）。證書字號由 readSeatPerson 讀到的那一位決定，所以兩個函式回同一個人。
 * 只讀目前組織案件的成員（org.case_members 的讀取政策）。沒有指派、或帳號是平台產生的保留網域時回 undefined。
 */
export async function readSeatPersonEmail(tx: OrgTx, contractId: string, certificateKind: CertificateKind): Promise<string | undefined> {
  const assignments = await getAssignments(tx, contractId);
  if (assignments.length === 0) return undefined;
  const ids = new Set(assignments.map((a) => a.practitionerId));
  const employment = (await listOrgEmployments(tx)).find((e) => ids.has(e.id) && e.certificateKind === certificateKind);
  if (!employment) return undefined;
  const { rows } = await tx.query<{ email: string }>(
    `SELECT p.email FROM org.contracts c
       JOIN org.case_members m ON m.org_id = c.org_id AND m.case_id = c.case_id AND m.employment_id = $2 AND m.valid_period @> now()
       JOIN control.parties p ON p.id = m.party_id
      WHERE c.id = $1 LIMIT 1`,
    [contractId, employment.id],
  );
  return rows[0] && !isReservedEmail(rows[0].email) ? rows[0].email : undefined;
}
