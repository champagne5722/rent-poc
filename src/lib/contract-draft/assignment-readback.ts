import { partyOf, withParty } from '../contract-types';
import type { ContractPartyRole } from '../types';

// 指派執業人員之後，伺服端把當事人與平台資料補進合約欄位（PUT /api/contracts/[id]/practitioners，#855）。
// 畫面存檔後讀回這些欄位，不必重新整理就和資料庫一致（#1282）。純函式，沒有 I/O。
// 只換指派會動到的欄位：使用者正在填的欄位（承租人、通訊地址、租金等）一律保留畫面上的值。

type Fields = Record<string, unknown>;
type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj => (value && typeof value === 'object' ? (value as Obj) : {});
const pick = (from: Obj, keys: readonly string[]): Obj => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));

/**
 * @param roles 席位的執業主體是哪一方（entityPartyRoles）：這些當事人的姓名與 Email 由所選的簽署人帶入。
 */
export function applyAssignmentReadback(type: string, prev: Fields, remote: Fields, roles: readonly ContractPartyRole[]): Fields {
  let next: Fields = prev;
  for (const role of roles) {
    next = withParty({ contract_type: type as never, fields: next as never }, role, partyOf({ contract_type: type as never, fields: remote as never }, role)) as unknown as Fields;
  }
  switch (type) {
    case 'management':
      return { ...next, manager: remote.manager ?? next.manager, mandatary: remote.mandatary ?? next.mandatary };
    case 'letting_mandate':
      return { ...next, broker: remote.broker ?? next.broker, mandatary: { ...obj(next.mandatary), ...pick(obj(remote.mandatary), ['taxId']) } };
    case 'master_lease':
    case 'sublease': {
      const terms = obj(next.terms);
      const from = obj(remote.terms);
      const entity = (side: 'partyA' | 'partyB') => ({ ...obj(terms[side]), ...pick(obj(from[side]), ['entityName', 'taxId', 'licenseNo']) });
      return { ...next, terms: { ...terms, partyA: entity('partyA'), partyB: entity('partyB'), manager: from.manager ?? terms.manager } };
    }
    default:
      return next;
  }
}
