import type { OrgTx } from '../pg/with-tx';
import { listOrgEmployments } from '../practitioners/applicant';
import type { PlatformPractitioner } from '../lease-party-contact/practitioner-contact';
import type { CertificateKind } from '../registry-rules';
import { isReservedEmail } from '../auth/reserved-email';
import { getAssignments } from './repository';

/** 合約上已指派、持有這種證書的執業人員在自己組織的任職。還沒指派回 undefined。只讀自己組織的任職（registry.org_employments），別家的人讀不到。 */
async function seatEmployment(tx: OrgTx, contractId: string, certificateKind: CertificateKind) {
  const assignments = await getAssignments(tx, contractId);
  if (assignments.length === 0) return undefined;
  const ids = new Set(assignments.map((a) => a.practitionerId));
  return (await listOrgEmployments(tx)).find((e) => ids.has(e.id) && e.certificateKind === certificateKind);
}

/** 合約上已指派、持有這種證書的執業人員：姓名與完整證書字號，取自登錄。還沒指派回 null。 */
export async function readSeatPerson(tx: OrgTx, contractId: string, certificateKind: CertificateKind): Promise<{ name: string; certificateNo: string } | null> {
  const person = await seatEmployment(tx, contractId, certificateKind);
  return person ? { name: person.displayName, certificateNo: `${person.number.year}${person.number.word}${person.number.serial}` } : null;
}

/**
 * readSeatPerson 那一位的帳號 Email（#1317，契約的管理人員電子郵件信箱）。
 * 只讀目前組織案件的成員（org.case_members 的讀取政策）。沒有指派、或帳號是平台產生的保留網域時回 undefined。
 */
export async function readSeatPersonEmail(tx: OrgTx, contractId: string, certificateKind: CertificateKind): Promise<string | undefined> {
  const employment = await seatEmployment(tx, contractId, certificateKind);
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

/** 合約上已指派的那一位：姓名、證書字號與帳號 Email。還沒指派回 null。 */
export async function readAssignedPractitioner(tx: OrgTx, contractId: string, certificateKind: CertificateKind): Promise<PlatformPractitioner | null> {
  const person = await readSeatPerson(tx, contractId, certificateKind);
  if (!person) return null;
  const email = await readSeatPersonEmail(tx, contractId, certificateKind);
  return { ...person, ...(email !== undefined ? { email } : {}) };
}

/**
 * 委託管理的管理人員與委託租賃的經紀人（#1665）：先用席位上指派的人；還沒有合約（contractId 是 null，建立草稿時）或還沒指派時，
 * 用接受申請時指派的人（registry.request_manager）。改派只換席位，不動申請；契約印的人必須和簽章的人相同，所以席位優先。
 * 兩者都沒有時回 undefined。
 */
export async function loadPlatformPractitioner(tx: OrgTx, requestId: string, contractId: string | null, certificateKind: CertificateKind): Promise<PlatformPractitioner | undefined> {
  const seat = contractId === null ? null : await readAssignedPractitioner(tx, contractId, certificateKind);
  if (seat) return seat;
  const accepted = (await tx.query<{ name: string; certificate_no: string; email: string }>('SELECT name, certificate_no, email FROM registry.request_manager($1)', [requestId])).rows[0];
  return accepted ? { name: accepted.name, certificateNo: accepted.certificate_no, email: accepted.email } : undefined;
}
