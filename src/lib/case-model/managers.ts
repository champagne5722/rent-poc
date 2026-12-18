// 資產的管理方（#915）：接受委託的業者，由案件推導，不另存。
// 管理方是委託管理、委託租賃與包租這幾種案件的主辦組織（業務定義的 entrusts 不是空值）。
// 草稿還沒有決定任何事，已結束的案件不再有效，都不算。規則和出租方式（owner-view）看的案件範圍相同。

import { definitionOf, type BusinessDefinitions } from './registry';
import type { CaseState } from './types';

export interface ManagerFacts {
  caseKind: string;
  state: CaseState;
  hostOrgName: string;
}

export interface Manager {
  hostOrgName: string;
  /** 案件名稱，例如「委託管理案件」。 */
  caseName: string;
}

const NOT_COUNTED: ReadonlySet<CaseState> = new Set(['draft', 'closed', 'terminated', 'expired', 'aborted']);

/** 依輸入的順序列出，同一個組織的同一種委託只列一次。 */
export function deriveManagers(definitions: BusinessDefinitions, cases: readonly ManagerFacts[]): Manager[] {
  const out: Manager[] = [];
  for (const c of cases) {
    const def = definitionOf(definitions, c.caseKind);
    if (def.entrusts === null || NOT_COUNTED.has(c.state)) continue;
    if (!out.some((m) => m.hostOrgName === c.hostOrgName && m.caseName === def.caseName)) out.push({ hostOrgName: c.hostOrgName, caseName: def.caseName });
  }
  return out;
}
