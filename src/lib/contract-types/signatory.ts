// 業者那一方的當事人名稱與簽署人姓名（#1287，GLOSSARY「執業主體」「當事人簽署人」）。
//
// 契約當事人是執業主體（公司或商號）時，有兩個不同的名字：
// - 當事人名稱：公司的登記名稱。印在前言、立契約書人、簽署欄與各附件。存在欄位的 `*Name`（包租的乙方 `tenantName`、轉租的甲方
//   `landlordName`、委託管理與委託租賃的乙方 `mandataryName`），由平台依執業主體帶入（practice-platform-fields.ts）。
// - 簽署人姓名：代表公司簽署的自然人。存在 `terms.partyA|partyB.signatoryName`（包租與轉租）或 `mandatary.signatoryName`（委託管理與委託租賃）。
//   電子簽署的簽署人與送簽時對照的人是這一位，Email 欄位（`*Email`）也是這一位的。
//   姓名取自所選簽署人帳號的顯示名稱，平台沒有核對過；簽署人也不要求持證（ADR-0018 決議 2）。
//   改派簽署人、記錄交付日與送簽前，依案件上的指派重新帶入（practice-platform-fields.ts）。草稿存檔時，包租、轉租、委託租賃也重新帶入；
//   委託管理的存檔路徑不重新帶入，只保留儲存的值（mergeManagementDraft）。不論哪一條路徑，使用者都不能改。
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

/** 簽署人姓名。不是業者那一方，或還沒有帶入時回 undefined。 */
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

/** 簽署人姓名要印的簽署欄那一行。不是業者、沒有簽署人姓名時回 null。 */
export function signatoryLine(contract: TypedFields, role: ContractPartyRole): string | null {
  const name = signatoryNameOf(contract, role)?.trim();
  return name ? `簽署人：${name}` : null;
}

/**
 * 寫入或拿掉業者那一方的簽署人姓名，其他欄位不動。`name` 是 undefined 時拿掉這個鍵。不是業者那一方時原樣回傳。
 */
export function withSignatoryName(contract: TypedFields, role: ContractPartyRole, name: string | undefined): ContractFields {
  if (practiceRoleOf(contract.contract_type) !== role) return contract.fields;
  const fields = contract.fields as unknown as Obj;
  const put = (contact: Obj | undefined): Obj => {
    const next = { ...contact };
    if (name === undefined) delete next.signatoryName;
    else next.signatoryName = name;
    return next;
  };
  if (contract.contract_type === 'management' || contract.contract_type === 'letting_mandate') {
    return { ...fields, mandatary: put(fields.mandatary as Obj | undefined) } as unknown as ContractFields;
  }
  const terms = (fields.terms as Obj | undefined) ?? {};
  const key = role === 'party_a' ? 'partyA' : 'partyB';
  return { ...fields, terms: { ...terms, [key]: put(terms[key] as Obj | undefined) } } as unknown as ContractFields;
}

/**
 * 選定當事人簽署人後帶入合約：Email 寫進那一方的 Email 欄位，姓名寫進簽署人姓名。當事人名稱不動（它是公司的登記名稱，由平台帶入）。
 * `name` 是所選簽署人帳號的顯示名稱，平台沒有核對過（#1287）。
 */
export function withSignatory(contract: TypedFields, role: ContractPartyRole, signer: PartyIdentity): ContractFields {
  const emailed = withParty(contract, role, { name: partyOf(contract, role).name, email: signer.email });
  return withSignatoryName({ contract_type: contract.contract_type, fields: emailed }, role, signer.name);
}

/**
 * 請求帶了整份欄位時，業者那一方的簽署人姓名一律用儲存的那一份（#1287）：姓名由平台依所選的簽署人帶入，使用者不能改。
 * 儲存的沒有時，請求裡的值也丟掉。不是業者那一方的合約原樣回傳。
 */
export function keepStoredSignatory(stored: TypedFields, next: ContractFields): ContractFields {
  const role = practiceRoleOf(stored.contract_type);
  if (role === null) return next;
  return withSignatoryName({ contract_type: stored.contract_type, fields: next }, role, signatoryNameOf(stored, role));
}
