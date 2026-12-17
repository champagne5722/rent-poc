// 多種業務共用的片段。只放定義用的資料，不放判斷。

import type { BusinessDefinition, DocumentRequirement } from '../types';

/** 租賃與轉租的七個狀態（ADR-0016 決議 3）。生效中直接到已結案，是「結束此案件」。 */
export const TENANCY_TRANSITIONS: BusinessDefinition['transitions'] = {
  draft: ['signing', 'aborted'],
  signing: ['active', 'draft'],
  active: ['move_out', 'closed'],
  move_out: ['settling', 'active', 'closed'],
  settling: ['closed'],
};

/** 屋主把租賃單位交給業者的三種業務（ADR-0016 決議 9 的六個狀態）。 */
export const ENTRUSTMENT_TRANSITIONS: BusinessDefinition['transitions'] = {
  draft: ['signing', 'aborted'],
  signing: ['active', 'draft'],
  active: ['terminated', 'expired'],
};

/** 共有人同意（ADR-0112 決議 11）。一列顯示進度，底下每位共有人一個簽署任務（ADR-0097 決議 2）。 */
export function coOwnerConsent(kind: string): DocumentRequirement {
  return {
    key: `${kind}.co_owner_consent`,
    documentType: 'co_owner_consent',
    title: '共有人同意書',
    step: 'parties',
    required: true,
    appliesWhen: (c) => c.coOwned,
  };
}
