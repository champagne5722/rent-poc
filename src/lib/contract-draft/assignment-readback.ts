import { partyOf, withParty } from '../contract-types';
import type { ContractPartyRole } from '../types';

// 指派執業人員之後，伺服端把當事人與平台資料補進合約欄位（PUT /api/contracts/[id]/practitioners，#855）。
// 畫面存檔後讀回這些欄位，不必重新整理就和資料庫一致（#1282）。純函式，沒有 I/O。
// 只換平台帶入的鍵（當事人名稱、簽署人姓名、公司名稱、統一編號、證書字號、登記證字號、管理人員 Email）：
// 使用者可填的欄位（承租人、通訊地址、電話、受託人代表人、租金等）一律保留畫面上的值，就算它們和平台帶入的鍵在同一個物件裡。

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
  const merge = (prevPart: unknown, remotePart: unknown, keys: readonly string[]): Obj => ({ ...obj(prevPart), ...pick(obj(remotePart), keys) });
  switch (type) {
    case 'management':
      return {
        ...next,
        manager: merge(next.manager, remote.manager, ['name', 'certificateNo', 'email']),
        mandatary: merge(next.mandatary, remote.mandatary, ['entityName', 'taxId', 'licenseNo', 'signatoryName']),
      };
    case 'letting_mandate':
      return { ...next, broker: merge(next.broker, remote.broker, ['name', 'certificateNo']), mandatary: merge(next.mandatary, remote.mandatary, ['taxId', 'signatoryName']) };
    case 'master_lease':
    case 'sublease': {
      const terms = obj(next.terms);
      const from = obj(remote.terms);
      return {
        ...next,
        terms: { ...terms, partyA: merge(terms.partyA, from.partyA, ['entityName', 'taxId', 'licenseNo', 'signatoryName']), partyB: merge(terms.partyB, from.partyB, ['entityName', 'taxId', 'licenseNo', 'signatoryName']), manager: merge(terms.manager, from.manager, ['name', 'certificateNo']) },
      };
    }
    default:
      return next;
  }
}
