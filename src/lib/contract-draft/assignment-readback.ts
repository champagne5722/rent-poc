import { partyOf, withParty } from '../contract-types';
import { MANAGER_CONTACT_ITEMS } from '../lease-party-contact/lease-family';
import { contactAfterAssignment, type AssignedPractitioner } from '../lease-party-contact/practitioner-contact';
import { partyContactProfileOf } from '../lease-party-contact/terms';
import { withPlatformBroker } from '../letting-mandate/draft';
import { withPlatformManager } from '../management-notice-fields';
import type { ContractPartyRole, LettingMandateContractFields, TemplateBinding } from '../types';

// 指派執業人員之後，伺服端把當事人與平台資料補進合約欄位（PUT /api/contracts/[id]/practitioners，#855）。
// 畫面存檔後讀回這些欄位，不必重新整理就和資料庫一致（#1282）。純函式，沒有 I/O。
// 只換平台帶入的鍵（當事人名稱、簽署人姓名、公司名稱、統一編號、證書字號、登記證字號、管理人員 Email）：
// 使用者可填的欄位（承租人、當事人的地址與電話、受託人代表人、租金等）一律保留畫面上的值，就算它們和平台帶入的鍵在同一個物件裡。
// 例外：管理人員與經紀人的聯絡資料跟著人走，和伺服器用同一套規則（lease-party-contact/practitioner-contact.ts）。同一位時保留畫面上的值；
// 換了人而畫面留著前一位的，下一次存檔就會寫回去。包租契約書 v6、轉租契約書 v5 起（#1317），委託管理與委託租賃全部版本（#1665）。

type Fields = Record<string, unknown>;
type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj => (value && typeof value === 'object' ? (value as Obj) : {});
const pick = (from: Obj, keys: readonly string[]): Obj => Object.fromEntries(keys.filter((k) => from[k] !== undefined).map((k) => [k, from[k]]));

/** 讀回的執業人員。還沒指派（沒有姓名或證書字號）時回 null。 */
function assignedOf(remote: Obj): AssignedPractitioner | null {
  const { name, certificateNo } = remote;
  return typeof name === 'string' && typeof certificateNo === 'string' && certificateNo !== '' ? { name, certificateNo } : null;
}

/**
 * @param roles 席位的執業主體是哪一方（entityPartyRoles）：這些當事人的姓名與 Email 由所選的簽署人帶入。
 */
export function applyAssignmentReadback(type: string, prev: Fields, remote: Fields, roles: readonly ContractPartyRole[]): Fields {
  let next: Fields = prev;
  for (const role of roles) {
    next = withParty({ contract_type: type as never, fields: next as never }, role, partyOf({ contract_type: type as never, fields: remote as never }, role)) as unknown as Fields;
  }
  const merge = (prevPart: unknown, remotePart: unknown, keys: readonly string[]): Obj => ({ ...obj(prevPart), ...pick(obj(remotePart), keys) });
  /** 執業人員那一組：還沒指派時只換讀回有的姓名與證書字號，已指派時照 followed 的規則。 */
  const person = (screen: unknown, from: unknown, followed: (assigned: AssignedPractitioner) => object): object => {
    const assigned = assignedOf(obj(from));
    return assigned ? followed(assigned) : merge(screen, from, ['name', 'certificateNo']);
  };
  switch (type) {
    case 'management': {
      const from = obj(remote.manager);
      return {
        ...next,
        manager: person(next.manager, from, (assigned) => withPlatformManager(obj(next.manager), { ...assigned, ...pick(from, ['email']) }, from)),
        mandatary: merge(next.mandatary, remote.mandatary, ['entityName', 'taxId', 'licenseNo', 'signatoryName']),
      };
    }
    case 'letting_mandate':
      return { ...next, broker: person(next.broker, remote.broker, (assigned) => withPlatformBroker(obj(next.broker) as unknown as LettingMandateContractFields['broker'], assigned, obj(remote.broker))), mandatary: merge(next.mandatary, remote.mandatary, ['taxId', 'signatoryName']) };
    case 'master_lease':
    case 'sublease': {
      const terms = obj(next.terms);
      const from = obj(remote.terms);
      const manager = partyContactProfileOf(type, remote as TemplateBinding)
        ? person(terms.manager, from.manager, (assigned) => contactAfterAssignment(obj(terms.manager), assigned, from.manager, MANAGER_CONTACT_ITEMS))
        : merge(terms.manager, from.manager, ['name', 'certificateNo']);
      return {
        ...next,
        terms: { ...terms, partyA: merge(terms.partyA, from.partyA, ['entityName', 'taxId', 'licenseNo', 'signatoryName']), partyB: merge(terms.partyB, from.partyB, ['entityName', 'taxId', 'licenseNo', 'signatoryName']), manager },
      };
    }
    default:
      return next;
  }
}
