// 委託租賃契約由平台帶入的欄位（#855 的補充需求，外部 PRD 評估第 22 項）。伺服器端使用，純函式的部分沒有 I/O。
//
// 受託人的名稱與統一編號、經紀人的姓名與證書字號，一律取自核對過的登錄資料。使用者不得在合約上改：
// 草稿每次存檔與送簽前都重新帶入，請求裡帶的值一律丟掉。委託人的姓名與 Email 取自申請。
// 建號與權利範圍有核對過的所有權部時由平台帶入，沒有時由業者填。

import { getCaseSourceRequestId } from '../case-store/repository';
import { getContractCaseId } from '../contracts';
import { rightsScopeOf, type UnitMarkRow } from '../management-platform';
import { readSeatPerson } from '../practitioner-assignment/seat-person';
import type { OrgTx } from '../pg/with-tx';
import { getMyRegistration } from '../practice-entities/applicant';
import type { LettingMandateContractFields } from '../types';

export interface LettingPlatformData {
  entity?: { name: string; taxId: string };
  broker?: { name: string; certificateNo: string };
  unit?: { buildingNo?: string; rightsScope?: string };
}

/** 平台資料覆蓋草稿的同名欄位。平台沒有的項目不動。 */
export function applyLettingPlatformData(f: LettingMandateContractFields, data: LettingPlatformData): LettingMandateContractFields {
  return {
    ...f,
    ...(data.entity ? { mandataryName: data.entity.name, mandatary: { ...f.mandatary, taxId: data.entity.taxId } } : {}),
    ...(data.broker ? { broker: { ...f.broker, ...data.broker } } : {}),
    ...(data.unit ? { property: { ...f.property, ...data.unit } } : {}),
  };
}

function rightsText(row: UnitMarkRow): string | undefined {
  const scope = rightsScopeOf(row);
  if (!scope) return undefined;
  return scope.kind === 'whole' ? '全部' : `${scope.den} 分之 ${scope.num}`;
}

/** 經紀人：席位已指派時用指派的人，還沒指派時用接受申請時指定的人。兩者都取自登錄。 */
export async function loadLettingPlatformData(tx: OrgTx, requestId: string, rentalUnitId: string, contractId: string | null): Promise<LettingPlatformData> {
  const registration = await getMyRegistration(tx);
  const assigned = contractId === null ? null : await readSeatPerson(tx, contractId, 'real_estate_broker');
  const accepted = (await tx.query<{ name: string; certificate_no: string }>('SELECT name, certificate_no FROM registry.request_manager($1)', [requestId])).rows[0];
  const broker = assigned ?? (accepted ? { name: accepted.name, certificateNo: accepted.certificate_no } : null);
  const marks = (
    await tx.query<UnitMarkRow>(
      'SELECT rental_unit_id, building_no, rights_kind, share_num::text AS share_num, share_den::text AS share_den FROM registry.request_unit_marks($1)',
      [requestId],
    )
  ).rows.find((m) => m.rental_unit_id === rentalUnitId);
  const rightsScope = marks ? rightsText(marks) : undefined;
  return {
    ...(registration ? { entity: { name: registration.name, taxId: registration.taxId } } : {}),
    ...(broker ? { broker } : {}),
    ...(marks ? { unit: { ...(marks.building_no ? { buildingNo: marks.building_no } : {}), ...(rightsScope ? { rightsScope } : {}) } } : {}),
  };
}

/** 草稿存檔與送簽前重新帶入。案件沒有來源申請時原樣回傳（不會發生，委託租賃案件一定來自申請）。 */
export async function refreshLettingPlatformFields(tx: OrgTx, contractId: string, fields: LettingMandateContractFields): Promise<LettingMandateContractFields> {
  const caseId = await getContractCaseId(tx, contractId);
  const requestId = caseId ? await getCaseSourceRequestId(tx, caseId) : null;
  if (caseId === null || requestId === null) return fields;
  const { rows } = await tx.query<{ rental_unit_id: string }>('SELECT rental_unit_id FROM org.case_targets WHERE case_id = $1 LIMIT 1', [caseId]);
  if (!rows[0]) return fields;
  return applyLettingPlatformData(fields, await loadLettingPlatformData(tx, requestId, rows[0].rental_unit_id, contractId));
}
