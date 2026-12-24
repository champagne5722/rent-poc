// 業者那一方的當事人名稱與簽署人姓名（#1287，GLOSSARY「執業主體」「當事人簽署人」）。
//
// 契約當事人是執業主體（公司或商號）時，有兩個不同的名字：
// - 當事人名稱：公司的登記名稱。印在前言、立契約書人、簽署欄與各附件。存在欄位的 `*Name`（包租的乙方 `tenantName`、轉租的甲方
//   `landlordName`、委託管理與委託租賃的乙方 `mandataryName`），由平台依執業主體帶入（practice-platform-fields.ts）。
// - 簽署人姓名：代表公司簽署的自然人。存在 `terms.partyA|partyB.signatoryName`（包租與轉租）或 `mandatary.signatoryName`（委託管理與委託租賃）。
//   電子簽署的簽署人與送簽時對照的人是這一位，Email 欄位（`*Email`）也是這一位的。
// 屋主、承租人是自然人或法人屋主時，當事人與簽署的人是同一個名字，沒有簽署人姓名這個欄位，`signerOf` 回當事人。
//
// 只有純資料與純函式，沒有 I/O。

import type { ContractFields, ContractPartyRole } from '../types';
import { partyOf, withParty, type TypedFields } from './index';
import type { PartyIdentity } from './types';

type Obj = Record<string, unknown>;

/** 業者（執業主體）是哪一方：包租的乙方、轉租的甲方、委託管理與委託租賃的乙方。其他合約沒有。 */
export function practiceRoleOf(contractType: TypedFields['contract_type']): ContractPartyRole | null {
  switch (contractType) {
    case 'master_lease':
    case 'management':
    case 'letting_mandate':
      return 'party_b';
    case 'sublease':
      return 'party_a';
    case 'lease':
      return null;
  }
}

/** 業者那一方的聯絡資料物件在欄位裡的位置：包租與轉租在 `terms`，委託管理與委託租賃在 `mandatary`。 */
function contactOf(contract: TypedFields, role: ContractPartyRole): Obj | undefined {
  if (practiceRoleOf(contract.contract_type) !== role) return undefined;
  const fields = contract.fields as unknown as Obj;
  if (contract.contract_type === 'management' || contract.contract_type === 'letting_mandate') return fields.mandatary as Obj | undefined;
  const terms = fields.terms as Obj | undefined;
  return (role === 'party_a' ? terms?.partyA : terms?.partyB) as Obj | undefined;
}

/** 簽署人姓名。不是業者那一方，或還沒有帶入時回 undefined。空字串是「沒有核對過的姓名」。 */
export function signatoryNameOf(contract: TypedFields, role: ContractPartyRole): string | undefined {
  const value = contactOf(contract, role)?.signatoryName;
  return typeof value === 'string' ? value : undefined;
}

/**
 * 這一方簽署的人：業者那一方是簽署人姓名加簽署人的 Email，其他方是當事人。
 * 舊資料（還沒有簽署人姓名的業者合約，已送簽的合約）姓名取當事人欄位，那時兩者是同一個值（簽署人的帳號名稱）。
 */
export function signerOf(contract: TypedFields, role: ContractPartyRole): PartyIdentity {
  const party = partyOf(contract, role);
  const name = signatoryNameOf(contract, role);
  return name === undefined ? party : { name, email: party.email };
}

/**
 * 印在契約本文與簽署欄的當事人名稱。有簽署人姓名的契約（#1287 之後存的）印公司的登記名稱。
 * 還沒有簽署人姓名的舊資料原樣印欄位的值（那時欄位是簽署人的名字）：已送簽與已完成的契約不變（ADR-0005、ADR-0006）。
 */
export function printedPartyName(contract: TypedFields, role: ContractPartyRole): string {
  const party = partyOf(contract, role);
  if (signatoryNameOf(contract, role) === undefined) return party.name;
  const entityName = contactOf(contract, role)?.entityName;
  return typeof entityName === 'string' && entityName.trim() !== '' ? entityName : party.name;
}

/** 附件與通知用的業者名稱：公司的登記名稱優先，沒有時是欄位的值。舊資料也一樣，通知與附件不是已簽署的契約本文。 */
export function legalPartyName(contract: TypedFields, role: ContractPartyRole): string {
  const entityName = contactOf(contract, role)?.entityName;
  return typeof entityName === 'string' && entityName.trim() !== '' ? entityName : partyOf(contract, role).name;
}

/** 簽署人姓名要印的簽署欄那一行。不是業者、沒有簽署人姓名時回 null。 */
export function signatoryLine(contract: TypedFields, role: ContractPartyRole): string | null {
  const name = signatoryNameOf(contract, role)?.trim();
  return name ? `簽署人：${name}` : null;
}

/**
 * 選定當事人簽署人後帶入合約：Email 寫進那一方的 Email 欄位，姓名寫進簽署人姓名。當事人名稱不動（它是公司的登記名稱，由平台帶入）。
 * `name` 是已核對的簽署人姓名，沒有核對過時傳空字串。
 */
export function withSignatory(contract: TypedFields, role: ContractPartyRole, signer: PartyIdentity): ContractFields {
  const emailed = withParty(contract, role, { name: partyOf(contract, role).name, email: signer.email });
  const fields = emailed as unknown as Obj;
  switch (contract.contract_type) {
    case 'management':
    case 'letting_mandate':
      return { ...fields, mandatary: { ...(fields.mandatary as Obj | undefined), signatoryName: signer.name } } as unknown as ContractFields;
    case 'master_lease':
    case 'sublease': {
      const terms = (fields.terms as Obj | undefined) ?? {};
      const key = role === 'party_a' ? 'partyA' : 'partyB';
      return { ...fields, terms: { ...terms, [key]: { ...(terms[key] as Obj | undefined), signatoryName: signer.name } } } as unknown as ContractFields;
    }
    case 'lease':
      return emailed;
  }
}

/**
 * 請求帶了整份欄位時，業者那一方的簽署人姓名一律用儲存的那一份（#1287）：姓名由平台依所選的簽署人帶入，使用者不能改。
 * 儲存的是空或沒有時，請求裡的值也丟掉。不是業者那一方的合約原樣回傳。
 */
export function keepStoredSignatory(stored: TypedFields, next: ContractFields): ContractFields {
  const role = practiceRoleOf(stored.contract_type);
  if (role === null || stored.contract_type === 'management' || stored.contract_type === 'letting_mandate') return next;
  const name = signatoryNameOf(stored, role);
  const fields = next as unknown as Obj;
  const terms = (fields.terms as Obj | undefined) ?? {};
  const key = role === 'party_a' ? 'partyA' : 'partyB';
  const contact = { ...(terms[key] as Obj | undefined) };
  if (name === undefined) delete contact.signatoryName;
  else contact.signatoryName = name;
  return { ...fields, terms: { ...terms, [key]: contact } } as unknown as ContractFields;
}
