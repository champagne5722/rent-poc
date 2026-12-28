import type { Contract, MasterLeaseContractFields, SubleaseContractFields, LeaseContractFields } from '../types';
import { resolveLeaseFamilyTerms } from '../lease-family-terms';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';

// 契約裡和終止通知有關的兩項約定（#1603）：得不得任意終止、得不得用電子郵件通知。純函式。

export interface NoticeTerms {
  anyTime: boolean;
  email: boolean;
}

/**
 * - 雙方逐項選的範本版本（usesAgreedTerms）：讀 leaseTerms 的選擇。
 * - 更早的包租與轉租：任意終止讀 terms；條文固定寫「得以本契約所記載之電子郵件信箱」通知。
 * - 更早的住宅租賃：契約沒有這兩項約定。選用條款「提前解約違約金」另有約定違約金，不算這裡的任意終止（送達後不另外賠償）。
 * - 沒有契約、或別種契約：兩項都沒有。
 */
export function noticeTermsOf(contract: Pick<Contract, 'contract_type' | 'fields'> | null): NoticeTerms {
  const none = { anyTime: false, email: false };
  if (!contract) return none;
  const type = contract.contract_type;
  if (type !== 'lease' && type !== 'master_lease' && type !== 'sublease') return none;
  const fields = contract.fields as LeaseContractFields | MasterLeaseContractFields | SubleaseContractFields;
  if (usesAgreedTerms(type, fields)) {
    const t = fields.leaseTerms ?? {};
    return { anyTime: t.earlyTermination === 'allowed', email: t.electronicNotice === 'agreed' && (t.electronicNoticeWays ?? []).includes('email') };
  }
  if (type === 'lease') return none;
  const terms = (fields as MasterLeaseContractFields | SubleaseContractFields).terms;
  return { anyTime: resolveLeaseFamilyTerms(terms).earlyTermination === 'allowed', email: true };
}
