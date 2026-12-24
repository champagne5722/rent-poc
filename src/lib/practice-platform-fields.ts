// 業者與執業人員的登記資料由平台帶入合約（#855 的補充需求，外部 PRD 評估第 22 項）。伺服器端使用。
//
// 業者的名稱、統一編號、登記證字號，與經紀人、租賃住宅管理人員的姓名、證書字號，一律取自核對過的登錄資料。
// 業者那一方的當事人名稱（欄位的 `*Name`）是公司的登記名稱，簽署人姓名另存（contract-types/signatory.ts，#1287）。
// 使用者不得在合約上改：草稿每次存檔、改派與送簽前都重新帶入，請求裡帶的值一律被覆蓋。
//
//   合約            業者是哪一方    業別          簽章人員
//   委託管理        受託人          代管業        租賃住宅管理人員（management-platform.ts，另帶建號與權利範圍）
//   包租            包租業（乙方）  包租業        租賃住宅管理人員
//   轉租            包租業（甲方）  包租業        租賃住宅管理人員
//   委託租賃        受託人          經紀業        不動產經紀人（letting-mandate/platform.ts，另帶建號與權利範圍）
//   租賃            契約沒有業者的登記欄位（出租人是屋主）
//
// 沒有對應的登錄資料時不動原值：送簽前檢查另外會擋下沒有業別或沒有指派的合約。

import type { LicenseKind } from './labels';
import { refreshLettingPlatformFields } from './letting-mandate/platform';
import { refreshManagementPlatformFields } from './management-platform';
import type { OrgTx } from './pg/with-tx';
import { getMyRegistration } from './practice-entities/applicant';
import { readSeatPerson } from './practitioner-assignment/seat-person';
import type { Contract, ContractFields, LeaseFamilyTerms, MasterLeaseContractFields, SubleaseContractFields } from './types';

/** 自己組織的執業主體。沒有登錄回 null。登記證字號只在這種業別有登錄時有值。 */
async function readEntity(tx: OrgTx, kind: LicenseKind): Promise<{ name: string; taxId: string; licenseNo: string | null } | null> {
  const registration = await getMyRegistration(tx);
  if (!registration) return null;
  return { name: registration.name, taxId: registration.taxId, licenseNo: registration.licenses.find((l) => l.kind === kind)?.permitNo ?? null };
}

async function refreshLeaseFamilyTerms(
  tx: OrgTx,
  contractId: string,
  fields: MasterLeaseContractFields | SubleaseContractFields,
  side: 'partyA' | 'partyB',
): Promise<MasterLeaseContractFields | SubleaseContractFields> {
  const entity = await readEntity(tx, 'master_lease');
  const manager = await readSeatPerson(tx, contractId, 'rental_housing_manager');
  if (!entity && !manager) return fields;
  const terms: LeaseFamilyTerms = { ...fields.terms };
  if (entity) terms[side] = { ...terms[side], entityName: entity.name, taxId: entity.taxId, ...(entity.licenseNo ? { licenseNo: entity.licenseNo } : {}) };
  if (manager) terms.manager = { ...terms.manager, name: manager.name, certificateNo: manager.certificateNo };
  // 當事人名稱是公司的登記名稱，不是簽署人的名字（#1287）。簽署人姓名在 terms[side].signatoryName
  const partyName = entity ? (side === 'partyA' ? { landlordName: entity.name } : { tenantName: entity.name }) : {};
  return { ...fields, ...partyName, terms };
}

/** 把平台資料重新帶入草稿的欄位。契約沒有業者登記欄位時原樣回傳。 */
export async function refreshPracticeFields(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type'>, fields: ContractFields): Promise<ContractFields> {
  switch (contract.contract_type) {
    case 'management':
      return refreshManagementPlatformFields(tx, contract.id, fields as Extract<Contract, { contract_type: 'management' }>['fields']);
    case 'letting_mandate':
      return refreshLettingPlatformFields(tx, contract.id, fields as Extract<Contract, { contract_type: 'letting_mandate' }>['fields']);
    case 'master_lease':
      return refreshLeaseFamilyTerms(tx, contract.id, fields as MasterLeaseContractFields, 'partyB');
    case 'sublease':
      return refreshLeaseFamilyTerms(tx, contract.id, fields as SubleaseContractFields, 'partyA');
    case 'lease':
      return fields;
  }
}
