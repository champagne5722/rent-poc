// 業務清單（ADR-0094 決議 3）。新增一種業務：加一個定義檔，在這裡加一行。

import type { BusinessDefinition } from '../types';
import { lease } from './lease';
import { lettingMandate } from './letting-mandate';
import { management } from './management';
import { masterLease } from './master-lease';
import { sublease } from './sublease';

export const BUSINESS_DEFINITIONS = {
  lease,
  management,
  master_lease: masterLease,
  sublease,
  letting_mandate: lettingMandate,
} as const satisfies Record<string, BusinessDefinition>;

/** 會簽約的五種案件，cases.case_kind 的值。 */
export type CaseKind = keyof typeof BUSINESS_DEFINITIONS;

/** 只留位置、還沒有定義的業務（ADR-0094 決議 7）。 */
export const RESERVED_CASE_KINDS = ['renovation'] as const;
