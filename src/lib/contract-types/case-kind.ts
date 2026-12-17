// 案件種類與合約類型的對應（MIL-199、ADR-0030 決議 6）。純函式，沒有 I/O，client 端也能引用。
//
// 五種案件各建自己的合約：
//
//   案件種類        合約類型        法定文件名
//   租賃案件        lease           住宅租賃契約書
//   委託管理案件    management      租賃住宅委託管理契約書
//   包租案件        master_lease    住宅包租契約書（屋主租給包租業者那一份）
//   轉租案件        sublease        住宅轉租契約書（包租業者租給承租人那一份）
//   委託租賃案件    letting_mandate 房屋委託租賃契約書（屋主委託經紀業者招租）
//
// 建立合約的地方用 `contractTypeForCaseKind` 決定類型，不自己寫對應。

import type { StatutoryCaseKind } from '../cases/case-kind';
import type { ContractType } from '../labels';
import type { ContractRoutingConditions } from '../types';

/** 案件種類決定的合約類型。兩者同名同義。 */
export function contractTypeForCaseKind(caseKind: StatutoryCaseKind): ContractType {
  return caseKind;
}

/** 合約類型對應的案件種類。`contractTypeForCaseKind` 的反向。 */
export function caseKindForContractType(contractType: ContractType): StatutoryCaseKind {
  return contractType;
}

/**
 * 包租合約與轉租合約的分流條件快照：案件種類加是否有經紀業者居間（MIL-203）。
 * 簽章分流看合約類型，快照只提供居間（facts.ts）。
 * 租賃合約與委託管理合約沒有對應的快照，回傳 undefined。
 */
export function routingSnapshotFor(
  contractType: ContractType,
  brokerMediated: boolean,
): ContractRoutingConditions | undefined {
  if (contractType === 'master_lease' || contractType === 'sublease') return { caseKind: contractType, brokerMediated };
  return undefined;
}
