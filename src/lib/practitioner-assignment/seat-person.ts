import type { OrgTx } from '../pg/with-tx';
import { listOrgEmployments } from '../practitioners/applicant';
import type { CertificateKind } from '../registry-rules';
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
