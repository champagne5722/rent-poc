// 業者與執業人員的登記資料由平台帶入合約（#855 的補充需求，外部 PRD 評估第 22 項）。伺服器端使用。
//
// 業者的名稱、統一編號、登記證字號，與經紀人、租賃住宅管理人員的姓名、證書字號，一律取自核對過的登錄資料。
// 業者那一方的當事人名稱（欄位的 `*Name`）是公司的登記名稱，簽署人姓名另存（contract-types/signatory.ts，#1287）。
// 簽署人姓名依案件上指派的當事人簽署人重新帶入：取他帳號的顯示名稱（registry.party_signer_candidates），平台沒有核對過。
// 使用者不得在合約上改：草稿每次存檔、改派與送簽前都重新帶入，請求裡帶的值一律被覆蓋。
//
//   合約            業者是哪一方    業別          簽章人員
//   委託管理        受託人          代管業        租賃住宅管理人員（management-platform.ts，另帶建號與權利範圍）
//   包租            包租業（乙方）  包租業        租賃住宅管理人員
//   轉租            包租業（甲方）  包租業        租賃住宅管理人員
//   委託租賃        受託人          經紀業        不動產經紀人（letting-mandate/platform.ts，另帶建號與權利範圍）
//   租賃            契約沒有業者的登記欄位（出租人是屋主）
//
// 包租 v6 與轉租 v5 起，指派管理人員時另帶入他的聯絡資料，之後使用者得修改（#1317，managerContactSource）。
// 換成另一位時，前一位的聯絡資料清掉：包租 v6、轉租 v5 起，委託管理與委託租賃全部版本（#1665）。規則在 lease-party-contact/practitioner-contact.ts。
//
// 沒有對應的登錄資料時不動原值：送簽前檢查另外會擋下沒有業別或沒有指派的合約。

import { coveringMasterLeaseOf } from './contracts/covering-master-lease';
import type { LicenseKind } from './labels';
import { assignedManagerContact, carriedContact } from './lease-party-contact/lease-family';
import type { AssignedPractitioner } from './lease-party-contact/practitioner-contact';
import { partyContactProfileOf } from './lease-party-contact/terms';
import { withPlatformBroker } from './letting-mandate/draft';
import { refreshLettingPlatformFields } from './letting-mandate/platform';
import { withPlatformManager } from './management-notice-fields';
import { refreshManagementPlatformFields } from './management-platform';
import type { OrgTx } from './pg/with-tx';
import { getMyRegistration } from './practice-entities/applicant';
import { readAssignedPractitioner, readSeatPerson, readSeatPersonEmail } from './practitioner-assignment/seat-person';
import { getAssignments } from './practitioner-assignment/repository';
import { practiceRoleOf, withSignatoryName } from './contract-types/signatory';
import type { Contract, ContractFields, LeaseFamilyTerms, LeaseManagerContact, MasterLeaseContractFields, SubleaseContractFields } from './types';

/** 自己組織的執業主體。沒有登錄回 null。登記證字號只在這種業別有登錄時有值。 */
async function readEntity(tx: OrgTx, kind: LicenseKind): Promise<{ name: string; taxId: string; licenseNo: string | null } | null> {
  const registration = await getMyRegistration(tx);
  if (!registration) return null;
  return { name: registration.name, taxId: registration.taxId, licenseNo: registration.licenses.find((l) => l.kind === kind)?.permitNo ?? null };
}

/**
 * 新指派的管理人員帶得到的聯絡資料（#1317）。
 * - 轉租：涵蓋這個單位、已簽完的包租契約記的是同一位（證書字號相同）時，帶入那份契約的通訊地址、電話與信箱。不是同一位時不帶，別人的資料不得印進這份契約。
 * - 電子郵件信箱沒有別的來源時用這一位的帳號 Email。
 */
async function managerContactSource(tx: OrgTx, contractId: string, type: 'master_lease' | 'sublease', certificateNo: string): Promise<LeaseManagerContact> {
  const email = await readSeatPersonEmail(tx, contractId, 'rental_housing_manager');
  const account: LeaseManagerContact = email ? { email } : {};
  if (type === 'master_lease') return account;
  const { rows } = await tx.query<{ rental_unit_id: string }>(
    `SELECT p.rental_unit_id FROM org.contracts c JOIN org.properties p ON p.org_id = c.org_id AND p.id = c.property_id WHERE c.id = $1`,
    [contractId],
  );
  const signed = rows[0] ? (await coveringMasterLeaseOf(tx, rows[0].rental_unit_id))?.terms?.manager : undefined;
  if (!signed || signed.certificateNo !== certificateNo) return account;
  return { ...account, ...carriedContact(signed, ['mailingAddress', 'phone', 'email']) };
}

/**
 * 席位上的管理人員在 `terms.manager` 的內容。聯絡資料（#1317）：換了人或第一次指派時才帶入，同一位時使用者改過的留著。
 * 包租 v5 以下、轉租 v4 以下照舊只換姓名與證書字號。
 */
async function seatManagerContact(
  tx: OrgTx,
  contractId: string,
  type: 'master_lease' | 'sublease',
  fields: MasterLeaseContractFields | SubleaseContractFields,
  manager: AssignedPractitioner,
): Promise<LeaseManagerContact> {
  const stored = fields.terms?.manager;
  return partyContactProfileOf(type, fields) && stored?.certificateNo !== manager.certificateNo
    ? assignedManagerContact(stored, manager, await managerContactSource(tx, contractId, type, manager.certificateNo))
    : { ...stored, name: manager.name, certificateNo: manager.certificateNo };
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
  if (manager) terms.manager = await seatManagerContact(tx, contractId, side === 'partyA' ? 'sublease' : 'master_lease', fields, manager);
  // 當事人名稱是公司的登記名稱，不是簽署人的名字（#1287）。簽署人姓名在 terms[side].signatoryName
  const partyName = entity ? (side === 'partyA' ? { landlordName: entity.name } : { tenantName: entity.name }) : {};
  return { ...fields, ...partyName, terms };
}

/**
 * 指派的當事人簽署人帳號的顯示名稱。沒有指派、或簽署人已不是這個執業主體的成員時回 undefined。
 * 只讀自己組織的成員（registry.party_signer_candidates 對別人的執業主體回空）。
 */
async function assignedSignatoryName(tx: OrgTx, contractId: string): Promise<string | undefined> {
  const assigned = (await getAssignments(tx, contractId)).find((a) => a.partySignerId);
  if (!assigned?.partySignerId) return undefined;
  const { rows } = await tx.query<{ name: string }>('SELECT name FROM registry.party_signer_candidates($1, $2)', [assigned.entityId, assigned.partySignerId]);
  return rows[0]?.name;
}

/**
 * 把平台資料重新帶入草稿的欄位。契約沒有業者登記欄位時原樣回傳。
 * 業者那一方的簽署人姓名跟著案件上的指派（#1287）：#1287 之前存的草稿沒有這個欄位，在這裡補上；沒有指派時拿掉。
 * 所以記錄交付日前與送簽前帶入的內容相同，不會在交付之後才改名。
 */
export async function refreshPracticeFields(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type'>, fields: ContractFields): Promise<ContractFields> {
  const registered = await refreshRegisteredFields(tx, contract, fields);
  const role = practiceRoleOf(contract.contract_type);
  if (role === null) return registered;
  return withSignatoryName({ contract_type: contract.contract_type, fields: registered } as never, role, await assignedSignatoryName(tx, contract.id));
}

/**
 * 委託管理、委託租賃、包租與轉租的草稿，存著的執業人員和席位上的不是同一位時，換成席位上的人（#1665、#1670），只在記憶體換。其餘原樣回傳傳入的那一份。
 * 席位屬於案件，改派只重新帶入當下那一份草稿：同案件的另一份草稿、從舊合約複製的草稿，存著的仍是前一位。#1665 之前改派的委託管理草稿也是。
 * #1665 之前改派的委託租賃草稿不換：那時改派已經換了姓名與證書字號，只留下前一位的電話與地址。證書字號相同，分不出電話是誰填的，要人工核對。
 * - 讀草稿與預覽 PDF（contracts/platform-parties.ts）：畫面與預覽印的人和簽署欄的人相同。
 * - 存檔（PUT /api/contracts/[id]）：拿它當底稿，請求帶的證書字號才會和畫面看到的那一位比。
 */
export async function withAssignedPractitioner<C extends Contract>(tx: OrgTx, contract: C): Promise<C> {
  if (contract.status !== 'draft') return contract;
  if (contract.contract_type === 'management') {
    const manager = await readAssignedPractitioner(tx, contract.id, 'rental_housing_manager');
    if (!manager || manager.certificateNo === contract.fields.manager?.certificateNo) return contract;
    return { ...contract, fields: { ...contract.fields, manager: withPlatformManager(contract.fields.manager, manager) } };
  }
  if (contract.contract_type === 'letting_mandate') {
    const broker = await readAssignedPractitioner(tx, contract.id, 'real_estate_broker');
    if (!broker || broker.certificateNo === contract.fields.broker.certificateNo) return contract;
    return { ...contract, fields: { ...contract.fields, broker: withPlatformBroker(contract.fields.broker, broker) } };
  }
  if (contract.contract_type === 'master_lease' || contract.contract_type === 'sublease') {
    const manager = await readSeatPerson(tx, contract.id, 'rental_housing_manager');
    if (!manager || manager.certificateNo === contract.fields.terms?.manager?.certificateNo) return contract;
    return { ...contract, fields: { ...contract.fields, terms: { ...contract.fields.terms, manager: await seatManagerContact(tx, contract.id, contract.contract_type, contract.fields, manager) } } };
  }
  return contract;
}

async function refreshRegisteredFields(tx: OrgTx, contract: Pick<Contract, 'id' | 'contract_type'>, fields: ContractFields): Promise<ContractFields> {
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
